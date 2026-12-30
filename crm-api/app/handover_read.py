"""
Morning handover read service.

Runs once a day at DIGEST_HOUR:00. Reads every customer's chat the owner took over before today and
sends the owner a WhatsApp card asking where it stands. It only ever asks: nothing is drafted or
sent to the customer. A chat is not asked about twice unless something was said in between, and one
the owner kept ("I'm on it") is left alone for a week.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from bson import ObjectId

from app import ai_billing, db, features
from app.activity import create_activity
from app.ai_brain_approval import (
    find_latest_handover_card as default_find_latest_handover_card,
    find_pending_approval_for_conversation as default_find_pending_approval_for_conversation,
    upsert_pending_approval as default_upsert_pending_approval,
)
from app.ai_brain_service import classify_conversation_outcome as default_classify_conversation_outcome
from app.config import settings
from app.encryption import CONTACT_PHONE, decrypt_string
from app.conversations_repository import (
    find_conversations_due_for_handover_read as default_find_conversations_due_for_handover_read,
    update_automation_state as default_update_automation_state,
)
from app.owner_approval_card import send_handover_card as default_send_handover_card
from app.realtime import REALTIME_REASONS, enqueue_conversation_changed
from app.zoned_time import (
    get_local_date_parts,
    zoned_time_to_utc,
    ZonedDateParts,
)

logger = logging.getLogger("crm-api.handover-read")

DUE_BATCH_SIZE = 200
HANDOVER_READ_DELAY_MS = 2000
WAIT_PAUSED_REASON_FALLBACK = "Waiting on the lead to come back."
# "I'm on it" and "leave it with me" are answers. Asking again the next morning would ignore them.
LEFT_WITH_OWNER_FOR = timedelta(days=7)


def _utc(value: Any) -> datetime | None:
    """Mongo hands dates back without a time zone. They are UTC."""
    if not isinstance(value, datetime):
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


async def lead_label(conversation: dict[str, Any]) -> str:
    """The customer's name, with their number when the name alone ("S") says too little."""
    name = str(conversation.get("displayName") or "").strip()
    if len(name) >= 3:
        return name
    try:
        contact = await db.get_database()["contacts"].find_one(
            {"_id": conversation.get("contactId"), "organizationId": conversation.get("organizationId")},
            {"encryptedPhone": 1})
        phone = decrypt_string((contact or {}).get("encryptedPhone"), CONTACT_PHONE)
    except Exception as error:  # noqa: BLE001 - the question matters more than the number
        logger.warning("Could not read a lead's number for the morning card (%s).", type(error).__name__)
        phone = None
    return f"{name or 'Unknown lead'} ({phone})" if phone else name or "Unknown lead"


def already_asked(card: dict[str, Any] | None, conversation: dict[str, Any], now: datetime) -> bool:
    """True when the owner was asked about this chat as it stands now, or recently kept it."""
    asked_at = _utc((card or {}).get("createdAt"))
    if not asked_at:
        return False
    answered_at = _utc(card.get("resolvedAt"))
    if card.get("resolution") == "skip" and answered_at and _utc(now) - answered_at < LEFT_WITH_OWNER_FOR:
        return True
    said = (_utc(conversation.get(field)) for field in ("lastMessageAt", "lastInboundAt", "ownerLastTypedAt"))
    return not any(at and at > asked_at for at in said)


def start_of_local_day(moment: datetime, time_zone: str) -> datetime:
    """Returns UTC datetime representing 00:00:00 of moment in time_zone."""
    parts = get_local_date_parts(moment, time_zone)
    return zoned_time_to_utc(
        ZonedDateParts(
            year=parts.year,
            month=parts.month,
            day=parts.day,
            hour=0,
            minute=0,
            second=0,
        ),
        time_zone,
    )


