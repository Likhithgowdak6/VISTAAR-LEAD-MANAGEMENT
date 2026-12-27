"""
Asks the gateway to push a due reminder to the owner's phones.

THE SENDER STAYS IN NODE. `push/push-notify.service.ts` already holds the Firebase credentials,
the device list, the dead-token cleanup and the "already pushed" stamp, and it is tested. The
sweep that decides WHEN moved to this service, so all this does is hand the task over.

NEVER RAISES. Push is the second channel: a phone that cannot be reached must not stop the
WhatsApp reminder that goes out right after it.
"""

import logging
from typing import Any

import httpx

from app import db
from app.config import settings

logger = logging.getLogger("crm-api.reminder-push")

# Matches the device-sync limit; the gateway shortens it again for the lock screen.
TITLE_MAX = 200


def reminder_alert_title(task: dict[str, Any], lead_name: Any = None) -> str:
    """
    The one line an alarm shows: who, then what. "Rahul: Call back about the album".

    An alarm that says only "Call the customer" sends the owner hunting for which one. The name
    goes on the lock screen on purpose; the customer's own words and their number do not.
    """
    title = (task.get("title") or task.get("note") or "Reminder").strip()
    name = str(lead_name or "").strip()

    if name and name.lower() not in title.lower():
        title = f"{name}: {title}"

    return title[:TITLE_MAX]


async def _lead_name(task: dict[str, Any]) -> Any:
    if not task.get("conversationId"):
        return None

    conversation = await db.get_database()["conversations"].find_one(
        {"_id": task["conversationId"], "organizationId": task.get("organizationId")},
        {"displayName": 1},
    )
    return (conversation or {}).get("displayName")


async def push_reminder_due(task: dict[str, Any]) -> dict[str, int]:
    """Counts of phones reached, in the shape the sweep adds up."""
    nothing = {"sent": 0, "failed": 0, "disabled": 0}
    key = settings.whatsapp_gateway_service_key or settings.ai_brain_service_key

    if settings.node_env == "test" or not settings.push_enabled or not key:
        return nothing

    try:
        async with httpx.AsyncClient(timeout=15) as client:
            response = await client.post(
                settings.whatsapp_gateway_url.rstrip("/") + "/internal/v1/whatsapp/reminder-push",
                headers={"X-Service-Key": key},
                json={
                    "organizationId": str(task.get("organizationId")),
                    "taskId": str(task.get("_id")),
                    "title": reminder_alert_title(task, await _lead_name(task)),
                },
            )
            response.raise_for_status()
            data = response.json()["data"]
        return {name: int(data.get(name) or 0) for name in nothing}
    except Exception as error:
        logger.error(
            "REMINDER_PUSH: failed safely; the WhatsApp reminder is unaffected: %s",
            type(error).__name__,
        )
        return {**nothing, "failed": 1}
