"""
A workspace's own AI provider key ("My API Key" mode).

WHERE THE KEY CAN BE, exhaustively:

  - in `ai_provider_keys.encryptedKey`, AES-256-GCM with its own purpose string (encryption.py);
  - in this process's memory for the length of one request, decrypted by `resolve_route`;
  - in the outbound request to the provider, and - for brain features - in the loopback request
    to ai-brain-service that makes that provider call on this request's behalf.

And nowhere else: never in an API response (only the provider and the last four characters are
ever returned), never in a log line or an exception message, never in the browser's storage (the
settings form clears it after submit), never in a queued job. Queued work stores nothing about a
key; it resolves the workspace's key when it runs.

A REPLACEMENT IS TESTED BEFORE IT IS SAVED. The connection test is a real one-word completion with
the model Vistaar will use. If it fails, the error goes back to the admin and the stored, working
key is untouched - so a typo while rotating can never take a workspace's AI down.

A KEY THAT STOPS WORKING IS NEVER PAPERED OVER. If the provider rejects a stored key at runtime,
it is marked invalid and every AI request in this mode is refused with AI_KEY_INVALID until an
admin re-tests or replaces it. There is no fallback to Vistaar's credentials, anywhere.
"""
from __future__ import annotations

import re
from typing import Any

from bson import ObjectId

from app import db
from app.ai_billing import BYOK, billing_error, get_account
from app.encryption import EncryptionOperationError, decrypt_string, encrypt_string
from app.llm_providers import BYOK_PROVIDERS, PROVIDER_LABELS, ProviderError, default_model, test_connection
from app.serialization import serialize_date, serialize_id

KEYS = "ai_provider_keys"
PURPOSE = "wam-crm-ai:v1:aiProviderKey.encryptedApiKey"

ACTIVE, INVALID = "active", "invalid"

_PREFIXES = {"openai": ("sk-",), "anthropic": ("sk-ant-",), "openrouter": ("sk-or-",)}
_KEY_SHAPE = re.compile(r"^[A-Za-z0-9_\-.:]{20,512}$")


def normalize_api_key(provider: str, value: str) -> str:
    if provider not in BYOK_PROVIDERS:
        raise billing_error(400, "AI_PROVIDER_INVALID", "Choose OpenAI, Anthropic or OpenRouter.")
    key = (value or "").strip()
    if not _KEY_SHAPE.match(key) or not key.startswith(_PREFIXES[provider]):
        label = PROVIDER_LABELS[provider]
        raise billing_error(400, "AI_KEY_FORMAT",
                            f"That does not look like a {label} API key. {label} keys start with "
                            f"{' or '.join(_PREFIXES[provider])}.")
    return key


def _last4(key: str) -> str:
    return key[-4:]


async def get_key_record(organization_id: ObjectId, *, database=None) -> dict[str, Any] | None:
    database = database if database is not None else db.get_database()
    return await database[KEYS].find_one({"_id": organization_id})


def serialize_key(record: dict[str, Any] | None) -> dict[str, Any] | None:
    """The only shape a key record ever leaves this module in. No ciphertext, no key."""
    if not record:
        return None
    return {
        "provider": record["provider"],
        "providerLabel": PROVIDER_LABELS.get(record["provider"], record["provider"]),
        "last4": record.get("last4"),
        "status": record.get("status", ACTIVE),
        "model": default_model(record["provider"]),
        "keySetAt": serialize_date(record.get("keySetAt")),
        "lastTestedAt": serialize_date(record.get("lastTestedAt")),
        "lastTestOk": record.get("lastTestOk"),
        "lastErrorCode": record.get("lastErrorCode"),
        "lastErrorMessage": record.get("lastErrorMessage"),
        "lastErrorAt": serialize_date(record.get("lastErrorAt")),
    }


async def require_active_key(organization_id: ObjectId, *, database=None) -> dict[str, Any]:
    record = await get_key_record(organization_id, database=database)
    if not record:
        raise billing_error(409, "AI_KEY_MISSING",
                            "This workspace uses its own API key, but none is connected. Connect a key or switch back to Vistaar credits.",
                            reason="key_missing")
    if record.get("status") != ACTIVE:
        raise billing_error(409, "AI_KEY_INVALID",
                            "The provider rejected this workspace's API key. Test or replace it in Settings, AI.",
                            reason="key_invalid", provider=record["provider"])
    return record


async def resolve_route(organization_id: ObjectId, feature: str | None, *, database=None) -> dict[str, Any]:
    """The provider, server-chosen model and decrypted key for one request. Memory only."""
    record = await require_active_key(organization_id, database=database)
    try:
        api_key = decrypt_string(record.get("encryptedKey"), PURPOSE)
    except EncryptionOperationError:
        api_key = None
    if not api_key:
        raise billing_error(503, "AI_KEY_UNREADABLE", "The stored API key could not be read. Replace it in Settings, AI.")
    return {"provider": record["provider"], "model": default_model(record["provider"], feature),
            "apiKey": api_key, "keyVersion": record.get("version", 0)}


