"""
Drafts the "still there?" follow-up for a lead who has gone quiet since our
last outbound message, the message that keeps a promise, and the short welcome
for somebody who has only said hello.

Mirrors outcome.py's shape: one pure function, no state of its own -
wam-crm-ai (the source of truth for silence and the schedule) calls this on
its own sweep and does all the sending/bookkeeping. Unlike outcome.py this
never decides anything - it only writes the message.
"""

import json

from app import prompts
from app.internal_note import internal_note
from app.llm import complete

# What the model answers when there is nothing to chase. See FOLLOWUP_SYSTEM.
NO_FOLLOW_UP = "NO_FOLLOW_UP"
_NO_RULES = "(none supplied - promise nothing at all)"
_NO_DATE = "(not supplied - do not mention a day)"
_NO_NAME = "(name not given - do not invent one)"


def _transcript_text(transcript: list, limit: int = 20) -> str:
    rows = transcript[-limit:]
    return "\n".join(
        f"{'Lead' if r.get('role') == 'lead' else 'Us'}: {r.get('text', '')}" for r in rows
    )


def draft_followup(
    facts: dict,
    transcript: list,
    step: int,
    total: int,
    days_silent: int,
    knowledge_text: str = "",
    style_examples: str = "",
    business_name: str = "",
    rules_text: str = "",
    today: str = "",
) -> str:
    """The message, or "" when the model read the thread and found nothing to follow up."""
    system = prompts.FOLLOWUP_SYSTEM.format(
        business_name=business_name.strip() or _NO_NAME,
        rules=rules_text or _NO_RULES,
        today=today or _NO_DATE,
        step=step,
        total=total,
        knowledge=knowledge_text,
        style=style_examples,
        days_silent=days_silent,
        facts=json.dumps(facts or {}, ensure_ascii=False),
        transcript=_transcript_text(transcript) or "(no messages yet)",
    )
    message = complete(
        system=system,
        user="Write the follow-up message now.",
        max_tokens=300,
        temperature=0.6,
    )
    # Anywhere in it: a model that explains itself around the marker still means "nothing to send",
    # and the marker must never reach a customer.
    return "" if NO_FOLLOW_UP in message or internal_note(message) else message


def draft_greeting(
    text: str,
    transcript: list,
    returning: bool,
    lead_name: str = "",
    business_name: str = "",
    knowledge_text: str = "",
    rules_text: str = "",
    style_examples: str = "",
    today: str = "",
) -> str:
    """A welcome and one open question. It qualifies nobody, records nothing and quotes nothing."""
    system = prompts.GREETING_SYSTEM.format(
        business_name=business_name.strip() or _NO_NAME,
        rules=rules_text or _NO_RULES,
        relationship=prompts.GREETING_RETURNING if returning else prompts.GREETING_NEW,
        lead_name=lead_name.strip() or "(not known - do not guess it)",
        knowledge=knowledge_text or "(nothing supplied)",
        style=style_examples or "(none saved - use your own judgement)",
        today=today or _NO_DATE,
        transcript=_transcript_text(transcript, limit=10) or "(no earlier messages)",
    )
    message = complete(
        system=system,
        user=f"They just wrote: {text}\n\nWrite the reply now.",
        max_tokens=120,
        temperature=0.5,
    )
    # Empty means "try again" to the caller, here and for a promise below.
    return "" if internal_note(message) else message


def draft_promise_followup(
    facts: dict,
    transcript: list,
    promise: str,
    knowledge_text: str = "",
    style_examples: str = "",
    business_name: str = "",
    rules_text: str = "",
    today: str = "",
) -> str:
    """
    The message a lead was PROMISED, at the time they were told.

    Deliberately not a mode of draft_followup above: that prompt is built
    around silence and grades its tone by "step N of M", neither of which
    applies here. Asking it for a single message makes it sign off - see
    PROMISE_FOLLOWUP_SYSTEM for why that is the wrong message to send
    somebody who is waiting for the thing we said we would send.

    `promise` is the caller's one-line description of what was promised and
    by whom; wam-crm-ai builds it from the commitment it extracted, quoting
    the lead's own words. Everything else matches draft_followup so the two
    behave identically on knowledge, style and transcript handling.
    """
    system = prompts.PROMISE_FOLLOWUP_SYSTEM.format(
        business_name=business_name.strip() or _NO_NAME,
        rules=rules_text or _NO_RULES,
        today=today or _NO_DATE,
        promise=promise or "We said we would follow up around now.",
        knowledge=knowledge_text,
        style=style_examples,
        facts=json.dumps(facts or {}, ensure_ascii=False),
        transcript=_transcript_text(transcript) or "(no messages yet)",
    )
    message = complete(
        system=system,
        user="Write the follow-up message now.",
        max_tokens=300,
        temperature=0.6,
    )
    return "" if internal_note(message) else message
