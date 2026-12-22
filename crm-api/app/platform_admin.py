"""
The platform operator's view across every workspace: metrics, plans, overrides and renewals.

WHAT NEVER LEAVES THIS MODULE: password hashes, Google subjects, access or refresh tokens,
encrypted credential envelopes, session secrets. Every row is built from an explicit list of
fields rather than by copying a document and deleting the dangerous keys - a new secret field
added to a collection later is then excluded by default instead of leaked by default.

AGGREGATE VIEWS CARRY NO CUSTOMER DATA. Counts, plans and dates only. Leads, conversations and
invoices are reachable through the support view alone, which states the workspace being viewed,
requires a reason, and writes an access-log row for every read.

SCALE NOTE. The directory computes over every workspace in memory, which is fine for the
hundreds of workspaces this release targets and is the first thing to move into stored rollups
when that stops being true.
"""

from __future__ import annotations

import asyncio
import re
import secrets
from datetime import datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from bson import ObjectId
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from app import db
from app.subscription_pricing import SUBSCRIPTION_PRICING
from app.features import (
    CORE_FEATURES,
    FEATURE_KEYS,
    FEATURES,
    FEATURES_BY_KEY,
    PLAN_KEYS,
    PLANS,
    REASON_LABELS,
    USER_OVERRIDES,
    WORKSPACE_OVERRIDES,
    clean_overrides,
    default_plan_documents,
    enabled_keys,
    is_catalog_plan,
    load_plans,
    resolve_user,
    resolve_workspace,
)
from app.permissions import resolve_user_permissions
from app.saas import atomic, error
from app.saas_subscription import AI_USAGE, subscription_status, usage_key, utc
from app.serialization import serialize_date

SYSTEM_EMAIL = "ai-assistant@internal.local"
PAYMENTS = "saas_subscription_payments"
PLATFORM_AUDIT = "platform_audit"
ACCESS_LOG = "platform_access_log"
PLAN_PRICE_UPDATES = "saas_plan_price_updates"

EXPIRING_DAYS = 14
ACTIVE_DAYS = 30
LIMIT_KEYS = ("users", "whatsappAccounts", "aiRequests")
PAYMENT_MODES = ("bank_transfer", "upi", "cash", "cheque", "card", "other")
WA_ATTENTION = ("disconnected", "blocked")
IG_ATTENTION = ("disconnected", "needs_attention")

#: Which role permission a feature needs for a person to actually use it. Shown in the user view
#: as the third column, because "entitled but the role can't" is the commonest support question.
FEATURE_ROLE_PERMISSIONS: dict[str, tuple[str, ...]] = {
    "whatsapp": ("conversations.read_assigned", "conversations.read_all"),
    "team": ("users.manage",),
    "ai_knowledge": ("ai.knowledge.manage",),
    "templates": ("messages.send", "templates.manage"),
    "reminders": ("crm.tasks.manage", "conversations.read_assigned", "conversations.read_all"),
    "instagram": ("conversations.read_assigned", "conversations.read_all"),
    "ai_followups": ("ai.automation.manage",),
    "website_enquiries": ("settings.manage",),
    "venue_bookings": ("conversations.read_assigned", "conversations.read_all"),
    "billing": ("invoices.read",),
    "quotes": ("invoices.manage",),
    "sales_reports": ("conversations.read_all",),
    "recurring_invoices": ("invoices.manage",),
    "conversions_api": ("settings.manage",),
    "full_reporting": ("conversations.read_all",),
}


# --------------------------------------------------------------------------------------------
# Storage
# --------------------------------------------------------------------------------------------

async def ensure_platform_indexes(database: Any = None) -> None:
    """Fails closed: the idempotency of a recorded payment depends on the unique index existing."""
    database = database if database is not None else db.get_database()
    await database[PLANS].create_index([("key", 1)], unique=True)
    await database[PAYMENTS].create_index(
        [("organizationId", 1), ("idempotencyKey", 1)], unique=True,
        partialFilterExpression={"idempotencyKey": {"$type": "string"}},
    )
    await database[PAYMENTS].create_index([("receiptNumber", 1)], unique=True,
                                          partialFilterExpression={"receiptNumber": {"$type": "string"}})
    await database[PAYMENTS].create_index([("recordedAt", -1)])
    await database[PLATFORM_AUDIT].create_index([("organizationId", 1), ("at", -1)])
    await database[PLATFORM_AUDIT].create_index([("at", -1)])
    await database[ACCESS_LOG].create_index([("organizationId", 1), ("at", -1)])
    await seed_plans(database)


async def seed_plans(database: Any = None) -> None:
    """Insert new plans and publish prices for untouched legacy seed rows."""
    database = database if database is not None else db.get_database()
    now = db.utc_now()
    for plan in default_plan_documents():
        try:
            await database[PLANS].update_one(
                {"key": plan["key"]}, {"$setOnInsert": {**plan, "createdAt": now, "updatedAt": now}}, upsert=True)
        except DuplicateKeyError:
            pass
        await database[PLANS].update_one(
            {"key": plan["key"], "revision": 0, "prices.monthlyPaise": None, "prices.yearlyPaise": None},
            {"$set": {"prices": plan["prices"], "updatedAt": now}, "$inc": {"revision": 1}},
        )
    await apply_catalog_price_updates(database)


