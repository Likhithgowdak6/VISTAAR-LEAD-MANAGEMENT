"""
AI eligibility gate for incoming customer messages.

PORTED FROM backend/src/modules/ai-brain/ai-eligibility.ts, which carries the reasoning. Both are
held to contract-fixtures/ai-eligibility-cases.json, so a rule changed in one language and not the
other fails a test rather than a customer.

THE RULE: the AI answers a genuine enquiry, or a person saying hello. Everything else is silence.

  - Hello, from somebody without an open enquiry -> a short welcome (mode "greeting")
  - No readable text -> silence
  - Deterministic noise (OTP, billing, promo, bare link) -> silence, whoever sent it
  - Established lead -> answered without asking the classifier
  - Otherwise the classifier decides; "unclear" from someone we already know, or who is plainly
    talking to us, gets a question rather than silence
  - Classifier unavailable -> silence for now, and the error is handed back so it can be retried
"""

from __future__ import annotations

import logging
from typing import Any, Awaitable, Callable, NamedTuple

from app.greeting import classify_greeting, has_readable_text, opens_with_greeting
from app.non_lead import NON_LEAD_REASONS, classify_non_lead
from app.opt_out import normalize_opt_out_text

logger = logging.getLogger("crm-api.ai-eligibility")

AI_INTENT_SALES_LEAD = "sales_lead"
AI_INTENT_NON_LEAD = "non_lead"
AI_INTENT_UNCLEAR = "unclear"

AI_INTENTS = {
    "SALES_LEAD": AI_INTENT_SALES_LEAD,
    "NON_LEAD": AI_INTENT_NON_LEAD,
    "UNCLEAR": AI_INTENT_UNCLEAR,
}

AI_ELIGIBILITY_REASONS = {
    "OWNER_DIRECTED": "owner_directed",
    "NO_TEXT": "no_text",
    "DETERMINISTIC_NON_LEAD": "deterministic_non_lead",
    "INTENT_NOT_SALES_LEAD": "intent_not_sales_lead",
    "CLASSIFIER_UNAVAILABLE": "classifier_unavailable",
    "SERVICE_ENQUIRY": "service_enquiry",
    "CONFIRMED_LEAD": "confirmed_lead",
    "OPEN_ENQUIRY": "open_enquiry",
    "GREETING": "greeting",
    "GREETING_ALREADY_ANSWERED": "greeting_already_answered",
    "ENGAGED_CONTACT": "engaged_contact",
    "UNQUALIFIED_REPLY_LIMIT": "unqualified_reply_limit",
    "MESSAGE_TOO_OLD": "message_too_old",
}

MAX_UNQUALIFIED_REPLIES_PER_DAY = 3
GREETING_MAX_AGE_MS = 6 * 60 * 60 * 1000

# Said to end a conversation, not to continue one. Never an answer to a question we asked.
CLOSING_PLEASANTRIES = frozenset({
    "thanks", "thank you", "thank u", "thanx", "thx", "tq", "dhanyavad", "welcome", "bye",
    "good night", "gn",
})


class InboundHistory(NamedTuple):
    """What the gate needs to know about the thread besides the words in this message."""

    open_enquiry: bool = False
    answering_ai: bool = False
    answering_question: bool = False
    ever_replied: bool = False
    greeted_recently: bool = False
    unqualified_replies: int = 0
    message_age_ms: float = 0
    is_text_message: bool = True


class AiEligibilityVerdict(NamedTuple):
    respond: bool
    intent: str
    reason: str
    decided: bool
    # "reply" is the full sales conversation, "greeting" a short welcome that qualifies nobody.
    mode: str | None = None
    error: BaseException | None = None


def _ignore(reason: str, intent: str, *, decided: bool = False, error: BaseException | None = None) -> AiEligibilityVerdict:
    return AiEligibilityVerdict(False, intent, AI_ELIGIBILITY_REASONS[reason], decided, None, error)


def _answer(mode: str, reason: str, intent: str, *, decided: bool = False) -> AiEligibilityVerdict:
    return AiEligibilityVerdict(True, intent, AI_ELIGIBILITY_REASONS[reason], decided, mode)


