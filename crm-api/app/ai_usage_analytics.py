"""
AI usage figures for the workspace's Analytics page and the platform admin's "AI Usage & Credits".

WHAT IS COUNTED, AND FROM WHERE - kept apart because they answer different questions:
  - TOKENS and REQUESTS come from `ai_usage_events`: one row per provider attempt, with the
    provider's own token report, normalized (ai_usage.py). Input already includes cached input,
    output already includes reasoning, total = input + output - so nothing is counted twice.
    An attempt whose provider reported no usage is counted as a request and flagged as missing
    usage; it is never counted as zero tokens.
  - CREDITS come from `ai_actions` (what a customer-facing action charged) and the ledger.
  - ACTIONS (drafts, summaries, replies...) are settled actions per feature: a draft the provider
    actually returned, not a click.

SCOPE. Only AI requests made through Vistaar, from the tracking start date (the first recorded
event). Nothing before credits existed is estimated backwards.

NEVER HERE: prompts, replies, conversation text, or any key. The events and actions hold none,
and nothing in this module reads a collection that does.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from bson import ObjectId

from app import ai_billing, db
from app.ai_billing_config import FEATURES, list_provider_rates, rate_for
from app.ai_usage import EVENTS

TOKEN_SUMS = ("inputTokens", "outputTokens", "totalTokens", "cachedInputTokens", "cacheWriteTokens", "reasoningTokens")

# The outcomes a customer recognises, each a settled action of one feature.
OUTCOMES = {
    "reply_suggestion": "draftsGenerated",
    "summary": "summaries",
    "lead_reply": "leadReplies",
    "lead_greeting": "greetings",
    "follow_up": "followUps",
    "assistant_question": "assistantAnswers",
    "owner_assistant": "ownerAnswers",
    "template_generation": "templatesGenerated",
    "proposal": "proposals",
}


def _database(database=None):
    return database if database is not None else db.get_database()


def _utc(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _token_group(key: Any) -> dict[str, Any]:
    group: dict[str, Any] = {"_id": key, "requests": {"$sum": 1}}
    for field in TOKEN_SUMS:
        group[field] = {"$sum": f"${field}"}
    group["usageMissing"] = {"$sum": {"$cond": [{"$eq": ["$usageReported", True]}, 0, 1]}}
    group["failedRequests"] = {"$sum": {"$cond": [{"$eq": ["$status", "ok"]}, 0, 1]}}
    return group


def _clean_totals(row: dict[str, Any] | None) -> dict[str, Any]:
    row = row or {}
    out = {field: int(row.get(field) or 0) for field in TOKEN_SUMS}
    out["requests"] = int(row.get("requests") or 0)
    out["usageMissing"] = int(row.get("usageMissing") or 0)
    out["failedRequests"] = int(row.get("failedRequests") or 0)
    return out


async def _event_breakdown(database, match: dict[str, Any], key: Any) -> list[dict[str, Any]]:
    rows = database[EVENTS].aggregate([{"$match": match}, {"$group": _token_group(key)}])
    return [row async for row in rows]


async def _action_breakdown(database, match: dict[str, Any], key: Any) -> list[dict[str, Any]]:
    rows = database[ai_billing.ACTIONS].aggregate([
        {"$match": {**match, "status": ai_billing.SETTLED}},
        {"$group": {"_id": key, "actions": {"$sum": 1}, "credits": {"$sum": "$charged"},
                    "freeCredits": {"$sum": "$reserved.free"}, "purchasedCredits": {"$sum": "$reserved.purchased"}}},
    ])
    return [row async for row in rows]


def _range_match(start: datetime | None, end: datetime | None) -> dict[str, Any]:
    window: dict[str, Any] = {}
    if start is not None:
        window["$gte"] = start
    if end is not None:
        window["$lt"] = end
    return {"createdAt": window} if window else {}


def month_start(now: datetime | None = None, time_zone: str | None = None) -> datetime:
    """The first instant of this month in the workspace's timezone (or the default one), as UTC."""
    from zoneinfo import ZoneInfo

    from app.config import settings

    zone = ZoneInfo(time_zone or settings.whatsapp_business_timezone)
    local = (now or datetime.now(timezone.utc)).astimezone(zone)
    return local.replace(day=1, hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)


