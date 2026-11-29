"""Workspace subscriptions and their shared monthly AI request counter."""

from contextvars import ContextVar
from datetime import datetime, timezone
from typing import Any

from bson import ObjectId
from pymongo.errors import DuplicateKeyError

from app import db
from app.features import is_catalog_plan
from app.saas import error
from app.sales_report import money_amount
from app.serialization import serialize_date

AI_USAGE = "saas_ai_usage"
authenticated_workspace: ContextVar[dict | None] = ContextVar("authenticated_workspace", default=None)


def utc(value: datetime) -> datetime:
    return value.astimezone(timezone.utc) if value.tzinfo else value.replace(tzinfo=timezone.utc)


def subscription_status(organization: dict, now: datetime) -> str:
    subscription = organization.get("saasSubscription")
    if not subscription:
        return "not_configured"

    until = subscription.get("paidUntil")
    return "active" if isinstance(until, datetime) and utc(until) > utc(now) else "expired"


def usage_key(organization_id: ObjectId, now: datetime) -> str:
    return f"{organization_id}:{utc(now):%Y-%m}"


async def quota_workspace(*, organization_id: Any = None, conversation_id: Any = None) -> dict | None:
    """Use verified request context or resolve a background job's tenant from stored data."""
    authenticated = authenticated_workspace.get()
    if authenticated is not None and (
        organization_id is None or str(authenticated["_id"]) == str(organization_id)
    ):
        return authenticated
    if not ObjectId.is_valid(str(organization_id)) and not ObjectId.is_valid(str(conversation_id)):
        return None

    database = db.get_database()
    if organization_id is None:
        conversation = await database.conversations.find_one(
            {"_id": ObjectId(str(conversation_id))}, {"organizationId": 1},
        )
        organization_id = (conversation or {}).get("organizationId")
    if not ObjectId.is_valid(str(organization_id)):
        return None
    return await database.organizations.find_one(
        {"_id": ObjectId(str(organization_id))}, {"saasSubscription": 1, "saasLimits": 1, "saasPlan": 1},
    )


async def reserve_ai_request(*, organization_id: Any = None, conversation_id: Any = None) -> None:
    """Reserve one attempted CRM AI request. Both backends use the same atomic counter."""
    workspace = await quota_workspace(organization_id=organization_id, conversation_id=conversation_id)
    if workspace is None:
        return
    now = db.utc_now()
    status = subscription_status(workspace, now)
    if status == "not_configured" and not is_catalog_plan(workspace.get("saasPlan")):
        return
    if status == "expired":
        raise error(403, "WORKSPACE_SUBSCRIPTION_EXPIRED", "Renew the workspace subscription to use AI.")

    limit = (workspace.get("saasLimits") or {}).get("aiRequests")
    if type(limit) is not int or limit < 1:
        raise error(403, "WORKSPACE_AI_LIMIT_REACHED", "This plan has no AI requests available.")

    collection = db.get_database()[AI_USAGE]
    query = {"_id": usage_key(workspace["_id"], now), "requests": {"$lt": limit}}
    increment = {"$inc": {"requests": 1}}
    try:
        # An upsert at the cap collides with the existing unique _id. A first-use race
        # can do the same, so retry once with a conditional update and no upsert.
        result = await collection.update_one(query, increment, upsert=True)
        admitted = result.matched_count or result.upserted_id is not None
    except DuplicateKeyError:
        admitted = (await collection.update_one(query, increment)).matched_count
    if not admitted:
        raise error(429, "WORKSPACE_AI_LIMIT_REACHED", "This workspace has used its monthly AI request allowance.")


async def subscription_summary(organization: dict, now: datetime) -> dict | None:
    stored = organization.get("saasSubscription")
    if not stored:
        return None

    usage = await db.get_database()[AI_USAGE].find_one({"_id": usage_key(organization["_id"], now)})
    return {
        "interval": stored.get("interval"),
        "amountPaise": stored.get("amountPaise"),
        "amount": money_amount(stored["amountPaise"]),
        "paidUntil": serialize_date(stored.get("paidUntil")),
        "aiRequestsUsed": (usage or {}).get("requests", 0),
        "aiRequestsLimit": (organization.get("saasLimits") or {}).get("aiRequests", 0),
        "usageMonth": utc(now).strftime("%Y-%m"),
    }