class HandoverReadService:
    """Morning handover read service."""

    def __init__(
        self,
        *,
        conversation_repo: Any = None,
        approval_repo: Any = None,
        classify_outcome_fn: Callable[..., Any] | None = None,
        send_handover_card_fn: Callable[..., Any] | None = None,
        create_activity_fn: Callable[..., Any] | None = None,
        enqueue_conversation_changed_fn: Callable[..., Any] | None = None,
        now_fn: Callable[[], datetime] | None = None,
        delay_fn: Callable[[int], Any] | None = None,
        time_zone: str | None = None,
        feature_enabled_fn: Callable[[Any, str], Any] | None = None,
    ):
        self.conversation_repo = conversation_repo
        # The workspace's WhatsApp entitlement, re-read at execution. The read ends in WhatsApp owner
        # cards, so a locked workspace must not pay for an outcome check whose card cannot be sent.
        self.feature_enabled_fn = feature_enabled_fn or features.workspace_feature_enabled
        self.approval_repo = approval_repo
        self.classify_outcome_fn = classify_outcome_fn or default_classify_conversation_outcome
        self.send_handover_card_fn = send_handover_card_fn or default_send_handover_card
        self.create_activity_fn = create_activity_fn or create_activity
        self.enqueue_conversation_changed_fn = enqueue_conversation_changed_fn or enqueue_conversation_changed
        self.now_fn = now_fn or (lambda: datetime.now(timezone.utc))
        self.delay_fn = delay_fn
        self.time_zone = time_zone or getattr(settings, "whatsapp_business_timezone", "Asia/Kolkata")

    async def _whatsapp_enabled(self, organization_id: Any) -> bool:
        """Fresh, fail-closed check right before the billed outcome call."""
        if organization_id is None:
            return False
        try:
            return bool(await self.feature_enabled_fn(organization_id, "whatsapp"))
        except Exception as error:  # noqa: BLE001
            logger.warning("WhatsApp entitlement check failed; morning read skipped (%s).", type(error).__name__)
            return False

    async def _delay(self, ms: int) -> None:
        if self.delay_fn:
            await self.delay_fn(ms)
        else:
            await asyncio.sleep(ms / 1000.0)

    async def raise_handover_card(
        self,
        conversation: dict[str, Any],
        verdict: str,
        reasoning: str,
    ) -> None:
        """Upserts pending handover approval and sends handover card to owner."""
        org_id = conversation.get("organizationId")
        conv_id = conversation["_id"]

        upsert_fn = getattr(
            self.approval_repo, "upsert_pending_approval", default_upsert_pending_approval
        )
        approval = await upsert_fn(
            organization_id=org_id,
            conversation_id=conv_id,
            draft=f"Morning read: this looks {verdict}. {reasoning or 'No reasoning given.'}",
            facts=conversation.get("aiFacts") or {},
            kind="handover",
            handover_verdict=verdict,
        )

        await self.enqueue_conversation_changed_fn(
            organization_id=org_id,
            conversation_id=conv_id,
            assigned_to=conversation.get("assignedTo"),
            reason=REALTIME_REASONS["AI_PENDING"],
        )

        if approval:
            await self.send_handover_card_fn(
                organization_id=org_id,
                account_id=conversation.get("whatsappAccountId"),
                conversation_id=conv_id,
                approval_id=approval["_id"],
                lead_display_name=await lead_label(conversation),
                verdict=verdict,
                summary={"headline": reasoning} if reasoning else None,
            )

    async def process_conversation(self, conversation: dict[str, Any]) -> str:
        """Evaluates one conversation due for handover read.

        Returns 'handover', 'waiting', or 'skipped'.
        """
        org_id = conversation.get("organizationId")
        conv_id = conversation["_id"]

        find_pending_fn = getattr(
            self.approval_repo,
            "find_pending_approval_for_conversation",
            default_find_pending_approval_for_conversation,
        )
        already_pending = await find_pending_fn(
            organization_id=org_id,
            conversation_id=conv_id,
        )
        if already_pending:
            return "skipped"

        find_latest_fn = getattr(
            self.approval_repo, "find_latest_handover_card", default_find_latest_handover_card
        )
        latest_card = await find_latest_fn(organization_id=org_id, conversation_id=conv_id)
        if already_asked(latest_card, conversation, self.now_fn()):
            return "skipped"

        if not await self._whatsapp_enabled(org_id):
            # Locked: no provider call, no credit, no card, no activity. The conversation is left
            # exactly as it was, so the next morning read after unlock picks it up normally.
            return "skipped"

        # One morning read of one conversation is one billable action per day.
        day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        billing_org = org_id if isinstance(org_id, ObjectId) else (
            ObjectId(str(org_id)) if ObjectId.is_valid(str(org_id or "")) else None)
        try:
            async with ai_billing.ai_action(
                billing_org, "outcome_check", key=f"morning:{conv_id}:{day}",
                trigger=ai_billing.AUTOMATION, conversation_id=conv_id if isinstance(conv_id, ObjectId) else None,
            ):
                outcome = await self.classify_outcome_fn(
                    organization_id=org_id,
                    conversation=conversation,
                )
        except ai_billing.PausedError as paused:
            logger.info("Morning read paused for %s (%s)", conv_id, paused.code)
            return "skipped"

        decision = outcome.get("decision") if isinstance(outcome, dict) else getattr(outcome, "decision", "")
        reasoning = outcome.get("reasoning", "") if isinstance(outcome, dict) else getattr(outcome, "reasoning", "")
        result = "skipped"

        if decision in ("won", "lost", "unclear", "answer", "reopen"):
            # The AI may think the customer needs an answer or a nudge, but this is the owner's chat,
            # so they are asked and no message is drafted. A draft could not be approved here either:
            # approving resumes a paused AI turn, and there is none behind a morning read.
            verdict = decision if decision in ("won", "lost") else "unclear"
            await self.raise_handover_card(conversation, verdict, reasoning)
            result = "handover"
        elif decision == "wait":
            update_fn = getattr(
                self.conversation_repo, "update_automation_state", default_update_automation_state
            )
            await update_fn(
                conversation_id=conv_id,
                organization_id=org_id,
                ai_automation_enabled=False,
                ai_automation_paused_reason=reasoning or WAIT_PAUSED_REASON_FALLBACK,
            )
            result = "waiting"

        await self.create_activity_fn(
            organization_id=org_id,
            whatsapp_account_id=conversation.get("whatsappAccountId"),
            conversation_id=conv_id,
            event_type="ai_brain.handover_read",
            summary=f'Morning handover read: "{decision}" — {reasoning or "no reasoning given"}.',
            metadata={"decision": decision, "reasoning": reasoning},
        )

        return result

    async def run_morning_read(self, organization_id: Any = None) -> dict[str, int]:
        """Runs the morning handover read sweep."""
        before = start_of_local_day(self.now_fn(), self.time_zone)
        result = {
            "scanned": 0,
            "handoverCards": 0,
            "waiting": 0,
            "skipped": 0,
            "failed": 0,
        }

        find_fn = getattr(
            self.conversation_repo,
            "find_conversations_due_for_handover_read",
            default_find_conversations_due_for_handover_read,
        )
        after_id = None

        while True:
            batch = await find_fn(
                organization_id=organization_id,
                before=before,
                after_id=after_id,
                limit=DUE_BATCH_SIZE,
            )
            if not batch:
                break

            for conv in batch:
                if result["scanned"] > 0:
                    await self._delay(HANDOVER_READ_DELAY_MS)

                result["scanned"] += 1
                try:
                    outcome = await self.process_conversation(conv)
                    if outcome == "handover":
                        result["handoverCards"] += 1
                    elif outcome == "waiting":
                        result["waiting"] += 1
                    else:
                        result["skipped"] += 1
                except Exception as exc:
                    result["failed"] += 1
                    logger.error(
                        "Morning handover read failed safely for conversation %s: %s",
                        conv.get("_id"),
                        exc,
                    )

            after_id = batch[-1].get("_id")

        return result


def create_handover_read_service(**kwargs: Any) -> HandoverReadService:
    return HandoverReadService(**kwargs)