async def _totals(database, event_match: dict[str, Any], action_match: dict[str, Any]) -> dict[str, Any]:
    tokens = await _event_breakdown(database, event_match, None)
    actions = await _action_breakdown(database, action_match, None)
    totals = _clean_totals(tokens[0] if tokens else None)
    totals["actions"] = int((actions[0] if actions else {}).get("actions") or 0)
    totals["credits"] = int((actions[0] if actions else {}).get("credits") or 0)
    return totals


async def tracking_started_at(database, organization_id: ObjectId | None = None) -> datetime | None:
    query = {"organizationId": organization_id} if organization_id is not None else {}
    first = await database[EVENTS].find_one(query, {"createdAt": 1}, sort=[("createdAt", 1)])
    return first.get("createdAt") if first else None


def _merge_feature_rows(tokens: list[dict[str, Any]], actions: list[dict[str, Any]]) -> list[dict[str, Any]]:
    merged: dict[str, dict[str, Any]] = {}
    for row in tokens:
        feature = row["_id"] or "unknown"
        merged[feature] = {"feature": feature, **_clean_totals(row), "actions": 0, "credits": 0}
    for row in actions:
        feature = row["_id"] or "unknown"
        entry = merged.setdefault(feature, {"feature": feature, **_clean_totals(None), "actions": 0, "credits": 0})
        entry["actions"] = int(row.get("actions") or 0)
        entry["credits"] = int(row.get("credits") or 0)
    for entry in merged.values():
        entry["label"] = FEATURES.get(entry["feature"], {}).get("label", entry["feature"].replace("_", " ").capitalize())
    return sorted(merged.values(), key=lambda entry: (-entry["totalTokens"], -entry["actions"], entry["feature"]))


async def workspace_usage(organization_id: ObjectId, *, start: datetime, end: datetime, database=None,
                          now: datetime | None = None, time_zone: str | None = None) -> dict[str, Any]:
    database = _database(database)
    org = {"organizationId": organization_id}
    month = month_start(now, time_zone)

    lifetime = await _totals(database, org, org)
    this_month = await _totals(database, {**org, **_range_match(month, None)}, {**org, **_range_match(month, None)})
    in_range_events = {**org, **_range_match(start, end)}
    in_range_actions = {**org, **_range_match(start, end)}
    range_totals = await _totals(database, in_range_events, in_range_actions)

    by_feature = _merge_feature_rows(await _event_breakdown(database, in_range_events, "$feature"),
                                     await _action_breakdown(database, in_range_actions, "$feature"))
    by_provider = [{"provider": row["_id"] or "unknown", **_clean_totals(row)}
                   for row in await _event_breakdown(database, in_range_events, "$provider")]
    by_model = [{"provider": row["_id"]["provider"] or "unknown", "model": row["_id"]["model"] or "unknown",
                 **_clean_totals(row)}
                for row in await _event_breakdown(database, in_range_events, {"provider": "$provider", "model": "$model"})]
    by_mode = [{"billingMode": row["_id"] or "unknown", **_clean_totals(row)}
               for row in await _event_breakdown(database, in_range_events, "$billingMode")]
    outcomes = {name: 0 for name in OUTCOMES.values()}
    for entry in by_feature:
        if entry["feature"] in OUTCOMES:
            outcomes[OUTCOMES[entry["feature"]]] = entry["actions"]

    by_provider.sort(key=lambda row: -row["totalTokens"])
    by_model.sort(key=lambda row: -row["totalTokens"])
    return {
        "trackingStartedAt": await tracking_started_at(database, organization_id),
        "lifetime": lifetime,
        "thisMonth": {**this_month, "from": month},
        "range": {"from": start, "to": end, "totals": range_totals, "byFeature": by_feature,
                  "byProvider": by_provider, "byModel": by_model, "byMode": by_mode, "outcomes": outcomes},
    }


# ---------------------------------------------------------------------------------------------
# Cost - managed requests only, and always labelled with where the number came from
# ---------------------------------------------------------------------------------------------