# ONE-TIME PRICE CHANGES TO THE STORED CATALOG. A new default only reaches fresh installs; a
# workspace catalog that already exists keeps its stored row, so a deliberate change of a published
# price list is listed here and applied once per database. The marker makes it run once per plan: if an
# operator later edits a price in Admin -> Plans, that edit stands. Only the prices move - features,
# limits and every workspace's own subscription amount are untouched.
CATALOG_PRICE_UPDATES = tuple(
    (f"2026-12-{key}-800-price-list", key,
     {"monthlyPaise": pricing.monthly_paise, "yearlyPaise": pricing.yearly_paise})
    for key, pricing in SUBSCRIPTION_PRICING.items()
)


async def apply_catalog_price_updates(database: Any) -> None:
    for marker, key, prices in CATALOG_PRICE_UPDATES:
        if await database[PLAN_PRICE_UPDATES].find_one({"_id": marker}):
            continue
        now = db.utc_now()
        before = await database[PLANS].find_one_and_update(
            {"key": key, "$or": [{f"prices.{period}": {"$ne": paise}} for period, paise in prices.items()]},
            {"$set": {**{f"prices.{period}": paise for period, paise in prices.items()}, "updatedAt": now},
             "$inc": {"revision": 1}},
            return_document=ReturnDocument.BEFORE)
        if before is not None:
            # Same shape as an operator's edit, so the change shows in the admin audit trail.
            await database[PLATFORM_AUDIT].insert_one({
                "actorId": None, "actorName": "Catalog update", "actorEmail": None,
                "action": "plan.updated", "targetType": "plan", "targetId": key, "organizationId": None,
                "before": {"prices": before.get("prices")},
                "after": {"prices": {**(before.get("prices") or {}), **prices}},
                "summary": f"Set the {before.get('name') or key.title()} plan to "
                           f"₹{prices['monthlyPaise'] // 100:,} a month and ₹{prices['yearlyPaise'] // 100:,} a year ({marker})",
                "at": now})
        try:
            await database[PLAN_PRICE_UPDATES].insert_one({"_id": marker, "plan": key, "prices": prices,
                                                           "changed": before is not None, "at": now})
        except DuplicateKeyError:
            pass


def oid(value: Any) -> ObjectId:
    if not ObjectId.is_valid(str(value)):
        raise error(404, "NOT_FOUND", "Not found.")
    return ObjectId(str(value))


async def audit(database, *, actor, action: str, target_type: str, target_id: Any,
                organization_id: Any = None, before: Any = None, after: Any = None,
                summary: str = "", session: Any = None) -> None:
    """Append-only. Before and after are stored whole so a change can be read without a diff tool."""
    await database[PLATFORM_AUDIT].insert_one({
        "actorId": actor.user_id, "actorName": actor.user.get("name"), "actorEmail": actor.user.get("email"),
        "action": action, "targetType": target_type, "targetId": str(target_id),
        "organizationId": organization_id, "before": before, "after": after, "summary": summary,
        "at": db.utc_now(),
    }, session=session)


def audit_row(row: dict) -> dict:
    return {"id": str(row["_id"]), "action": row["action"], "targetType": row["targetType"],
            "targetId": row["targetId"], "actor": row.get("actorName") or row.get("actorEmail"),
            "summary": row.get("summary", ""), "before": row.get("before"), "after": row.get("after"),
            "at": serialize_date(row.get("at"))}


# --------------------------------------------------------------------------------------------
# Plans
# --------------------------------------------------------------------------------------------

def plan_row(plan: dict) -> dict:
    prices = plan.get("prices") or {}
    return {"key": plan["key"], "name": plan["name"], "tagline": plan.get("tagline", ""),
            "order": plan.get("order", 0), "features": [k for k in FEATURE_KEYS if k in set(plan.get("features") or ())],
            "limits": {k: (plan.get("limits") or {}).get(k) for k in LIMIT_KEYS},
            "prices": {"monthlyPaise": prices.get("monthlyPaise"), "yearlyPaise": prices.get("yearlyPaise")},
            "revision": plan.get("revision", 0), "updatedAt": serialize_date(plan.get("updatedAt"))}


async def plans_by_key(database) -> dict[str, dict]:
    return {plan["key"]: plan for plan in await load_plans(database=database)}


def effective_limits(plan: dict | None, org: dict) -> dict:
    """Plan allowances with this workspace's adjustments laid over them. Legacy keeps what it has."""
    if plan is None:
        return dict(org.get("saasLimits") or {})
    overrides = org.get("saasLimitOverrides") or {}
    base = plan.get("limits") or {}
    return {k: overrides[k] if isinstance(overrides.get(k), int) else base.get(k) for k in LIMIT_KEYS}


# --------------------------------------------------------------------------------------------
# Workspace rows
# --------------------------------------------------------------------------------------------

ORG_FIELDS = {key: 1 for key in ("name", "slug", "status", "saasManaged", "saasPlan", "saasLimits",
                                 "saasLimitOverrides", "saasSubscription", "saasPlanRequest",
                                 "featureOverrides", "createdAt", "businessProfile.timezone",
                                 "businessProfile.industry")}


