"""
The call-scheduling no-response chase obeys the workspace's Follow-ups lock ('ai_followups').

The chase ("our team will call you today") is an automatic message to the lead after an automatic
greeting, so it is Follow-ups work:

  - the sweep sends nothing to the lead while Follow-ups is locked, but still creates the owner's
    call reminder (that is Reminders, not Follow-ups);
  - a held chase is not consumed - it stays waiting, does not burn MAX_CALL_SCHEDULING_ATTEMPTS
    however long the lock lasts, and resumes once on unlock if it is still eligible (no reply
    since, not more than 12 hours late);
  - locked workspaces cannot crowd entitled chases out of a sweep;
  - the delivery gate fails a queued chase permanently while Follow-ups is locked, as a backstop.

Synthetic data and mongomock only. Nothing is sent: the outbound queue and WhatsApp are stubs.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from bson import ObjectId
from mongomock_motor import AsyncMongoMockClient

from app import call_scheduling, db, features
from app.call_scheduling import (
    FOLLOW_UPS_LOCK_RECHECK_MS,
    NO_RESPONSE_FOLLOW_UP_BODY,
    NO_RESPONSE_FOLLOW_UP_MAX_LATENESS_MS,
    create_call_scheduling_sweep_service,
    follow_up_idempotency_key,
    is_no_response_follow_up_key,
)
from app.lead_sources_common import CALL_SCHEDULING_STATUSES
from app.lead_sources_repository import MAX_CALL_SCHEDULING_ATTEMPTS, register_call_scheduling_attempt
from app.outbound_delivery import OutboundDeliveryService, default_feature_gate

SENT_AT = datetime(2026, 12, 5, 9, 0, tzinfo=timezone.utc)
DUE = SENT_AT + timedelta(hours=1)


@pytest_asyncio.fixture
async def database(monkeypatch):
    mock = AsyncMongoMockClient()["feature_lock_call_scheduling"]
    monkeypatch.setattr(db, "get_database", lambda: mock)
    return mock


class _Owner:
    actor = {"_id": ObjectId(), "displayName": "Synthetic Owner"}


async def _seed_attempt(database, org: ObjectId | None = None) -> dict[str, Any]:
    org = org or ObjectId()
    conv_id = ObjectId()
    await database.conversations.insert_one({
        "_id": conv_id, "organizationId": org, "whatsappAccountId": ObjectId(), "displayName": "Synthetic Lead",
        "aiMode": "on", "lastInboundAt": None,
    })
    return await register_call_scheduling_attempt(
        organization_id=org, lead_submission_id=ObjectId(), conversation_id=conv_id,
        whatsapp_account_id=ObjectId(), initial_message_id=ObjectId(), sent_at=SENT_AT,
    )


class _World:
    """One sweep service with a controllable clock and a switchable lock."""

    def __init__(self, locked: set[str] | None = None):
        self.now = DUE + timedelta(minutes=1)
        self.locked: set[str] = set(locked or ())
        self.queued: list[dict[str, Any]] = []
        self.entitlement_reads: list[Any] = []

        async def enabled(org_id, key):
            assert key == "ai_followups"
            self.entitlement_reads.append(org_id)
            return str(org_id) not in self.locked

        async def enqueue(**kwargs):
            self.queued.append(kwargs)
            return {"_id": ObjectId()}

        self.enabled = enabled
        self.svc = create_call_scheduling_sweep_service(
            fn_get_owner=AsyncMock(return_value=_Owner()),
            fn_enqueue_outbound=enqueue,
            fn_feature_enabled=enabled,
            now_fn=lambda: self.now,
        )

    async def sweep(self, minutes: float = 0, **kwargs):
        self.now += timedelta(minutes=minutes)
        return await self.svc.sweep_once(**kwargs)


async def _attempt(database, attempt) -> dict[str, Any]:
    return await database.callschedulingattempts.find_one({"_id": attempt["_id"]})


# ---------------------------------------------------------------------------------------------
# The sweep
# ---------------------------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_locked_sweep_creates_the_owner_reminder_but_sends_the_lead_nothing(database):
    attempt = await _seed_attempt(database)
    world = _World(locked={str(attempt["organizationId"])})

    result = await world.sweep()

    assert result.claimed == 1 and result.held == 1
    assert result.reminders_created == 1  # Reminders is not Follow-ups: the owner still gets it
    assert result.follow_ups_queued == 0 and world.queued == []
    stored = await _attempt(database, attempt)
    # Not consumed: still waiting, the send gate untouched, and this claim not counted.
    assert stored["status"] == CALL_SCHEDULING_STATUSES.WAITING
    assert stored["followUpMessageId"] is None and stored["followUpClaimedAt"] is None
    assert stored["attempts"] == 0
    assert stored["ownerReminderTaskId"] is not None
    assert await database.followuptasks.count_documents({}) == 1


@pytest.mark.asyncio
async def test_a_held_chase_is_not_rechecked_on_every_tick(database):
    attempt = await _seed_attempt(database)
    world = _World(locked={str(attempt["organizationId"])})
    await world.sweep()

    reads = len(world.entitlement_reads)
    result = await world.sweep(minutes=1)
    assert result.claimed == 0 and len(world.entitlement_reads) == reads

    result = await world.sweep(minutes=FOLLOW_UPS_LOCK_RECHECK_MS / 60_000)
    assert result.claimed == 1 and result.held == 1


@pytest.mark.asyncio
async def test_unlock_resumes_the_chase_once_without_a_second_owner_reminder(database):
    attempt = await _seed_attempt(database)
    org = str(attempt["organizationId"])
    world = _World(locked={org})
    await world.sweep()

    world.locked.discard(org)
    result = await world.sweep(minutes=FOLLOW_UPS_LOCK_RECHECK_MS / 60_000 + 1)

    assert result.follow_ups_queued == 1 and result.reminders_created == 0
    assert [q["idempotency_key"] for q in world.queued] == [follow_up_idempotency_key(attempt["initialMessageId"])]
    assert world.queued[0]["body"] == NO_RESPONSE_FOLLOW_UP_BODY and world.queued[0]["authored_by"] == "ai"
    stored = await _attempt(database, attempt)
    assert stored["status"] == CALL_SCHEDULING_STATUSES.COMPLETED
    assert await database.followuptasks.count_documents({}) == 1

    # Settled: later ticks neither resend nor reclaim.
    for _ in range(3):
        assert (await world.sweep(minutes=10)).claimed == 0
    assert len(world.queued) == 1


@pytest.mark.asyncio
async def test_a_long_lock_never_exhausts_the_chase(database):
    attempt = await _seed_attempt(database)
    org = str(attempt["organizationId"])
    world = _World(locked={org})

    held = 0
    for _ in range(MAX_CALL_SCHEDULING_ATTEMPTS * 3):
        result = await world.sweep(minutes=FOLLOW_UPS_LOCK_RECHECK_MS / 60_000 + 1)
        held += result.held
        assert result.exhausted == 0
    assert held == MAX_CALL_SCHEDULING_ATTEMPTS * 3
    stored = await _attempt(database, attempt)
    assert stored["status"] == CALL_SCHEDULING_STATUSES.WAITING and stored["attempts"] == 0

    world.locked.discard(org)
    result = await world.sweep(minutes=FOLLOW_UPS_LOCK_RECHECK_MS / 60_000 + 1)
    assert result.follow_ups_queued == 1 and len(world.queued) == 1


@pytest.mark.asyncio
async def test_unlock_more_than_12h_late_closes_the_chase_without_sending(database):
    attempt = await _seed_attempt(database)
    org = str(attempt["organizationId"])
    world = _World(locked={org})
    await world.sweep()

    world.locked.discard(org)
    world.now = DUE + timedelta(milliseconds=NO_RESPONSE_FOLLOW_UP_MAX_LATENESS_MS) + timedelta(minutes=30)
    result = await world.sweep()

    assert result.claimed == 1 and result.follow_ups_queued == 0 and world.queued == []
    stored = await _attempt(database, attempt)
    assert stored["status"] == CALL_SCHEDULING_STATUSES.COMPLETED
    assert stored["followUpMessageId"] is None
    assert "too late" in stored["lastError"]


@pytest.mark.asyncio
async def test_a_reply_during_the_lock_cancels_the_chase_on_unlock(database):
    attempt = await _seed_attempt(database)
    org = str(attempt["organizationId"])
    world = _World(locked={org})
    await world.sweep()

    await database.conversations.update_one(
        {"_id": attempt["conversationId"]}, {"$set": {"lastInboundAt": world.now + timedelta(minutes=2)}})
    world.locked.discard(org)
    result = await world.sweep(minutes=FOLLOW_UPS_LOCK_RECHECK_MS / 60_000 + 1)

    assert result.cancelled_by_reply == 1 and world.queued == []
    assert (await _attempt(database, attempt))["status"] == CALL_SCHEDULING_STATUSES.REPLIED


@pytest.mark.asyncio
async def test_locked_workspaces_cannot_crowd_out_an_entitled_chase(database):
    locked_org = ObjectId()
    for _ in range(12):
        await _seed_attempt(database, locked_org)
    entitled = await _seed_attempt(database)
    world = _World(locked={str(locked_org)})

    result = await world.sweep(limit=10)

    assert result.held == 12
    assert result.follow_ups_queued == 1
    assert [q["idempotency_key"] for q in world.queued] == [follow_up_idempotency_key(entitled["initialMessageId"])]
    # The locked workspace was asked once this pass, then remembered.
    assert world.entitlement_reads.count(locked_org) == 1


@pytest.mark.asyncio
async def test_entitlement_read_failure_fails_closed(database):
    attempt = await _seed_attempt(database)
    svc = create_call_scheduling_sweep_service(
        fn_get_owner=AsyncMock(return_value=_Owner()),
        fn_enqueue_outbound=AsyncMock(return_value={"_id": ObjectId()}),
        fn_feature_enabled=AsyncMock(side_effect=RuntimeError("entitlement store unavailable")),
        now_fn=lambda: DUE + timedelta(minutes=1),
    )

    result = await svc.sweep_once()

    assert result.held == 1 and result.follow_ups_queued == 0 and result.retrying == 0
    svc._enqueue_outbound.assert_not_awaited()
    assert (await _attempt(database, attempt))["status"] == CALL_SCHEDULING_STATUSES.WAITING


@pytest.mark.asyncio
async def test_module_level_resolver_is_used_and_patchable(database, monkeypatch):
    attempt = await _seed_attempt(database)
    seen: list[tuple[Any, str]] = []

    async def locked(org_id, key):
        seen.append((org_id, key))
        return False

    monkeypatch.setattr(call_scheduling, "workspace_feature_enabled", locked)
    enqueue = AsyncMock(return_value={"_id": ObjectId()})
    svc = create_call_scheduling_sweep_service(
        fn_get_owner=AsyncMock(return_value=_Owner()), fn_enqueue_outbound=enqueue,
        now_fn=lambda: DUE + timedelta(minutes=1),
    )

    assert (await svc.sweep_once()).held == 1
    assert seen == [(attempt["organizationId"], "ai_followups")]
    enqueue.assert_not_awaited()


# ---------------------------------------------------------------------------------------------
# The delivery backstop
# ---------------------------------------------------------------------------------------------
def _entitlement(locked: set[str]):
    async def enabled(_org, key, **_kwargs):
        return key not in locked
    return enabled


def test_only_the_chase_key_matches_not_the_owner_reminder():
    attempt_id = ObjectId()
    assert is_no_response_follow_up_key(follow_up_idempotency_key(ObjectId()))
    assert not is_no_response_follow_up_key(f"call-scheduling:{attempt_id}:owner-reminder")
    assert not is_no_response_follow_up_key(None)


@pytest.mark.asyncio
async def test_delivery_gate_blocks_a_queued_chase_while_follow_ups_are_locked(monkeypatch):
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement({"ai_followups"}))
    message = {"idempotencyKey": follow_up_idempotency_key(ObjectId()), "authoredBy": "ai"}
    assert await default_feature_gate(message, ObjectId()) == "ai_followups"


@pytest.mark.asyncio
async def test_delivery_gate_lets_the_chase_through_when_unlocked(monkeypatch):
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement(set()))
    message = {"idempotencyKey": follow_up_idempotency_key(ObjectId()), "authoredBy": "ai"}
    assert await default_feature_gate(message, ObjectId()) is None


@pytest.mark.asyncio
async def test_delivery_gate_does_not_widen_to_other_call_scheduling_keys(monkeypatch):
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement({"ai_followups"}))
    message = {"idempotencyKey": f"call-scheduling:{ObjectId()}:owner-reminder", "authoredBy": "ai"}
    assert await default_feature_gate(message, ObjectId()) is None


@pytest.mark.asyncio
async def test_a_queued_chase_is_failed_permanently_not_sent_under_a_lock(monkeypatch):
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement({"ai_followups"}))
    message = {
        "_id": ObjectId(), "organizationId": ObjectId(), "whatsappAccountId": ObjectId(),
        "conversationId": ObjectId(), "contactId": ObjectId(), "body": NO_RESPONSE_FOLLOW_UP_BODY,
        "authoredBy": "ai", "idempotencyKey": follow_up_idempotency_key(ObjectId()),
        "deliveryAttempts": 1, "createdAt": datetime.now(timezone.utc) - timedelta(minutes=1),
    }
    sent: list[Any] = []
    failed: list[dict[str, Any]] = []

    class Session:
        async def send_text_message(self, to, text=None):  # pragma: no cover - must not run
            sent.append(text)
            return {"providerMessageId": "never"}

    async def claim(**_kwargs):
        return message

    async def pii(**_kwargs):
        return {"phone": "919999999999"}

    async def mark_failed(**kwargs):
        failed.append(kwargs)

    delivery = OutboundDeliveryService(
        session_service=Session(), send_enabled=True, allowed_numbers="", claim_next_fn=claim,
        find_contact_pii_fn=pii, mark_failed_fn=mark_failed, find_conversation_fn=AsyncMock(return_value=None),
        publish_event_fn=AsyncMock(), echo_guard_service=AsyncMock(), media_storage=object(),
        feature_gate_fn=default_feature_gate,
    )
    result = await delivery.deliver_next()
    assert result["reason"] == "feature_locked:ai_followups" and result["permanent"] is True
    assert failed[0]["error"] == "feature_locked:ai_followups" and failed[0]["permanent"] is True
    assert sent == []
