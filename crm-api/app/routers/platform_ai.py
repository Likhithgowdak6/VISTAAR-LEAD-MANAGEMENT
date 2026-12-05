"""
Platform admin: "AI Usage & Credits" and the credit calculator - /api/v1/platform/ai/...

Behind the same operator gate as the rest of the platform console (`require_operator`: a signed-in
user listed in SAAS_OPERATOR_USER_IDS). Every change is written to the platform audit log with
its before and after.

WHAT AN OPERATOR NEVER SEES: a key (not even its last four characters - the workspace's own
settings show those), a prompt, a reply or a conversation. The figures come from usage events,
actions and the ledger, which hold none of them.

LIVE PRICING VS THE CALCULATOR. `/config` is the live rate card and pack list - what customers
are charged. `/provider-rates` is what providers charge Vistaar, used only for cost estimates and
the calculator. The calculator itself runs in the browser on numbers the operator types and
writes nothing; `/calculator/baseline` only reads measured averages to pre-fill it.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from app import ai_billing, db
from app.ai_billing_config import (
    FEATURES,
    PROVIDER_RATES,
    RATE_PROVIDERS,
    RevisionConflict,
    list_provider_rates,
    load_config,
    new_rate_document,
    save_config,
    serialize_config,
    serialize_rate,
    validate_provider_rate,
)
from app.ai_usage_analytics import measured_averages, platform_overview, serialize_account, workspace_detail
from app.config import settings
from app.date_range import DATE_RANGE_PRESET_VALUES, InvalidDateRangeError, resolve_date_range
from app.deps import AuthContext
from app.llm_providers import BYOK_PROVIDERS, default_model
from app.platform_admin import audit
from app.routers.ai_credits import _jsonable
from app.routers.platform_operations import require_operator
from app.saas import error

router = APIRouter()


def _workspace_id(value: str) -> ObjectId:
    if not ObjectId.is_valid(value):
        raise error(404, "WORKSPACE_NOT_FOUND", "Workspace not found.")
    return ObjectId(value)


async def _workspace(workspace_id: str) -> dict[str, Any]:
    org = await db.get_database().organizations.find_one({"_id": _workspace_id(workspace_id)}, {"name": 1})
    if not org:
        raise error(404, "WORKSPACE_NOT_FOUND", "Workspace not found.")
    return org


def _window(preset: str | None, from_date: str | None, to_date: str | None) -> tuple[datetime | None, datetime | None]:
    """`all` (the default) is everything since tracking began; otherwise the analytics presets."""
    if preset in (None, "", "all") and not (from_date or to_date):
        return None, None
    if preset not in (None, "", *DATE_RANGE_PRESET_VALUES):
        raise HTTPException(status_code=400, detail={"error": {"code": "INVALID_DATE_RANGE", "message": "Unknown date range."}})
    try:
        window = resolve_date_range(preset=preset or ("custom" if from_date or to_date else None), from_date=from_date,
                                    to_date=to_date, time_zone=settings.whatsapp_business_timezone, now=db.utc_now())
    except InvalidDateRangeError as failure:
        raise HTTPException(status_code=400, detail={"error": {"code": "INVALID_DATE_RANGE",
                                                               "message": str(failure)}}) from None
    return window.from_, window.to


# ---------------------------------------------------------------------------------------------
# Usage
# ---------------------------------------------------------------------------------------------

@router.get("/overview")
async def overview(
    _auth: AuthContext = Depends(require_operator),
    workspaceId: str | None = Query(default=None),  # noqa: N803
    preset: str | None = Query(default=None),
    fromDate: str | None = Query(default=None),  # noqa: N803
    toDate: str | None = Query(default=None),  # noqa: N803
    feature: str | None = Query(default=None, max_length=40),
    provider: str | None = Query(default=None, max_length=40),
    model: str | None = Query(default=None, max_length=120),
    mode: Literal["managed", "byok"] | None = Query(default=None),
):
    start, end = _window(preset, fromDate, toDate)
    data = await platform_overview(organization_id=_workspace_id(workspaceId) if workspaceId else None,
                                   start=start, end=end, feature=feature or None, provider=provider or None,
                                   model=model or None, mode=mode)
    data["filters"] = {"features": [{"key": key, "label": spec["label"]} for key, spec in FEATURES.items()],
                       "providers": sorted({row["provider"] for row in data["byProvider"]})}
    data["range"] = {"from": start, "to": end}
    return {"data": _jsonable(data)}


@router.get("/workspaces/{workspace_id}")
async def get_workspace(workspace_id: str, _auth: AuthContext = Depends(require_operator),
                        preset: str | None = Query(default=None), fromDate: str | None = Query(default=None),  # noqa: N803
                        toDate: str | None = Query(default=None)):  # noqa: N803
    await _workspace(workspace_id)
    start, end = _window(preset, fromDate, toDate)
    data = await workspace_detail(_workspace_id(workspace_id), start=start, end=end)
    if data.get("key"):
        # The workspace's own settings show the last four characters; the operator console does not.
        data["key"] = {field: data["key"].get(field) for field in
                       ("provider", "providerLabel", "status", "model", "keySetAt", "lastTestedAt", "lastErrorCode")}
    data["range"] = {"from": start, "to": end}
    return {"data": _jsonable(data)}


# ---------------------------------------------------------------------------------------------
# Credits: grants, corrections, metering
# ---------------------------------------------------------------------------------------------

class GrantBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    credits: int = Field(ge=1, le=1_000_000)
    reason: str = Field(min_length=3, max_length=200)
    idempotencyKey: str = Field(pattern=r"^[A-Za-z0-9_-]{8,64}$")


@router.post("/workspaces/{workspace_id}/grant")
async def grant(workspace_id: str, body: GrantBody, auth: AuthContext = Depends(require_operator)):
    org = await _workspace(workspace_id)
    row, replayed = await ai_billing.operator_grant(org["_id"], credits=body.credits, reason=body.reason,
                                                    idempotency_key=body.idempotencyKey, actor_id=auth.user_id)
    if not replayed:
        await audit(db.get_database(), actor=auth, action="ai_credits.grant", target_type="workspace",
                    target_id=org["_id"], organization_id=org["_id"], before=None,
                    after={"credits": body.credits, "reason": body.reason},
                    summary=f"Granted {body.credits} free AI credits to {org.get('name')}")
    account = await ai_billing.get_account(org["_id"])
    return {"data": _jsonable({"replayed": replayed, "account": serialize_account(account)})}


class AdjustBody(GrantBody):
    credits: int = Field(ge=-1_000_000, le=1_000_000)
    bucket: Literal["free", "purchased"]


@router.post("/workspaces/{workspace_id}/adjust")
async def adjust(workspace_id: str, body: AdjustBody, auth: AuthContext = Depends(require_operator)):
    org = await _workspace(workspace_id)
    row, replayed = await ai_billing.operator_adjustment(org["_id"], credits=body.credits, bucket=body.bucket,
                                                         reason=body.reason, idempotency_key=body.idempotencyKey,
                                                         actor_id=auth.user_id)
    if not replayed:
        await audit(db.get_database(), actor=auth, action="ai_credits.adjust", target_type="workspace",
                    target_id=org["_id"], organization_id=org["_id"], before=None,
                    after={"credits": body.credits, "bucket": body.bucket, "reason": body.reason},
                    summary=f"Adjusted {body.bucket} AI credits by {body.credits} for {org.get('name')}")
    account = await ai_billing.get_account(org["_id"])
    return {"data": _jsonable({"replayed": replayed, "account": serialize_account(account)})}


class MeteringBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    metering: Literal["credits", "legacy"]


@router.put("/workspaces/{workspace_id}/metering")
async def put_metering(workspace_id: str, body: MeteringBody, auth: AuthContext = Depends(require_operator)):
    """Moves an existing workspace onto credits (or back). Grants nothing - that is a separate decision."""
    org = await _workspace(workspace_id)
    before, after = await ai_billing.set_metering(org["_id"], body.metering)
    await audit(db.get_database(), actor=auth, action="ai_credits.metering", target_type="workspace",
                target_id=org["_id"], organization_id=org["_id"], before={"metering": before.get("metering")},
                after={"metering": after.get("metering")},
                summary=f"AI metering for {org.get('name')}: {before.get('metering')} -> {after.get('metering')}")
    return {"data": _jsonable(serialize_account(await ai_billing.get_account(org["_id"])))}


@router.get("/migration")
async def migration(_auth: AuthContext = Depends(require_operator)):
    """
    Existing workspaces still on legacy (unmetered) AI - what needs an operator decision before
    credits apply to them. Nothing here changes on its own.
    """
    database = db.get_database()
    metered = {row["_id"] async for row in database[ai_billing.ACCOUNTS].find({"metering": ai_billing.METERED}, {"_id": 1})}
    since = db.utc_now().replace(microsecond=0)
    from datetime import timedelta

    recent = {row["_id"]: row["requests"] async for row in database["ai_usage_events"].aggregate([
        {"$match": {"createdAt": {"$gte": since - timedelta(days=30)}, "organizationId": {"$ne": None}}},
        {"$group": {"_id": "$organizationId", "requests": {"$sum": 1}}},
    ])}
    rows = []
    async for org in database.organizations.find({"status": {"$ne": "removed"}},
                                                 {"name": 1, "createdAt": 1, "status": 1, "saasPlan": 1}).sort("createdAt", 1):
        if org["_id"] in metered:
            continue
        rows.append({"organizationId": str(org["_id"]), "name": org.get("name") or "Unnamed workspace",
                     "status": org.get("status"), "plan": org.get("saasPlan"), "createdAt": org.get("createdAt"),
                     "aiRequestsLast30Days": int(recent.get(org["_id"], 0))})
    return {"data": _jsonable({"workspaces": rows, "count": len(rows)})}


@router.get("/unresolved")
async def unresolved(_auth: AuthContext = Depends(require_operator)):
    """Holds past their expiry that the sweeper has not released yet, and requests with no usage."""
    database = db.get_database()
    now = db.utc_now()
    stale = [row async for row in database[ai_billing.ACTIONS].find(
        {"status": ai_billing.OPEN, "expiresAt": {"$lte": now}},
        {"organizationId": 1, "feature": 1, "createdAt": 1, "expiresAt": 1, "calls": 1, "okCalls": 1,
         "reserved": 1}).sort("expiresAt", 1).limit(100)]
    missing = [row async for row in database["ai_usage_events"].aggregate([
        {"$match": {"usageReported": {"$ne": True}, "organizationId": {"$ne": None}}},
        {"$group": {"_id": {"organizationId": "$organizationId", "errorCode": "$errorCode"}, "requests": {"$sum": 1}}},
        {"$sort": {"requests": -1}}, {"$limit": 100},
    ])]
    ids = {row["organizationId"] for row in stale} | {row["_id"]["organizationId"] for row in missing}
    names = {org["_id"]: org.get("name") async for org in database.organizations.find({"_id": {"$in": list(ids)}}, {"name": 1})}
    return {"data": _jsonable({
        "staleReservations": [{"actionId": str(row["_id"]), "organizationId": str(row["organizationId"]),
                               "workspaceName": names.get(row["organizationId"]),
                               "feature": row.get("feature"),
                               "featureLabel": FEATURES.get(row.get("feature") or "", {}).get("label"),
                               "createdAt": row.get("createdAt"),
                               "expiresAt": row.get("expiresAt"), "calls": row.get("calls"),
                               "okCalls": row.get("okCalls"), "reserved": row.get("reserved")} for row in stale],
        "missingUsage": [{"organizationId": str(row["_id"]["organizationId"]),
                          "workspaceName": names.get(row["_id"]["organizationId"]), "reason": row["_id"].get("errorCode"),
                          "requests": row["requests"]} for row in missing],
    })}


# ---------------------------------------------------------------------------------------------
# Live rate card and packs
# ---------------------------------------------------------------------------------------------

@router.get("/config")
async def get_config(_auth: AuthContext = Depends(require_operator)):
    from app import ai_credit_topups

    data = serialize_config(await load_config())
    data["topupsConfigured"] = ai_credit_topups.configured()
    # The free pilot: packs are not managed or offered while purchases are switched off.
    data["purchasesEnabled"] = bool(settings.ai_credit_purchases_enabled)
    data["welcomeCredits"] = settings.ai_welcome_credits
    return {"data": _jsonable(data)}


class ConfigBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expectedRevision: int = Field(ge=0)
    rates: dict[str, int] | None = None
    packs: list[dict[str, Any]] | None = None


@router.put("/config")
async def put_config(body: ConfigBody, auth: AuthContext = Depends(require_operator)):
    if body.packs is not None and not settings.ai_credit_purchases_enabled:
        raise error(409, "AI_PURCHASES_DISABLED",
                    "Credit packs cannot be changed while credit purchases are switched off.")
    try:
        before, after = await save_config(rates=body.rates, packs=body.packs, expected_revision=body.expectedRevision,
                                          actor=auth.user)
    except RevisionConflict:
        raise error(409, "AI_CONFIG_CONFLICT", "Someone else changed the pricing. Reload and apply your change again.") from None
    except ValueError as failure:
        raise error(400, "AI_CONFIG_INVALID", str(failure)) from None
    await audit(db.get_database(), actor=auth, action="ai_credits.config", target_type="ai_billing_config",
                target_id="current", before={"rates": before.get("rates"), "packs": before.get("packs")},
                after={"rates": after.get("rates"), "packs": after.get("packs")},
                summary=f"AI credit pricing revision {after.get('revision')}")
    return {"data": _jsonable(serialize_config(after))}


# ---------------------------------------------------------------------------------------------
# Provider token rates and the calculator
# ---------------------------------------------------------------------------------------------

@router.get("/provider-rates")
async def get_provider_rates(_auth: AuthContext = Depends(require_operator)):
    rates = await list_provider_rates()
    return {"data": _jsonable({
        "rates": [serialize_rate(row) for row in rates],
        "providers": list(RATE_PROVIDERS),
        "defaults": [{"provider": provider, "model": default_model(provider)} for provider in BYOK_PROVIDERS],
        "managed": {"provider": settings.ai_provider, "model": settings.ai_model},
    })}


@router.post("/provider-rates")
async def post_provider_rate(body: dict[str, Any], auth: AuthContext = Depends(require_operator)):
    try:
        rate = validate_provider_rate(body)
    except ValueError as failure:
        raise error(400, "AI_RATE_INVALID", str(failure)) from None
    document = new_rate_document(rate, auth.user_id)
    await db.get_database()[PROVIDER_RATES].insert_one(document)
    await audit(db.get_database(), actor=auth, action="ai_credits.provider_rate", target_type="ai_provider_rate",
                target_id=document["_id"], before=None, after=serialize_rate(document),
                summary=f"Provider rate for {rate['provider']}/{rate['model']} from {rate['effectiveFrom']:%Y-%m-%d}")
    return {"data": _jsonable(serialize_rate(document))}


@router.get("/calculator/baseline")
async def calculator_baseline(_auth: AuthContext = Depends(require_operator),
                              provider: str = Query(max_length=40), model: str = Query(max_length=120),
                              feature: str | None = Query(default=None, max_length=40)):
    return {"data": _jsonable(await measured_averages(provider=provider, model=model, feature=feature or None))}
