"""
The platform admin API, for explicitly allowlisted Vistaar operators only.

WHO IS AN OPERATOR: a user id listed in `SAAS_OPERATOR_USER_IDS`, set in the deployment's
environment. Nothing a workspace can do grants it - a workspace owner or `super_admin` is an
administrator OF THEIR WORKSPACE and gets 403 here like anybody else. Every route below depends
on `require_operator`; the one exception is `/access`, which only answers "am I one?".

Responses are `Cache-Control: no-store` so a shared machine's browser cache does not keep a
cross-workspace listing after the operator signs out.
"""

from __future__ import annotations

import hashlib
import json
import re
from datetime import date, datetime, timedelta
from typing import Literal

from bson import ObjectId
from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app import db
from app.config import settings
from app.deps import AuthContext, require_password_changed
from app.domain.money import Money
from app.feature_migration import apply_migration, migration_plan
from app.features import FEATURE_KEYS, PLAN_KEYS, USER_OVERRIDES, WORKSPACE_OVERRIDES, clean_overrides
from app.platform_admin import (
    ACCESS_LOG,
    LIMIT_KEYS,
    PAYMENT_MODES,
    PAYMENTS,
    PLATFORM_AUDIT,
    SYSTEM_EMAIL,
    audit,
    audit_row,
    change_plan,
    day_start,
    effective_limits,
    feature_matrix,
    filter_workspaces,
    list_users,
    oid,
    overview,
    payment_row,
    plan_impact,
    plan_row,
    plans_by_key,
    record_subscription_payment,
    save_plan_definition,
    seed_plans,
    user_row,
    validate_overrides,
    workspace_override_impact,
    workspace_rows,
)
from app.saas import atomic, error
from app.routers.auth import LoginBody, login_account
from app.serialization import serialize_date

router = APIRouter()
PAGE = 25


def operator_ids() -> set[ObjectId]:
    return {ObjectId(value.strip()) for value in settings.saas_operator_user_ids.split(",")
            if ObjectId.is_valid(value.strip())}


def operator_allowed(auth: AuthContext) -> bool:
    return auth.user_id in operator_ids()


class AdminLogin(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=False)
    username: Literal["ADMIN"]
    password: str = Field(min_length=1, max_length=128)


@router.post("/login")
async def admin_login(body: AdminLogin, request: Request, response: Response):
    ids = operator_ids()
    configured = settings.saas_admin_user_id.strip()
    selected = ObjectId(configured) if ObjectId.is_valid(configured) else None
    if not configured and len(ids) == 1:
        selected = next(iter(ids))
    if selected not in ids:
        raise error(503, "ADMIN_LOGIN_UNAVAILABLE", "Administrator sign-in is unavailable.")

    database = db.get_database()
    user = await database.users.find_one({"_id": selected}, {"email": 1, "organizationId": 1})
    organization = await database.organizations.find_one(
        {"_id": (user or {}).get("organizationId")}, {"slug": 1})
    if not user or not user.get("email") or not organization or not organization.get("slug"):
        raise error(503, "ADMIN_LOGIN_UNAVAILABLE", "Administrator sign-in is unavailable.")
    response.headers["Cache-Control"] = "no-store"
    return await login_account(
        LoginBody(email=user["email"], organizationSlug=organization["slug"], password=body.password),
        request, response, expected_user_id=selected)


async def require_operator(response: Response, auth: AuthContext = Depends(require_password_changed)) -> AuthContext:
    response.headers["Cache-Control"] = "no-store"
    if not operator_allowed(auth):
        raise error(403, "OPERATOR_REQUIRED", "Platform operator access is required.")
    return auth


@router.get("/access")
async def access(auth: AuthContext = Depends(require_password_changed)):
    return {"data": {"allowed": operator_allowed(auth)}}


# --------------------------------------------------------------------------------------------
# Overview
# --------------------------------------------------------------------------------------------

@router.get("/overview")
async def get_overview(
    from_: date | None = Query(default=None, alias="from"),
    to: date | None = None,
    _auth: AuthContext = Depends(require_operator),
):
    from zoneinfo import ZoneInfo

    database = db.get_database()
    await seed_plans(database)
    now = db.utc_now()
    zone = ZoneInfo("Asia/Kolkata")
    today = now.astimezone(zone).date()
    end_day = to or today
    start_day = from_ or (end_day.replace(day=1) - timedelta(days=150)).replace(day=1)
    if start_day > end_day or (end_day - start_day).days > 1100:
        raise error(400, "INVALID_RANGE", "Choose a range of up to three years with the start before the end.")
    start = day_start(start_day.isoformat(), zone)
    end = day_start((end_day + timedelta(days=1)).isoformat(), zone)
    return {"data": await overview(database, now, start, end)}


