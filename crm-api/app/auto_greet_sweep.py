"""
Auto-greet sweep service.

A DIRECT PORT OF backend/src/modules/ai-brain/auto-greet-sweep.service.ts.
Sends opening messages to imported leads whose pause has elapsed (autoGreetDueAt <= now).
Claims atomically via claim_auto_greet to prevent duplicate runs across instances.
On failure, releases claim via release_auto_greet_claim so the next sweep retries.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone
from typing import Any, Callable

from bson import ObjectId

from app import ai_billing
from app.activity import ACTIVITY_EVENTS, create_activity as default_create_activity
from app.config import settings
from app.conversations_repository import (
    claim_auto_greet as default_claim_auto_greet,
    find_conversations_due_for_auto_greet as default_find_conversations_due_for_auto_greet,
    mark_auto_greet_skipped as default_mark_auto_greet_skipped,
    release_auto_greet_claim as default_release_auto_greet_claim,
)
from app.features import workspace_feature_enabled
from app.imported_lead_greeting import greet_imported_lead as default_greet_imported_lead
from app.lead_sources_repository import find_lead_source_by_id as default_find_lead_source_by_id

logger = logging.getLogger("crm-api.auto-greet-sweep")

# Automatic greetings and promised follow-ups are both paid for by the Follow-ups feature.
FOLLOW_UPS_FEATURE = "ai_followups"

# How late a greeting may be and still go out. Same rule as PROMISE_MAX_LATENESS_MS: a workspace
# unlocked after a day, or a worker that was down, must not wake up and fire a backlog of
# "hi, you filled our form" at people who filled it yesterday.
LEAD_AUTO_GREET_MAX_LATENESS_MS = 12 * 60 * 60 * 1000

# Backstop on re-queries per sweep. The loop's real bound is progress: every page must reveal a
# row this pass has not seen, or it stops. A fixed small cap let more locked workspaces than the
# cap (each with a full page of older rows) starve the entitled ones queued behind them, so this
# is deliberately generous and only bounds a store that keeps inventing rows.
MAX_QUERIES_PER_SWEEP = 1000

# Mirrors the Node constant; the fallback keeps the row exact before the JSON is regenerated.
AUTO_GREET_SKIPPED_EVENT = ACTIVITY_EVENTS.get("AI_BRAIN_AUTO_GREET_SKIPPED", "ai_brain.auto_greet_skipped")


def _object_id(value: Any) -> ObjectId | None:
    return value if isinstance(value, ObjectId) else (ObjectId(str(value)) if ObjectId.is_valid(str(value or "")) else None)


def _as_utc(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    return None


class AutoGreetSweepService:
    """Auto-greet sweep service."""

    def __init__(
        self,
        *,
        config: Any = None,
        find_due_fn: Callable[..., Any] | None = None,
        claim_fn: Callable[..., Any] | None = None,
        release_claim_fn: Callable[..., Any] | None = None,
        mark_skipped_fn: Callable[..., Any] | None = None,
        find_lead_source_fn: Callable[..., Any] | None = None,
        greet_imported_lead_fn: Callable[..., Any] | None = None,
        feature_enabled_fn: Callable[..., Any] | None = None,
        create_activity_fn: Callable[..., Any] | None = None,
        delay_fn: Callable[[int], Any] | None = None,
        now_fn: Callable[[], datetime] | None = None,
    ):
        self.config = config or settings
        self.find_due_fn = find_due_fn or default_find_conversations_due_for_auto_greet
        self.claim_fn = claim_fn or default_claim_auto_greet
        self.release_claim_fn = release_claim_fn or default_release_auto_greet_claim
        self.mark_skipped_fn = mark_skipped_fn or default_mark_auto_greet_skipped
        self.find_lead_source_fn = find_lead_source_fn or default_find_lead_source_by_id
        self.greet_imported_lead_fn = greet_imported_lead_fn or default_greet_imported_lead
        # Resolved at call time, so a test that patches the module attribute is honoured.
        self.feature_enabled_fn = feature_enabled_fn
        self.create_activity_fn = create_activity_fn or default_create_activity
        self.delay_fn = delay_fn
        self.now_fn = now_fn or (lambda: datetime.now(timezone.utc))

        self.max_per_sweep = int(getattr(self.config, "lead_auto_greet_max_per_tick", 5) or 5)
        self.spacing_ms = int(getattr(self.config, "lead_auto_greet_spacing_ms", 20000) or 20000)

    async def _delay(self, ms: int) -> None:
        if self.delay_fn:
            await self.delay_fn(ms)
        else:
            await asyncio.sleep(ms / 1000.0)

    async def _follow_ups_enabled(self, org_id: Any) -> bool:
        """The workspace's CURRENT entitlement. A failed read counts as locked: fail closed."""
        check = self.feature_enabled_fn or workspace_feature_enabled
        try:
            return bool(await check(org_id, FOLLOW_UPS_FEATURE))
        except Exception as exc:
            logger.error("Follow-ups entitlement check failed for workspace %s; treated as locked: %s", org_id, exc)
            return False

    async def _close_out_too_late(self, conv: dict[str, Any], due_at: datetime) -> None:
        """A claimed greeting too stale to send: recorded, never drafted, never billed."""
        conv_id = conv["_id"]
        org_id = conv.get("organizationId")
        await self.mark_skipped_fn(conversation_id=conv_id, organization_id=org_id, reason="too_late")
        await self.create_activity_fn(
            organization_id=org_id,
            whatsapp_account_id=conv.get("whatsappAccountId"),
            conversation_id=conv_id,
            event_type=AUTO_GREET_SKIPPED_EVENT,
            summary="An automatic greeting came due but was not sent.",
            metadata={"reason": "too_late", "dueAt": due_at.isoformat().replace("+00:00", "Z")},
            session=None,
        )
        logger.info("Auto-greet closed out for %s: more than 12 hours past its due time.", conv_id)

    async def run(self) -> None:
        """
        Executes one pass of auto-greet sweep.

        Follow-ups entitlement is read when the sweep RUNS: once per workspace before claiming
        (memoised for this pass), and again fresh right before the AI is called. A locked row is
        skipped without being claimed and without a timeline entry, so its due time is untouched
        and unlocking resumes it on the normal schedule. Locked workspaces are excluded from the
        re-query so their oldest rows cannot starve everyone else's.
        """
        now = _as_utc(self.now_fn()) or datetime.now(timezone.utc)
        entitled: dict[Any, bool] = {}
        locked_orgs: list[Any] = []
        seen: set[Any] = set()
        processed = 0
        sent = 0

        def lock(org_id: Any) -> None:
            entitled[org_id] = False
            if org_id not in locked_orgs:
                locked_orgs.append(org_id)

        for _ in range(MAX_QUERIES_PER_SWEEP):
            if processed >= self.max_per_sweep:
                break
            query: dict[str, Any] = {"due_before": now, "limit": self.max_per_sweep}
            if locked_orgs:
                query["exclude_organization_ids"] = list(locked_orgs)
            batch = list(await self.find_due_fn(**query) or [])
            # A short page means nothing further is due; re-query only when a full page was read.
            exhausted = len(batch) < self.max_per_sweep
            due = [conv for conv in batch if conv["_id"] not in seen]
            if not due:
                # No progress: everything due was already handled this pass.
                break

            for conv in due:
                if processed >= self.max_per_sweep:
                    break
                conv_id = conv["_id"]
                org_id = conv.get("organizationId")
                seen.add(conv_id)

                if org_id not in entitled:
                    entitled[org_id] = await self._follow_ups_enabled(org_id)
                if not entitled[org_id]:
                    lock(org_id)
                    continue

                due_at = _as_utc(conv.get("autoGreetDueAt"))
                too_late = (
                    due_at is not None
                    and (now - due_at).total_seconds() * 1000 > LEAD_AUTO_GREET_MAX_LATENESS_MS
                )

                claimed = await self.claim_fn(
                    conversation_id=conv_id,
                    organization_id=org_id,
                )
                if not claimed:
                    continue

                if too_late:
                    # Not counted against the per-sweep budget: nothing is sent, and a stale
                    # backlog left after a long lock should not hold fresh leads behind it.
                    try:
                        await self._close_out_too_late(conv, due_at)
                    except Exception as exc:
                        logger.error("Auto-greet close-out failed for %s: %s", conv_id, exc)
                    continue

                processed += 1

                try:
                    lead_source_id = conv.get("leadSourceId")
                    lead_source = None
                    if lead_source_id:
                        lead_source = await self.find_lead_source_fn(
                            lead_source_id=lead_source_id,
                            organization_id=org_id,
                        )

                    approved_to_message_first = (
                        lead_source.get("autoGreetEnabled") is True
                        if lead_source_id and lead_source
                        else bool(conv.get("manualOutreachApprovedAt"))
                    )

                    if not approved_to_message_first:
                        logger.info(
                            "Auto-greet skipped for %s: nothing approves messaging them first.",
                            conv_id,
                        )
                        continue

                    if not lead_source_id:
                        origin = "manual"
                    elif (
                        lead_source
                        and lead_source.get("kind") == "meta_lead_ads"
                        and lead_source.get("callSchedulingEnabled") is True
                    ):
                        origin = "form_call_scheduling"
                    else:
                        origin = "form"

                    source_label = (lead_source.get("name") if lead_source else None) or "our enquiry form"

                    if sent > 0:
                        await self._delay(self.spacing_ms)

                    # Fresh, not memoised: a lock that landed during this sweep (or during the
                    # spacing pause) must stop the AI call. The claim goes back untouched so the
                    # greeting resumes on its normal schedule after an unlock.
                    if not await self._follow_ups_enabled(org_id):
                        lock(org_id)
                        await self.release_claim_fn(conversation_id=conv_id, organization_id=org_id)
                        logger.info("Auto-greet held for %s: Follow-ups were locked mid-sweep.", conv_id)
                        continue

                    # One opening message is one billable action. Keyed by the conversation, so a
                    # greeting retried after a crash is charged once. A paused workspace (no credits,
                    # automation limit reached, own key missing) raises here before anything is sent,
                    # and the claim is released below so the greeting goes out once AI is back.
                    async with ai_billing.ai_action(
                        _object_id(org_id), "lead_greeting", key=f"greet:{conv_id}",
                        trigger=ai_billing.AUTOMATION, conversation_id=_object_id(conv_id),
                    ):
                        await self.greet_imported_lead_fn(
                            organization_id=org_id,
                            conversation=conv,
                            source_label=source_label,
                            category=conv.get("aiCategory"),
                            origin=origin,
                            origin_note=conv.get("manualOriginNote"),
                        )

                    sent += 1

                except ai_billing.PausedError as paused:
                    # The workspace cannot run AI right now (no credits, automation limit, own key
                    # missing). Hand the claim back, leave this row off the budget and skip the
                    # workspace for the rest of the pass, so its backlog cannot hold up greetings
                    # for workspaces that can still run.
                    processed -= 1
                    lock(org_id)
                    try:
                        await self.release_claim_fn(conversation_id=conv_id, organization_id=org_id)
                    except Exception:
                        pass
                    logger.info("Auto-greet paused for %s (%s); claim released.", conv_id, paused.code)

                except Exception as exc:
                    try:
                        await self.release_claim_fn(
                            conversation_id=conv_id,
                            organization_id=org_id,
                        )
                    except Exception:
                        pass
                    logger.error("Auto-greet failed for %s; claim released to retry: %s", conv_id, exc)

            if exhausted:
                break

        if sent > 0:
            logger.info("Auto-greet sweep opened conversations with %d imported leads.", sent)


def create_auto_greet_sweep_service(**kwargs: Any) -> AutoGreetSweepService:
    return AutoGreetSweepService(**kwargs)
