"""
Keeping a promise: the message the LEAD is expecting, at the time they were told.

A PORT OF backend/src/modules/followups/promise-follow-up.{service,runner}.ts
and backend/src/modules/conversations/conversation.repository.ts (promise follow-up queries).

"I'll send the packages tomorrow at 5" produces two halves:
1. A reminder on the owner's phone (lead-commitment.service.ts).
2. This service: at 5pm tomorrow the lead hears from us, without the owner having to be holding
   their phone.

WHY THIS IS A SWEEP AND NOT A PRE-QUEUED MESSAGE. The outbound queue already supports a future
`scheduledAt`, and enqueueing tomorrow's message today looks like the obvious move. It is wrong
twice over: `enqueueOutboundMessage` stamps `lastMessagePreview` and `lastOutboundAt` at ENQUEUE
time - showing tomorrow's message as already sent in today's inbox, and misleading the silence
cadence. Furthermore, drafting text 24 hours in advance risks contradicting conversation turns
that occur in between. Storing a DUE TIME on the conversation and drafting the message at the
moment it is owed avoids both defects.

NOTHING HERE TOUCHES A SOCKET. The message goes through `enqueueOutboundMessage` like every
other AI-authored message, ensuring the full downstream guard stack - allowlist, opt-out,
automation re-check, quiet hours, and `superseded_by_inbound` - still runs.

AT MOST ONE MESSAGE PER PROMISE:
1. `claim_promised_follow_up` compare-and-set on `promisedFollowUpAt`: two racing sweeps, exactly
   one winner; the loser sends nothing.
2. The idempotency key is derived from the promise itself (`promise:lead-commit:<messageId>`),
   so any post-crash retry collides on the unique index.
3. The nurture sweep skips any conversation with a promise outstanding.
4. If the lead answers first, `update_conversation_preview` nulls `promisedFollowUpAt` so the
   promise follow-up never fires.

A LOCKED WORKSPACE GETS NOTHING, AND LOSES NOTHING. The `ai_followups` entitlement is read when
the sweep runs - before the claim, and again fresh just before the AI call - so a promise owed
to a locked workspace is neither drafted, billed nor sent, and stays owed. Unlocking resumes it
once; one that has gone more than PROMISE_MAX_LATENESS_MS stale meanwhile is dropped, not fired.
"""

import asyncio
from datetime import datetime, timedelta, timezone
import logging
from typing import Any, Callable

from bson import ObjectId
from pymongo import ReturnDocument

from app import ai_billing, ai_brain, db
from app.activity import ACTIVITY_EVENTS, create_activity as default_create_activity
from app.ai_brain_context import build_ai_brain_context
from app.ai_brain_system_user import get_or_create_ai_system_user
from app.config import settings
from app.conversations_repository import find_messages_by_conversation_cursor
from app.features import workspace_feature_enabled
from app.follow_up_channel import FollowUpChannel, resolve_follow_up_channel
from app.ai_brain_context import build_transcript
from app.outbound_messages import enqueue_outbound_message
from app.silence_schedule import is_business_hour

_logger = logging.getLogger("crm-api.promise-follow-up")

DUE_BATCH_SIZE = 200

# Promised follow-ups are sold as part of AI follow-ups: one lock stops both, and the catalog's
# dependency on WhatsApp means locking WhatsApp stops them too.
FEATURE_KEY = "ai_followups"

# Everything that is neither won, lost nor closed. Mirrors the nurture sweep's own list.
ACTIVE_STAGES: tuple[str, ...] = ("new", "contacted", "qualified", "proposal")

# How stale a promise may be and still be worth keeping.
# A sweep down for a day should not wake up and fire yesterday's "as promised, here are the packages".
PROMISE_MAX_LATENESS_MS = 12 * 60 * 60 * 1000

# Past this it is no longer the time they were given, only a message, and it keeps business hours:
# a promise for the afternoon must not go out at midnight because WhatsApp came back then.
PROMISE_ON_TIME = timedelta(hours=1)

# How long a promise that failed (the AI was down, the write did not go through) is put back to be
# tried again on the next sweep. The message key is the promise's own, so a retry cannot send twice.
PROMISE_RETRY_FOR_MS = 60 * 60 * 1000

# Five minutes, and deliberately not configurable.
PROMISE_SWEEP_INTERVAL_MS = 5 * 60 * 1000


