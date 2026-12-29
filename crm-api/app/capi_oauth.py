"""Meta Business Login for CAPI. The browser receives dataset names, never credentials."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import re
import secrets
from datetime import timedelta
from urllib.parse import urlencode, urlsplit

import httpx
from bson import ObjectId
from pymongo import ReturnDocument

from app import db
from app.capi_credentials import build_connection, normalize_access_token, normalize_dataset_id
from app.capi_service import save_connection
from app.config import settings
from app.domain.capi_events import DEFAULT_SELECTED_EVENTS, GRAPH_API_VERSION
from app.encryption import decrypt_string, encrypt_string
from app.payments_service import error

COLLECTION = "capi_oauth_attempts"
COOKIE = "capi_meta_browser"
CALLBACK_PATH = "/api/v1/settings/capi/meta/callback"
GRAPH = f"https://graph.facebook.com/{GRAPH_API_VERSION}"
STATE_PATTERN = re.compile(r"([a-f0-9]{24})\.([A-Za-z0-9_-]{43})")
ID_PATTERN = re.compile(r"[0-9]{1,30}")
KEEP_FOR = timedelta(minutes=15)


class MetaAuthorizationError(Exception):
    """A message safe to show without provider response data."""


class _RedactExchangeURL(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        # The documented code exchange puts the app secret in the HTTPS query. Suppress
        # HTTPX's generic request line for that path, including when debug logging is enabled.
        message = record.getMessage()
        return "/oauth/access_token?" not in message and CALLBACK_PATH + '?' not in message


logging.getLogger("httpx").addFilter(_RedactExchangeURL())
logging.getLogger("uvicorn.access").addFilter(_RedactExchangeURL())


def configured() -> bool:
    return bool(
        ID_PATTERN.fullmatch(settings.meta_app_id.strip())
        and settings.meta_app_secret.strip()
        and ID_PATTERN.fullmatch(settings.capi_meta_config_id.strip())
        and _redirect_origin()
    )


def _redirect_origin() -> str | None:
    try:
        uri = urlsplit(settings.capi_meta_redirect_uri)
    except ValueError:
        return None
    if uri.scheme != "https" or not uri.hostname or uri.username or uri.password:
        return None
    if uri.path != CALLBACK_PATH or uri.query or uri.fragment:
        return None
    return f"https://{uri.netloc}"


def return_url(attempt_id: ObjectId) -> str:
    return f"{_redirect_origin()}/?capiConnect={attempt_id}#settings-capi"


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _purpose(attempt: dict) -> str:
    return f"capi-meta-attempt:{attempt['organizationId']}:{attempt['_id']}"


async def ensure_indexes(database=None) -> None:
    database = db.get_database() if database is None else database
    await database[COLLECTION].create_index("expiresAt", expireAfterSeconds=0)


async def start(org_id: ObjectId, user_id: ObjectId) -> tuple[str, str]:
    if not configured():
        raise error(503, "CAPI_META_NOT_CONFIGURED", "Meta sign-in is not configured. Use manual setup or contact an administrator.")
    state, browser = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    attempt_id = ObjectId()
    await db.get_database()[COLLECTION].insert_one({
        "_id": attempt_id, "organizationId": org_id, "userId": user_id,
        "expiresAt": db.utc_now() + KEEP_FOR, "status": "waiting",
        "stateHash": _hash(state), "browserHash": _hash(browser),
    })
    query = urlencode({
        "client_id": settings.meta_app_id,
        "redirect_uri": settings.capi_meta_redirect_uri,
        "config_id": settings.capi_meta_config_id,
        "response_type": "code",
        "override_default_response_type": "true",
        "state": f"{attempt_id}.{state}",
    })
    return f"https://www.facebook.com/{GRAPH_API_VERSION}/dialog/oauth?{query}", browser


async def _graph(client: httpx.AsyncClient, path: str, *, token: str = "", **params) -> dict:
    headers = {}
    if token:
        headers["Authorization"] = f"Bearer {token}"
        params["appsecret_proof"] = hmac.new(
            settings.meta_app_secret.encode(), token.encode(), hashlib.sha256,
        ).hexdigest()
    try:
        response = await client.get(f"{GRAPH}/{path}", headers=headers, params=params)
        data = response.json()
    except (httpx.HTTPError, ValueError):
        raise MetaAuthorizationError("Meta did not respond. Try connecting again.") from None
    if not isinstance(data, dict) or response.is_error or "error" in data:
        raise MetaAuthorizationError("Meta refused access. Check the business and dataset permissions and try again.")
    return data


async def _list_edge(client: httpx.AsyncClient, path: str, token: str) -> list[dict]:
    rows: list[dict] = []
    after = None
    for _ in range(10):
        params = {"fields": "id,name", "limit": 100}
        if after:
            params["after"] = after
        page = await _graph(client, path, token=token, **params)
        rows.extend(row for row in (page.get("data") or []) if isinstance(row, dict))
        paging = page.get("paging") or {}
        if not paging.get("next"):
            return rows
        # Use the cursor with the fixed Graph endpoint. Never follow a returned URL with credentials.
        after = (paging.get("cursors") or {}).get("after")
        if not after:
            break
    raise MetaAuthorizationError("Meta returned too many datasets to list. Grant access to fewer datasets and try again.")


async def discover(code: str) -> tuple[str, str, list[dict]]:
    async with httpx.AsyncClient(timeout=12, follow_redirects=False) as client:
        grant = await _graph(
            client, "oauth/access_token", client_id=settings.meta_app_id,
            client_secret=settings.meta_app_secret, redirect_uri=settings.capi_meta_redirect_uri, code=code,
        )
        try:
            token = normalize_access_token(grant.get("access_token"))
        except ValueError:
            raise MetaAuthorizationError("Meta returned no usable access token.") from None
        identity = await _graph(client, "me", token=token, fields="client_business_id")
        business_id = str(identity.get("client_business_id") or "")
        if not ID_PATTERN.fullmatch(business_id):
            raise MetaAuthorizationError("Meta did not grant business access. Choose a business portfolio when you sign in.")
        rows = await _list_edge(client, f"{business_id}/owned_pixels", token)
        # Shared datasets may require separate access. Owned datasets remain usable if Meta
        # denies the shared-assets edge for this business.
        try:
            rows.extend(await _list_edge(client, f"{business_id}/client_pixels", token))
        except MetaAuthorizationError:
            if not rows:
                raise
        datasets = {}
        for row in rows:
            try:
                dataset_id = normalize_dataset_id(row.get("id"))
            except ValueError:
                continue
            datasets[dataset_id] = {"id": dataset_id, "name": str(row.get("name") or "Unnamed dataset")[:160]}
        if not datasets:
            raise MetaAuthorizationError("No datasets were shared with Aiware Os. Grant dataset access in Meta and try again.")
        return token, business_id, sorted(datasets.values(), key=lambda item: (item["name"].casefold(), item["id"]))


async def complete_callback(state: str, browser: str, code: str | None) -> ObjectId | None:
    match = STATE_PATTERN.fullmatch(state)
    if not configured() or not match or not browser or len(browser) > 100:
        return None
    attempt_id = ObjectId(match[1])
    collection = db.get_database()[COLLECTION]
    attempt = await collection.find_one_and_update(
        {"_id": attempt_id, "status": "waiting", "expiresAt": {"$gt": db.utc_now()},
         "stateHash": _hash(match[2]), "browserHash": _hash(browser)},
        {"$set": {"status": "processing"}, "$unset": {"stateHash": "", "browserHash": ""}},
        return_document=ReturnDocument.AFTER,
    )
    if not attempt:
        return None
    if not code:
        result = {"status": "cancelled", "message": "Meta sign-in was cancelled."}
    else:
        try:
            async with asyncio.timeout(35):
                token, business_id, datasets = await discover(code)
            result = {
                "status": "ready", "businessId": business_id, "datasets": datasets,
                "encryptedToken": encrypt_string(token, _purpose(attempt)),
            }
        except MetaAuthorizationError as exc:
            result = {"status": "failed", "message": str(exc)}
        except Exception:
            result = {"status": "failed", "message": "The Meta connection could not be saved. Try again."}
    await collection.update_one({"_id": attempt_id, "status": "processing"}, {"$set": result})
    return attempt_id


def _scope(attempt_id: str, org_id: ObjectId, user_id: ObjectId) -> dict:
    if not ObjectId.is_valid(attempt_id):
        raise error(404, "CAPI_META_ATTEMPT_NOT_FOUND", "This Meta setup is unavailable. Start again.")
    return {"_id": ObjectId(attempt_id), "organizationId": org_id, "userId": user_id,
            "expiresAt": {"$gt": db.utc_now()}}


async def read_attempt(attempt_id: str, org_id: ObjectId, user_id: ObjectId) -> dict:
    attempt = await db.get_database()[COLLECTION].find_one(
        _scope(attempt_id, org_id, user_id), {"status": 1, "message": 1, "datasets": 1},
    )
    if not attempt:
        raise error(404, "CAPI_META_ATTEMPT_NOT_FOUND", "This Meta setup expired or belongs to another session. Start again.")
    return {key: attempt[key] for key in ("status", "message", "datasets") if key in attempt}


async def select_dataset(attempt_id: str, org_id: ObjectId, user_id: ObjectId, dataset_id: str) -> dict:
    database = db.get_database()
    collection = database[COLLECTION]
    scope = _scope(attempt_id, org_id, user_id)
    attempt = await collection.find_one_and_update(
        {**scope, "status": "ready", "datasets.id": dataset_id},
        {"$set": {"status": "saving"}},
        return_document=ReturnDocument.AFTER,
    )
    if not attempt:
        raise error(409, "CAPI_META_DATASET_UNAVAILABLE", "Choose a dataset from your current Meta setup.")
    try:
        organization = await database.organizations.find_one({"_id": org_id}, {"capi": 1})
        if not organization:
            raise error(404, "CAPI_WORKSPACE_NOT_FOUND", "This workspace is no longer available.")
        previous = organization.get("capi") or {}
        same_dataset = previous.get("datasetId") == dataset_id
        connection = build_connection(
            dataset_id=dataset_id, access_token=decrypt_string(attempt["encryptedToken"], _purpose(attempt)),
            selected_events=previous.get("selectedEvents") or DEFAULT_SELECTED_EVENTS,
            test_event_code=previous.get("testEventCode") if same_dataset else None,
            now=db.utc_now(),
        )
        connection["credentialSource"] = "meta"
        connection["datasetName"] = next(row["name"] for row in attempt["datasets"] if row["id"] == dataset_id)
        saved = await save_connection(organization_id=org_id, connection=connection, db_override=database)
    except Exception:
        await collection.update_one({**scope, "status": "saving"}, {"$set": {"status": "ready"}})
        raise
    await collection.delete_one({"_id": attempt["_id"], "status": "saving"})
    return saved