async def can_ai_respond_to_inbound(
    *,
    inbound_text: str | None = None,
    owner_instruction: str | None = None,
    lead_qualified: bool = False,
    transcript: list[dict[str, str]] | None = None,
    history: InboundHistory = InboundHistory(),
    classify_intent: Callable[..., Awaitable[dict[str, Any] | None]],
    classify_non_lead_fn: Callable[[Any], Any] = classify_non_lead,
) -> AiEligibilityVerdict:
    """
    Decides whether, and how, the AI may respond to an inbound message.
    """
    # 1. A human (or the importer's greeting job) told the AI to speak.
    if (owner_instruction or "").strip():
        return _answer("reply", "OWNER_DIRECTED", AI_INTENT_SALES_LEAD)

    open_enquiry = lead_qualified or history.open_enquiry
    under_reply_limit = history.unqualified_replies < MAX_UNQUALIFIED_REPLIES_PER_DAY

    # 2. Hello. Before "is there any text", because a wave is a greeting with no letters.
    greeting = classify_greeting(inbound_text)
    is_greeting = (
        history.is_text_message and greeting.is_greeting and not (greeting.ambiguous and history.ever_replied)
    )
    if is_greeting and not open_enquiry:
        if history.greeted_recently:
            return _ignore("GREETING_ALREADY_ANSWERED", AI_INTENT_UNCLEAR)
        if history.message_age_ms > GREETING_MAX_AGE_MS:
            return _ignore("MESSAGE_TOO_OLD", AI_INTENT_UNCLEAR)
        if not under_reply_limit:
            return _ignore("UNQUALIFIED_REPLY_LIMIT", AI_INTENT_UNCLEAR)
        return _answer("greeting", "GREETING", AI_INTENT_UNCLEAR)

    # 3. Nothing readable to judge, in any script.
    if not is_greeting and not has_readable_text(inbound_text):
        return _ignore("NO_TEXT", AI_INTENT_NON_LEAD)

    # 4. Obvious noise, no model call. Only "yes"/"ok" is ever waived, and only as an answer.
    deterministic = classify_non_lead_fn(inbound_text)
    if deterministic.is_non_lead:
        answers_our_question = (
            history.answering_question and normalize_opt_out_text(inbound_text) not in CLOSING_PLEASANTRIES
        )
        waived = deterministic.reason == NON_LEAD_REASONS["PLEASANTRY"] and (open_enquiry or answers_our_question)
        if not waived:
            return _ignore("DETERMINISTIC_NON_LEAD", AI_INTENT_NON_LEAD)

    # 5. An established lead is not re-interviewed on every message.
    if lead_qualified:
        return _answer("reply", "CONFIRMED_LEAD", AI_INTENT_SALES_LEAD)
    if is_greeting:
        return _answer("reply", "OPEN_ENQUIRY", AI_INTENT_SALES_LEAD)

    # 6. The model, for a conversation that is not yet established.
    try:
        result = await classify_intent(message=inbound_text or "", transcript=transcript or [])
    except Exception as exc:  # noqa: BLE001 - a timeout or a 500 is not permission to speak
        logger.error("Intent classifier unavailable; staying silent on this inbound message for now: %s", exc)
        return _ignore("CLASSIFIER_UNAVAILABLE", AI_INTENT_UNCLEAR, error=exc)

    returned = result.get("intent") if isinstance(result, dict) else None
    if returned == AI_INTENT_SALES_LEAD:
        return _answer("reply", "SERVICE_ENQUIRY", AI_INTENT_SALES_LEAD, decided=True)

    if returned == AI_INTENT_UNCLEAR:
        if open_enquiry:
            return _answer("reply", "OPEN_ENQUIRY", AI_INTENT_SALES_LEAD)
        if history.is_text_message and (history.answering_ai or opens_with_greeting(inbound_text)):
            if under_reply_limit:
                return _answer("greeting", "ENGAGED_CONTACT", AI_INTENT_UNCLEAR, decided=True)
            return _ignore("UNQUALIFIED_REPLY_LIMIT", AI_INTENT_UNCLEAR, decided=True)

    # One forwarded invoice does not end an enquiry that is already open, so the verdict is not
    # written over the conversation there.
    return _ignore(
        "INTENT_NOT_SALES_LEAD",
        AI_INTENT_NON_LEAD if returned == AI_INTENT_NON_LEAD else AI_INTENT_UNCLEAR,
        decided=returned in (AI_INTENT_NON_LEAD, AI_INTENT_UNCLEAR) and not open_enquiry,
    )
