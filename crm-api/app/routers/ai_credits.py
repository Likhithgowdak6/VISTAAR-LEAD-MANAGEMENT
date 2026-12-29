"""
The workspace's AI settings, credits and usage: /api/v1/ai/...

WHO MAY DO WHAT - enforced here, not by hiding buttons:
  - Anyone who can use AI (`ai.generate`) or manage settings sees the balance, the rate card and
    whether AI is paused, so the cost is visible before they click.
  - Only `settings.manage` changes the mode, the automation limit or the API key, buys credits,
    or reads the credit history.
  - The usage page needs a workspace-wide view (`conversations.read_all`) or `settings.manage`,
    like the other workspace-wide analytics.

A KEY NEVER COMES BACK. PUT /provider-key accepts one; every response describes it by provider
and last four characters only.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from app import ai_billing, ai_credit_topups, ai_provider_keys, db
from app.ai_billing_config import load_config, serialize_config
from app.ai_usage_analytics import serialize_ledger_row, workspace_usage
from app.config import settings
from app.date_range import DATE_RANGE_PRESET_VALUES, InvalidDateRangeError, resolve_date_range, workspace_time_zone
from app.deps import AuthContext, require_any_permission, require_permission
from app.permissions import AI_GENERATE, CONVERSATIONS_READ_ALL, SETTINGS_MANAGE
from app.serialization import serialize_date

router = APIRouter()
public_router = APIRouter()

_read = require_any_permission(AI_GENERATE, SETTINGS_MANAGE)
_manage = require_permission(SETTINGS_MANAGE)
_usage = require_any_permission(CONVERSATIONS_READ_ALL, SETTINGS_MANAGE)


def _jsonable(value: Any) -> Any:
    if isinstance(value, datetime):
        return serialize_date(value)
    if isinstance(value, ObjectId):
        return str(value)
    if isinstance(value, dict):
        return {key: _jsonable(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_jsonable(item) for item in value]
    return value


async def credit_summary(organization_id: ObjectId, *, database=None) -> dict[str, Any]:
    database = database if database is not None else db.get_database()
    account = await ai_billing.get_account(organization_id, database=database)
    key = await ai_provider_keys.get_key_record(organization_id, database=database)
    config = await load_config(database=database)
    metered = ai_billing.is_metered(account)
    balance = ai_billing.available(account)
    managed = account.get("mode") == ai_billing.MANAGED
    paused = ai_billing.paused_reason(account, key.get("status") if key else None)
    first_done = bool(await database[ai_billing.ACTIONS].find_one(
        {"organizationId": organization_id, "status": ai_billing.SETTLED}, {"_id": 1}))
    public_config = serialize_config(config)
    return {
        "metering": account.get("metering"),
        "mode": account.get("mode"),
        "metered": metered,
        "balance": {"free": int(account.get("free") or 0), "purchased": int(account.get("purchased") or 0),
                    "total": balance},
        "lowBalance": bool(metered and managed and balance <= settings.ai_low_balance_threshold),
        "lowBalanceThreshold": settings.ai_low_balance_threshold,
        "welcomeCredits": int((account.get("welcomeGrant") or {}).get("credits") or 0)
        if isinstance(account.get("welcomeGrant"), dict) else int(account.get("welcomeGrant") or 0),
        "automation": {"limit": account.get("automationLimit"), "used": ai_billing.automation_used(account),
                       "month": ai_billing.month_key()},
        "paused": paused,
        "key": ai_provider_keys.serialize_key(key),
        "rates": public_config["rates"],
        # Purchases off (the free pilot): no packs and no "Buy credits" anywhere on screen.
        "purchasesEnabled": ai_credit_topups.purchases_enabled(),
        "packs": [pack for pack in public_config["packs"] if pack.get("active")]
        if ai_credit_topups.purchases_enabled() else [],
        "topupsAvailable": bool(metered and ai_credit_topups.purchases_enabled()),
        "onboarding": {"suggestedFeature": "reply_suggestion",
                       "show": bool(metered and managed and not first_done
                                    and not account.get("onboardingDismissedAt"))},
    }


@router.get("/credits")
async def get_credits(auth: AuthContext = Depends(_read)):
    return {"data": _jsonable(await credit_summary(auth.organization_id))}


class ModeBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["managed", "byok"]


@router.put("/credits/mode")
async def put_mode(body: ModeBody, auth: AuthContext = Depends(_manage)):
    if body.mode == ai_billing.BYOK:
        # Only a key that passed its test can be switched to - otherwise every AI feature would
        # pause the moment the switch landed.
        await ai_provider_keys.require_active_key(auth.organization_id)
    before, after = await ai_billing.set_mode(auth.organization_id, body.mode)
    if before.get("mode") != after.get("mode"):
        from app.audit import create_audit_log

        await create_audit_log(organization_id=auth.organization_id, event_type="AI_BILLING_MODE_CHANGED",
                               actor_id=auth.user_id, metadata={"from": before.get("mode"), "to": after.get("mode")})
    return {"data": _jsonable(await credit_summary(auth.organization_id))}


class LimitBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    limit: int | None = Field(default=None, ge=0, le=1_000_000)


@router.put("/credits/automation-limit")
async def put_automation_limit(body: LimitBody, auth: AuthContext = Depends(_manage)):
    before, after = await ai_billing.set_automation_limit(auth.organization_id, body.limit)
    from app.audit import create_audit_log

    await create_audit_log(organization_id=auth.organization_id, event_type="AI_AUTOMATION_LIMIT_CHANGED",
                           actor_id=auth.user_id,
                           metadata={"from": before.get("automationLimit"), "to": after.get("automationLimit")})
    return {"data": _jsonable(await credit_summary(auth.organization_id))}


@router.post("/credits/onboarding/dismiss")
async def dismiss_onboarding(auth: AuthContext = Depends(_read)):
    await db.get_database()[ai_billing.ACCOUNTS].update_one(
        {"_id": auth.organization_id}, {"$set": {"onboardingDismissedAt": db.utc_now()}})
    return {"data": {"dismissed": True}}


@router.get("/credits/ledger")
async def get_ledger(auth: AuthContext = Depends(_manage), before: str | None = Query(default=None),
                     limit: int = Query(default=50, ge=1, le=200)):
    query: dict[str, Any] = {"organizationId": auth.organization_id, "status": "applied",
                             # Holds and their releases are bookkeeping; the history shows what moved.
                             "type": {"$nin": ["reserve", "release"]}}
    if before and ObjectId.is_valid(before):
        query["_id"] = {"$lt": ObjectId(before)}
    rows = [row async for row in db.get_database()[ai_billing.LEDGER].find(query).sort("_id", -1).limit(limit + 1)]
    return {"data": {"rows": _jsonable([serialize_ledger_row(row) for row in rows[:limit]]),
                     "next": str(rows[limit - 1]["_id"]) if len(rows) > limit else None}}


# ---------------------------------------------------------------------------------------------
# Top-ups
# ---------------------------------------------------------------------------------------------

class OrderBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    packId: str = Field(min_length=2, max_length=32)
    requestId: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{8,64}$")


@router.get("/credits/orders")
async def list_orders(auth: AuthContext = Depends(_manage)):
    rows = [row async for row in db.get_database()[ai_credit_topups.ORDERS].find(
        {"organizationId": auth.organization_id}).sort("createdAt", -1).limit(50)]
    return {"data": _jsonable([ai_credit_topups.serialize_order(row) for row in rows])}


@router.post("/credits/orders")
async def create_order(body: OrderBody, auth: AuthContext = Depends(_manage)):
    order = await ai_credit_topups.create_order(auth.organization_id, pack_id=body.packId, actor_id=auth.user_id,
                                                request_id=body.requestId)
    return {"data": _jsonable(ai_credit_topups.serialize_order(order))}


@router.post("/credits/orders/{order_id}/sync")
async def sync_order(order_id: str, auth: AuthContext = Depends(_manage)):
    """The payer is back from Razorpay. Check with Razorpay; the redirect itself proves nothing."""
    if not ObjectId.is_valid(order_id):
        raise ai_billing.billing_error(404, "AI_ORDER_NOT_FOUND", "That payment was not found.")
    order = await db.get_database()[ai_credit_topups.ORDERS].find_one(
        {"_id": ObjectId(order_id), "organizationId": auth.organization_id})
    if not order:
        raise ai_billing.billing_error(404, "AI_ORDER_NOT_FOUND", "That payment was not found.")
    from app.razorpay_client import RazorpayError

    try:
        order = await ai_credit_topups.sync_order(order)
    except RazorpayError:
        raise ai_billing.billing_error(503, "AI_TOPUP_PROVIDER_UNAVAILABLE",
                                       "Razorpay is not answering right now. Your payment is safe; this page will "
                                       "update once it is confirmed.") from None
    return {"data": _jsonable(ai_credit_topups.serialize_order(order))}


@public_router.post("/razorpay-webhook")
async def razorpay_webhook(request: Request):
    """Vistaar's own Razorpay account. Authenticated by HMAC; it only ever triggers a re-check."""
    raw = await request.body()
    result = await ai_credit_topups.handle_webhook(raw=raw, signature=request.headers.get("x-razorpay-signature"),
                                                   event_id=request.headers.get("x-razorpay-event-id"))
    return {"data": result}