async def _record_test(organization_id: ObjectId, provider: str, attempts: list[dict[str, Any]], model: str) -> None:
    """A connection test is a real request on the customer's account: it belongs in their token log."""
    from app.ai_usage import record_attempt

    for entry in attempts:
        await record_attempt(organization_id=organization_id, action=None, feature="connection_test",
                             billing_mode=BYOK, provider=provider, model=model, status=entry["status"],
                             usage=entry["usage"], attempt=entry.get("attempt", 1), latency_ms=entry.get("latencyMs"),
                             error_code=entry.get("errorCode"))


async def _test(organization_id: ObjectId, provider: str, api_key: str, client=None) -> tuple[bool, ProviderError | None]:
    try:
        completion = await test_connection(provider=provider, api_key=api_key, client=client)
    except ProviderError as exc:
        await _record_test(organization_id, provider, exc.attempts, default_model(provider))
        return False, exc
    await _record_test(organization_id, provider, completion.attempts, completion.model)
    return True, None


async def save_key(organization_id: ObjectId, *, provider: str, api_key: str, actor_id: ObjectId,
                   client=None, database=None) -> dict[str, Any]:
    """Test, then store. A failed test raises and leaves any existing key exactly as it was."""
    database = database if database is not None else db.get_database()
    key = normalize_api_key(provider, api_key)
    ok, failure = await _test(organization_id, provider, key, client)
    if not ok:
        raise billing_error(400, "AI_KEY_TEST_FAILED", failure.message, providerCode=failure.code,
                            provider=provider)
    now = db.utc_now()
    envelope = encrypt_string(key, PURPOSE)
    previous = await get_key_record(organization_id, database=database)
    record = {
        "_id": organization_id, "provider": provider, "encryptedKey": envelope, "last4": _last4(key),
        "status": ACTIVE, "keySetAt": now, "setBy": actor_id, "lastTestedAt": now, "lastTestOk": True,
        "lastErrorCode": None, "lastErrorMessage": None, "lastErrorAt": None,
        "version": int((previous or {}).get("version") or 0) + 1, "createdAt": (previous or {}).get("createdAt") or now,
        "updatedAt": now,
    }
    await database[KEYS].replace_one({"_id": organization_id}, record, upsert=True)
    from app.audit import create_audit_log

    await create_audit_log(organization_id=organization_id, event_type="AI_PROVIDER_KEY_SAVED", actor_id=actor_id,
                           metadata={"provider": provider, "change": "replaced" if previous else "connected"})
    return record


async def retest_key(organization_id: ObjectId, *, actor_id: ObjectId, client=None, database=None) -> dict[str, Any]:
    database = database if database is not None else db.get_database()
    record = await get_key_record(organization_id, database=database)
    if not record:
        raise billing_error(404, "AI_KEY_MISSING", "No API key is connected.")
    try:
        api_key = decrypt_string(record.get("encryptedKey"), PURPOSE)
    except EncryptionOperationError:
        api_key = None
    if not api_key:
        raise billing_error(503, "AI_KEY_UNREADABLE", "The stored API key could not be read. Replace it.")
    ok, failure = await _test(organization_id, record["provider"], api_key, client)
    now = db.utc_now()
    changes: dict[str, Any] = {"lastTestedAt": now, "lastTestOk": ok, "updatedAt": now}
    if ok:
        changes.update({"status": ACTIVE, "lastErrorCode": None, "lastErrorMessage": None, "lastErrorAt": None})
    else:
        changes.update({"lastErrorCode": failure.code, "lastErrorMessage": failure.message, "lastErrorAt": now})
        if failure.code in ("PROVIDER_AUTH_FAILED", "PROVIDER_NO_CREDIT", "PROVIDER_MODEL_UNAVAILABLE"):
            changes["status"] = INVALID
    await database[KEYS].update_one({"_id": organization_id, "version": record.get("version", 0)}, {"$set": changes})
    return {**record, **changes}


async def remove_key(organization_id: ObjectId, *, actor_id: ObjectId, database=None) -> None:
    database = database if database is not None else db.get_database()
    account = await get_account(organization_id, database=database)
    if account["mode"] == BYOK:
        raise billing_error(409, "AI_KEY_IN_USE",
                            "This key is in use. Switch the workspace back to Vistaar credits before removing it.")
    result = await database[KEYS].delete_one({"_id": organization_id})
    if result.deleted_count:
        from app.audit import create_audit_log

        await create_audit_log(organization_id=organization_id, event_type="AI_PROVIDER_KEY_REMOVED",
                               actor_id=actor_id, metadata={})


async def mark_runtime_failure(organization_id: ObjectId, *, key_version: int, code: str, message: str,
                               database=None) -> None:
    """
    The provider rejected the stored key during real work. Only the exact key version that failed
    is marked, so a key replaced a moment ago is not blamed for its predecessor.
    """
    database = database if database is not None else db.get_database()
    now = db.utc_now()
    changes: dict[str, Any] = {"lastErrorCode": code, "lastErrorMessage": message[:300], "lastErrorAt": now,
                               "updatedAt": now}
    if code in ("PROVIDER_AUTH_FAILED", "PROVIDER_NO_CREDIT", "PROVIDER_MODEL_UNAVAILABLE"):
        changes["status"] = INVALID
    await database[KEYS].update_one({"_id": organization_id, "version": key_version}, {"$set": changes})


async def ensure_indexes(database=None) -> None:
    # _id is the workspace: one key per workspace, enforced by the primary key itself.
    return None
