"""
The shape of one conversation's working memory while the graph runs.

Ported from vistaar-agent's app/agent/state.py almost unchanged - the only
real change is `lead_id: int` -> `conversation_id: str`, because wam-crm-ai
identifies conversations with Mongo ids (strings), not Postgres ids (ints).
"""

import operator
from typing import Annotated, Any, Literal, TypedDict


class ConversationState(TypedDict, total=False):
    conversation_id: str
    category: str

    # What to call the lead, as WhatsApp reports it. Sent by wam-crm-ai rather than mined out of
    # the transcript, because it is usually known before the lead has said anything about
    # themselves - and an owner rule like "greet them by name" is unfollowable without it.
    lead_name: str

    facts: dict[str, Any]

    # Rolling conversation, newest last: [{"role": "lead"|"us", "text": str}]
    transcript: Annotated[list, operator.add]
    # Latest CRM snapshot includes replies sent by staff and turns skipped by automation.
    recent_transcript: list[dict[str, str]] | None

    # What the qualifier decided this turn.
    decision: Literal["ask", "ready", "escalate", "quiet"]

    # Message we intend to send the lead.
    draft: str

    # Set when wam-crm-ai reports back what a human decided on the draft.
    owner_verdict: Literal["approve", "edit", "skip"] | None
    owner_instruction: str

    escalation_reason: str

    # How many times in a row we have asked one specific qualifying question without the lead
    # giving us anything usable back: {normalised question text -> attempts}. Lives on the graph
    # state (so it rides the existing checkpoint) rather than in wam-crm-ai's database, because
    # nothing outside the qualifying loop has any use for it. Cleared the moment the lead teaches
    # us a fact, or a human steps in with an instruction. See nodes.MAX_SAME_QUESTION_ATTEMPTS.
    repeated_question_attempts: dict[str, int]

    # Business context wam-crm-ai supplies on every call - this service has
    # no database of its own to look these up in.
    required_fields: list[str]
    catalog_text: str
    knowledge_text: str
    # The knowledge base's RULES section, kept apart from knowledge_text so the
    # prompt can frame it as a constraint rather than as another stateable fact.
    rules_text: str
    # How THIS service differs. wam-crm-ai sends the one brief that matches the
    # conversation's category, never all sixteen - see its category-playbooks.ts.
    service_brief: str
    style_examples: str
    # Today, in the business's own timezone, as YYYY-MM-DD. Sent by wam-crm-ai rather than read
    # off this container's clock, which is UTC and would be a day out for an evening enquiry in
    # India. Without it the model has no anchor, so "10th next month" or "next Saturday" is stored
    # as those literal words - and wam-crm-ai's parseEventDate only understands absolute dates, so
    # Conversation.eventDate stays null and every event-aware behaviour silently does nothing.
    today: str
    # Every category wam-crm-ai has a playbook for, so the qualifier can classify
    # an organic chat into one. Sent by wam-crm-ai rather than hardcoded here:
    # category-playbooks.ts is the single source of truth for the list.
    category_options: list[str]
