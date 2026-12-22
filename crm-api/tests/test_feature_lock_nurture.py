"""
Silence nudges re-read the Follow-ups lock ('ai_followups') right before the billable AI call.

The sweep checks each workspace once per pass (memoised). A lock that lands after that check -
during a long pass, or while context is being built - must still stop the AI call, leave the
nurture step where it was so an unlock resumes the same nudge, and mark the workspace locked for
the rest of the pass.

Synthetic data and mongomock only. The AI brain, billing and the outbound queue are stubs.
"""
from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from bson import ObjectId
from mongomock_motor import AsyncMongoMockClient

from app import ai_billing, db, nurture_sweep

NOW = datetime(2026, 11, 19, 8, tzinfo=timezone.utc)


@pytest_asyncio.fixture
async def database(monkeypatch):
    mock = AsyncMongoMockClient()["feature_lock_nurture"]
    monkeypatch.setattr(db, "get_database", lambda: mock)
    return mock


@pytest.fixture
def stubs(monkeypatch):
    """Everything after the entitlement check, recorded instead of run."""
    recorded = {"actions": [], "queued": []}

    @asynccontextmanager
    async def _fake_ai_action(organization_id, feature, **kwargs):
        recorded["actions"].append({"organization_id": organization_id, "feature": feature, **kwargs})
        yield None

    async def _enqueue(**kwargs):
        recorded["queued"].append(kwargs)
        return {"_id": ObjectId()}

    monkeypatch.setattr(ai_billing, "ai_action", _fake_ai_action)
    monkeypatch.setattr(nurture_sweep, "build_ai_brain_context", AsyncMock(return_value={}))
    monkeypatch.setattr(nurture_sweep, "get_or_create_ai_system_user", AsyncMock(return_value={"_id": ObjectId()}))
    monkeypatch.setattr(nurture_sweep, "enqueue_outbound_message", _enqueue)
    monkeypatch.setattr(nurture_sweep, "banquet_applied_at", AsyncMock(return_value=None))
    return recorded


async def _quiet_conversation(database, org) -> dict:
    """Silent long enough that the second follow-up came due an hour before NOW, on a live number."""
    account = ObjectId()
    await database.whatsappaccounts.insert_one({"_id": account, "organizationId": org, "status": "active"})
    conversation = {
        "_id": ObjectId(), "organizationId": org, "whatsappAccountId": account, "stage": "contacted",
        "aiAutomationEnabled": True, "nurtureEnabled": True, "createdAt": NOW - timedelta(days=15),
        "lastInboundAt": NOW - timedelta(hours=73), "lastOutboundAt": NOW - timedelta(hours=48), "nurtureStep": 1,
    }
    await database.conversations.insert_one(conversation)
    return conversation


class _Repo:
    def __init__(self, conversations):
        self.conversations = conversations
        self.bump_nurture_step = AsyncMock(return_value={"ok": True})
        self.mark_conversation_cold = AsyncMock()

    async def find_nurturable_conversations(self, **kwargs):
        return list(self.conversations) if kwargs.get("after_id") is None else []


def _service(repo, feature, followup=None):
    return nurture_sweep.NurtureSweepService(
        conversation_repo=repo,
        message_repo=type("Messages", (), {"find_messages_by_conversation_cursor": AsyncMock(
            return_value=[{"direction": "out", "status": "sent", "body": "Shall I hold the date?"}])})(),
        get_followup_fn=followup or AsyncMock(return_value={"message": "Synthetic nudge"}),
        create_activity_fn=AsyncMock(),
        feature_enabled_fn=feature,
        now_fn=lambda: NOW,
    )