def _to_object_id(val: Any) -> ObjectId | None:
    if isinstance(val, ObjectId):
        return val
    if isinstance(val, str) and len(val) == 24:
        try:
            return ObjectId(val)
        except Exception:
            return None
    return None


def _ensure_utc(dt: Any) -> datetime:
    if isinstance(dt, datetime):
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    if isinstance(dt, str):
        cleaned = dt.replace("Z", "+00:00")
        parsed = datetime.fromisoformat(cleaned)
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    raise TypeError(f"Expected datetime or string, got {type(dt)}")


def build_promise_fact(direction: str, quote: str | None = None) -> str:
    """
    The one-line description of the promise that the prompt is built around.

    Sent as `promise_context`, which selects PROMISE_FOLLOWUP_SYSTEM over the nurture
    prompt on the AI service side. Handing verbatim lead quotes prevents inventing facts.
    """
    said = str(quote or "").strip()
    if direction == "contact_lead":
        context = "We promised to get back to them by now, and this message is us doing that."
    else:
        context = "They said they would come back to us by now, and have not yet."

    return context if said == "" else f'{context} Their words: "{said}"'


async def find_due_promised_follow_ups(
    *,
    organization_id: Any = None,
    after_id: Any = None,
    limit: int = DUE_BATCH_SIZE,
    now: datetime | None = None,
) -> list[dict[str, Any]]:
    """Conversations whose promised time has arrived."""
    now_dt = now or datetime.now(timezone.utc)
    query: dict[str, Any] = {
        "deletedAt": None,
        "promisedFollowUpAt": {"$type": "date", "$lte": now_dt},
    }
    if organization_id:
        query["organizationId"] = _to_object_id(organization_id) or organization_id
    if after_id:
        query["_id"] = {"$gt": _to_object_id(after_id) or after_id}

    cursor = db.get_database()["conversations"].find(query).sort([("_id", 1)]).limit(limit)
    return await cursor.to_list(length=limit)


async def claim_promised_follow_up(
    *,
    conversation_id: Any,
    organization_id: Any,
    due_at: datetime,
    session: Any = None,
) -> dict[str, Any] | None:
    """
    Takes ownership of a due promise, clearing it in the same write.

    COMPARE-AND-SET ON THE DUE TIME: two sweeps racing on one conversation both read
    promisedFollowUpAt, both try to claim, and exactly one matches. Returns pre-clear
    document snapshot before nulling promisedFollowUpAt.
    """
    cid = _to_object_id(conversation_id) or conversation_id
    oid = _to_object_id(organization_id) or organization_id

    return await db.get_database()["conversations"].find_one_and_update(
        {
            "_id": cid,
            "organizationId": oid,
            "promisedFollowUpAt": due_at,
        },
        {
            "$set": {
                "promisedFollowUpAt": None,
            }
        },
        return_document=ReturnDocument.BEFORE,
        session=session,
    )


async def release_promised_follow_up(
    *,
    claimed: dict[str, Any],
    due_at: datetime,
) -> bool:
    """
    Undoes a claim that found the feature locked before any AI call, so the promise is still
    owed when the workspace is unlocked.

    COMPARE-AND-SET ON THE CLAIMED STATE: the due time is put back only if nothing happened to
    the conversation since the claim. A reply from the lead clears the key and moves
    `lastInboundAt`, a newer promise sets a new due time - either one wins over the old promise.
    """
    result = await db.get_database()["conversations"].update_one(
        {
            "_id": claimed.get("_id"),
            "organizationId": claimed.get("organizationId"),
            "promisedFollowUpAt": None,
            "promisedFollowUpKey": claimed.get("promisedFollowUpKey"),
            "lastInboundAt": claimed.get("lastInboundAt"),
        },
        {"$set": {"promisedFollowUpAt": due_at, "promisedFollowUpKey": claimed.get("promisedFollowUpKey")}},
    )
    return result.modified_count == 1


def _as_object_id(value: Any) -> ObjectId | None:
    return value if isinstance(value, ObjectId) else (ObjectId(str(value)) if ObjectId.is_valid(str(value or "")) else None)


class _OutboundMessages:
    """The real outbound queue. It reads the WhatsApp number from the conversation it is given."""

    enqueue_outbound_message = staticmethod(enqueue_outbound_message)