async def _grouped(database, collection, match, group):
    return [row async for row in database[collection].aggregate([{"$match": match}, {"$group": group}])]


async def workspace_rows(database, now: datetime, query: dict | None = None) -> list[dict]:
    organizations = await database.organizations.find(query or {}, ORG_FIELDS).to_list(length=None)
    if not organizations:
        return []
    ids = [org["_id"] for org in organizations]
    cutoff = now - timedelta(days=ACTIVE_DAYS)
    users, sessions, wa, ig, usage, plans = await asyncio.gather(
        _grouped(database, "users", {"organizationId": {"$in": ids}, "email": {"$ne": SYSTEM_EMAIL}}, {
            "_id": "$organizationId",
            "active": {"$sum": {"$cond": [{"$eq": ["$status", "active"]}, 1, 0]}},
            "disabled": {"$sum": {"$cond": [{"$ne": ["$status", "active"]}, 1, 0]}},
            "lastLogin": {"$max": "$lastLoginAt"},
        }),
        _grouped(database, "refreshsessions", {"organizationId": {"$in": ids}, "lastUsedAt": {"$gte": cutoff}},
                 {"_id": "$organizationId", "lastUsed": {"$max": "$lastUsedAt"}}),
        _grouped(database, "whatsappaccounts", {"organizationId": {"$in": ids}, "status": {"$ne": "removed"}},
                 {"_id": {"org": "$organizationId", "status": "$status"}, "count": {"$sum": 1}}),
        _grouped(database, "instagramaccounts", {"organizationId": {"$in": ids}},
                 {"_id": {"org": "$organizationId", "status": "$status"}, "count": {"$sum": 1}}),
        database[AI_USAGE].find({"_id": {"$in": [usage_key(i, now) for i in ids]}}).to_list(length=None),
        plans_by_key(database),
    )
    by_users = {row["_id"]: row for row in users}
    by_sessions = {row["_id"]: row["lastUsed"] for row in sessions}
    channels: dict[Any, dict] = {}
    for kind, rows, attention in (("whatsapp", wa, WA_ATTENTION), ("instagram", ig, IG_ATTENTION)):
        for row in rows:
            entry = channels.setdefault(row["_id"]["org"], {}).setdefault(kind, {"total": 0, "attention": 0})
            entry["total"] += row["count"]
            if row["_id"]["status"] in attention:
                entry["attention"] += row["count"]
    used = {entry["_id"]: entry.get("requests", 0) for entry in usage}
    return [_workspace_row(org, now, by_users.get(org["_id"], {}), by_sessions.get(org["_id"]),
                           channels.get(org["_id"], {}), used.get(usage_key(org["_id"], now), 0),
                           plans.get(org.get("saasPlan"))) for org in organizations]


def _latest(*values):
    found = [utc(v) for v in values if isinstance(v, datetime)]
    return max(found) if found else None


def _pct(used, limit):
    return round(100 * used / limit) if isinstance(limit, int) and limit > 0 else None


def paid_through_date(org: dict) -> str | None:
    until = (org.get("saasSubscription") or {}).get("paidUntil")
    if not isinstance(until, datetime):
        return None
    zone = ZoneInfo((org.get("businessProfile") or {}).get("timezone") or "Asia/Kolkata")
    return (utc(until).astimezone(zone) - timedelta(microseconds=1)).date().isoformat()


def _workspace_row(org, now, users, last_session, channels, ai_used, plan) -> dict:
    term = org.get("saasSubscription") or {}
    until = term.get("paidUntil")
    status = subscription_status(org, now)
    days_left = (utc(until) - utc(now)).days if isinstance(until, datetime) else None
    expiring = status == "active" and days_left is not None and days_left < EXPIRING_DAYS
    limits = effective_limits(plan, org) if is_catalog_plan(org.get("saasPlan")) else dict(org.get("saasLimits") or {})
    seats, wa_total = users.get("active", 0), channels.get("whatsapp", {}).get("total", 0)
    wa_attention = channels.get("whatsapp", {}).get("attention", 0)
    ig_attention = channels.get("instagram", {}).get("attention", 0)
    channel_total = wa_total + channels.get("instagram", {}).get("total", 0)
    health = "none" if channel_total == 0 else ("attention" if wa_attention or ig_attention else "ok")
    ai_pct = _pct(ai_used, limits.get("aiRequests"))
    seat_pct = _pct(seats, limits.get("users"))
    last_activity = _latest(users.get("lastLogin"), last_session)
    request = org.get("saasPlanRequest")
    attention = []
    if status == "expired":
        attention.append("expired")
    elif expiring:
        attention.append("expiring")
    if health == "attention":
        attention.append("channel")
    if request:
        attention.append("request")
    if ai_pct is not None and ai_pct >= 90:
        attention.append("ai_limit")
    if seat_pct is not None and seat_pct > 100:
        attention.append("over_seats")
    plan_key = org.get("saasPlan") or "legacy"
    return {
        "id": str(org["_id"]), "name": org["name"], "slug": org["slug"], "workspaceStatus": org.get("status"),
        "plan": plan_key, "planName": plan["name"] if plan and is_catalog_plan(plan_key) else plan_key.title(),
        "legacyPlan": not is_catalog_plan(plan_key),
        "subscriptionStatus": status, "expiringSoon": expiring, "daysLeft": days_left,
        "paidThrough": paid_through_date(org), "interval": term.get("interval"), "amountPaise": term.get("amountPaise"),
        "limits": limits, "seatsUsed": seats, "seatPct": seat_pct, "disabledUsers": users.get("disabled", 0),
        "whatsappAccounts": wa_total, "aiUsed": ai_used, "aiPct": ai_pct,
        "channels": {"health": health, "whatsappAttention": wa_attention, "instagramAttention": ig_attention,
                     "total": channel_total},
        "lastActivityAt": serialize_date(last_activity),
        "inactive": last_activity is None or last_activity < utc(now) - timedelta(days=ACTIVE_DAYS),
        "overrideCount": len(clean_overrides(org.get("featureOverrides"), WORKSPACE_OVERRIDES)),
        "request": {"plan": request.get("plan"), "interval": request.get("interval"),
                    "requestedAt": serialize_date(request.get("requestedAt"))} if request else None,
        "attention": attention, "createdAt": serialize_date(org.get("createdAt")),
    }