def estimate_cost(rate: dict[str, Any], tokens: dict[str, Any]) -> float:
    """
    Provider cost of a token mix at one rate, in the rate's currency.

    Cached input is billed at the cached rate and cache writes at the write rate when the rate
    defines them, the rest of the input at the input rate. Output already contains reasoning.
    """
    per = 1_000_000
    input_tokens = int(tokens.get("inputTokens") or 0)
    cached = int(tokens.get("cachedInputTokens") or 0)
    writes = int(tokens.get("cacheWriteTokens") or 0)
    output = int(tokens.get("outputTokens") or 0)
    plain = max(input_tokens - cached - writes, 0)
    input_rate = float(rate.get("inputPerMTok") or 0)
    cost = plain * input_rate / per
    cost += cached * float(rate.get("cachedInputPerMTok") if rate.get("cachedInputPerMTok") is not None else input_rate) / per
    cost += writes * float(rate.get("cacheWritePerMTok") if rate.get("cacheWritePerMTok") is not None else input_rate) / per
    cost += output * float(rate.get("outputPerMTok") or 0) / per
    return cost


def _empty_cost() -> dict[str, Any]:
    return {"reported": {}, "estimated": {}, "unavailable": 0, "unpriced": set()}


def _cost_out(bucket: dict[str, Any]) -> dict[str, Any]:
    return {
        "providerReported": [{"currency": currency, "amount": round(amount, 6)}
                             for currency, amount in bucket["reported"].items()],
        "estimated": [{"currency": currency, "amount": round(amount, 6)} for currency, amount in bucket["estimated"].items()],
        "unavailableRequests": bucket["unavailable"],
        "unpricedModels": sorted(bucket["unpriced"]),
    }


async def _managed_cost_buckets(database, match: dict[str, Any], *, by_workspace: bool) -> tuple[dict, dict]:
    rates = await list_provider_rates(database=database)
    key: dict[str, Any] = {"provider": "$provider", "model": "$model",
                           "day": {"$dateToString": {"format": "%Y-%m-%d", "date": "$createdAt"}},
                           "reported": {"$cond": [{"$gt": ["$providerCost.amount", None]}, True, False]}}
    if by_workspace:
        key["organizationId"] = "$organizationId"
    rows = database[EVENTS].aggregate([
        {"$match": {**match, "billingMode": ai_billing.MANAGED}},
        {"$group": {
            "_id": key,
            "requests": {"$sum": 1}, "reportedCost": {"$sum": "$providerCost.amount"},
            "usageMissing": {"$sum": {"$cond": [{"$eq": ["$usageReported", True]}, 0, 1]}},
            **{field: {"$sum": f"${field}"} for field in TOKEN_SUMS},
        }},
    ])
    total = _empty_cost()
    per_workspace: dict[Any, dict[str, Any]] = {}
    async for row in rows:
        group = row["_id"]
        buckets = [total]
        if by_workspace:
            buckets.append(per_workspace.setdefault(group.get("organizationId"), _empty_cost()))
        if group.get("reported"):
            for bucket in buckets:
                bucket["reported"]["USD"] = bucket["reported"].get("USD", 0.0) + float(row.get("reportedCost") or 0)
            continue
        day = datetime.strptime(group["day"], "%Y-%m-%d").replace(tzinfo=timezone.utc) + timedelta(hours=23, minutes=59)
        rate = rate_for(rates, group.get("provider"), group.get("model"), day)
        priced_requests = int(row.get("requests") or 0) - int(row.get("usageMissing") or 0)
        for bucket in buckets:
            if rate is None:
                bucket["unavailable"] += int(row.get("requests") or 0)
                bucket["unpriced"].add(f"{group.get('provider')}/{group.get('model')}")
                continue
            bucket["unavailable"] += int(row.get("usageMissing") or 0)
            if priced_requests > 0:
                bucket["estimated"][rate["currency"]] = (bucket["estimated"].get(rate["currency"], 0.0)
                                                         + estimate_cost(rate, row))
    return total, per_workspace


async def managed_cost(database, match: dict[str, Any]) -> dict[str, Any]:
    """
    Vistaar's own provider cost for managed requests in `match`. Customer-key requests are
    excluded by construction - their cost is on the customer's own provider bill.

    Three buckets, never blended into one unlabelled number:
      providerReported  the provider said what it charged (OpenRouter does)
      estimated         tokens x the configured rate in force that day
      unavailable       neither: no rate configured for that model, or no usage reported
    """
    total, _ = await _managed_cost_buckets(database, match, by_workspace=False)
    return _cost_out(total)


async def managed_cost_by_workspace(database, match: dict[str, Any]) -> dict[Any, dict[str, Any]]:
    """The same three buckets, per workspace, from one aggregation."""
    _, per_workspace = await _managed_cost_buckets(database, match, by_workspace=True)
    return {oid: _cost_out(bucket) for oid, bucket in per_workspace.items()}