@pytest.mark.asyncio
async def test_lock_landing_after_the_sweep_check_stops_the_ai_call_and_keeps_the_step(database, stubs):
    org = ObjectId()
    first, second = await _quiet_conversation(database, org), await _quiet_conversation(database, org)
    repo = _Repo([first, second])
    # Entitled at the memoised sweep check, locked by the time the first nudge would call the AI.
    feature = AsyncMock(side_effect=[True, False])
    followup = AsyncMock(return_value={"message": "Synthetic nudge"})
    svc = _service(repo, feature, followup)

    result = await svc.sweep_once()

    assert result == {"scanned": 2, "nudged": 0, "markedCold": 0, "skipped": 2, "failed": 0}
    followup.assert_not_awaited()
    assert stubs["actions"] == [] and stubs["queued"] == []  # no billing, nothing queued
    repo.bump_nurture_step.assert_not_awaited()  # the step is untouched, so unlock resumes it
    svc.create_activity_fn.assert_not_awaited()
    # Two reads only: the sweep's check, then the fresh one. The lock was written back to the memo,
    # so the second conversation in the same workspace was skipped without asking again.
    assert feature.await_count == 2
    assert all(call.args == (org, "ai_followups") for call in feature.await_args_list)


@pytest.mark.asyncio
async def test_unlock_resumes_the_same_nudge_once(database, stubs):
    org = ObjectId()
    conversation = await _quiet_conversation(database, org)
    repo = _Repo([conversation])
    followup = AsyncMock(return_value={"message": "Synthetic nudge"})

    locked_mid_sweep = _service(repo, AsyncMock(side_effect=[True, False]), followup)
    assert (await locked_mid_sweep.sweep_once())["skipped"] == 1

    entitled = _service(repo, AsyncMock(return_value=True), followup)
    assert (await entitled.sweep_once())["nudged"] == 1

    followup.assert_awaited_once()
    step = followup.await_args.kwargs["step"]
    assert step == 2  # the nudge that was held, not a later one
    assert [action["feature"] for action in stubs["actions"]] == ["follow_up"]
    assert [q["idempotency_key"] for q in stubs["queued"]] == [stubs["actions"][0]["key"]]
    repo.bump_nurture_step.assert_awaited_once()
    assert repo.bump_nurture_step.await_args.kwargs["step"] == step


@pytest.mark.asyncio
async def test_fresh_check_failure_fails_closed(database, stubs):
    org = ObjectId()
    repo = _Repo([await _quiet_conversation(database, org)])
    feature = AsyncMock(side_effect=[True, RuntimeError("entitlement store unavailable")])
    followup = AsyncMock(return_value={"message": "Synthetic nudge"})
    svc = _service(repo, feature, followup)

    result = await svc.sweep_once()

    assert result["skipped"] == 1 and result["failed"] == 0 and result["nudged"] == 0
    followup.assert_not_awaited()
    assert stubs["actions"] == [] and stubs["queued"] == []
    repo.bump_nurture_step.assert_not_awaited()


@pytest.mark.asyncio
async def test_direct_call_with_a_locked_workspace_never_reaches_the_ai(database, stubs):
    """process_conversation guards itself, not only when called from sweep_once."""
    org = ObjectId()
    repo = _Repo([])
    followup = AsyncMock(return_value={"message": "Synthetic nudge"})
    svc = _service(repo, AsyncMock(return_value=False), followup)
    memo: dict = {}

    assert await svc.process_conversation(await _quiet_conversation(database, org), NOW, entitled=memo) == "skipped"
    assert memo == {org: False}
    followup.assert_not_awaited()
    assert stubs["actions"] == []
    repo.bump_nurture_step.assert_not_awaited()


@pytest.mark.asyncio
async def test_module_level_resolver_is_used_when_nothing_is_injected(database, stubs):
    """The real resolver: a workspace with no organization document is locked."""
    org = ObjectId()
    repo = _Repo([await _quiet_conversation(database, org)])
    followup = AsyncMock(return_value={"message": "Synthetic nudge"})
    svc = _service(repo, None, followup)

    assert (await svc.sweep_once())["skipped"] == 1
    followup.assert_not_awaited()
    assert stubs["actions"] == []


@pytest.mark.asyncio
async def test_entitled_workspace_is_read_once_per_pass_and_fresh_per_nudge(database, stubs):
    org = ObjectId()
    repo = _Repo([await _quiet_conversation(database, org), await _quiet_conversation(database, org)])
    feature = AsyncMock(return_value=True)
    svc = _service(repo, feature)

    result = await svc.sweep_once()

    assert result["nudged"] == 2
    assert feature.await_count == 1 + 2
    assert len(stubs["actions"]) == 2 and len(stubs["queued"]) == 2