SORTS = {
    "name": (lambda r: r["name"].lower(), False),
    "renewal": (lambda r: (r["daysLeft"] is None, r["daysLeft"] if r["daysLeft"] is not None else 0), False),
    "seats": (lambda r: r["seatPct"] or -1, True),
    "ai": (lambda r: r["aiPct"] or -1, True),
    "activity": (lambda r: r["lastActivityAt"] or "", True),
    "created": (lambda r: r["createdAt"] or "", True),
}


def filter_workspaces(rows: list[dict], f: dict) -> list[dict]:
    search = (f.get("search") or "").strip().lower()
    out = []
    for r in rows:
        if search and search not in r["name"].lower() and search not in r["slug"].lower():
            continue
        if f.get("plan") and r["plan"] != f["plan"] and not (f["plan"] == "legacy" and r["legacyPlan"]):
            continue
        status = f.get("status")
        if status == "expiring" and not r["expiringSoon"]:
            continue
        if status in ("active", "expired", "not_configured") and r["subscriptionStatus"] != status:
            continue
        if f.get("attention") and not r["attention"]:
            continue
        if f.get("channel") and r["channels"]["health"] != f["channel"]:
            continue
        if f.get("seats") == "full" and (r["seatPct"] is None or r["seatPct"] < 100):
            continue
        if f.get("seats") == "near" and (r["seatPct"] is None or r["seatPct"] < 80):
            continue
        if f.get("ai") == "high" and (r["aiPct"] is None or r["aiPct"] < 80):
            continue
        if f.get("ai") == "zero" and r["aiUsed"] != 0:
            continue
        if f.get("activity") == "inactive" and not r["inactive"]:
            continue
        if f.get("activity") == "active" and r["inactive"]:
            continue
        if f.get("request") and not r["request"]:
            continue
        if f.get("created_from") and (r["createdAt"] or "") < f["created_from"]:
            continue
        if f.get("created_to") and (r["createdAt"] or "") >= f["created_to"]:
            continue
        out.append(r)
    key, reverse = SORTS.get(f.get("sort") or "name", SORTS["name"])
    return sorted(out, key=key, reverse=reverse)


# --------------------------------------------------------------------------------------------
# Overview
# --------------------------------------------------------------------------------------------

def day_start(value: str, zone: ZoneInfo) -> datetime:
    return utc(datetime.combine(datetime.fromisoformat(value).date(), time.min, tzinfo=zone))