# ---------------------------------------------------------------------------------------------
# The workspace's own API key
# ---------------------------------------------------------------------------------------------

class KeyBody(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    provider: Literal["openai", "anthropic", "openrouter"]
    apiKey: str = Field(min_length=8, max_length=400)


@router.put("/provider-key")
async def put_provider_key(body: KeyBody, auth: AuthContext = Depends(_manage)):
    record = await ai_provider_keys.save_key(auth.organization_id, provider=body.provider, api_key=body.apiKey,
                                             actor_id=auth.user_id)
    return {"data": _jsonable(ai_provider_keys.serialize_key(record))}


@router.post("/provider-key/test")
async def test_provider_key(auth: AuthContext = Depends(_manage)):
    record = await ai_provider_keys.retest_key(auth.organization_id, actor_id=auth.user_id)
    return {"data": _jsonable(ai_provider_keys.serialize_key(record))}


@router.delete("/provider-key")
async def delete_provider_key(auth: AuthContext = Depends(_manage)):
    await ai_provider_keys.remove_key(auth.organization_id, actor_id=auth.user_id)
    return {"data": {"removed": True}}


# ---------------------------------------------------------------------------------------------
# Usage (Analytics -> AI usage)
# ---------------------------------------------------------------------------------------------

@router.get("/usage")
async def get_usage(
    auth: AuthContext = Depends(_usage),
    preset: str | None = Query(default=None),
    fromDate: str | None = Query(default=None),  # noqa: N803 - the public query names
    toDate: str | None = Query(default=None),  # noqa: N803
):
    if preset is not None and preset not in DATE_RANGE_PRESET_VALUES:
        raise HTTPException(status_code=400, detail={"error": {"code": "INVALID_DATE_RANGE",
                                                               "message": "Unknown date range."}})
    try:
        window = resolve_date_range(preset=preset, from_date=fromDate, to_date=toDate,
                                    time_zone=workspace_time_zone(auth.organization), now=db.utc_now())
    except InvalidDateRangeError as error:
        raise HTTPException(status_code=400, detail={"error": {"code": "INVALID_DATE_RANGE",
                                                               "message": str(error)}}) from None
    usage = await workspace_usage(auth.organization_id, start=window.from_, end=window.to,
                                  time_zone=window.time_zone)
    return {"data": _jsonable(usage)}
