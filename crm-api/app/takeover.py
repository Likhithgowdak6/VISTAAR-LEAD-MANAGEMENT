"""Explicit, scoped staff handovers. A timer never replays an earlier reply."""
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from app import db
from app.permissions import AI_AUTOMATION_MANAGE, CONVERSATIONS_READ_ALL, resolve_user_permissions
from app.config import settings

STAFF = "You replied here, so the AI stepped back."
CANCELLED = (
    "automation_paused_before_send", "superseded_by_staff", "HUMAN_TAKEOVER",
    "superseded_by_inbound", "stale_ai_message_dropped", "recipient_opted_out", "lead_rejected_service",
)
SAFE_CODES = CANCELLED + ("window_closed", "media_missing", "no_recipient", "template_unsupported", "media_unsupported")


def deadline(now, duration):
    if duration == "manual":
        return None
    if duration in ("15", "30", "60"):
        return now + timedelta(minutes=int(duration))
    if duration != "next":
        raise ValueError("Unknown takeover interval")
    local = now.astimezone(ZoneInfo(settings.whatsapp_business_timezone))
    morning = (local + timedelta(days=1)).replace(hour=9, minute=0, second=0, microsecond=0)
    while morning.weekday() >= 5:
        morning += timedelta(days=1)
    return morning.astimezone(timezone.utc)


async def staff_sent(database, org, cid, now):
    scope = {"organizationId": org, "_id": cid, "optedOutAt": None, "salesRejectedAt": None,
             "$or": [{"aiAutomationEnabled": True}, {"aiAutomationPausedReason": STAFF}]}
    await database["conversations"].update_one(scope, {"$set": {
        "aiAutomationEnabled": False, "aiAutomationPausedReason": STAFF,
        "ownerLastTypedAt": now, "staffResume": None,
    }})
    await database["messages"].update_many(
        {"organizationId": org, "conversationId": cid, "direction": "out", "authoredBy": "ai",
         "status": {"$in": ["queued", "created", "failed"]}, "createdAt": {"$lte": now},
         "paymentContext": None},
        {"$set": {"status": "failed_permanent", "lastDeliveryError": "superseded_by_staff",
                  "nextAttemptAt": None, "statusUpdatedAt": now}})


async def resume_due():
    database = db.get_database()
    now = datetime.now(timezone.utc)
    due = {"staffResume.at": {"$lte": now, "$type": "date"}}
    async for row in database["conversations"].find(due, {"staffResume": 1, "organizationId": 1}).limit(100):
        plan = row["staffResume"]
        key = {"organizationId": row["organizationId"], "_id": row["_id"], "staffResume": plan}
        # A subsequent pause, takeover, opt-out, rejection or deletion invalidates the timer.
        scope = {**key, "aiAutomationEnabled": False, "aiAutomationPausedReason": STAFF,
                 "ownerLastTypedAt": plan["anchor"], "salesRejectedAt": None, "optedOutAt": None,
                 "deletedAt": None, "status": {"$nin": ["closed", "deleted", "archived"]}}
        actor = await database.users.find_one({"_id": plan["actor"], "organizationId": row["organizationId"], "status": "active"})
        permissions = resolve_user_permissions(actor or {})
        if AI_AUTOMATION_MANAGE not in permissions:
            await database["conversations"].update_one(key, {"$unset": {"staffResume": ""}})
            continue
        if CONVERSATIONS_READ_ALL not in permissions:
            scope["assignedTo"] = plan["actor"]
        result = await database["conversations"].update_one(scope, {"$set": {
            "aiAutomationEnabled": True, "aiAutomationPausedReason": None,
            "staffResume": None, "updatedAt": now,
        }})
        if not result.matched_count:
            await database["conversations"].update_one(key, {"$unset": {"staffResume": ""}})