async def overview(database, now: datetime, start: datetime, end: datetime) -> dict:
    rows = await workspace_rows(database, now)
    cutoff = now - timedelta(days=ACTIVE_DAYS)
    user_totals, active_logins, active_sessions, payments = await asyncio.gather(
        _grouped(database, "users", {"email": {"$ne": SYSTEM_EMAIL}}, {
            "_id": None, "total": {"$sum": 1},
            "enabled": {"$sum": {"$cond": [{"$eq": ["$status", "active"]}, 1, 0]}},
        }),
        database.users.distinct("_id", {"email": {"$ne": SYSTEM_EMAIL}, "status": "active", "lastLoginAt": {"$gte": cutoff}}),
        database.refreshsessions.distinct("userId", {"lastUsedAt": {"$gte": cutoff}}),
        database[PAYMENTS].find({"recordedAt": {"$gte": start, "$lt": end}},
                                {"amountPaise": 1, "recordedAt": 1, "plan": 1}).to_list(length=None),
    )
    totals = user_totals[0] if user_totals else {"total": 0, "enabled": 0}
    enabled_ids = set(await database.users.distinct(
        "_id", {"email": {"$ne": SYSTEM_EMAIL}, "status": "active"})) if active_sessions else set()
    active = set(active_logins) | (set(active_sessions) & enabled_ids)
    mix: dict[str, int] = {}
    for r in rows:
        mix[r["plan"] if not r["legacyPlan"] else "legacy"] = mix.get(r["plan"] if not r["legacyPlan"] else "legacy", 0) + 1
    by_month: dict[str, int] = {}
    for p in payments:
        month = f"{utc(p['recordedAt']):%Y-%m}"
        by_month[month] = by_month.get(month, 0) + int(p["amountPaise"])
    signups: dict[str, int] = {}
    start_iso, end_iso = serialize_date(start), serialize_date(end)
    for r in rows:
        if r["createdAt"] and start_iso <= r["createdAt"] < end_iso:
            signups[r["createdAt"][:7]] = signups.get(r["createdAt"][:7], 0) + 1
    months, cursor = [], utc(start).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    while cursor < end and len(months) < 36:
        months.append(f"{cursor:%Y-%m}")
        cursor = (cursor + timedelta(days=32)).replace(day=1)
    return {
        "workspaces": len(rows),
        "seats": sum(r["seatsUsed"] for r in rows),
        "users": {"total": totals["total"], "enabled": totals["enabled"], "disabled": totals["total"] - totals["enabled"]},
        "active30": len(active),
        "activeDefinition": "Enabled people who signed in, or whose session refreshed, in the last 30 days.",
        "newSignups": sum(signups.values()),
        "planMix": [{"plan": k, "count": v} for k, v in sorted(mix.items(), key=lambda kv: (-kv[1], kv[0]))],
        "expiringSoon": sum(1 for r in rows if r["expiringSoon"]),
        "expiringDefinition": f"Paid term ends within {EXPIRING_DAYS} days.",
        "expired": sum(1 for r in rows if r["subscriptionStatus"] == "expired"),
        "needsAttention": sum(1 for r in rows if r["attention"]),
        "pendingRequests": sum(1 for r in rows if r["request"]),
        "channelAttention": sum(1 for r in rows if r["channels"]["health"] == "attention"),
        "revenue": {
            "totalPaise": sum(int(p["amountPaise"]) for p in payments), "payments": len(payments),
            "definition": "Aiware Os subscription payments recorded in this dashboard. Excludes the venues' own invoices and deposits.",
            "series": [{"month": m, "amountPaise": by_month.get(m, 0), "signups": signups.get(m, 0)} for m in months],
        },
        "attentionList": sorted((r for r in rows if r["attention"]), key=lambda r: (
            0 if "expired" in r["attention"] else 1 if "expiring" in r["attention"] else 2,
            r["daysLeft"] if r["daysLeft"] is not None else 9999))[:8],
        "range": {"from": start_iso, "to": end_iso},
    }


# --------------------------------------------------------------------------------------------
# Users
# --------------------------------------------------------------------------------------------

def user_row(user: dict, org: dict | None) -> dict:
    """Whitelisted. No passwordHash, googleSubject or anything credential-shaped can get through."""
    return {"id": str(user["_id"]), "name": user.get("name"), "email": user.get("email"),
            "role": user.get("role"), "status": user.get("status"),
            "lastLoginAt": serialize_date(user.get("lastLoginAt")), "createdAt": serialize_date(user.get("createdAt")),
            "accountAccessMode": user.get("accountAccessMode", "all"),
            "overrideCount": len(clean_overrides(user.get("featureOverrides"), USER_OVERRIDES)),
            "workspace": {"id": str(org["_id"]), "name": org["name"], "slug": org["slug"]} if org else None}


USER_FIELDS = {k: 1 for k in ("name", "email", "role", "status", "lastLoginAt", "createdAt",
                              "organizationId", "featureOverrides", "accountAccessMode",
                              "permissionOverrides")}


async def list_users(database, *, search="", workspace=None, role=None, status=None, active=None,
                     skip=0, limit=25, now=None):
    query: dict[str, Any] = {"email": {"$ne": SYSTEM_EMAIL}}
    if search.strip():
        regex = {"$regex": re.escape(search.strip()), "$options": "i"}
        org_ids = await database.organizations.distinct("_id", {"$or": [{"name": regex}, {"slug": regex}]})
        query["$or"] = [{"name": regex}, {"email": regex}, {"organizationId": {"$in": org_ids}}]
    if workspace:
        query["organizationId"] = oid(workspace)
    if role:
        query["role"] = role
    if status == "enabled":
        query["status"] = "active"
    elif status == "disabled":
        query["status"] = {"$ne": "active"}
    if active and now is not None:
        cutoff = now - timedelta(days=ACTIVE_DAYS)
        session_users = await database.refreshsessions.distinct("userId", {"lastUsedAt": {"$gte": cutoff}})
        clause = {"$or": [{"lastLoginAt": {"$gte": cutoff}}, {"_id": {"$in": session_users}}]}
        query = {"$and": [query, clause, {"status": "active"}]} if active == "yes" else \
            {"$and": [query, {"lastLoginAt": {"$not": {"$gte": cutoff}}}, {"_id": {"$nin": session_users}}]}
    total = await database.users.count_documents(query)
    users = await database.users.find(query, USER_FIELDS).sort([("name", 1), ("_id", 1)]).skip(skip).limit(limit).to_list(length=limit)
    orgs = {o["_id"]: o async for o in database.organizations.find(
        {"_id": {"$in": list({u["organizationId"] for u in users if u.get("organizationId")})}}, {"name": 1, "slug": 1})}
    return {"users": [user_row(u, orgs.get(u.get("organizationId"))) for u in users], "total": total}