# --------------------------------------------------------------------------------------------
# Workspaces
# --------------------------------------------------------------------------------------------

@router.get("/workspaces")
async def workspaces(
    search: str = Query(default="", max_length=100),
    plan: str | None = Query(default=None, max_length=20),
    status: Literal["active", "expired", "expiring", "not_configured"] | None = None,
    attention: bool = False,
    channel: Literal["ok", "attention", "none"] | None = None,
    seats: Literal["full", "near"] | None = None,
    ai: Literal["high", "zero"] | None = None,
    activity: Literal["active", "inactive"] | None = None,
    request: bool = False,
    created_from: date | None = None,
    created_to: date | None = None,
    sort: Literal["name", "renewal", "seats", "ai", "activity", "created"] = "name",
    skip: int = Query(default=0, ge=0),
    _auth: AuthContext = Depends(require_operator),
):
    database = db.get_database()
    now = db.utc_now()
    rows = filter_workspaces(await workspace_rows(database, now), {
        "search": search, "plan": plan, "status": status, "attention": attention, "channel": channel,
        "seats": seats, "ai": ai, "activity": activity, "request": request, "sort": sort,
        "created_from": created_from.isoformat() if created_from else None,
        "created_to": (created_to + timedelta(days=1)).isoformat() if created_to else None,
    })
    return {"data": {"workspaces": rows[skip:skip + PAGE], "total": len(rows),
                     "hasMore": len(rows) > skip + PAGE, "usageMonth": f"{now:%Y-%m}"}}


async def _org(database, workspace_id: str) -> dict:
    org = await database.organizations.find_one({"_id": oid(workspace_id)})
    if not org:
        raise error(404, "WORKSPACE_NOT_FOUND", "Workspace not found.")
    return org


@router.get("/workspaces/{workspace_id}")
async def workspace_detail(workspace_id: str, _auth: AuthContext = Depends(require_operator)):
    database = db.get_database()
    now = db.utc_now()
    org = await _org(database, workspace_id)
    rows = await workspace_rows(database, now, {"_id": org["_id"]})
    plans = await plans_by_key(database)
    plan = plans.get(org.get("saasPlan"))
    team = await database.users.find(
        {"organizationId": org["_id"], "email": {"$ne": SYSTEM_EMAIL}},
        {"name": 1, "email": 1, "role": 1, "status": 1, "lastLoginAt": 1, "createdAt": 1, "featureOverrides": 1,
         "accountAccessMode": 1, "organizationId": 1},
    ).sort([("status", 1), ("name", 1)]).to_list(length=500)
    whatsapp = await database.whatsappaccounts.find(
        {"organizationId": org["_id"], "status": {"$ne": "removed"}},
        {"name": 1, "status": 1, "provider": 1, "lastConnectedAt": 1, "updatedAt": 1}).to_list(length=50)
    instagram = await database.instagramaccounts.find(
        {"organizationId": org["_id"]}, {"username": 1, "status": 1, "updatedAt": 1}).to_list(length=20)
    payments = await database[PAYMENTS].find({"organizationId": org["_id"]}).sort("recordedAt", -1).to_list(length=50)
    activity = await database[PLATFORM_AUDIT].find({"organizationId": org["_id"]}).sort("at", -1).to_list(length=20)
    access = await database[ACCESS_LOG].find({"organizationId": org["_id"]}).sort("at", -1).to_list(length=10)
    request = org.get("saasPlanRequest")
    return {"data": {
        "workspace": rows[0],
        "industry": (org.get("businessProfile") or {}).get("industry"),
        "timezone": (org.get("businessProfile") or {}).get("timezone") or "Asia/Kolkata",
        "planLimits": (plan or {}).get("limits"),
        "limitOverrides": {k: (org.get("saasLimitOverrides") or {}).get(k) for k in LIMIT_KEYS},
        "features": feature_matrix(org, plan),
        "team": [user_row(u, org) for u in team],
        "channels": {
            "whatsapp": [{"id": str(a["_id"]), "name": a.get("name"), "status": a.get("status"),
                          "provider": a.get("provider"), "updatedAt": serialize_date(a.get("updatedAt"))} for a in whatsapp],
            "instagram": [{"id": str(a["_id"]), "username": a.get("username"), "status": a.get("status"),
                           "updatedAt": serialize_date(a.get("updatedAt"))} for a in instagram],
        },
        "payments": [payment_row(p) for p in payments],
        "planRequest": {"plan": request.get("plan"), "interval": request.get("interval"),
                        "requestedAt": serialize_date(request.get("requestedAt"))} if request else None,
        "activity": [audit_row(a) for a in activity],
        "supportAccess": [{"resource": a["resource"], "reason": a.get("reason"), "actor": a.get("actorName"),
                           "at": serialize_date(a.get("at"))} for a in access],
    }}


class PlanChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    plan: str

    @field_validator("plan")
    @classmethod
    def known(cls, value):
        if value not in PLAN_KEYS:
            raise ValueError("Choose Basic, Mid or Max.")
        return value


@router.put("/workspaces/{workspace_id}/plan")
async def put_plan(workspace_id: str, body: PlanChange, auth: AuthContext = Depends(require_operator)):
    database = db.get_database()
    org = await _org(database, workspace_id)
    return {"data": await change_plan(database, org["_id"], body.plan, auth)}


class Limits(BaseModel):
    """`null` means use the plan's allowance."""
    model_config = ConfigDict(extra="forbid")
    users: int | None = Field(default=None, ge=1, le=10000, strict=True)
    whatsappAccounts: int | None = Field(default=None, ge=1, le=10000, strict=True)
    aiRequests: int | None = Field(default=None, ge=1, le=10000000, strict=True)


@router.put("/workspaces/{workspace_id}/limits")
async def put_limits(workspace_id: str, body: Limits, auth: AuthContext = Depends(require_operator)):
    database = db.get_database()
    org = await _org(database, workspace_id)
    plans = await plans_by_key(database)
    plan = plans.get(org.get("saasPlan"))
    overrides = {k: v for k, v in body.model_dump().items() if v is not None}
    now = db.utc_now()
    if plan is None:
        # A legacy workspace has no plan to inherit from: the values ARE its limits.
        limits = {**(org.get("saasLimits") or {}), **overrides}
    else:
        limits = effective_limits(plan, {**org, "saasLimitOverrides": overrides})

    async def save(session):
        await database.organizations.update_one({"_id": org["_id"]}, {
            "$set": {"saasLimitOverrides": overrides, "saasLimits": limits, "updatedAt": now},
            "$inc": {"saasRevision": 1}}, session=session)
        await audit(database, actor=auth, action="workspace.limits_changed", target_type="workspace",
                    target_id=org["_id"], organization_id=org["_id"],
                    before={"limits": org.get("saasLimits"), "overrides": org.get("saasLimitOverrides") or {}},
                    after={"limits": limits, "overrides": overrides}, summary="Adjusted limits", session=session)

    await atomic(save)
    return {"data": {"limits": limits, "overrides": overrides}}


class Overrides(BaseModel):
    model_config = ConfigDict(extra="forbid")
    overrides: dict[str, str] = Field(max_length=len(FEATURE_KEYS))


@router.post("/workspaces/{workspace_id}/features/preview")
async def preview_workspace_features(workspace_id: str, body: Overrides, _auth: AuthContext = Depends(require_operator)):
    database = db.get_database()
    org = await _org(database, workspace_id)
    proposed = validate_overrides(body.overrides, WORKSPACE_OVERRIDES)
    plan = (await plans_by_key(database)).get(org.get("saasPlan"))
    return {"data": await workspace_override_impact(database, org, plan, proposed)}


@router.put("/workspaces/{workspace_id}/features")
async def put_workspace_features(workspace_id: str, body: Overrides, auth: AuthContext = Depends(require_operator)):
    database = db.get_database()
    org = await _org(database, workspace_id)
    proposed = validate_overrides(body.overrides, WORKSPACE_OVERRIDES)
    before = clean_overrides(org.get("featureOverrides"), WORKSPACE_OVERRIDES)
    plan = (await plans_by_key(database)).get(org.get("saasPlan"))
    if proposed != before:
        now = db.utc_now()

        async def save(session):
            await database.organizations.update_one({"_id": org["_id"]}, {
                "$set": {"featureOverrides": proposed, "updatedAt": now}, "$inc": {"saasRevision": 1}}, session=session)
            await audit(database, actor=auth, action="workspace.features_changed", target_type="workspace",
                        target_id=org["_id"], organization_id=org["_id"], before=before, after=proposed,
                        summary="Changed workspace feature access", session=session)

        await atomic(save)
    return {"data": {"features": feature_matrix({**org, "featureOverrides": proposed}, plan), "changed": proposed != before}}


