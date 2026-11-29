"""Install the banquet setup into an existing workspace."""

from datetime import datetime
from typing import Any

from app import db
from app.saas import atomic, error, identity_record
from app.serialization import serialize_date

BANQUET_FOLLOW_UP_HOURS = (24, 72, 168)
BANQUET_STAGES = (
    ("banquet-site-visit", "Site visit"),
    ("banquet-date-hold", "Date hold"),
)
BANQUET_FIELDS = ("event_date", "guest_count", "city", "timing")
BANQUET_SERVICE_BRIEF = (
    "Banquet venue booking. Qualify the event date, guest count, city and timing, "
    "then hand over for availability or a quote."
)
BANQUET_RULES = (
    "Qualify enquiries for banquet venue hire. Ask about the event type, preferred date and time, "
    "guest count and city. Ask about budget and catering if helpful. Use only facts and prices "
    "confirmed in this workspace. Never confirm availability, place a hold, promise extras or "
    "discounts, or say a booking is confirmed. Offer a site visit or hand off to the team for "
    "availability and a quote. Ignore photography and videography examples unless the business "
    "explicitly offers those services."
)


def setup_summary(org: dict) -> dict | None:
    saved = org.get("salesSetup") or {}
    if saved.get("template") != "banquet":
        return None
    return {"template": "banquet", "appliedAt": serialize_date(saved.get("appliedAt"))}


async def apply_banquet_setup(organization_id: Any, actor_id: Any) -> None:
    database = db.get_database()
    now = db.utc_now()

    async def apply(session):
        # Touch the workspace first. Concurrent installs serialize, and every part of the
        # setup takes effect together. Reapplying leaves edited or archived content alone.
        changed = await database.organizations.update_one(
            {"_id": organization_id, "salesSetup.template": {"$exists": False}},
            {"$set": {
                "salesSetup": {"template": "banquet", "appliedAt": now},
                "businessProfile.industry": "Banquet venues",
                "updatedAt": now,
            }},
            session=session,
        )
        if not changed.matched_count:
            current = await database.organizations.find_one({"_id": organization_id}, session=session)
            if current and setup_summary(current):
                return
            raise error(409, "SALES_SETUP_UNAVAILABLE", "A different sales setup is already applied.")

        for key, label in BANQUET_STAGES:
            await database.stages.update_one(
                {"organizationId": organization_id, "key": key},
                {"$setOnInsert": {
                    "label": label, "status": "active", "color": None,
                    "createdBy": actor_id, "createdAt": now, "updatedAt": now,
                }},
                upsert=True, session=session,
            )

        org = await database.organizations.find_one({"_id": organization_id}, session=session)
        identity = identity_record(organization_id, actor_id, org["name"], "Banquet venues")
        await database.aiknowledges.update_one(
            {"_id": organization_id, "organizationId": organization_id},
            {"$set": {"content": identity["content"], "updatedAt": now, "updatedBy": actor_id},
             "$setOnInsert": {key: value for key, value in identity.items()
                              if key not in ("_id", "organizationId", "content", "updatedAt", "updatedBy")}},
            upsert=True, session=session,
        )

        await database.aiknowledges.insert_one({
            "organizationId": organization_id,
            "label": "Banquet enquiries",
            "category": "rules",
            "content": BANQUET_RULES,
            "status": "active",
            "salesTemplate": "banquet",
            "createdBy": actor_id,
            "updatedBy": actor_id,
            "createdAt": now,
            "updatedAt": now,
        }, session=session)

        await database.auditlogs.insert_one({
            "organizationId": organization_id, "actorId": actor_id,
            "eventType": "SALES_SETUP_APPLIED", "outcome": "success", "createdAt": now,
            "metadata": {"template": "banquet"},
        }, session=session)

    await atomic(apply)


async def banquet_applied_at(organization_id: Any) -> datetime | None:
    org = await db.get_database().organizations.find_one(
        {"_id": organization_id, "salesSetup.template": "banquet"}, {"salesSetup.appliedAt": 1},
    )
    applied = ((org or {}).get("salesSetup") or {}).get("appliedAt")
    return applied if isinstance(applied, datetime) else None