def feature_matrix(org: dict, plan: dict | None, user: dict | None = None) -> list[dict]:
    """One row per feature with the effective result, the rule that decided it, and why."""
    workspace = resolve_workspace(org, plan)
    personal = resolve_user(workspace, user) if user is not None else None
    permissions = set(resolve_user_permissions(user)) if user is not None else None
    rows = []
    for feature in FEATURES:
        key = feature["key"]
        w = workspace[key]
        row = {"key": key, "label": feature["label"], "group": feature["group"], "core": key in CORE_FEATURES,
               "requires": feature.get("requires") or [], "inPlan": w["inherited"],
               "workspaceOverride": w["override"], "workspaceEnabled": w["enabled"],
               "workspaceReason": w["reason"], "workspaceReasonLabel": REASON_LABELS[w["reason"]],
               "parent": w.get("parent")}
        if personal is not None:
            p = personal[key]
            needed = FEATURE_ROLE_PERMISSIONS.get(key, ())
            role_allows = True if not needed else bool(permissions & set(needed))
            row.update(userOverride=p["override"], enabled=p["enabled"], reason=p["reason"],
                       reasonLabel=REASON_LABELS[p["reason"]], roleAllows=role_allows,
                       roleNeeds=list(needed), parent=p.get("parent"))
        else:
            row.update(enabled=w["enabled"], reason=w["reason"], reasonLabel=REASON_LABELS[w["reason"]])
        rows.append(row)
    return rows


# --------------------------------------------------------------------------------------------
# Overrides
# --------------------------------------------------------------------------------------------

def validate_overrides(raw: dict, allowed: tuple[str, ...]) -> dict[str, str]:
    for key, value in raw.items():
        if key not in FEATURES_BY_KEY:
            raise error(400, "UNKNOWN_FEATURE", f"Unknown feature: {key}.")
        if key in CORE_FEATURES:
            raise error(400, "CORE_FEATURE", f"{FEATURES_BY_KEY[key]['label']} is always included.")
        if value not in allowed:
            raise error(400, "INVALID_OVERRIDE", f"Use one of: {', '.join(allowed)}.")
    return {k: v for k, v in raw.items() if v != "inherit"}


async def workspace_override_impact(database, org: dict, plan: dict | None, proposed: dict[str, str]) -> dict:
    """What a workspace override change would do: per feature, and to how many people in it."""
    before = resolve_workspace(org, plan)
    after = resolve_workspace({**org, "featureOverrides": proposed}, plan)
    users = await database.users.find({"organizationId": org["_id"], "email": {"$ne": SYSTEM_EMAIL},
                                       "status": "active"}, {"featureOverrides": 1, "name": 1}).to_list(length=None)
    changes = []
    for key in FEATURE_KEYS:
        if before[key]["enabled"] == after[key]["enabled"] and before[key]["override"] == after[key]["override"]:
            continue
        affected = 0
        for user in users:
            b = resolve_user(before, user)[key]["enabled"]
            a = resolve_user(after, user)[key]["enabled"]
            affected += int(a != b)
        changes.append({"key": key, "label": FEATURES_BY_KEY[key]["label"],
                        "before": before[key]["enabled"], "after": after[key]["enabled"],
                        "beforeReason": before[key]["reason"], "afterReason": after[key]["reason"],
                        "afterReasonLabel": REASON_LABELS[after[key]["reason"]], "usersAffected": affected,
                        "denied": sum(1 for u in users if clean_overrides(u.get("featureOverrides"), USER_OVERRIDES).get(key) == "deny")})
    return {"changes": changes, "people": len(users)}


# --------------------------------------------------------------------------------------------
# Plan editing
# --------------------------------------------------------------------------------------------

def _validate_subscription_prices(key: str, current: dict, proposed: dict) -> None:
    existing = current.get("prices") or {}
    pricing = SUBSCRIPTION_PRICING[key]
    for period, label in (("monthlyPaise", "Monthly"), ("yearlyPaise", "Yearly")):
        price = (proposed.get("prices") or {}).get(period)
        minimum = pricing.minimum_price(period)
        if price and price != existing.get(period) and price < minimum:
            reason = "the published offer" if pricing.floor_is_offer else "a 50% estimated gross margin"
            raise error(422, "PLAN_MARGIN_TOO_LOW", f"{label} price must be at least ₹{minimum // 100:,} for {reason}.")