class PromiseFollowUpService:
    """The sweep that keeps promises made to leads."""

    def __init__(
        self,
        *,
        find_due_promised_follow_ups: Callable[..., Any] = find_due_promised_follow_ups,
        claim_promised_follow_up: Callable[..., Any] = claim_promised_follow_up,
        release_promised_follow_up: Callable[..., Any] = release_promised_follow_up,
        find_messages_by_conversation_cursor: Callable[..., Any] = find_messages_by_conversation_cursor,
        outbound_message_service: Any = None,
        build_ai_brain_context: Callable[..., Any] = build_ai_brain_context,
        get_or_create_ai_system_user: Callable[..., Any] = get_or_create_ai_system_user,
        get_followup: Callable[..., Any] = ai_brain.get_followup,
        create_activity: Callable[..., Any] = default_create_activity,
        feature_enabled: Callable[..., Any] | None = None,
        resolve_channel: Callable[..., Any] = resolve_follow_up_channel,
        logger: Any = None,
        now: Callable[[], datetime] | None = None,
    ):
        self._find_due_promised_follow_ups = find_due_promised_follow_ups
        self._claim_promised_follow_up = claim_promised_follow_up
        self._release_promised_follow_up = release_promised_follow_up
        self._find_messages_by_conversation_cursor = find_messages_by_conversation_cursor
        self._outbound_message_service = outbound_message_service or _OutboundMessages()
        self._build_ai_brain_context = build_ai_brain_context
        self._get_or_create_ai_system_user = get_or_create_ai_system_user
        self._get_followup = get_followup
        self._create_activity = create_activity
        self._feature_enabled = feature_enabled
        self._resolve_channel = resolve_channel
        self._logger = logger or _logger
        self._now = now or (lambda: datetime.now(timezone.utc))

    async def _entitled(self, organization_id: Any) -> bool:
        # Resolved at call time rather than bound in __init__, so the module attribute stays
        # patchable and every check reads the workspace as it is now.
        check = self._feature_enabled or workspace_feature_enabled
        return bool(await check(organization_id, FEATURE_KEY))

    async def _record_skip(
        self,
        conversation: dict[str, Any],
        reason: str,
        due_at: Any,
    ) -> None:
        due_iso = None
        if due_at:
            try:
                due_iso = _ensure_utc(due_at).isoformat().replace("+00:00", ".000Z")
            except Exception:
                due_iso = str(due_at)

        await self._create_activity(
            organization_id=conversation.get("organizationId"),
            whatsapp_account_id=conversation.get("whatsappAccountId"),
            conversation_id=conversation.get("_id"),
            event_type=ACTIVITY_EVENTS["AI_BRAIN_PROMISE_FOLLOW_UP_SKIPPED"],
            summary="A promised follow-up came due but was not sent.",
            metadata={"reason": reason, "dueAt": due_iso},
            session=None,
        )

    async def _process_conversation(
        self,
        conversation: dict[str, Any],
        reference: datetime,
    ) -> str:
        due_at = conversation.get("promisedFollowUpAt")
        if not due_at:
            return "skipped"

        # Still owed, so not claimed: a later sweep keeps it, or drops it for being too late.
        late = _ensure_utc(reference) - _ensure_utc(due_at)
        if (PROMISE_ON_TIME < late <= timedelta(milliseconds=PROMISE_MAX_LATENESS_MS)
                and not is_business_hour(_ensure_utc(reference), settings.whatsapp_business_timezone,
                                         (settings.follow_up_window_start, settings.follow_up_window_end))):
            return "skipped"

        claimed = await self._claim_promised_follow_up(
            conversation_id=conversation.get("_id"),
            organization_id=conversation.get("organizationId"),
            due_at=due_at,
        )
        if not claimed:
            return "skipped"

        if claimed.get("optedOutAt"):
            await self._record_skip(claimed, "opted_out", due_at)
            return "skipped"

        if claimed.get("salesRejectedAt"):
            await self._record_skip(claimed, "sales_rejected", due_at)
            return "skipped"

        if claimed.get("aiAutomationEnabled") is not True or claimed.get("aiMode") == "off":
            await self._record_skip(claimed, "automation_off", due_at)
            return "skipped"

        if str(claimed.get("stage", "")) not in ACTIVE_STAGES:
            await self._record_skip(claimed, "stage_closed", due_at)
            return "skipped"

        due_dt = _ensure_utc(due_at)
        ref_dt = _ensure_utc(reference)
        diff_ms = (ref_dt - due_dt).total_seconds() * 1000

        if diff_ms > PROMISE_MAX_LATENESS_MS:
            await self._record_skip(claimed, "too_late", due_at)
            return "skipped"

        organization_id = claimed.get("organizationId")
        conversation_id = claimed.get("_id")

        channel: FollowUpChannel = await self._resolve_channel(claimed, ref_dt)
        if channel.blocked == "whatsapp_disconnected":
            # Still owed. Handed back, and dropped by the lateness rule above if the number is not
            # connected again in time.
            await self._release_promised_follow_up(claimed=claimed, due_at=due_at)
            return "skipped"
        if channel.blocked:
            await self._record_skip(claimed, channel.blocked, due_at)
            return "skipped"

        recent_messages = await self._find_messages_by_conversation_cursor(
            organization_id=organization_id,
            conversation_id=conversation_id,
            limit=40,
        )

        transcript = build_transcript(recent_messages)

        context = await self._build_ai_brain_context(
            organization_id=organization_id,
            category=claimed.get("aiCategory"),
        )

        due_timestamp = int(due_dt.timestamp() * 1000)
        fallback_key = f"{str(conversation_id)}:{due_timestamp}"
        promise_key = claimed.get("promisedFollowUpKey") or fallback_key
        idempotency_key = f"promise:{promise_key}"

        # Read fresh, not from the sweep's memo: a lock that landed after this row was claimed
        # must stop it before the provider is called or a credit is held. The claim is handed
        # back so the promise is still owed, on its normal schedule, once the feature returns.
        if not await self._entitled(organization_id):
            await self._release_promised_follow_up(claimed=claimed, due_at=due_at)
            return "locked"

        if channel.template:
            # Outside Meta's reply window. The approved wording goes out as it is, with no AI call.
            body = channel.template["preview"]
        else:
            # One promised follow-up is one billable action, keyed by the promise itself.
            try:
                async with ai_billing.ai_action(
                    _as_object_id(organization_id), "follow_up", key=idempotency_key,
                    trigger=ai_billing.AUTOMATION, conversation_id=_as_object_id(conversation_id),
                ):
                    result = await self._get_followup(
                        str(conversation_id),
                        {
                            "facts": claimed.get("aiFacts") or {},
                            "transcript": transcript,
                            "promiseContext": build_promise_fact(
                                claimed.get("promisedFollowUpDirection") or "contact_lead",
                                claimed.get("promisedFollowUpQuote"),
                            ),
                            "step": 1,
                            "total": 1,
                            "daysSilent": 0,
                            "knowledgeText": context.get("knowledgeText", ""),
                            "styleExamples": context.get("styleExamples", ""),
                            "rulesText": context.get("rulesText", ""),
                            "today": context.get("today", ""),
                            "businessName": context.get("businessName", ""),
                        },
                    )
            except ai_billing.PausedError:
                # Recorded on the lead's timeline like every other reason a promise was not kept, so
                # the owner can see it and follow up by hand.
                await self._record_skip(claimed, "ai_paused", due_at)
                return "skipped"

            body = str(result.get("message") or "").strip()
            if body == "":
                await self._record_skip(claimed, "no_message", due_at)
                return "skipped"

        system_user = await self._get_or_create_ai_system_user(organization_id=organization_id)

        enqueue_fn = getattr(
            self._outbound_message_service,
            "enqueue_outbound_message",
            getattr(self._outbound_message_service, "enqueueOutboundMessage", None),
        )
        if callable(enqueue_fn):
            await enqueue_fn(
                organization_id=organization_id,
                conversation=claimed,
                actor=system_user,
                body=body,
                idempotency_key=idempotency_key,
                authored_by="ai",
                **({"cloud_template": channel.template["payload"]} if channel.template else {}),
            )

        late_by_ms = max(0, int(diff_ms))
        due_iso = due_dt.isoformat().replace("+00:00", ".000Z")

        await self._create_activity(
            organization_id=organization_id,
            whatsapp_account_id=claimed.get("whatsappAccountId"),
            conversation_id=conversation_id,
            event_type=ACTIVITY_EVENTS["AI_BRAIN_PROMISE_FOLLOW_UP_SENT"],
            summary="AI sent the follow-up this lead was promised.",
            metadata={
                "dueAt": due_iso,
                "direction": claimed.get("promisedFollowUpDirection") or None,
                "lateByMs": late_by_ms,
            },
            session=None,
        )

        return "sent"

    async def _retry_or_give_up(self, conversation: dict[str, Any], reference: datetime) -> None:
        """The claim cleared the due time, so a failure would otherwise lose the promise for good."""
        due_at = conversation.get("promisedFollowUpAt")
        try:
            if (_ensure_utc(reference) - _ensure_utc(due_at)).total_seconds() * 1000 < PROMISE_RETRY_FOR_MS:
                await self._release_promised_follow_up(claimed=conversation, due_at=due_at)
            else:
                await self._record_skip(conversation, "failed", due_at)
        except Exception:
            self._logger.warning("Could not put back a promised follow-up for %s.", conversation.get("_id"))

    async def sweep_once(
        self,
        *,
        organization_id: Any = None,
    ) -> dict[str, int]:
        reference = self._now()
        result = {"scanned": 0, "sent": 0, "skipped": 0, "failed": 0}
        after_id = None
        entitled: dict[Any, bool] = {}

        while True:
            batch = await self._find_due_promised_follow_ups(
                organization_id=organization_id,
                after_id=after_id,
                limit=DUE_BATCH_SIZE,
                now=reference,
            )
            if not batch:
                break

            for conversation in batch:
                result["scanned"] += 1
                try:
                    org_id = conversation.get("organizationId")
                    # Checked when the sweep RUNS, before the claim. A locked row is left exactly
                    # as it is - unclaimed, due time intact, nothing on the timeline (this runs
                    # every few minutes) - so unlocking resumes it on its normal schedule.
                    if org_id not in entitled:
                        entitled[org_id] = await self._entitled(org_id)
                    if not entitled[org_id]:
                        result["skipped"] += 1
                        continue
                    outcome = await self._process_conversation(conversation, reference)
                    if outcome == "sent":
                        result["sent"] += 1
                    else:
                        if outcome == "locked":
                            entitled[org_id] = False
                        result["skipped"] += 1
                except Exception as err:
                    result["failed"] += 1
                    await self._retry_or_give_up(conversation, reference)
                    code = getattr(err, "code", None)
                    name = type(err).__name__
                    if hasattr(self._logger, "error"):
                        self._logger.error(
                            "Promise follow-up sweep failed to process a conversation safely.",
                            extra={
                                "code": code,
                                "errorName": name,
                                "conversationId": str(conversation.get("_id")),
                            },
                        )

            after_id = batch[-1].get("_id")

        return result


