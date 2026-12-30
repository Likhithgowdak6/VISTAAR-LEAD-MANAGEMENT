"""
Payment follow-up service.

A DIRECT PORT OF backend/src/modules/ai-brain/payment-followup.service.ts.
Asks the owner about finished bookings. The owner swipes on the question with "received" or "pending",
or types the name with it ("Riya received"). A code from an older question ("B4 pending") still works.
If owner says collected -> records payment settled.
If owner says pending -> claims payment chase, sends exactly ONE polite reminder to client,
and assigns to owner with a follow-up task.
"""

from __future__ import annotations

import logging
import re
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from bson import ObjectId

from app import db
from app.activity import create_activity
from app.approval_code import generate_approval_code
from app.ai_brain_system_user import get_or_create_ai_system_user
from app.config import settings
from app.conversations_repository import (
    claim_payment_chase as default_claim_payment_chase,
    claim_payment_prompt as default_claim_payment_prompt,
    find_bookings_awaiting_payment_prompt as default_find_bookings_awaiting_payment_prompt,
    find_conversation_by_payment_code as default_find_conversation_by_payment_code,
    record_payment_settled as default_record_payment_settled,
    release_payment_prompt_claim as default_release_payment_prompt_claim,
)
from app.event_date import format_event_date
from app.outbound_messages import enqueue_outbound_message
from app.owner_named_reply import match_by_name
from app.owner_notify import create_owner_notify_service

logger = logging.getLogger("crm-api.payment-followup")

ORGANIZATION_LIMIT = 200

PAYMENT_REPLY_PATTERN = re.compile(
    r"^\s*([A-Z][1-9])\s+((?:not\s*)?(?:collected|received|paid|done)|pending|no)\s*$",
    re.IGNORECASE,
)
POSITIVE_ANSWERS = {"collected", "received", "paid", "done"}


def parse_payment_reply(text: Any) -> dict[str, Any] | None:
    """Parses payment reply like 'B4 collected' or 'B4 pending'."""
    if not isinstance(text, str):
        return None

    match = PAYMENT_REPLY_PATTERN.match(text)
    if not match:
        return None

    raw_answer = match.group(2) or ""
    # Whitespace removed entirely so 'not collected' and 'notcollected' are identical
    answer = re.sub(r"\s+", "", raw_answer.lower())

    return {
        "code": match.group(1).upper(),
        "collected": answer in POSITIVE_ANSWERS,
    }


PAYMENT_ANSWER_PATTERN = re.compile(
    r"^\s*(?:(.{1,80}?)[\s:,.=-]+)?((?:not\s*)?(?:collected|received|paid)|pending)\s*[.!]?\s*$",
    re.IGNORECASE | re.DOTALL,
)
NOT_YET_PATTERN = re.compile(r"(?:^|\s)(?:not|no|never|\w+n['’]t|(?:has|have|is|was|did)nt)(?:\s+(?:yet|been))*$", re.IGNORECASE)
# Words around the answer that change nothing: "yes, payment received", "full amount received".
FILLER_PATTERN = re.compile(
    r"\b(?:yes|yeah|ok|okay|full|fully|the|payment|amount|money|is|has|been|have|already|still)\b", re.IGNORECASE)
# A question older than this is not what somebody means by a name and "paid".
PAYMENT_ANSWER_WINDOW = timedelta(days=30)


def parse_payment_answer(text: Any) -> dict[str, Any] | None:
    """Parses 'received', 'pending' or 'Riya received'. The name is None when only the word was sent."""
    match = PAYMENT_ANSWER_PATTERN.match(text) if isinstance(text, str) else None
    if not match:
        return None
    collected = re.sub(r"\s+", "", match.group(2).lower()) in POSITIVE_ANSWERS
    name = (match.group(1) or "").strip()
    # "Riya not received": the name must not swallow the "not", which would turn a no into a yes.
    if NOT_YET_PATTERN.search(name):
        name, collected = NOT_YET_PATTERN.sub("", name).strip(), False
    return {"name": name or None, "collected": collected}


def read_swiped_payment_answer(text: str, display_name: Any) -> bool | None:
    """The answer swiped onto a payment question: received or not, or None when it is neither.

    "Half received" and "will be paid Friday" are neither. Nothing is recorded about money on a guess.
    """
    word = re.sub(r"[^\w\s]", "", text or "").strip().lower()
    if word in ("yes", "done", "no"):
        return word != "no"
    answer = parse_payment_answer(text)
    if not answer:
        return None
    left_over = re.sub(r"[^\w\s]", " ", FILLER_PATTERN.sub(" ", answer["name"] or "")).strip()
    if left_over and not match_by_name(left_over, [display_name], lambda name: str(name or "")):
        return None
    return answer["collected"]