async def plan_impact(database, key: str, proposed: dict, now: datetime) -> dict:
    """
    Which workspaces gain or lose each feature if this plan is saved, and which keep their
    access because of an override. Computed with the SAME resolver the save uses, so the preview
    and the result cannot disagree.
    """
    plans = await plans_by_key(database)
    current = plans[key]
    _validate_subscription_prices(key, current, proposed)
    candidate = {**current, **proposed}
    orgs = await database.organizations.find({"saasPlan": key}, ORG_FIELDS).to_list(length=None)
    rows = {r["id"]: r for r in await workspace_rows(database, now, {"saasPlan": key})} if orgs else {}
    features = []
    for fkey in FEATURE_KEYS:
        gain, lose, kept_by_override, blocked_by_override = [], [], [], []
        in_before = fkey in set(current.get("features") or ())
        in_after = fkey in set(candidate.get("features") or ())
        for org in orgs:
            b = resolve_workspace(org, current)[fkey]
            a = resolve_workspace(org, candidate)[fkey]
            ref = {"id": str(org["_id"]), "name": org["name"]}
            if b["enabled"] and not a["enabled"]:
                lose.append(ref)
            elif a["enabled"] and not b["enabled"]:
                gain.append(ref)
            elif in_before != in_after:
                (kept_by_override if a["override"] == "unlock" else blocked_by_override).append(ref)
        if gain or lose or kept_by_override or blocked_by_override or in_before != in_after:
            features.append({"key": fkey, "label": FEATURES_BY_KEY[fkey]["label"], "inPlanBefore": in_before,
                             "inPlanAfter": in_after, "gain": gain, "lose": lose,
                             "keptByOverride": kept_by_override, "blockedByOverride": blocked_by_override})
    limits = []
    new_limits = candidate.get("limits") or {}
    for lkey in LIMIT_KEYS:
        if (current.get("limits") or {}).get(lkey) == new_limits.get(lkey):
            continue
        changed, kept, over = [], [], []
        for org in orgs:
            ref = {"id": str(org["_id"]), "name": org["name"]}
            if isinstance((org.get("saasLimitOverrides") or {}).get(lkey), int):
                kept.append(ref)
                continue
            changed.append(ref)
            row = rows.get(str(org["_id"]), {})
            usage = {"users": row.get("seatsUsed", 0), "whatsappAccounts": row.get("whatsappAccounts", 0),
                     "aiRequests": row.get("aiUsed", 0)}[lkey]
            if isinstance(new_limits.get(lkey), int) and usage > new_limits[lkey]:
                over.append({**ref, "usage": usage})
        limits.append({"key": lkey, "before": (current.get("limits") or {}).get(lkey), "after": new_limits.get(lkey),
                       "changed": changed, "keptByOverride": kept, "overLimit": over})
    return {"plan": key, "workspaces": len(orgs), "features": features, "limits": limits,
            "revision": current.get("revision", 0)}


async def save_plan_definition(database, key: str, proposed: dict, expected_revision: int, actor) -> dict:
    now = db.utc_now()

    async def save(session):
        current = await database[PLANS].find_one({"key": key}, session=session)
        if current is None:
            await seed_plans(database)
            current = await database[PLANS].find_one({"key": key}, session=session)
        if current.get("revision", 0) != expected_revision:
            raise error(409, "PLAN_CHANGED", "Someone else changed this plan. Reload to see the latest version.")
        _validate_subscription_prices(key, current, proposed)
        updated = await database[PLANS].find_one_and_update(
            {"_id": current["_id"], "revision": expected_revision},
            {"$set": {**proposed, "updatedAt": now, "updatedBy": actor.user_id}, "$inc": {"revision": 1}},
            return_document=ReturnDocument.AFTER, session=session)
        if updated is None:
            raise error(409, "PLAN_CHANGED", "Someone else changed this plan. Reload to see the latest version.")
        # Limits are materialised on each workspace because both backends' admission checks read
        # `saasLimits`. Workspaces with their own adjustment keep it.
        changed = 0
        async for org in database.organizations.find({"saasPlan": key}, {"saasLimitOverrides": 1, "saasLimits": 1}, session=session):
            limits = effective_limits(updated, org)
            if limits != org.get("saasLimits"):
                await database.organizations.update_one(
                    {"_id": org["_id"]}, {"$set": {"saasLimits": limits, "updatedAt": now}, "$inc": {"saasRevision": 1}},
                    session=session)
                changed += 1
        before = {k: current.get(k) for k in ("name", "tagline", "features", "limits", "prices")}
        after = {k: updated.get(k) for k in ("name", "tagline", "features", "limits", "prices")}
        await audit(database, actor=actor, action="plan.updated", target_type="plan", target_id=key,
                    before=before, after=after, summary=f"Edited the {updated['name']} plan", session=session)
        return updated, changed

    return await atomic(save)


# --------------------------------------------------------------------------------------------
# Renewals: immutable subscription payments
# --------------------------------------------------------------------------------------------

def payment_row(row: dict) -> dict:
    return {"id": str(row["_id"]), "receiptNumber": row.get("receiptNumber"), "plan": row.get("plan"),
            "interval": row.get("interval"), "amountPaise": row.get("amountPaise"), "mode": row.get("mode"),
            "reference": row.get("reference"), "paidThrough": row.get("paidThrough"),
            "previousPaidThrough": row.get("previousPaidThrough"),
            "recordedAt": serialize_date(row.get("recordedAt")), "recordedBy": row.get("recordedByName")}


