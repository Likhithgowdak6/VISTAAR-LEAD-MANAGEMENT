"""
Nurture sweep service for AI Brain.

PORTED FROM backend/src/modules/ai-brain/nurture-sweep.service.ts, and since then the one that runs:
in production Node only holds the WhatsApp connections, and every business sweep happens here.

Finds enquiries that have gone quiet, and when one is due a follow-up (silence_schedule.py) has the
AI write it from the conversation itself and queues it. Three things keep that safe:

  - the conversation is claimed in one conditional write that re-checks everything that could have
    changed, so two workers cannot both follow up and nobody is messaged after stepping out;
  - nothing is stored ahead of time. What is due is worked out from the conversation each sweep, so
    a restart loses nothing and a reply cancels the follow-up by existing;
  - every ending is written to `followUp` on the conversation, in words staff can be shown.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from bson import ObjectId

from app import ai_billing, ai_brain
from app.activity import create_activity
from app.ai_brain_approval import find_pending_approval_for_conversation, is_open_draft
from app.ai_brain_context import build_ai_brain_context, build_transcript
from app.ai_brain_system_user import get_or_create_ai_system_user
from app.config import settings
from app.conversations_repository import (
    block_follow_up as default_block_follow_up,
    bump_nurture_step as default_bump_nurture_step,
    claim_follow_up as default_claim_follow_up,
    find_messages_by_conversation_cursor as default_find_messages_by_conversation_cursor,
    find_nurturable_conversations as default_find_nurturable_conversations,
    finish_follow_up as default_finish_follow_up,
    mark_conversation_cold as default_mark_conversation_cold,
)
from app.event_date import days_until_event_date, format_event_date
from app.follow_up_channel import find_account, resolve_follow_up_channel
from app.follow_up_reasons import follow_up_reason_text
from app.inbound_history import REACHED_CUSTOMER
from app.lead_score import LEAD_SCORE_BANDS
from app.message_direction import is_outbound
from app.outbound_messages import enqueue_outbound_message
from app.saas_subscription import utc
from app.sales_setup import BANQUET_FOLLOW_UP_HOURS, banquet_applied_at
from app.features import workspace_feature_enabled
from app.silence_schedule import (
    DEFAULT_SILENCE_TIMEZONE,
    SilenceDecision,
    SilenceScheduleInput,
    decide_silence_follow_up,
    parse_follow_up_hours,
    silence_anchor,
)

logger = logging.getLogger("crm-api.nurture-sweep")

MS_PER_DAY = 24 * 60 * 60 * 1000
NURTURABLE_BATCH_SIZE = 200

# How many follow-ups one workspace may send per sweep. The rest stay due and go out on the next
# one: a burst of messages to people who did not just write is what gets a number reported.
MAX_FOLLOW_UPS_PER_SWEEP = 5

# Waits after a follow-up the AI could not write. After the last one it is given up on, visibly.
FOLLOW_UP_RETRY_DELAYS = (timedelta(minutes=5), timedelta(minutes=15), timedelta(hours=1))

# Matched word for word by backend/src/constants/automation-pauses.ts, which is what switches the AI
# back on when the customer writes again. tests/test_follow_ups.py compares the two.
WENT_QUIET_PAUSED_REASON = (
    "No reply to the last follow-up, so the AI stopped following up. It will answer if they write again."
)
BANQUET_COMPLETED_PAUSED_REASON = "Banquet follow-up schedule completed."
LOW_INTENT_INTERVAL_MULTIPLIER = 2

# Silence nudges are paid for by the Follow-ups feature.
FOLLOW_UPS_FEATURE = "ai_followups"


def parse_nurture_followup_days(csv_str: str) -> list[int]:
    """Parses NURTURE_FOLLOWUP_DAYS ("2,5,9,15") into a sorted, deduped list of positive-day thresholds."""
    if not csv_str:
        return []
    days: list[int] = []
    for entry in csv_str.split(","):
        cleaned = entry.strip()
        try:
            val = int(cleaned)
            if val > 0:
                days.append(val)
        except ValueError:
            continue
    return sorted(list(set(days)))


def furthest_earned_bump(days_silent: int, schedule: list[int] | tuple[int, ...]) -> int:
    """The furthest 1-indexed follow-up earned by days_silent against schedule.

    E.g. for schedule [2, 5, 9, 15] and days_silent=21, this returns 4.
    """
    earned = 0
    for idx, day in enumerate(schedule):
        if days_silent >= day:
            earned = idx + 1
    return earned


def compress_schedule_for_event(
    schedule: list[int] | tuple[int, ...],
    last_allowed_day: int,
) -> list[int]:
    """The configured cadence, squeezed into the days still available before the event.

    last_allowed_day is the last day-of-silence a nudge may land on (the day BEFORE the event).
    """
    if not schedule:
        return []
    last_scheduled_day = schedule[-1]
    if last_allowed_day >= last_scheduled_day:
        return list(schedule)
    if last_allowed_day < 1:
        return []

    factor = last_allowed_day / last_scheduled_day
    compressed = [
        max(1, round(day * factor))
        for day in schedule
        if round(day * factor) <= last_allowed_day
    ]
    return sorted(list(set(compressed)))


def build_daily_schedule(max_follow_ups: int) -> list[int]:
    """The daily cadence: one nudge a day, day 1 through max_follow_ups."""
    limit = max(0, int(max_follow_ups))
    return list(range(1, limit + 1))


def schedule_for_band(
    schedule: list[int] | tuple[int, ...],
    band: str | None,
    multiplier: int = LOW_INTENT_INTERVAL_MULTIPLIER,
) -> list[int]:
    """Cadence for one lead score band.

    Low intent leads have intervals multiplied (default 2x).
    """
    if band != LEAD_SCORE_BANDS.get("LOW_INTENT", "low_intent") or multiplier <= 1:
        return list(schedule)

    slowed = [max(1, round(day * multiplier)) for day in schedule]
    return sorted(list(set(slowed)))


def event_passed_paused_reason(event_date: datetime) -> str:
    """Pause reason when event date has passed."""
    return f"Their event on {format_event_date(event_date)} has passed — stopped following up."


def _days_since(date: datetime, reference: datetime) -> int:
    ref_ts = reference.timestamp()
    d_ts = date.timestamp()
    return max(0, int((ref_ts - d_ts) / (24 * 3600)))


def follow_up_schedule(
    conversation: dict[str, Any], *, now: datetime, banquet: bool, has_reply_window: bool,
) -> SilenceScheduleInput:
    """
    Everything the schedule needs from one conversation and the configuration.

    Shared with ai_status.py, so the time staff are shown is the time the sweep will act on.
    """
    return SilenceScheduleInput(
        last_inbound_at=conversation.get("lastInboundAt"),
        last_outbound_at=conversation.get("lastOutboundAt"),
        created_at=conversation.get("createdAt"),
        nurture_resumed_at=conversation.get("nurtureResumedAt"),
        nurture_step=conversation.get("nurtureStep") or 0,
        event_date=conversation.get("eventDate"),
        time_zone=settings.whatsapp_business_timezone or DEFAULT_SILENCE_TIMEZONE,
        now=now,
        follow_up_hours=BANQUET_FOLLOW_UP_HOURS if banquet else parse_follow_up_hours(settings.nurture_follow_up_hours),
        send_window=(settings.follow_up_window_start, settings.follow_up_window_end),
        has_reply_window=has_reply_window,
    )


def is_banquet_lead(conversation: dict[str, Any], banquet_started_at: datetime | None) -> bool:
    created_at = conversation.get("createdAt")
    return isinstance(created_at, datetime) and banquet_started_at is not None and (
        utc(created_at) >= utc(banquet_started_at)
    )


def our_last_message_arrived(recent_messages: list[dict[str, Any]]) -> bool:
    """
    False when everything we wrote since the customer last did is still queued or failed.

    They are not ignoring us then; they never heard from us. Newest first.
    """
    for message in recent_messages:
        if not is_outbound(message):
            return False
        if message.get("status") in REACHED_CUSTOMER:
            return True
    return False


async def _get_followup(conversation_id: str, **params: Any) -> dict:
    return await ai_brain.get_followup(conversation_id, params)


class NurtureSweepService:
    """Nurture sweep service directly matching Node NurtureSweepService."""

    def __init__(
        self,
        *,
        conversation_repo: Any = None,
        message_repo: Any = None,
        get_followup_fn: Callable[..., Any] | None = None,
        create_activity_fn: Callable[..., Any] | None = None,
        feature_enabled_fn: Callable[..., Any] | None = None,
        now_fn: Callable[[], datetime] | None = None,
    ):
        self.conversation_repo = conversation_repo
        self.message_repo = message_repo
        self.get_followup_fn = get_followup_fn or _get_followup
        self.create_activity_fn = create_activity_fn or create_activity
        # Resolved at call time, so a test that patches the module attribute is honoured.
        self.feature_enabled_fn = feature_enabled_fn
        self.now_fn = now_fn or (lambda: datetime.now(timezone.utc))

    async def _follow_ups_enabled(self, org_id: Any) -> bool:
        """The workspace's CURRENT entitlement. A failed read counts as locked: fail closed."""
        check = self.feature_enabled_fn or workspace_feature_enabled
        try:
            return bool(await check(org_id, FOLLOW_UPS_FEATURE))
        except Exception as exc:
            logger.error("Follow-ups entitlement check failed for workspace %s; treated as locked: %s", org_id, exc)
            return False

    async def process_conversation(
        self,
        conversation: dict[str, Any],
        reference: datetime,
        *,
        banquet_started_at: datetime | None = None,
        entitled: dict[Any, bool] | None = None,
    ) -> str:
        """Processes a single nurturable conversation.

        `entitled` is the sweep's per-workspace Follow-ups memo; a lock found here is written
        back so the rest of the pass skips that workspace without asking again.

        Returns:
            "nudged", "cold", or "skipped".
        """
        conv_id = conversation["_id"]
        org_id = conversation.get("organizationId")
        cycle = {"lastInboundAt": conversation.get("lastInboundAt"),
                 "nurtureResumedAt": conversation.get("nurtureResumedAt")}

        # 1. A LEAD WHO SAID NO IS NEVER NUDGED AGAIN
        if conversation.get("salesRejectedAt"):
            return "skipped"

        # 2. A PROMISE OUTRANKS THE CADENCE
        if conversation.get("promisedFollowUpAt"):
            return "skipped"

        current_step = conversation.get("nurtureStep") or 0
        event_date = conversation.get("eventDate")
        days_until_event = days_until_event_date(event_date, reference) if event_date else None
        banquet = is_banquet_lead(conversation, banquet_started_at)
        account = await find_account(conversation)
        inp = follow_up_schedule(
            conversation, now=reference, banquet=banquet,
            has_reply_window=(account or {}).get("provider") == "cloud",
        )
        decision = decide_silence_follow_up(inp)
        anchor = silence_anchor(inp)
        days_silent = _days_since(anchor, reference) if anchor else 0

        # Event has passed -> mark cold
        if event_date and days_until_event is not None and days_until_event < 0:
            mark_fn = getattr(self.conversation_repo, "mark_conversation_cold", default_mark_conversation_cold)
            marked = await mark_fn(
                conversation_id=conv_id,
                organization_id=org_id,
                paused_reason=event_passed_paused_reason(event_date),
                expected_cycle=cycle,
            )
            if marked is None:
                return "skipped"
            await self.create_activity_fn(
                organization_id=org_id,
                whatsapp_account_id=conversation.get("whatsappAccountId"),
                conversation_id=conv_id,
                event_type="ai_brain.nurture_marked_cold",
                summary=f"Stopped following up: their event on {format_event_date(event_date)} has passed.",
                metadata={
                    "daysSilent": days_silent,
                    "nurtureStep": current_step,
                    "eventDate": event_date.isoformat() if hasattr(event_date, "isoformat") else str(event_date),
                    "daysUntilEvent": days_until_event,
                },
            )
            return "cold"

        # Event is TODAY -> skip
        if days_until_event == 0:
            return "skipped"

        # Sequence expired without event date -> mark cold
        if not decision.send and decision.reason == "window_expired":
            mark_fn = getattr(self.conversation_repo, "mark_conversation_cold", default_mark_conversation_cold)
            marked = await mark_fn(
                conversation_id=conv_id,
                organization_id=org_id,
                paused_reason=BANQUET_COMPLETED_PAUSED_REASON if banquet else WENT_QUIET_PAUSED_REASON,
                expected_cycle=cycle,
            )
            if marked is None:
                return "skipped"
            await self.create_activity_fn(
                organization_id=org_id,
                whatsapp_account_id=conversation.get("whatsappAccountId"),
                conversation_id=conv_id,
                event_type="ai_brain.nurture_marked_cold",
                summary=f"Stopped following up after {days_silent} day(s) without a reply. The AI will answer if they write again.",
                metadata={"daysSilent": days_silent, "nurtureStep": current_step},
            )
            return "cold"

        # Not due, awaiting our reply, or other non-send reason
        if not decision.send:
            return "skipped"

        return await self._send_due_follow_up(
            conversation, reference, decision, inp, days_silent=days_silent,
            days_until_event=days_until_event, cycle=cycle, entitled=entitled,
        )

    async def _send_due_follow_up(
        self,
        conversation: dict[str, Any],
        reference: datetime,
        decision: SilenceDecision,
        schedule: SilenceScheduleInput,
        *,
        days_silent: int,
        days_until_event: int | None,
        cycle: dict[str, Any],
        entitled: dict[Any, bool] | None,
    ) -> str:
        conv_id = conversation["_id"]
        org_id = conversation.get("organizationId")
        anchor = silence_anchor(schedule)
        step = decision.step or 1
        total = len(schedule.follow_up_hours)
        key = f"nurture:{conv_id}:{int(anchor.timestamp() * 1000)}:{step}"

        async def block(reason: str) -> str:
            """Due, and not going out for a reason somebody can do something about."""
            block_fn = getattr(self.conversation_repo, "block_follow_up", default_block_follow_up)
            if await block_fn(conversation=conversation, key=key, step=step, due_at=decision.due_at,
                              reason=reason, now=reference):
                await self.create_activity_fn(
                    organization_id=org_id,
                    whatsapp_account_id=conversation.get("whatsappAccountId"),
                    conversation_id=conv_id,
                    event_type="ai_brain.nurture_not_sent",
                    summary=f"A follow-up is due but was not sent: {follow_up_reason_text(reason)}",
                    metadata={"step": step, "reason": reason},
                )
            return "skipped"

        if is_open_draft(await find_pending_approval_for_conversation(
                organization_id=org_id, conversation_id=conv_id)):
            return await block("awaiting_approval")

        channel = await resolve_follow_up_channel(conversation, reference)
        if channel.blocked:
            return await block(channel.blocked)

        find_messages_fn = getattr(
            self.message_repo,
            "find_messages_by_conversation_cursor",
            default_find_messages_by_conversation_cursor,
        )
        recent_messages = await find_messages_fn(organization_id=org_id, conversation_id=conv_id, limit=40) or []
        if not our_last_message_arrived(recent_messages):
            return await block("last_message_not_delivered")

        context = {} if channel.template else await build_ai_brain_context(
            organization_id=org_id, category=conversation.get("aiCategory"),
        )

        # Fresh, not memoised: the sweep's check may be minutes old by now (a long pass, slow
        # context reads), and a lock that landed since must stop the billable AI call. The step is
        # not bumped, so an unlock resumes this exact nudge.
        if not await self._follow_ups_enabled(org_id):
            if entitled is not None:
                entitled[org_id] = False
            logger.info("Nurture nudge held for %s: Follow-ups were locked mid-sweep.", conv_id)
            return "skipped"

        claim_fn = getattr(self.conversation_repo, "claim_follow_up", default_claim_follow_up)
        claimed = await claim_fn(
            conversation=conversation, key=key, step=step, due_at=decision.due_at, now=reference,
        )
        # Another worker has it, it was already dealt with, or something changed since this
        # conversation was read - a reply, an opt-out, a person stepping in.
        if not claimed:
            return "skipped"

        async def finish(status: str, reason: str | None = None, next_attempt_at: datetime | None = None) -> None:
            finish_fn = getattr(self.conversation_repo, "finish_follow_up", default_finish_follow_up)
            await finish_fn(conversation_id=conv_id, organization_id=org_id, key=key, status=status,
                            reason=reason, next_attempt_at=next_attempt_at, now=reference)

        try:
            if channel.template:
                body = channel.template["preview"]
            else:
                body = await self._write_follow_up(
                    conversation, key, transcript=build_transcript(recent_messages), context=context,
                    step=step, total=total, days_silent=days_silent,
                )
                if not body:
                    # The AI read the thread and there is nothing to chase: they have what they
                    # need, or said they would come back in their own time.
                    await finish("skipped", "nothing_to_follow_up")
                    return "skipped"

            await enqueue_outbound_message(
                organization_id=org_id,
                conversation=conversation,
                actor=await get_or_create_ai_system_user(organization_id=org_id),
                body=body,
                idempotency_key=key,
                authored_by="ai",
                **({"cloud_template": channel.template["payload"]} if channel.template else {}),
            )
        except ai_billing.PausedError as paused:
            # Out of credits, over the monthly automation limit, or the workspace's own key is
            # missing or rejected. Nothing advanced, so the next sweep after the owner tops up (or
            # fixes the key) sends it.
            logger.info("Nurture nudge paused for %s (%s)", conv_id, paused.code)
            await finish("blocked", "ai_paused_for_workspace")
            return "skipped"
        except Exception:
            attempts = int((claimed.get("followUp") or {}).get("attempts") or 1)
            if attempts <= len(FOLLOW_UP_RETRY_DELAYS):
                await finish("retry", "ai_unavailable", reference + FOLLOW_UP_RETRY_DELAYS[attempts - 1])
            else:
                await finish("failed", "ai_unavailable")
            raise

        bump_fn = getattr(self.conversation_repo, "bump_nurture_step", default_bump_nurture_step)
        updated = await bump_fn(
            conversation_id=conv_id,
            organization_id=org_id,
            step=step,
            expected_cycle=cycle,
        )
        if updated is None:
            # A reply/resume superseded this draft. Delivery rejects its old-cycle key.
            await finish("skipped", "superseded_by_inbound")
            return "skipped"

        await finish("queued")
        await self.create_activity_fn(
            organization_id=org_id,
            whatsapp_account_id=conversation.get("whatsappAccountId"),
            conversation_id=conv_id,
            event_type="ai_brain.nurture_sent",
            summary=f"AI sent silence follow-up {step} after {days_silent} day(s) of silence.",
            metadata={
                "step": step,
                "total": total,
                "daysSilent": days_silent,
                "daysUntilEvent": days_until_event,
                "template": bool(channel.template),
            },
        )

        return "nudged"

    async def _write_follow_up(
        self, conversation: dict[str, Any], key: str, *, transcript: list[dict[str, str]],
        context: dict[str, Any], step: int, total: int, days_silent: int,
    ) -> str:
        """The message, or "" when the AI judged there is nothing to follow up."""
        conv_id = conversation["_id"]
        org_id = conversation.get("organizationId")
        # One nudge is one billable action, keyed like the message it produces: a sweep that
        # crashes after the provider answered and runs again is not charged twice. The mode
        # (credits or the workspace's own key) is resolved here, when the job runs.
        async with ai_billing.ai_action(_billing_org(org_id), "follow_up", key=key,
                                        trigger=ai_billing.AUTOMATION, conversation_id=_billing_org(conv_id)):
            result = await self.get_followup_fn(
                conversation_id=str(conv_id),
                facts=conversation.get("aiFacts") or {},
                transcript=transcript,
                step=step,
                total=total,
                days_silent=days_silent,
                knowledge_text=context.get("knowledgeText", ""),
                rules_text=context.get("rulesText", ""),
                style_examples=context.get("styleExamples", ""),
                business_name=context.get("businessName", ""),
                today=context.get("today", ""),
            )
        message = str((result or {}).get("message") or "").strip()
        if not message and not (result or {}).get("skip_reason"):
            raise RuntimeError("The AI returned an empty follow-up.")
        return message

    async def sweep_once(self, organization_id: Any = None) -> dict[str, int]:
        """Performs one complete nurture sweep."""
        reference = self.now_fn()
        result = {
            "scanned": 0,
            "nudged": 0,
            "markedCold": 0,
            "skipped": 0,
            "failed": 0,
        }

        find_fn = getattr(self.conversation_repo, "find_nurturable_conversations", default_find_nurturable_conversations)
        after_id = None
        banquet_starts = {}
        entitled: dict[Any, bool] = {}
        sent_by_org: dict[Any, int] = {}
        # Old enough that the last step has been and gone, whatever it was waiting for.
        longest = max(*parse_follow_up_hours(settings.nurture_follow_up_hours), *BANQUET_FOLLOW_UP_HOURS)
        contacted_since = reference - timedelta(hours=longest, days=4)

        while True:
            batch = await find_fn(
                organization_id=organization_id,
                after_id=after_id,
                limit=NURTURABLE_BATCH_SIZE,
                now=reference,
                contacted_since=contacted_since,
            )
            if not batch:
                break

            for conv in batch:
                result["scanned"] += 1
                try:
                    org_id = conv.get("organizationId")
                    # Checked when the sweep RUNS, not when the lead went quiet: a workspace whose
                    # AI follow-ups were locked in between gets no nudge, and its conversation
                    # keeps its step so unlocking resumes exactly where it stopped.
                    if org_id not in entitled:
                        entitled[org_id] = await self._follow_ups_enabled(org_id)
                    if not entitled[org_id] or sent_by_org.get(org_id, 0) >= MAX_FOLLOW_UPS_PER_SWEEP:
                        result["skipped"] += 1
                        continue
                    if org_id and org_id not in banquet_starts:
                        banquet_starts[org_id] = await banquet_applied_at(org_id)
                    outcome = await self.process_conversation(
                        conv, reference, banquet_started_at=banquet_starts.get(org_id), entitled=entitled,
                    )
                    if outcome == "nudged":
                        result["nudged"] += 1
                        sent_by_org[org_id] = sent_by_org.get(org_id, 0) + 1
                    elif outcome == "cold":
                        result["markedCold"] += 1
                    else:
                        result["skipped"] += 1
                except Exception as exc:
                    result["failed"] += 1
                    logger.error(
                        "Nurture sweep failed to process conversation %s safely: %s",
                        conv.get("_id"),
                        exc,
                    )

            after_id = batch[-1].get("_id")

        return result


def _billing_org(value: Any) -> ObjectId | None:
    return value if isinstance(value, ObjectId) else (ObjectId(str(value)) if ObjectId.is_valid(str(value or "")) else None)


def create_nurture_sweep_service(**kwargs: Any) -> NurtureSweepService:
    return NurtureSweepService(**kwargs)