# ---------------------------------------------------------------------------------------------
# Platform
# ---------------------------------------------------------------------------------------------

def platform_match(*, organization_id: ObjectId | None, start: datetime | None, end: datetime | None,
                   feature: str | None, provider: str | None, model: str | None, mode: str | None) -> tuple[dict, dict]:
    """(events match, actions match) for the operator's filters."""
    events: dict[str, Any] = {**_range_match(start, end)}
    actions: dict[str, Any] = {**_range_match(start, end)}
    if organization_id is not None:
        events["organizationId"] = actions["organizationId"] = organization_id
    else:
        events["organizationId"] = {"$ne": None}
    if feature:
        events["feature"] = actions["feature"] = feature
    if mode:
        events["billingMode"] = actions["mode"] = mode
    if provider:
        events["provider"] = provider
    if model:
        events["model"] = model
    return events, actions


async def platform_overview(*, organization_id: ObjectId | None, start: datetime | None, end: datetime | None,
                            feature: str | None = None, provider: str | None = None, model: str | None = None,
                            mode: str | None = None, database=None) -> dict[str, Any]:
    database = _database(database)
    events, actions = platform_match(organization_id=organization_id, start=start, end=end, feature=feature,
                                     provider=provider, model=model, mode=mode)
    # Provider and model filters narrow tokens; credits are per action, which has no single model.
    credits_note = None if not (provider or model) else "Credits are per action and are not split by provider or model."
    totals = await _totals(database, events, actions)
    by_workspace_tokens = {row["_id"]: row for row in await _event_breakdown(database, events, "$organizationId")}
    by_workspace_mode: dict[Any, dict[str, Any]] = {}
    for row in await _event_breakdown(database, events, {"organizationId": "$organizationId", "mode": "$billingMode"}):
        by_workspace_mode.setdefault(row["_id"].get("organizationId"), {})[row["_id"].get("mode")] = row
    by_workspace_actions = {row["_id"]: row for row in await _action_breakdown(database, actions, "$organizationId")}
    ids = {oid for oid in set(by_workspace_tokens) | set(by_workspace_actions) if oid is not None}
    if organization_id is None and not (feature or provider or model or mode):
        # Every workspace on credits is listed - a pilot workspace that has not used AI yet still
        # shows its grant and balance - not only the ones with usage in the range.
        ids |= {row["_id"] async for row in database[ai_billing.ACCOUNTS].find(
            {"metering": ai_billing.METERED}, {"_id": 1}).limit(500)}
    elif organization_id is not None:
        ids.add(organization_id)
    workspace_ids = list(ids)
    names = {row["_id"]: row.get("name") async for row in database.organizations.find(
        {"_id": {"$in": workspace_ids}}, {"name": 1})}
    accounts = {row["_id"]: row async for row in database[ai_billing.ACCOUNTS].find({"_id": {"$in": workspace_ids}})}
    # Free credits ever granted (welcome + operator grants), all-time: a grant has no date range.
    granted = {row["_id"]: int(row.get("free") or 0) async for row in database[ai_billing.LEDGER].aggregate([
        {"$match": {"organizationId": {"$in": workspace_ids}, "status": "applied",
                    "type": {"$in": ["welcome_grant", "operator_grant"]}}},
        {"$group": {"_id": "$organizationId", "free": {"$sum": "$free"}}},
    ])}
    costs = await managed_cost_by_workspace(database, events)
    by_workspace = []
    for oid in workspace_ids:
        token_row = by_workspace_tokens.get(oid)
        action_row = by_workspace_actions.get(oid) or {}
        modes = by_workspace_mode.get(oid, {})
        account = accounts.get(oid) or ai_billing.default_account(oid)
        by_workspace.append({
            "organizationId": str(oid), "name": names.get(oid) or "Unknown workspace",
            **_clean_totals(token_row), "actions": int(action_row.get("actions") or 0),
            "credits": int(action_row.get("credits") or 0),
            # Kept apart so customer-key traffic never reads as Vistaar's cost.
            "managed": _clean_totals(modes.get(ai_billing.MANAGED)),
            "customerKey": _clean_totals(modes.get(ai_billing.BYOK)),
            "metering": account.get("metering"), "mode": account.get("mode"),
            "freeGranted": granted.get(oid, 0), "balance": ai_billing.available(account),
            "managedCost": costs.get(oid) or _cost_out(_empty_cost()),
        })
    by_workspace.sort(key=lambda row: (-row["totalTokens"], -row["credits"], row["name"]))
    return {
        "trackingStartedAt": await tracking_started_at(database),
        "totals": totals,
        "creditsNote": credits_note,
        "byWorkspace": by_workspace[:200],
        "byFeature": _merge_feature_rows(await _event_breakdown(database, events, "$feature"),
                                         await _action_breakdown(database, actions, "$feature")),
        "byProvider": sorted(({"provider": row["_id"] or "unknown", **_clean_totals(row)}
                              for row in await _event_breakdown(database, events, "$provider")),
                             key=lambda row: -row["totalTokens"]),
        "byModel": sorted(({"provider": row["_id"]["provider"] or "unknown", "model": row["_id"]["model"] or "unknown",
                            **_clean_totals(row)}
                           for row in await _event_breakdown(database, events, {"provider": "$provider", "model": "$model"})),
                          key=lambda row: -row["totalTokens"]),
        "byMode": [{"billingMode": row["_id"] or "unknown", **_clean_totals(row)}
                   for row in await _event_breakdown(database, events, "$billingMode")],
        "managedCost": await managed_cost(database, events),
    }