async def record_subscription_payment(database, org_id: ObjectId, body: dict, actor) -> tuple[dict, bool]:
    """
    Records one confirmed payment and extends the term. SAFE TO RETRY.

    The caller mints one idempotency key per attempt. A retry with the same key - a double click,
    a lost response, a refresh - returns the receipt written the first time and changes nothing.
    The unique index decides that, not a prior read, so two concurrent submissions cannot both
    write. The payment row is never updated or deleted afterwards.
    """
    now = db.utc_now()
    key = body["idempotencyKey"]
    existing = await database[PAYMENTS].find_one({"organizationId": org_id, "idempotencyKey": key})
    if existing:
        return existing, True
    plans = await plans_by_key(database)
    plan = plans.get(body["plan"])
    if plan is None:
        raise error(400, "UNKNOWN_PLAN", "Choose Basic, Mid or Max.")

    async def save(session):
        org = await database.organizations.find_one({"_id": org_id}, session=session)
        if not org:
            raise error(404, "WORKSPACE_NOT_FOUND", "Workspace not found.")
        zone = ZoneInfo((org.get("businessProfile") or {}).get("timezone") or "Asia/Kolkata")
        until = utc(datetime.combine(body["paidThrough"] + timedelta(days=1), time.min, tzinfo=zone))
        if until <= now:
            raise error(400, "PAID_THROUGH_PAST", "The paid-through date must include today or a future day.")
        current = org.get("saasSubscription") or {}
        current_until = current.get("paidUntil")
        if isinstance(current_until, datetime) and utc(current_until) > until:
            raise error(400, "WOULD_SHORTEN_TERM", "The paid-through date would shorten a confirmed subscription.")
        # The same renewal entered again from a fresh form (a new key) is still the same money.
        same = await database[PAYMENTS].find_one({
            "organizationId": org_id, "plan": body["plan"], "interval": body["interval"],
            "amountPaise": body["amountPaise"], "paidThrough": body["paidThrough"].isoformat()}, session=session)
        if same:
            return same, True
        before = {"plan": org.get("saasPlan"), "paidThrough": paid_through_date(org),
                  "interval": current.get("interval"), "limits": org.get("saasLimits")}
        limits = effective_limits(plan, org)
        document = {
            "organizationId": org_id, "idempotencyKey": key,
            "receiptNumber": f"VSR-{now:%Y%m%d}-{secrets.token_hex(3).upper()}",
            "plan": body["plan"], "interval": body["interval"], "amountPaise": body["amountPaise"],
            "mode": body["mode"], "reference": body.get("reference") or None,
            "paidThrough": body["paidThrough"].isoformat(), "paidUntil": until,
            "previousPaidThrough": before["paidThrough"], "limits": limits,
            "recordedBy": actor.user_id, "recordedByName": actor.user.get("name") or actor.user.get("email"),
            "recordedAt": now,
        }
        await database[PAYMENTS].insert_one(document, session=session)
        changes: dict[str, Any] = {"$set": {
            "saasManaged": True, "saasPlan": body["plan"], "saasLimits": limits,
            "saasSubscription": {"interval": body["interval"], "amountPaise": body["amountPaise"], "paidUntil": until},
            "updatedAt": now}, "$inc": {"saasRevision": 1}}
        requested = org.get("saasPlanRequest") or {}
        if requested.get("plan") == body["plan"]:
            changes["$unset"] = {"saasPlanRequest": ""}
        await database.organizations.update_one({"_id": org_id}, changes, session=session)
        after = {"plan": body["plan"], "paidThrough": document["paidThrough"], "interval": body["interval"], "limits": limits}
        await audit(database, actor=actor, action="subscription.payment_recorded", target_type="workspace",
                    target_id=org_id, organization_id=org_id, before=before, after=after,
                    summary=f"Recorded {document['receiptNumber']} through {document['paidThrough']}", session=session)
        await database.auditlogs.insert_one({
            "organizationId": org_id, "actorId": actor.user_id, "eventType": "SAAS_SUBSCRIPTION_RECORDED",
            "outcome": "success", "createdAt": now,
            "metadata": {"plan": body["plan"], "interval": body["interval"], "amountPaise": body["amountPaise"],
                         "paidUntil": until, "limits": limits, "receiptNumber": document["receiptNumber"]},
        }, session=session)
        return document, False

    try:
        return await atomic(save)
    except DuplicateKeyError:
        # Lost the race to a concurrent submission of the same attempt: answer with its receipt.
        existing = await database[PAYMENTS].find_one({"organizationId": org_id, "idempotencyKey": key})
        if existing:
            return existing, True
        raise


async def change_plan(database, org_id: ObjectId, plan_key: str, actor) -> dict:
    """Moves a workspace to another plan without touching its term. Records are never removed."""
    plans = await plans_by_key(database)
    plan = plans.get(plan_key)
    if plan is None:
        raise error(400, "UNKNOWN_PLAN", "Choose Basic, Mid or Max.")
    now = db.utc_now()

    async def save(session):
        org = await database.organizations.find_one({"_id": org_id}, session=session)
        if not org:
            raise error(404, "WORKSPACE_NOT_FOUND", "Workspace not found.")
        before = {"plan": org.get("saasPlan"), "limits": org.get("saasLimits"),
                  "features": enabled_keys(resolve_workspace(org, plans.get(org.get("saasPlan"))))}
        limits = effective_limits(plan, org)
        await database.organizations.update_one({"_id": org_id}, {
            "$set": {"saasManaged": True, "saasPlan": plan_key, "saasLimits": limits, "updatedAt": now},
            "$inc": {"saasRevision": 1}}, session=session)
        after_org = {**org, "saasPlan": plan_key}
        after = {"plan": plan_key, "limits": limits, "features": enabled_keys(resolve_workspace(after_org, plan))}
        await audit(database, actor=actor, action="workspace.plan_changed", target_type="workspace",
                    target_id=org_id, organization_id=org_id, before=before, after=after,
                    summary=f"Moved to {plan['name']}", session=session)
        return after

    return await atomic(save)