def build_payment_prompt(display_name: str, event_date: datetime | None) -> str:
    """WhatsApp prompt sent to owner."""
    when = f" ({format_event_date(event_date)})" if event_date else ""
    return "\n".join([
        f"💰 *{display_name}*{when} has finished. Has the payment come in?",
        "",
        "Swipe to reply to this message with *received* or *pending*.",
    ])


def build_payment_prompt_buttons(display_name: str, event_date: datetime | None) -> dict[str, Any]:
    return {
        "text": build_payment_prompt(display_name, event_date).rsplit("\n\n", 1)[0],
        "buttons": [{"id": "received", "text": "Received"}, {"id": "pending", "text": "Not yet"}],
    }


def build_payment_chase_message(display_name: str) -> str:
    """Gentle reminder sent to client, once.

    Worded for any business (venues, studios, caterers): it names the booking, not a shoot or photos.
    """
    return (
        f"Hi {display_name}, just a gentle reminder that the payment for your booking is still "
        "pending. Let us know if you need any details from our side 😊"
    )


class PaymentFollowUpService:
    """Payment follow-up service."""

    def __init__(
        self,
        *,
        find_awaiting_fn: Callable[..., Any] | None = None,
        claim_prompt_fn: Callable[..., Any] | None = None,
        release_prompt_fn: Callable[..., Any] | None = None,
        find_by_code_fn: Callable[..., Any] | None = None,
        record_settled_fn: Callable[..., Any] | None = None,
        claim_chase_fn: Callable[..., Any] | None = None,
        send_to_client_fn: Callable[..., Any] | None = None,
        create_followup_fn: Callable[..., Any] | None = None,
        notify_fn: Callable[..., Any] | None = None,
        create_activity_fn: Callable[..., Any] | None = None,
        now_fn: Callable[[], datetime] | None = None,
        feature_enabled_fn: Callable[..., Any] | None = None,
    ):
        self.find_awaiting_fn = find_awaiting_fn or default_find_bookings_awaiting_payment_prompt
        self.claim_prompt_fn = claim_prompt_fn or default_claim_payment_prompt
        self.release_prompt_fn = release_prompt_fn or default_release_payment_prompt_claim
        self.find_by_code_fn = find_by_code_fn or default_find_conversation_by_payment_code
        self.record_settled_fn = record_settled_fn or default_record_payment_settled
        self.claim_chase_fn = claim_chase_fn or default_claim_payment_chase
        self.send_to_client_fn = send_to_client_fn
        self.create_followup_fn = create_followup_fn
        self.notify_fn = notify_fn
        self.create_activity_fn = create_activity_fn or create_activity
        self.now_fn = now_fn or (lambda: datetime.now(timezone.utc))
        # (organization_id, key) -> bool. None reads the workspace's current entitlement.
        self.feature_enabled_fn = feature_enabled_fn

    def _invoice_chase(self) -> Any:
        from app.invoice_payment_chase import InvoicePaymentChase
        return InvoicePaymentChase(notify=self.notify_fn, now=self.now_fn, feature_enabled=self.feature_enabled_fn)

    async def _chasing_allowed(self, organization_id: Any) -> bool:
        """Billing and WhatsApp both on right now: chasing is Billing work sent over WhatsApp."""
        return await self._invoice_chase().entitled(organization_id)

    async def _notify_owner(self, **kwargs: Any) -> Any:
        if self.notify_fn:
            return await self.notify_fn(**kwargs)
        svc = create_owner_notify_service()
        return await svc.notify_owner(**kwargs)

    async def _send_to_client(self, conversation: dict[str, Any], organization_id: Any, text: str) -> None:
        if self.send_to_client_fn:
            await self.send_to_client_fn(
                conversation=conversation,
                organization_id=organization_id,
                text=text,
            )
            return

        system_user = await get_or_create_ai_system_user(organization_id=organization_id)
        conv_id = conversation["_id"]
        await enqueue_outbound_message(
            organization_id=organization_id,
            conversation=conversation,
            actor=system_user,
            body=text,
            idempotency_key=f"payment-chase:{str(conv_id)}",
            authored_by="ai",
        )

    async def run_for_organization(self, organization_id: Any) -> None:
        """Asks owner about finished bookings."""
        # Locked: no reminders and no new owner prompts. Nothing is claimed or marked, so both
        # pick up on the first run after unlock.
        if not await self._chasing_allowed(organization_id):
            return
        await self._invoice_chase().run_for_organization(organization_id)
        ended_before = self.now_fn() - timedelta(days=1)
        bookings = await self.find_awaiting_fn(
            organization_id=organization_id,
            ended_before=ended_before,
        )

        for booking in bookings:
            code = generate_approval_code()
            conv_id = booking["_id"]

            # The daily job is already single-claimed, but open questions from prior days
            # may still use a generated code. Never intentionally reuse one.
            for attempt in range(20):
                occupied = await db.get_database().conversations.find_one({
                    "organizationId": organization_id, "paymentPromptCode": code,
                    "paymentSettledAt": None, "isDeleted": {"$ne": True}})
                if not occupied:
                    break
                code = generate_approval_code()
            else:
                logger.warning("No free payment approval code found; booking left unprompted.")
                continue

            claimed = await self.claim_prompt_fn(
                conversation_id=conv_id,
                organization_id=organization_id,
                code=code,
            )
            if not claimed:
                continue

            asked_message_id = None
            try:
                prompt_text = build_payment_prompt(
                    display_name=booking.get("displayName") or "This booking",
                    event_date=booking.get("eventDate"),
                )
                result = await self._notify_owner(
                    account_id=booking.get("whatsappAccountId"),
                    organization_id=organization_id,
                    text=prompt_text,
                    buttons=build_payment_prompt_buttons(booking.get("displayName") or "This booking", booking.get("eventDate")),
                )
                if isinstance(result, dict) and (result.get("skipped") or result.get("blocked")):
                    # Nothing reached the owner, so nobody can answer this code: free the booking
                    # for the next run instead of leaving it claimed with an unasked question.
                    raise RuntimeError(f"owner prompt not delivered ({result.get('skipped') or result.get('blocked')})")
                if isinstance(result, dict) and result.get("providerMessageId"):
                    asked_message_id = result["providerMessageId"]
            except Exception as exc:
                try:
                    await self.release_prompt_fn(conversation_id=conv_id, organization_id=organization_id)
                except Exception:
                    pass
                logger.error("Payment prompt failed for %s, claim released: %s", conv_id, exc)
                continue

            # Outside the block above: the question has been asked, so a failure here must not ask it again.
            if asked_message_id:
                try:
                    await db.get_database().conversations.update_one(
                        {"_id": conv_id, "organizationId": organization_id},
                        {"$set": {"paymentPromptMessageId": asked_message_id}})
                except Exception as exc:
                    logger.warning("Could not link the payment question to its message (%s).", type(exc).__name__)

    async def run(self) -> None:
        """Runs payment follow-up for all active organizations."""
        database = db.get_database()
        orgs = await database["organizations"].find(
            {"status": "active"}, {"_id": 1}
        ).limit(ORGANIZATION_LIMIT).to_list(length=ORGANIZATION_LIMIT)

        for org in orgs:
            try:
                await self.run_for_organization(org["_id"])
            except Exception as exc:
                logger.error("Payment follow-up failed for organization %s: %s", org["_id"], exc)

    async def _open_questions(self, organization_id: Any, **match: Any) -> list[dict[str, Any]]:
        return await db.get_database().conversations.find({
            "organizationId": organization_id, "paymentPromptCode": {"$ne": None},
            "paymentSettledAt": None, "deletedAt": None, "isDeleted": {"$ne": True}, **match,
        }).sort("paymentPromptSentAt", -1).limit(50).to_list(length=50)

    async def _read_without_code(
        self, organization_id: Any, text: str, quoted_message_id: str | None, account_id: Any,
    ) -> tuple[dict[str, Any] | None, bool]:
        """(the booking and answer, or None; whether the owner's message has been dealt with)."""
        if quoted_message_id:
            for conv in await self._open_questions(organization_id, paymentPromptMessageId=quoted_message_id):
                collected = read_swiped_payment_answer(text, conv.get("displayName"))
                if collected is not None:
                    return {"conv": conv, "collected": collected}, True
                await self._notify_owner(
                    account_id=account_id, organization_id=organization_id,
                    text=f"{conv.get('displayName') or 'This booking'}: please reply with just *received* or *pending*.")
                return None, True

        answer = parse_payment_answer(text)
        # Swiped on something else: a bare word there is not about money.
        if not answer or (quoted_message_id and not answer["name"]):
            return None, False
        asked = await self._open_questions(
            organization_id, paymentPromptSentAt={"$gte": self.now_fn() - PAYMENT_ANSWER_WINDOW})
        if answer["name"]:
            asked = match_by_name(answer["name"], asked, lambda c: str(c.get("displayName") or ""))
            if len(asked) == 1:
                return {"conv": asked[0], "collected": answer["collected"]}, True
        if not asked:
            return None, False
        # A bare "received" could be about anything, so it never settles a booking on its own.
        names = "\n".join(f"• {c.get('displayName') or 'Unknown'}" for c in asked[:8])
        await self._notify_owner(
            account_id=account_id, organization_id=organization_id,
            text=(f"Which booking is this for?\n{names}\n\nSwipe to reply on its payment question, "
                  f'or type the full name, e.g. "{asked[0].get("displayName") or "Riya"} received".'))
        return None, True

    async def handle_owner_reply(self, organization_id: Any, text: str, account_id: Any = None,
                                 quoted_message_id: str | None = None) -> bool:
        """Handles 'received'/'pending' swiped on the question, 'Riya received', or an old 'B4 pending'.

        `quoted_message_id` is the WhatsApp message the owner swiped on, when they did.

        `account_id` is the WhatsApp account the owner wrote from; answers go back on it. Without
        it, an answer about a booking uses the booking's account, and anything else uses the
        organization's active account (see owner_notify.resolve_owner_account_id).

        Returns True if text was a payment reply, False otherwise.
        """
        parsed = parse_payment_reply(text)
        conv = None
        if not parsed:
            found, handled = await self._read_without_code(
                organization_id, text, quoted_message_id, account_id)
            if not found:
                return handled
            conv = found["conv"]
            parsed = {"code": conv.get("paymentPromptCode"), "collected": found["collected"]}

        code = parsed["code"]
        collected = parsed["collected"]

        # "collected" is reconciliation of money already received and is recorded under any lock.
        # "pending" would start chasing the client; while chasing is locked nothing is sent or
        # claimed, and the reply is still consumed so it is not read as an AI instruction.
        if not collected and not await self._chasing_allowed(organization_id):
            logger.info("Payment 'pending' reply for %s ignored: billing or WhatsApp is locked.", code)
            return True

        # Historical duplicate codes, or a rare concurrent allocation, must not select an
        # arbitrary customer's invoice. Keep custom test/adapter finders compatible.
        if conv is None and self.find_by_code_fn is default_find_conversation_by_payment_code:
            matches = await db.get_database().conversations.count_documents({
                "organizationId": organization_id, "paymentPromptCode": code,
                "paymentSettledAt": None, "isDeleted": {"$ne": True}})
            if matches > 1:
                await self._notify_owner(account_id=account_id, organization_id=organization_id,
                    text="No payment reminder sent: that matches more than one booking. Please review the bookings manually.")
                return True

        if conv is None:
            conv = await self.find_by_code_fn(
                organization_id=organization_id,
                code=code,
            )

        if not conv:
            await self._notify_owner(
                account_id=account_id,
                organization_id=organization_id,
                text="That payment question is already closed, so nothing was changed.",
            )
            return True

        conv_id = conv["_id"]
        display_name = conv.get("displayName") or "there"
        reply_account_id = account_id or conv.get("whatsappAccountId")

        if collected:
            await self.record_settled_fn(conversation_id=conv_id, organization_id=organization_id)
            try:
                await self.create_activity_fn(
                    organization_id=organization_id,
                    whatsapp_account_id=conv.get("whatsappAccountId"),
                    conversation_id=conv_id,
                    event_type="ai_brain:payment_settled",
                    summary="Owner confirmed the payment was collected.",
                )
            except Exception:
                pass
            logger.info("Payment for %s marked collected by owner with code %s.", conv_id, code)
            return True

        # Invoice-backed collections use the same owner gate and outbound queue.
        if await self._invoice_chase().approve(conv, code, account_id=reply_account_id):
            return True

        # A booking without an invoice retains its original one-shot reminder.
        claimed = await self.claim_chase_fn(
            conversation_id=conv_id,
            organization_id=organization_id,
        )

        if not claimed:
            await self._notify_owner(
                account_id=reply_account_id,
                organization_id=organization_id,
                text=f"Already sent {display_name} one reminder about that. It's with you now.",
            )
            return True

        await self._send_to_client(
            conversation=conv,
            organization_id=organization_id,
            text=build_payment_chase_message(display_name),
        )

        try:
            await self.create_activity_fn(
                organization_id=organization_id,
                whatsapp_account_id=conv.get("whatsappAccountId"),
                conversation_id=conv_id,
                event_type="ai_brain:payment_chased",
                summary="Sent the client one payment reminder, on the owner’s word.",
            )
        except Exception:
            pass

        if self.create_followup_fn:
            try:
                await self.create_followup_fn(
                    conversation_id=conv_id,
                    organization_id=organization_id,
                    note=f"Payment outstanding for {display_name}.",
                )
            except Exception:
                pass

        await self._notify_owner(
            account_id=reply_account_id,
            organization_id=organization_id,
            text=(
                f"Sent {display_name} one polite reminder. "
                "That's the only one I'll send — it's assigned to you from here."
            ),
        )

        return True


_payment_followup_singleton: PaymentFollowUpService | None = None


def get_payment_follow_up_service(**kwargs: Any) -> PaymentFollowUpService:
    global _payment_followup_singleton
    if _payment_followup_singleton is None or kwargs:
        _payment_followup_singleton = PaymentFollowUpService(**kwargs)
    return _payment_followup_singleton


def create_payment_follow_up_service(**kwargs: Any) -> PaymentFollowUpService:
    return PaymentFollowUpService(**kwargs)