async def workspace_detail(organization_id: ObjectId, *, start: datetime | None, end: datetime | None,
                           database=None) -> dict[str, Any]:
    """Everything an operator needs about one workspace's AI, with no content in any of it."""
    from app.ai_credit_topups import ORDERS, PAID, serialize_order
    from app.ai_provider_keys import get_key_record, serialize_key

    database = _database(database)
    account = await ai_billing.get_account(organization_id, database=database)
    events, actions = platform_match(organization_id=organization_id, start=start, end=end, feature=None,
                                     provider=None, model=None, mode=None)
    ledger_totals: dict[str, dict[str, int]] = {}
    async for row in database[ai_billing.LEDGER].aggregate([
        {"$match": {"organizationId": organization_id, "status": "applied"}},
        {"$group": {"_id": "$type", "credits": {"$sum": "$credits"}, "free": {"$sum": "$free"},
                    "purchased": {"$sum": "$purchased"}, "rows": {"$sum": 1}}},
    ]):
        ledger_totals[row["_id"]] = {"credits": int(row.get("credits") or 0), "free": int(row.get("free") or 0),
                                     "purchased": int(row.get("purchased") or 0), "rows": int(row.get("rows") or 0)}
    spent = await _action_breakdown(database, {"organizationId": organization_id}, None)
    spent_row = spent[0] if spent else {}
    free_granted = sum(ledger_totals.get(kind, {}).get("free", 0) for kind in ("welcome_grant", "operator_grant"))
    purchased = ledger_totals.get("topup", {}).get("purchased", 0)
    now = db.utc_now()
    unresolved = await database[ai_billing.ACTIONS].count_documents(
        {"organizationId": organization_id, "status": ai_billing.OPEN, "expiresAt": {"$lte": now}})
    open_now = await database[ai_billing.ACTIONS].count_documents(
        {"organizationId": organization_id, "status": ai_billing.OPEN})
    missing_usage = await database[EVENTS].count_documents({**events, "usageReported": {"$ne": True}})
    ledger_rows = [row async for row in database[ai_billing.LEDGER].find(
        # _id breaks ties: a hold and its charge can share a millisecond, and must still read in order.
        {"organizationId": organization_id, "status": "applied"}).sort([("createdAt", -1), ("_id", -1)]).limit(100)]
    orders = [row async for row in database[ORDERS].find(
        {"organizationId": organization_id, "status": PAID}).sort("paidAt", -1).limit(50)]
    organization = await database.organizations.find_one({"_id": organization_id}, {"name": 1, "createdAt": 1})
    return {
        "organizationId": str(organization_id),
        "name": (organization or {}).get("name") or "Unknown workspace",
        "account": serialize_account(account),
        "key": serialize_key(await get_key_record(organization_id, database=database)),
        "usage": await _totals(database, events, actions),
        "byMode": [{"billingMode": row["_id"] or "unknown", **_clean_totals(row)}
                   for row in await _event_breakdown(database, events, "$billingMode")],
        "byFeature": _merge_feature_rows(await _event_breakdown(database, events, "$feature"),
                                         await _action_breakdown(database, actions, "$feature")),
        "credits": {
            "freeGranted": free_granted,
            "freeSpent": int(spent_row.get("freeCredits") or 0),
            "purchased": purchased,
            "purchasedSpent": int(spent_row.get("purchasedCredits") or 0),
            "refundedOrDisputed": -sum(ledger_totals.get(kind, {}).get("credits", 0)
                                       for kind in ("refund", "dispute", "dispute_won")),
            "byType": ledger_totals,
        },
        "managedCost": await managed_cost(database, events),
        "health": {"missingUsageRequests": missing_usage, "unresolvedReservations": unresolved,
                   "openActions": open_now},
        "ledger": [serialize_ledger_row(row) for row in ledger_rows],
        "topups": [serialize_order(row) for row in orders],
    }


