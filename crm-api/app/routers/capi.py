"""
Workspace settings for Meta's Conversions API.

GATED ON `settings.manage`, like the Razorpay panel beside it: connecting a dataset decides where
a business's conversion data is reported, which is an owner's decision rather than a salesperson's.

THE TEST BUTTON SENDS MADE-UP DATA AND NEEDS A TEST CODE. It proves the dataset, the token and the
code belong together before any lead is involved. It takes nothing from the caller, so it cannot be
used to post arbitrary data.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import PlainTextResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from app import capi_oauth, db
from app.capi_credentials import (
    build_connection,
    normalize_test_event_code,
    serialize_connection,
)
from app.capi_service import (
    delivery_status,
    disconnect,
    retry_failed_events,
    save_connection,
    send_test_event,
    set_delivery_enabled,
)
from app.deps import AuthContext, require_permission, require_feature
from app.domain.capi_events import (
    DEFAULT_SELECTED_EVENTS,
    EVENT_KEYS,
    EVENT_NAMES,
    validate_selection,
)
from app.lead_sources_common import MetaGraphError
from app.payments_service import error
from app.permissions import SETTINGS_MANAGE

settings_router = APIRouter(dependencies=[Depends(require_feature("conversions_api"))])
public_router = APIRouter()

_require_settings = require_permission(SETTINGS_MANAGE)


class ConnectCapiBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    datasetId: str
    #: `SecretStr` so an accidental log line or repr prints `**********` rather than the token.
    accessToken: SecretStr
    testEventCode: str | None = None
    #: Qualified and Won unless the admin chooses otherwise.
    selectedEvents: list[str] = Field(default_factory=lambda: list(DEFAULT_SELECTED_EVENTS))


class CapiToggleBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool


class CapiSelectionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    selectedEvents: list[str]
    testEventCode: str | None = None


@settings_router.get("/capi")
async def get_capi(auth: AuthContext = Depends(_require_settings)):
    """
    The connection as the dashboard may see it.

    THE ACCESS TOKEN IS NOT IN HERE and there is no route that returns it, so there is nothing
    for a component to accidentally render - the same rule as the Razorpay panel.
    """
    organization = await db.get_database()["organizations"].find_one(
        {"_id": auth.organization_id}, {"capi": 1}
    )

    return {
        "data": {
            **serialize_connection(organization),
            "metaConnectAvailable": capi_oauth.configured(),
            # The milestones this installation can report, so the form is built from the
            # server's vocabulary rather than a copy of it that drifts.
            "availableEvents": [
                {"key": key, "metaEventName": EVENT_NAMES[key]} for key in EVENT_KEYS
            ],
        }
    }


class DatasetChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    datasetId: str = Field(pattern=r"^[0-9]{10,20}$")


@settings_router.post("/capi/meta/start")
async def start_meta(response: Response, auth: AuthContext = Depends(_require_settings)):
    url, browser = await capi_oauth.start(auth.organization_id, auth.user_id)
    response.set_cookie(
        capi_oauth.COOKIE, browser, max_age=900, path=capi_oauth.CALLBACK_PATH,
        secure=True, httponly=True, samesite="lax",
    )
    response.headers["Cache-Control"] = "no-store"
    return {"data": {"authorizeUrl": url}}


@public_router.get("/capi/meta/callback")
async def meta_callback(request: Request):
    params = request.query_params
    state = params.get("state", "")
    code = None if params.get("error") else params.get("code")
    attempt_id = await capi_oauth.complete_callback(
        state[:128], request.cookies.get(capi_oauth.COOKIE, ""), code if code and len(code) <= 4096 else None,
    )
    headers = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}
    if not attempt_id:
        return PlainTextResponse(
            "This Meta sign-in could not be verified. Return to Aiware Os and try again.",
            status_code=400, headers=headers,
        )
    response = RedirectResponse(capi_oauth.return_url(attempt_id), status_code=303, headers=headers)
    response.delete_cookie(capi_oauth.COOKIE, path=capi_oauth.CALLBACK_PATH, secure=True, httponly=True)
    return response


@settings_router.get("/capi/meta/{attempt_id}")
async def meta_attempt(attempt_id: str, response: Response, auth: AuthContext = Depends(_require_settings)):
    response.headers["Cache-Control"] = "no-store"
    return {"data": await capi_oauth.read_attempt(attempt_id, auth.organization_id, auth.user_id)}


@settings_router.post("/capi/meta/{attempt_id}/dataset")
async def meta_dataset(attempt_id: str, body: DatasetChoice, auth: AuthContext = Depends(_require_settings)):
    organization = await capi_oauth.select_dataset(attempt_id, auth.organization_id, auth.user_id, body.datasetId)
    return {"data": serialize_connection(organization)}


@settings_router.put("/capi")
async def connect_capi(
    body: ConnectCapiBody,
    auth: AuthContext = Depends(_require_settings),
):
    """
    Stores a dataset and token. Does NOT start sending anything.

    Enabling is a separate call on purpose: pasting a credential is finishing a setup, and
    starting to report real conversions into somebody's ad account is a different decision.
    """
    try:
        connection = build_connection(
            dataset_id=body.datasetId,
            access_token=body.accessToken.get_secret_value(),
            test_event_code=body.testEventCode,
            selected_events=body.selectedEvents,
            now=db.utc_now(),
        )
    except ValueError as exc:
        raise error(400, "CAPI_CONFIG_INVALID", str(exc)) from None

    # Re-pasting a rotated token on a live connection neither stops nor starts delivery. A different
    # dataset does start switched off - see `save_connection`.
    organization = await save_connection(
        organization_id=auth.organization_id, connection=connection
    )

    return {"data": serialize_connection(organization)}


@settings_router.delete("/capi")
async def disconnect_capi(auth: AuthContext = Depends(_require_settings)):
    """Removes the dataset and token, and cancels anything still queued."""
    cancelled = await disconnect(organization_id=auth.organization_id)

    return {"data": {**serialize_connection(None), "cancelledEvents": cancelled}}


@settings_router.post("/capi/test")
async def test_capi(auth: AuthContext = Depends(_require_settings)):
    """Sends one made-up event, so the setup can be checked before any lead is reported."""
    organization = await db.get_database()["organizations"].find_one(
        {"_id": auth.organization_id}, {"capi": 1}
    )
    capi = (organization or {}).get("capi") or {}

    if not serialize_connection(organization)["connected"]:
        raise error(409, "CAPI_NOT_CONFIGURED", "Connect a Meta dataset first.")

    if not capi.get("testEventCode"):
        raise error(
            409,
            "CAPI_TEST_CODE_REQUIRED",
            "Save a test event code first. It is on the Test Events tab in Events Manager.",
        )

    try:
        await send_test_event(capi=capi)
    except MetaGraphError as exc:
        raise error(502, "CAPI_TEST_FAILED", str(exc)) from None

    return {"data": {"accepted": True}}


@settings_router.post("/capi/retry")
async def retry_capi(auth: AuthContext = Depends(_require_settings)):
    """Queues failed events again under their original event ids."""
    organization = await db.get_database()["organizations"].find_one(
        {"_id": auth.organization_id}, {"capi": 1}
    )

    if not serialize_connection(organization)["enabled"]:
        raise error(409, "CAPI_NOT_SENDING", "Start sending before trying failed events again.")

    return {"data": {"queued": await retry_failed_events(organization_id=auth.organization_id)}}


@settings_router.post("/capi/enabled")
async def set_capi_enabled(
    body: CapiToggleBody,
    auth: AuthContext = Depends(_require_settings),
):
    """
    Starts or stops delivery.

    Refuses to enable an unconfigured connection rather than accepting a setting that cannot do
    anything - a toggle that reads "on" while nothing is sent is worse than a refusal.
    """
    organization = await set_delivery_enabled(
        organization_id=auth.organization_id, enabled=body.enabled
    )

    if organization is None:
        raise error(
            409,
            "CAPI_NOT_CONFIGURED",
            "Connect a Meta dataset before switching delivery on.",
        )

    return {"data": serialize_connection(organization)}


@settings_router.post("/capi/events")
async def set_capi_events(
    body: CapiSelectionBody,
    auth: AuthContext = Depends(_require_settings),
):
    """Changes which milestones are reported, and the test event code sent with them."""
    try:
        selected = validate_selection(body.selectedEvents)
        test_code = normalize_test_event_code(body.testEventCode)
    except ValueError as exc:
        raise error(400, "CAPI_CONFIG_INVALID", str(exc)) from None

    updated = await db.get_database()["organizations"].find_one_and_update(
        {"_id": auth.organization_id, "capi.datasetId": {"$type": "string"}},
        {"$set": {"capi.selectedEvents": selected, "capi.testEventCode": test_code}},
        projection={"capi": 1},
        return_document=True,
    )

    if not updated:
        raise error(409, "CAPI_NOT_CONFIGURED", "Connect a Meta dataset first.")

    return {"data": serialize_connection(updated)}


@settings_router.get("/capi/status")
async def get_capi_status(auth: AuthContext = Depends(_require_settings)):
    """
    Delivery status: counts by state and the most recent failures.

    THE FAILURES ARE THE POINT. A conversion that never reached Meta is a number missing from an
    advertiser's reporting, and the only place anybody would notice is here.
    """
    status = await delivery_status(organization_id=auth.organization_id)

    return {
        "data": {
            "counts": status["counts"],
            "maxAttempts": status["maxAttempts"],
            "recentFailures": [
                {
                    "eventKey": row.get("eventKey"),
                    "state": row.get("state"),
                    "attempts": row.get("attempts"),
                    "lastError": row.get("lastError"),
                    "lastErrorAt": row.get("lastErrorAt"),
                }
                for row in status["recentFailures"]
            ],
        }
    }