def create_promise_follow_up_service(**kwargs: Any) -> PromiseFollowUpService:
    return PromiseFollowUpService(**kwargs)


def _as_bool(val: Any) -> bool:
    if isinstance(val, bool):
        return val
    if isinstance(val, str):
        return val.lower() in ("true", "1", "yes")
    return False


class PromiseFollowUpRunner:
    name: str = "promise_follow_up"

    """Background interval runner for the promised follow-up sweep."""

    def __init__(
        self,
        *,
        config: Any = None,
        service: PromiseFollowUpService | None = None,
        logger: Any = None,
    ):
        cfg = config or settings
        self.config = cfg
        self.service = service or create_promise_follow_up_service()
        self.logger = logger or _logger

        self.enabled = (
            _as_bool(getattr(cfg, "promise_follow_up_enabled", False))
            and _as_bool(getattr(cfg, "whatsapp_enabled", False))
            and _as_bool(getattr(cfg, "whatsapp_outbound_delivery_enabled", False))
        )
        self.interval_ms = int(
            getattr(cfg, "promise_sweep_interval_ms", PROMISE_SWEEP_INTERVAL_MS)
        )
        self._running = False
        self._task: asyncio.Task | None = None

    async def tick(self) -> None:
        if self._running:
            return
        self._running = True
        try:
            await self.service.sweep_once()
        except Exception as err:
            code = getattr(err, "code", None)
            name = type(err).__name__
            if hasattr(self.logger, "error"):
                self.logger.error(
                    "Promise follow-up sweep tick failed safely.",
                    extra={"code": code, "errorName": name},
                )
        finally:
            self._running = False

    def start(self) -> bool:
        if not self.enabled or self._task is not None:
            return False

        async def _loop() -> None:
            while True:
                await asyncio.sleep(self.interval_ms / 1000.0)
                await self.tick()

        self._task = asyncio.create_task(_loop())
        return True

    def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            self._task = None


def create_promise_follow_up_runner(**kwargs: Any) -> PromiseFollowUpRunner:
    return PromiseFollowUpRunner(**kwargs)

