"""
What the AI is doing on one conversation, and why it is waiting, in words for staff.

Built from what the workers already record - the turn state Node keeps for the last inbound message
(`aiTurn`), the state the follow-up sweep keeps (`followUp`), and the delivery status of the
messages themselves. The next follow-up is worked out by the same function the sweep uses, so the
time shown here is the time it will act on.

Every code either side can store has a sentence below; contract-fixtures/ai-turn-reasons.json is the
shared list, and the tests fail when one is missing.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from app import db
from app.config import settings
from app.conversations_repository import ACTIVE_PIPELINE_STAGES, is_genuine_enquiry
from app.follow_up_channel import find_account, find_follow_up_template
from app.follow_up_reasons import follow_up_reason_text
from app.nurture_sweep import FOLLOW_UPS_FEATURE, follow_up_schedule, is_banquet_lead
from app.features import workspace_feature_enabled
from app.sales_setup import banquet_applied_at
from app.serialization import serialize_date
from app.silence_schedule import decide_silence_follow_up

TURN_REASONS: dict[str, str] = {
    # Waiting for a person
    "awaiting_approval": "A drafted reply is waiting for your approval.",
    "escalated": "This one needs a person. The AI handed it to you.",
    "ai_paused_for_workspace": "AI is paused for this workspace. Check credits or the AI key in Settings.",
    "automation_off": "The AI is switched off for this conversation.",
    "endless_chat": "The AI stopped because this chat was going round in circles, usually with another chatbot. "
                    "If this is a real customer, turn the AI back on.",
    # Nothing was owed
    "ai_mode_off": "The AI is switched off for this conversation.",
    "brain_disabled": "AI replies are switched off.",
    "whatsapp_locked": "WhatsApp is not included in the current plan.",
    "unsupported_channel": "The AI does not reply on this channel.",
    "opted_out": "They asked not to be messaged.",
    "conversation_deleted": "This conversation was deleted.",
    "overtaken": "They wrote again, so the AI is answering the newer message.",
    "answered_by_staff": "A colleague already replied.",
    "no_reply_needed": "The AI read the message and no reply was needed.",
    "conversation_closing": "They were only saying thanks or goodbye again, so no reply was needed.",
    "automated_reply": "This looks like an automatic message, so the AI stayed quiet.",
    # Could not
    "ai_unavailable": "The AI service did not respond. Please reply yourself.",
    "ai_refused": "The AI could not write a reply to this. Please reply yourself.",
    # The eligibility gate
    "no_text": "The message had no text the AI could read.",
    "deterministic_non_lead": "This looks like an automated message or a code, so the AI stayed quiet.",
    "intent_not_sales_lead": "This did not look like an enquiry, so the AI stayed quiet.",
    "classifier_unavailable": "The AI could not tell whether this is an enquiry. Please reply yourself.",
    "greeting_already_answered": "The AI has already said hello and is waiting to hear what they need.",
    "unqualified_reply_limit": "The AI has asked how it can help and they have not said yet. Please take a look.",
    "catching_up": "This reached us late. Please reply yourself.",
    "message_too_old": "This reached us too late for an automatic reply. Please reply yourself.",
    # Reasons for answering. Normally replaced by "replied" or "greeted" once the reply is queued.
    "replied": "The AI replied.",
    "greeted": "The AI said hello and asked how it can help.",
    "owner_directed": "The AI is following your instruction.",
    "service_enquiry": "The AI is answering an enquiry.",
    "confirmed_lead": "The AI is answering a known lead.",
    "open_enquiry": "The AI is continuing their enquiry.",
    "greeting": "The AI is saying hello.",
    "engaged_contact": "The AI is asking how it can help.",
}

IN_PROGRESS = "The AI is working on a reply."
CATCHING_UP = "This message reached us late. The AI will reply in a minute or two."
RETRYING = "The AI service did not respond. It will try again in a few minutes."

DELIVERY: dict[str, str] = {
    "created": "Waiting to be sent",
    "queued": "Waiting to be sent",
    "sending": "Sending",
    "sent": "Sent",
    "delivered": "Delivered",
    "read": "Read",
    "failed": "Trying again",
    "failed_permanent": "Not sent",
}
# The follow-up was written and handed to delivery, so the message itself has the newer news.
_FOLLOW_UP_KEYS = "^(nurture|promise):"


def turn_reason_text(status: str | None, reason: str | None) -> str | None:
    if status in ("pending", "processing"):
        return IN_PROGRESS
    if status == "retry":
        return CATCHING_UP if reason == "catching_up" else RETRYING
    return TURN_REASONS.get(str(reason or ""))


def _capitalised(text: str) -> str:
    return text[:1].upper() + text[1:]


def _utc(value: Any) -> datetime | None:
    if not isinstance(value, datetime):
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _ai_state(conversation: dict[str, Any]) -> dict[str, Any]:
    if conversation.get("optedOutAt"):
        return {"state": "opted_out", "reason": TURN_REASONS["opted_out"]}
    if conversation.get("aiMode") == "off":
        return {"state": "off", "reason": TURN_REASONS["ai_mode_off"]}
    if conversation.get("aiAutomationEnabled") is not True:
        return {"state": "paused", "reason": conversation.get("aiAutomationPausedReason") or None}
    if conversation.get("channel") == "instagram":
        return {"state": "off", "reason": TURN_REASONS["unsupported_channel"]}
    if not settings.ai_brain_enabled:
        return {"state": "off", "reason": TURN_REASONS["brain_disabled"]}
    return {"state": "active", "reason": None}


def _delivery(message: dict[str, Any] | None) -> dict[str, Any] | None:
    if not message:
        return None
    status = str(message.get("status") or "")
    failed = status in ("failed", "failed_permanent")
    return {
        "at": serialize_date(message.get("sentAt") or message.get("createdAt")),
        "status": status,
        "statusText": DELIVERY.get(status, status),
        "reason": _capitalised(follow_up_reason_text(message.get("lastDeliveryError"))) if failed else None,
    }


async def _next_follow_up(conversation: dict[str, Any], now: datetime) -> dict[str, Any]:
    """{"next": {...} | None, "reason": why there is none, or what is holding it up}."""
    def none(reason: str) -> dict[str, Any]:
        return {"next": None, "reason": reason}

    if conversation.get("optedOutAt"):
        return none("They asked not to be messaged.")
    if conversation.get("salesRejectedAt"):
        return none("They said they are not going ahead.")
    if conversation.get("stage") not in ACTIVE_PIPELINE_STAGES:
        return none("This lead is closed.")
    if _ai_state(conversation)["state"] != "active":
        return none("Follow-ups wait while the AI is off for this conversation.")
    if not await workspace_feature_enabled(conversation.get("organizationId"), FOLLOW_UPS_FEATURE):
        return none("Follow-ups are not included in the current plan.")

    promised = _utc(conversation.get("promisedFollowUpAt"))
    if promised and settings.promise_follow_up_enabled:
        return {"next": {"at": serialize_date(promised), "timezone": settings.whatsapp_business_timezone,
                         "kind": "promised", "step": None, "total": None},
                "reason": "At the time agreed in the conversation."}
    if promised:
        return none("A time was agreed in the conversation. Please message them yourself.")

    if conversation.get("nurtureEnabled") is False:
        return none("Follow-ups are switched off for this lead.")
    if not settings.nurture_enabled:
        return none("Automatic follow-ups are switched off.")
    if not is_genuine_enquiry(conversation):
        return none("Follow-ups start once they have made an enquiry.")

    account = await find_account(conversation)
    has_reply_window = (account or {}).get("provider") == "cloud"
    banquet_started_at = await banquet_applied_at(conversation.get("organizationId"))
    schedule = follow_up_schedule(
        conversation, now=now, banquet=is_banquet_lead(conversation, banquet_started_at),
        has_reply_window=has_reply_window,
    )
    decision = decide_silence_follow_up(schedule)
    if decision.reason == "awaiting_our_reply" or decision.reason == "no_anchor":
        return none("Starts if they go quiet after our next message.")
    if decision.reason == "event_reached":
        return none("Their event date comes first.")
    if decision.due_at is None:
        return none("All follow-ups have been sent.")

    state = conversation.get("followUp") or {}
    reason = None
    if decision.send and state.get("step") == decision.step and state.get("status") in ("blocked", "retry", "failed", "skipped"):
        reason = _capitalised(follow_up_reason_text(state.get("reason")))
        if state.get("status") in ("failed", "skipped"):
            return none(reason)
    elif (account or {}).get("status") != "active":
        reason = _capitalised(follow_up_reason_text("whatsapp_disconnected"))
    elif decision.needs_template and await find_follow_up_template(conversation) is None:
        reason = _capitalised(follow_up_reason_text("no_approved_template"))

    return {
        "next": {"at": serialize_date(max(decision.due_at, now) if decision.send else decision.due_at),
                 "timezone": settings.whatsapp_business_timezone, "kind": "scheduled", "step": decision.step, "total": len(schedule.follow_up_hours)},
        "reason": reason,
    }


async def describe_ai_status(conversation: dict[str, Any], *, now: datetime | None = None) -> dict[str, Any]:
    reference = now or datetime.now(timezone.utc)
    messages = db.get_database()["messages"]
    thread = {"conversationId": conversation["_id"], "organizationId": conversation.get("organizationId"),
              "authoredBy": "ai"}
    fields = {"status": 1, "sentAt": 1, "createdAt": 1, "lastDeliveryError": 1}
    last_reply = await messages.find_one(thread, fields, sort=[("createdAt", -1)])
    last_follow_up = await messages.find_one(
        {**thread, "idempotencyKey": {"$regex": _FOLLOW_UP_KEYS}}, fields, sort=[("createdAt", -1)],
    )

    turn = conversation.get("aiTurn") or None
    last_message = None
    if turn:
        text = turn_reason_text(turn.get("status"), turn.get("reason"))
        # A person typing after it is an answer too, so an old "please reply" stops being shown.
        updated_at, ours = _utc(turn.get("updatedAt")), _utc(conversation.get("lastOutboundAt"))
        answered_since = bool(updated_at and ours and ours > updated_at + timedelta(seconds=1))
        if text and not (answered_since and turn.get("status") in ("waiting", "failed", "skipped")):
            last_message = {"status": turn.get("status"), "text": text, "at": serialize_date(turn.get("updatedAt"))}

    return {
        "ai": _ai_state(conversation),
        "lastReply": _delivery(last_reply),
        "lastMessage": last_message,
        "followUp": {**await _next_follow_up(conversation, reference), "last": _delivery(last_follow_up)},
    }
