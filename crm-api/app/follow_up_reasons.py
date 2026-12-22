"""
Why an automatic message did not go out, in words for the person looking at the lead.

One table for the activity timeline and the lead panel, so the two never explain the same thing
differently. Keys are the codes written by the follow-up sweeps, by both delivery services
(`deliveryError`), and nothing here is ever customer text.
"""

from __future__ import annotations

FOLLOW_UP_REASONS: dict[str, str] = {
    # The sweep
    "awaiting_approval": "a drafted reply is waiting for approval.",
    "whatsapp_disconnected": "the WhatsApp number is not connected. Reconnect it and the follow-up will go out.",
    "no_approved_template": (
        "it has been over 24 hours since they wrote, so WhatsApp only allows an approved template. "
        "Add one with \u201cfollow_up\u201d in its name."
    ),
    "last_message_not_delivered": "our last message to them has not been delivered yet.",
    "ai_paused_for_workspace": "AI is paused for this workspace. Check credits or the AI key in Settings.",
    "ai_unavailable": "the AI could not write it.",
    "nothing_to_follow_up": "the AI read the conversation and found nothing to follow up on.",
    # Delivery
    "superseded_by_inbound": "they wrote again first, so it was dropped.",
    "superseded_by_staff": "a colleague answered first, so it was dropped.",
    "nurture_disabled": "follow-ups were switched off for this lead.",
    "promised_follow_up_pending": "a message they were promised is already scheduled.",
    "recipient_opted_out": "they asked not to be messaged.",
    "lead_rejected_service": "they said they are not going ahead.",
    "lead_closed": "the lead was closed.",
    "automation_paused_before_send": "the AI was paused before it could be sent.",
    "stale_ai_message_dropped": "it was too late to send by the time WhatsApp was available.",
    "window_closed": "WhatsApp's 24-hour reply window had closed.",
    "blocked_by_test_allowlist": "this number is not on the test allowlist.",
    "no_recipient": "there is no WhatsApp number for this contact.",
    "template_unsupported": "this WhatsApp number cannot send templates.",
}


def follow_up_reason_text(reason: str | None) -> str:
    code = str(reason or "")
    if code.startswith("feature_locked"):
        return "the feature is not included in the current plan."
    return FOLLOW_UP_REASONS.get(code, "WhatsApp did not accept it.")
