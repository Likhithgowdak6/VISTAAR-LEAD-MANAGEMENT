"""
How an automatic follow-up can reach this customer right now, if it can at all.

A follow-up is a message the customer did not just ask for, so the answer differs by number. A
QR-linked phone sends ordinary text. A number on Meta's official API sends ordinary text only within
24 hours of the customer's last message; after that it has to be a template Meta has approved, and
without one the honest outcome is to send nothing and say why.

WHICH TEMPLATE. The workspace's own approved text template with "follow_up" or "followup" in its
name. Naming it is how the owner says "this is the one"; picking any approved template would sooner
or later chase a customer with an invoice notice.
"""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from typing import Any, NamedTuple

from app import db
from app.cloud_templates import parameter_count, supported_components
from app.silence_schedule import REPLY_WINDOW, REPLY_WINDOW_CUTOFF

FOLLOW_UP_TEMPLATE_NAME = re.compile(r"follow[\s_-]?up", re.IGNORECASE)
_PLACEHOLDER = re.compile(r"\{\{\s*(\d+)\s*\}\}")


class FollowUpChannel(NamedTuple):
    # Why nothing can be sent, or None when it can.
    blocked: str | None = None
    # {"payload": ..., "preview": ...} when only a template may be sent.
    template: dict[str, Any] | None = None


def _utc(value: Any) -> datetime | None:
    if not isinstance(value, datetime):
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def reply_window_open(conversation: dict[str, Any], now: datetime) -> bool:
    last_inbound = _utc(conversation.get("lastInboundAt"))
    return last_inbound is not None and now < last_inbound + REPLY_WINDOW - REPLY_WINDOW_CUTOFF


def _first_name(display_name: Any) -> str:
    """Only something that looks like a name. "WhatsApp Lead" and a bare number are not."""
    first = str(display_name or "").strip().split(" ")[0]
    return first if re.fullmatch(r"[^\W\d_]{2,30}", first) and first.lower() != "whatsapp" else "there"


async def find_follow_up_template(conversation: dict[str, Any]) -> dict[str, Any] | None:
    """The approved follow-up template for this number, filled in, or None."""
    cursor = db.get_database()["whatsapptemplates"].find({
        "organizationId": conversation.get("organizationId"),
        "whatsappAccountId": conversation.get("whatsappAccountId"),
        "status": "APPROVED",
    })
    usable = [
        template for template in await cursor.to_list(length=200)
        if FOLLOW_UP_TEMPLATE_NAME.search(str(template.get("name") or ""))
        and supported_components(template.get("components"))
        # One placeholder is the customer's name. More than that is something we would be guessing.
        and parameter_count(template.get("bodyText")) <= 1
        and parameter_count(template.get("headerText")) == 0
    ]
    if not usable:
        return None

    usable.sort(key=lambda t: (not str(t.get("language") or "").lower().startswith("en"), str(t.get("name"))))
    chosen = usable[0]
    name = _first_name(conversation.get("displayName"))
    body_parameters = [name] * parameter_count(chosen.get("bodyText"))
    body = _PLACEHOLDER.sub(name, chosen.get("bodyText") or "")
    return {
        "payload": {"name": chosen["name"], "language": chosen["language"],
                    "bodyParameters": body_parameters, "headerParameters": []},
        "preview": "\n\n".join(part for part in (chosen.get("headerText"), body) if part),
    }


async def find_account(conversation: dict[str, Any]) -> dict[str, Any] | None:
    account_id = conversation.get("whatsappAccountId")
    if account_id is None:
        return None
    return await db.get_database()["whatsappaccounts"].find_one(
        {"_id": account_id, "organizationId": conversation.get("organizationId")}, {"provider": 1, "status": 1},
    )


async def resolve_follow_up_channel(conversation: dict[str, Any], now: datetime) -> FollowUpChannel:
    """Asked immediately before anything is written, so it describes this moment and not the plan."""
    account = await find_account(conversation)
    if not account or account.get("status") != "active":
        return FollowUpChannel(blocked="whatsapp_disconnected")
    if account.get("provider") != "cloud" or reply_window_open(conversation, now):
        return FollowUpChannel()

    template = await find_follow_up_template(conversation)
    return FollowUpChannel(template=template) if template else FollowUpChannel(blocked="no_approved_template")