class Payment(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    idempotencyKey: str = Field(pattern=r"^[A-Za-z0-9_-]{16,64}$")
    plan: str
    interval: Literal["monthly", "yearly"]
    paidThrough: date
    amount: str = Field(pattern=r"^[0-9]{1,8}(\.[0-9]{1,2})?$")
    mode: Literal[PAYMENT_MODES]  # type: ignore[valid-type]
    reference: str = Field(default="", max_length=120)

    @field_validator("plan")
    @classmethod
    def known(cls, value):
        if value not in PLAN_KEYS:
            raise ValueError("Choose Basic, Mid or Max.")
        return value


@router.post("/workspaces/{workspace_id}/payments")
async def post_payment(workspace_id: str, body: Payment, response: Response, auth: AuthContext = Depends(require_operator)):
    database = db.get_database()
    org = await _org(database, workspace_id)
    paise = Money.from_rupees(body.amount).paise
    if not 1 <= paise <= 1_000_000_000:
        raise error(400, "INVALID_SUBSCRIPTION_AMOUNT", "Enter a supported positive payment amount.")
    payload = {**body.model_dump(), "amountPaise": paise}
    row, replayed = await record_subscription_payment(database, org["_id"], payload, auth)
    response.status_code = 200 if replayed else 201
    return {"data": {"payment": payment_row(row), "replayed": replayed}}


SUPPORT_RESOURCES = ("leads", "conversations", "billing")


@router.get("/workspaces/{workspace_id}/support/{resource}")
async def support_view(
    workspace_id: str,
    resource: Literal["leads", "conversations", "billing"],
    reason: str = Query(min_length=8, max_length=200),
    auth: AuthContext = Depends(require_operator),
):
    """
    Read-only, one workspace at a time, and logged. The reason is stored with the access row so
    a later review can see why customer records were opened, not only that they were.
    """
    database = db.get_database()
    org = await _org(database, workspace_id)
    await database[ACCESS_LOG].insert_one({
        "organizationId": org["_id"], "resource": resource, "reason": reason.strip(),
        "actorId": auth.user_id, "actorName": auth.user.get("name") or auth.user.get("email"),
        "at": db.utc_now(),
    })
    scope = {"organizationId": org["_id"]}
    if resource == "billing":
        rows = await database.invoices.find({**scope, "deletedAt": None}, {
            "invoiceNumber": 1, "status": 1, "totalPaise": 1, "amountPaidPaise": 1, "issuedAt": 1,
            "createdAt": 1, "billTo.name": 1}).sort("createdAt", -1).limit(50).to_list(length=50)
        items = [{"id": str(r["_id"]), "invoiceNumber": r.get("invoiceNumber"), "status": r.get("status"),
                  "totalPaise": r.get("totalPaise"), "amountPaidPaise": r.get("amountPaidPaise"),
                  "client": (r.get("billTo") or {}).get("name"),
                  "issuedAt": serialize_date(r.get("issuedAt") or r.get("createdAt"))} for r in rows]
    else:
        rows = await database.conversations.find({**scope, "deletedAt": None}, {
            "displayName": 1, "stage": 1, "status": 1, "channel": 1, "lastMessageAt": 1,
            "lastMessagePreview": 1, "unreadCount": 1, "assignedTo": 1}).sort("lastMessageAt", -1).limit(50).to_list(length=50)
        items = []
        for r in rows:
            item = {"id": str(r["_id"]), "name": r.get("displayName") or "Unnamed", "stage": r.get("stage"),
                    "status": r.get("status"), "channel": r.get("channel") or "whatsapp",
                    "lastMessageAt": serialize_date(r.get("lastMessageAt"))}
            if resource == "conversations":
                preview = r.get("lastMessagePreview") or ""
                item.update(preview=preview[:90], unread=r.get("unreadCount", 0))
            items.append(item)
    return {"data": {"workspace": {"id": str(org["_id"]), "name": org["name"], "slug": org["slug"]},
                     "resource": resource, "items": items, "readOnly": True}}


# --------------------------------------------------------------------------------------------
# Users
# --------------------------------------------------------------------------------------------

@router.get("/users")
async def users(
    search: str = Query(default="", max_length=100),
    workspace: str | None = None,
    role: Literal["super_admin", "admin", "manager", "staff"] | None = None,
    status: Literal["enabled", "disabled"] | None = None,
    active: Literal["yes", "no"] | None = None,
    skip: int = Query(default=0, ge=0),
    _auth: AuthContext = Depends(require_operator),
):
    database = db.get_database()
    result = await list_users(database, search=search, workspace=workspace, role=role, status=status,
                              active=active, skip=skip, limit=PAGE, now=db.utc_now())
    return {"data": {**result, "hasMore": result["total"] > skip + PAGE}}


async def _user(database, user_id: str) -> dict:
    user = await database.users.find_one({"_id": oid(user_id), "email": {"$ne": SYSTEM_EMAIL}})
    if not user:
        raise error(404, "USER_NOT_FOUND", "User not found.")
    return user


@router.get("/users/{user_id}")
async def user_detail(user_id: str, _auth: AuthContext = Depends(require_operator)):
    database = db.get_database()
    user = await _user(database, user_id)
    org = await database.organizations.find_one({"_id": user.get("organizationId")})
    plan = (await plans_by_key(database)).get((org or {}).get("saasPlan"))
    activity = await database.auditlogs.find({"actorId": user["_id"]}, {"eventType": 1, "createdAt": 1, "outcome": 1}) \
        .sort("createdAt", -1).limit(15).to_list(length=15)
    changes = await database[PLATFORM_AUDIT].find({"targetType": "user", "targetId": str(user["_id"])}).sort("at", -1).to_list(length=10)
    from app.permissions import resolve_user_permissions

    return {"data": {
        "user": user_row(user, org),
        "permissions": resolve_user_permissions(user),
        "features": feature_matrix(org, plan, user) if org else [],
        "activity": [{"event": a.get("eventType"), "outcome": a.get("outcome"), "at": serialize_date(a.get("createdAt"))}
                     for a in activity],
        "changes": [audit_row(c) for c in changes],
    }}


@router.post("/users/{user_id}/features/preview")
async def preview_user_features(user_id: str, body: Overrides, _auth: AuthContext = Depends(require_operator)):
    database = db.get_database()
    user = await _user(database, user_id)
    org = await database.organizations.find_one({"_id": user.get("organizationId")})
    plan = (await plans_by_key(database)).get((org or {}).get("saasPlan"))
    proposed = validate_overrides(body.overrides, USER_OVERRIDES)
    before = {r["key"]: r for r in feature_matrix(org, plan, user)}
    after = feature_matrix(org, plan, {**user, "featureOverrides": proposed})
    return {"data": {"changes": [
        {"key": r["key"], "label": r["label"], "before": before[r["key"]]["enabled"], "after": r["enabled"],
         "beforeOverride": before[r["key"]]["userOverride"], "afterOverride": r["userOverride"],
         "reasonLabel": r["reasonLabel"], "workspaceEnabled": r["workspaceEnabled"]}
        for r in after if r["userOverride"] != before[r["key"]]["userOverride"] or r["enabled"] != before[r["key"]]["enabled"]
    ]}}


@router.put("/users/{user_id}/features")
async def put_user_features(user_id: str, body: Overrides, auth: AuthContext = Depends(require_operator)):
    database = db.get_database()
    user = await _user(database, user_id)
    org = await database.organizations.find_one({"_id": user.get("organizationId")})
    plan = (await plans_by_key(database)).get((org or {}).get("saasPlan"))
    proposed = validate_overrides(body.overrides, USER_OVERRIDES)
    before = clean_overrides(user.get("featureOverrides"), USER_OVERRIDES)
    if proposed != before:
        now = db.utc_now()

        async def save(session):
            await database.users.update_one({"_id": user["_id"]}, {"$set": {"featureOverrides": proposed, "updatedAt": now}},
                                            session=session)
            await audit(database, actor=auth, action="user.features_changed", target_type="user", target_id=user["_id"],
                        organization_id=user.get("organizationId"), before=before, after=proposed,
                        summary=f"Changed feature access for {user.get('name') or user.get('email')}", session=session)

        await atomic(save)
    return {"data": {"features": feature_matrix(org, plan, {**user, "featureOverrides": proposed}),
                     "changed": proposed != before}}


# --------------------------------------------------------------------------------------------
# Plans
# --------------------------------------------------------------------------------------------

@router.get("/plans")
async def plans(_auth: AuthContext = Depends(require_operator)):
    from app.features import FEATURES

    database = db.get_database()
    await seed_plans(database)
    rows = await plans_by_key(database)
    counts: dict[str, int] = {}
    async for row in database.organizations.aggregate([{"$group": {"_id": "$saasPlan", "count": {"$sum": 1}}}]):
        counts[row["_id"] if row["_id"] in PLAN_KEYS else "legacy"] = counts.get(
            row["_id"] if row["_id"] in PLAN_KEYS else "legacy", 0) + row["count"]
    return {"data": {"plans": [{**plan_row(rows[k]), "workspaces": counts.get(k, 0)} for k in PLAN_KEYS],
                     "legacyWorkspaces": counts.get("legacy", 0),
                     "catalog": [{"key": f["key"], "label": f["label"], "group": f["group"],
                                  "description": f["description"], "core": f.get("core", False),
                                  "requires": f.get("requires") or []} for f in FEATURES]}}


class PlanBody(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=2, max_length=40)
    tagline: str = Field(default="", max_length=120)
    features: list[str] = Field(max_length=len(FEATURE_KEYS))
    limits: dict[str, int]
    prices: dict[str, int | None]
    expectedRevision: int = Field(ge=0)

    @field_validator("features")
    @classmethod
    def known_features(cls, value):
        from app.features import CORE_FEATURES

        unknown = [k for k in value if k not in FEATURE_KEYS]
        if unknown:
            raise ValueError(f"Unknown features: {', '.join(unknown)}")
        return [k for k in FEATURE_KEYS if k in set(value) | CORE_FEATURES]

    @field_validator("limits")
    @classmethod
    def valid_limits(cls, value):
        if set(value) != set(LIMIT_KEYS):
            raise ValueError("Set seats, WhatsApp accounts and AI requests.")
        if any(type(v) is not int or not 1 <= v <= 10_000_000 for v in value.values()):
            raise ValueError("Limits must be positive whole numbers.")
        return value

    @field_validator("prices")
    @classmethod
    def valid_prices(cls, value):
        if set(value) - {"monthlyPaise", "yearlyPaise"}:
            raise ValueError("Only monthly and yearly prices are supported.")
        if any(v is not None and (type(v) is not int or not 0 <= v <= 1_000_000_000) for v in value.values()):
            raise ValueError("Prices must be whole paise.")
        return {"monthlyPaise": value.get("monthlyPaise"), "yearlyPaise": value.get("yearlyPaise")}


def _plan_key(key: str) -> str:
    if key not in PLAN_KEYS:
        raise error(404, "PLAN_NOT_FOUND", "Plan not found.")
    return key


@router.post("/plans/{key}/preview")
async def preview_plan(key: str, body: PlanBody, _auth: AuthContext = Depends(require_operator)):
    database = db.get_database()
    proposed = body.model_dump(exclude={"expectedRevision"})
    return {"data": await plan_impact(database, _plan_key(key), proposed, db.utc_now())}


@router.put("/plans/{key}")
async def put_plan_definition(key: str, body: PlanBody, auth: AuthContext = Depends(require_operator)):
    database = db.get_database()
    proposed = body.model_dump(exclude={"expectedRevision"})
    updated, limits_changed = await save_plan_definition(database, _plan_key(key), proposed, body.expectedRevision, auth)
    return {"data": {"plan": plan_row(updated), "workspacesWithNewLimits": limits_changed}}


# --------------------------------------------------------------------------------------------
# Renewals and audit
# --------------------------------------------------------------------------------------------

@router.get("/renewals")
async def renewals(
    view: Literal["requests", "expiring", "expired", "payments"] = "requests",
    skip: int = Query(default=0, ge=0),
    _auth: AuthContext = Depends(require_operator),
):
    database = db.get_database()
    now = db.utc_now()
    if view == "payments":
        rows = await database[PAYMENTS].find({}).sort("recordedAt", -1).skip(skip).limit(PAGE + 1).to_list(length=PAGE + 1)
        orgs = {o["_id"]: o async for o in database.organizations.find(
            {"_id": {"$in": list({r["organizationId"] for r in rows})}}, {"name": 1, "slug": 1})}
        return {"data": {"payments": [{**payment_row(r), "workspace": {
            "id": str(r["organizationId"]), "name": orgs.get(r["organizationId"], {}).get("name")}} for r in rows[:PAGE]],
            "hasMore": len(rows) > PAGE}}
    flags = {"requests": {"request": True, "sort": "name"}, "expiring": {"status": "expiring", "sort": "renewal"},
             "expired": {"status": "expired", "sort": "renewal"}}[view]
    rows = filter_workspaces(await workspace_rows(database, now), flags)
    if view == "requests":
        rows.sort(key=lambda r: r["request"]["requestedAt"] or "")
    return {"data": {"workspaces": rows[skip:skip + PAGE], "total": len(rows), "hasMore": len(rows) > skip + PAGE}}


@router.get("/audit")
async def audit_log(skip: int = Query(default=0, ge=0), workspace: str | None = None,
                    _auth: AuthContext = Depends(require_operator)):
    database = db.get_database()
    query = {"organizationId": oid(workspace)} if workspace else {}
    rows = await database[PLATFORM_AUDIT].find(query).sort("at", -1).skip(skip).limit(PAGE + 1).to_list(length=PAGE + 1)
    return {"data": {"entries": [audit_row(r) for r in rows[:PAGE]], "hasMore": len(rows) > PAGE}}


# --------------------------------------------------------------------------------------------
# Website enquiries (the public VISTAAR CRM site)
# --------------------------------------------------------------------------------------------

@router.get("/enquiries")
async def website_enquiries_list(
    view: Literal["all", "attention", "filed"] = "all",
    skip: int = Query(default=0, ge=0),
    _auth: AuthContext = Depends(require_operator),
):
    """Every enquiry from the public site, including the ones that were stored but not filed as leads."""
    from app.routers import landing_inquiries as inquiries

    database = db.get_database()
    query = {"attention": {"lead.status": {"$ne": "filed"}}, "filed": {"lead.status": "filed"}}.get(view, {})
    rows = await database[inquiries.INQUIRIES].find(query).sort("createdAt", -1).skip(skip).limit(PAGE + 1).to_list(length=PAGE + 1)
    attention = await database[inquiries.INQUIRIES].count_documents({"lead.status": {"$ne": "filed"}})
    slug = settings.landing_inquiry_workspace_slug.strip()
    return {"data": {"enquiries": [inquiries.operator_row(row) for row in rows[:PAGE]], "hasMore": len(rows) > PAGE,
                     "needsAttention": attention, "routing": {"workspaceSlug": slug or None}}}


@router.post("/enquiries/{enquiry_id}/file")
async def website_enquiry_file(enquiry_id: str, auth: AuthContext = Depends(require_operator)):
    """Files a stored enquiry as a lead again, after the routing problem has been fixed."""
    from app.routers import landing_inquiries as inquiries

    database = db.get_database()
    inquiry = await database[inquiries.INQUIRIES].find_one({"_id": oid(enquiry_id)})
    if not inquiry:
        raise error(404, "ENQUIRY_NOT_FOUND", "Enquiry not found.")
    before = (inquiry.get("lead") or {}).get("status")
    if before == "filed":
        return {"data": {"enquiry": inquiries.operator_row(inquiry)}}
    outcome = await inquiries.route_to_crm(database, inquiry)
    await audit(database, actor=auth, action="enquiry.file", target_type="website_enquiry", target_id=inquiry["_id"],
                organization_id=outcome.get("organizationId"), before={"status": before},
                after={"status": outcome.get("status"), "reason": outcome.get("reason")},
                summary=f"Filed website enquiry {inquiry.get('reference')} again: {outcome.get('status')}")
    return {"data": {"enquiry": inquiries.operator_row(await database[inquiries.INQUIRIES].find_one({"_id": inquiry["_id"]}))}}


# --------------------------------------------------------------------------------------------
# Migration
# --------------------------------------------------------------------------------------------

@router.get("/migration")
async def migration_preview(preserve: bool = True, _auth: AuthContext = Depends(require_operator)):
    return {"data": await migration_plan(db.get_database(), preserve_access=preserve)}


class ApplyMigration(BaseModel):
    model_config = ConfigDict(extra="forbid")
    token: str = Field(pattern=r"^[0-9a-f]{16}$")
    preserve: bool = True


@router.post("/migration/apply")
async def migration_apply(body: ApplyMigration, auth: AuthContext = Depends(require_operator)):
    return {"data": await apply_migration(db.get_database(), body.token, preserve_access=body.preserve, actor=auth)}