def serialize_account(account: dict[str, Any]) -> dict[str, Any]:
    return {
        "metering": account.get("metering"), "mode": account.get("mode"),
        "free": int(account.get("free") or 0), "purchased": int(account.get("purchased") or 0),
        "balance": ai_billing.available(account),
        "automationLimit": account.get("automationLimit"),
        "automationUsed": ai_billing.automation_used(account),
        "welcomeGrant": account.get("welcomeGrant"),
        "createdAt": account.get("createdAt"), "stored": bool(account.get("stored")),
    }


LEDGER_LABELS = {
    "welcome_grant": "Welcome credits", "operator_grant": "Credits granted by Aiware Os",
    "operator_adjustment": "Correction by Aiware Os", "reserve": "Held for an AI action",
    "release": "Hold released", "charge": "AI action charged", "topup": "Credits purchased",
    "refund": "Refund", "dispute": "Chargeback opened", "dispute_won": "Chargeback won",
}


def _balance_total(value: Any) -> int | None:
    """The ledger stores the balance after a row per bucket; screens show the total."""
    if isinstance(value, dict):
        return int(value.get("free") or 0) + int(value.get("purchased") or 0)
    return int(value) if isinstance(value, (int, float)) else None


def serialize_ledger_row(row: dict[str, Any]) -> dict[str, Any]:
    kind = row.get("type")
    feature = row.get("feature")
    return {
        "id": str(row["_id"]), "type": kind, "label": LEDGER_LABELS.get(kind, kind),
        "feature": feature, "featureLabel": FEATURES.get(feature, {}).get("label") if feature else None,
        "credits": int(row.get("credits") or 0), "charged": row.get("charged"),
        "balanceAfter": _balance_total(row.get("balanceAfter")), "createdAt": row.get("createdAt"),
        "note": row.get("note"), "orderId": str(row["orderId"]) if isinstance(row.get("orderId"), ObjectId) else None,
    }


async def measured_averages(*, provider: str, model: str, feature: str | None, database=None,
                            minimum_actions: int = 20) -> dict[str, Any]:
    """
    Typical tokens per settled action for the calculator, from real managed traffic. Returned
    only with enough actions behind it to mean something; otherwise the operator types their own.
    """
    database = _database(database)
    match: dict[str, Any] = {"provider": provider, "model": model, "usageReported": True, "actionId": {"$ne": None}}
    if feature:
        match["feature"] = feature
    rows = database[EVENTS].aggregate([
        {"$match": match},
        {"$group": {"_id": "$actionId", "input": {"$sum": "$inputTokens"}, "output": {"$sum": "$outputTokens"},
                    "cached": {"$sum": "$cachedInputTokens"}, "requests": {"$sum": 1}}},
        {"$group": {"_id": None, "actions": {"$sum": 1}, "input": {"$avg": "$input"}, "output": {"$avg": "$output"},
                    "cached": {"$avg": "$cached"}, "requests": {"$avg": "$requests"}}},
    ])
    found = [row async for row in rows]
    row = found[0] if found else {}
    actions = int(row.get("actions") or 0)
    enough = actions >= minimum_actions
    return {
        "actions": actions, "enough": enough, "minimumActions": minimum_actions,
        "inputTokens": round(row.get("input") or 0) if enough else None,
        "outputTokens": round(row.get("output") or 0) if enough else None,
        "cachedInputTokens": round(row.get("cached") or 0) if enough else None,
        "requestsPerAction": round(float(row.get("requests") or 0), 2) if enough else None,
    }
