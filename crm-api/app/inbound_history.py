"""
Reads the thread around an inbound message for the eligibility gate.

PORTED FROM backend/src/modules/ai-brain/inbound-history.ts. Only messages that reached the
customer count: a greeting that was queued and then dropped is something they never saw.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from app.ai_eligibility import InboundHistory
from app.message_direction import is_outbound

# Opens the idempotency key of every greeting-mode reply. Delivery reads it, in both languages, to
# keep a greeting from marking the contact as a qualified lead.
GREETING_KEY_PREFIX = "ai-greeting:"

_HOUR_MS = 60 * 60 * 1000
_ANSWERING_WINDOW_MS = 72 * _HOUR_MS
_GREETED_WINDOW_MS = 12 * _HOUR_MS
_DAY_MS = 24 * _HOUR_MS

REACHED_CUSTOMER = frozenset({"sending", "sent", "delivered", "read"})


def _utc(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def describe_inbound_history(
    messages: list[dict[str, Any]],
    *,
    inbound_message_id: Any = None,
    message_type: str | None = None,
    open_enquiry: bool = False,
    now: datetime | None = None,
) -> InboundHistory:
    """`messages` is newest first, as the repository returns them."""
    reference = _utc(now or datetime.now(timezone.utc))

    def age(message: dict[str, Any] | None) -> float:
        sent_at = (message or {}).get("sentAt")
        return (reference - _utc(sent_at)).total_seconds() * 1000 if isinstance(sent_at, datetime) else float("inf")

    def is_greeting_reply(message: dict[str, Any] | None) -> bool:
        return str((message or {}).get("idempotencyKey") or "").startswith(GREETING_KEY_PREFIX)

    delivered = [m for m in messages if is_outbound(m) and m.get("status") in REACHED_CUSTOMER]
    last_sent = delivered[0] if delivered else None
    answering_ai = bool(last_sent) and last_sent.get("authoredBy") == "ai" and age(last_sent) <= _ANSWERING_WINDOW_MS
    inbound = next((m for m in messages if str(m.get("_id")) == str(inbound_message_id)), None)

    return InboundHistory(
        open_enquiry=open_enquiry,
        answering_ai=answering_ai,
        answering_question=answering_ai and any(mark in (last_sent.get("body") or "") for mark in "?\uff1f"),
        ever_replied=bool(delivered),
        greeted_recently=is_greeting_reply(last_sent) and age(last_sent) <= _GREETED_WINDOW_MS,
        unqualified_replies=sum(1 for m in delivered if is_greeting_reply(m) and age(m) <= _DAY_MS),
        message_age_ms=max(0.0, age(inbound)) if inbound and inbound.get("sentAt") else 0,
        is_text_message=message_type in (None, "text"),
    )
