"""
Locking AI follow-ups stops promised follow-ups, and unlocking resumes them exactly once.

The promise sweep is checked at the three places a lock has to hold: before a due row is
claimed, fresh again immediately before the AI call, and (in outbound_delivery, tested there)
at the final send. Here the sweep runs against a mongomock database with the REAL repository,
outbound queue, entitlement resolver and billing, and a mock AI brain over httpx.MockTransport -
so "no provider call, no credit, no monthly request" is measured, not assumed.

Also covered: the no-argument service the runner builds is wired to the real outbound queue and
knowledge (it used to enqueue nothing while recording the promise as sent), and the
commitment extractor respects Reminders and AI follow-ups separately.
"""

from __future__ import annotations

import base64
from datetime import datetime, timedelta, timezone
import json
from unittest.mock import AsyncMock, MagicMock

import httpx
from bson import ObjectId
from mongomock_motor import AsyncMongoMockClient
import pytest

from app import ai_billing, db
from app.config import settings
from app.saas_subscription import AI_USAGE
import app.promise_follow_up as promise_module
from app.follow_up_channel import FollowUpChannel
from app.promise_follow_up import (
    PROMISE_MAX_LATENESS_MS,
    create_promise_follow_up_runner,
    create_promise_follow_up_service,
    release_promised_follow_up,
)

NOW = datetime(2026, 12, 5, 11, 30, tzinfo=timezone.utc)
DUE = NOW - timedelta(minutes=2)
PROMISE_KEY = "lead-commit:msg-9"


class MockBrain:
    """The AI brain, answering every follow-up with a usage report like the real service."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.url.path == "/health":
            return httpx.Response(200, json={"status": "ok", "capabilities": ["byok", "usage"]})
        report = [{"status": "ok", "provider": "mock", "model": "mock-model", "attempt": 1,
                   "usageReported": True, "inputTokens": 120, "outputTokens": 30}]
        header = base64.b64encode(json.dumps(report).encode()).decode()
        return httpx.Response(200, json={"message": "As promised, here are the packages."},
                              headers={"X-LLM-Usage": header})

    def followup_posts(self) -> list[httpx.Request]:
        return [r for r in self.requests if r.method == "POST" and r.url.path.endswith("/followup")]


@pytest.fixture
def env(monkeypatch):
    database = AsyncMongoMockClient().promise_lock_test
    monkeypatch.setattr(db, "get_database", lambda: database)
    # The subscriptions below are paid until a fixed date, so the clock has to stand still too.
    monkeypatch.setattr(db, "utc_now", lambda: NOW)
    brain = MockBrain()

    def route(request: httpx.Request) -> httpx.Response:
        if request.url.host == "brain.mock":
            return brain.handle(request)
        return httpx.Response(599)

    real_client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: real_client(
        transport=httpx.MockTransport(route), **{k: v for k, v in kwargs.items() if k != "transport"}))
    monkeypatch.setattr(settings, "ai_brain_enabled", True)
    monkeypatch.setattr(settings, "ai_brain_service_url", "http://brain.mock")
    monkeypatch.setattr(settings, "ai_welcome_credits", 100)
    import app.ai_brain as ai_brain_module

    ai_brain_module._capabilities.update({"checkedAt": 0.0, "byok": False})
    return {"db": database, "brain": brain}


async def _workspace(env) -> tuple[ObjectId, ObjectId]:
    """A paid workspace with 100 free credits, a monthly AI allowance and one due promise."""
    database = env["db"]
    org = ObjectId()
    await database.organizations.insert_one({
        "_id": org, "name": "Synthetic Studio", "status": "active",
        "saasSubscription": {"interval": "monthly", "amountPaise": 99900, "paidUntil": NOW + timedelta(days=20)},
        "saasLimits": {"users": 5, "whatsappAccounts": 1, "aiRequests": 50},
        "aiAutomationSettings": {"autoGreet": True},  # a workspace setting a lock must not touch
    })
    await ai_billing.ensure_indexes(database)
    await ai_billing.create_account_with_welcome_grant(org, database=database)
    conversation_id, account = ObjectId(), ObjectId()
    await database.whatsappaccounts.insert_one({"_id": account, "organizationId": org, "status": "active"})
    await database.conversations.insert_one({
        "_id": conversation_id, "organizationId": org, "whatsappAccountId": account, "contactId": ObjectId(),
        "stage": "qualified", "aiAutomationEnabled": True, "aiCategory": "event_photography",
        "aiFacts": {"city": "Bangalore"}, "lastInboundAt": NOW - timedelta(hours=20),
        "promisedFollowUpAt": DUE, "promisedFollowUpKey": PROMISE_KEY,
        "promisedFollowUpDirection": "contact_lead", "promisedFollowUpQuote": "send me the packages at 11",
    })
    return org, conversation_id


async def _set_lock(env, org: ObjectId, state: str) -> None:
    """What the Admin feature switch writes."""
    await env["db"].organizations.update_one({"_id": org}, {"$set": {"featureOverrides.ai_followups": state}})


async def _usage(env, org: ObjectId) -> dict:
    database = env["db"]
    account = await ai_billing.get_account(org, database=database)
    month = await database[AI_USAGE].find_one({"_id": f"{org}:{NOW:%Y-%m}"})
    return {
        "credits": ai_billing.available(account),
        "requests": int((month or {}).get("requests") or 0),
        "actions": await database[ai_billing.ACTIONS].count_documents({"organizationId": org}),
        "messages": await database.messages.count_documents({"organizationId": org}),
        "activities": await database.activitylogs.count_documents({"organizationId": org}),
        "brain": len(env["brain"].followup_posts()),
    }


def _service(clock: list[datetime], **kwargs):
    async def system_user(*, organization_id):
        return {"_id": ObjectId(), "organizationId": organization_id, "name": "AI Assistant"}

    # Everything else is the production default: repository, entitlement, billing, queue.
    return create_promise_follow_up_service(get_or_create_ai_system_user=system_user,
                                            now=lambda: clock[0], **kwargs)


def _same_moment(a, b) -> bool:
    def utc(value):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)

    return utc(a) == utc(b)


# ---------------------------------------------------------------------------------------------
# Lock and unlock, end to end
# ---------------------------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_locked_promise_is_left_untouched_and_costs_nothing_then_unlock_sends_it_once(env):
    org, conversation_id = await _workspace(env)
    before = await env["db"].conversations.find_one({"_id": conversation_id})
    organization_before = await env["db"].organizations.find_one({"_id": org})
    clock = [NOW]
    service = _service(clock)

    await _set_lock(env, org, "lock")
    for _ in range(3):  # several ticks: the sweep runs every few minutes
        clock[0] += timedelta(minutes=5)
        result = await service.sweep_once()
        assert result == {"scanned": 1, "sent": 0, "skipped": 1, "failed": 0}

    assert await _usage(env, org) == {"credits": 100, "requests": 0, "actions": 0, "messages": 0,
                                      "activities": 0, "brain": 0}
    # Not claimed: the due time, the key and every other field are exactly as they were.
    assert await env["db"].conversations.find_one({"_id": conversation_id}) == before
    organization = await env["db"].organizations.find_one({"_id": org})
    assert organization["aiAutomationSettings"] == organization_before["aiAutomationSettings"]

    await _set_lock(env, org, "inherit")
    clock[0] += timedelta(minutes=5)
    assert (await service.sweep_once())["sent"] == 1
    for _ in range(2):  # later ticks find nothing left to send
        clock[0] += timedelta(minutes=5)
        assert (await service.sweep_once())["scanned"] == 0

    usage = await _usage(env, org)
    assert usage["brain"] == 1 and usage["messages"] == 1 and usage["actions"] == 1
    assert usage["requests"] == 1 and usage["credits"] < 100
    message = await env["db"].messages.find_one({"organizationId": org})
    assert message["idempotencyKey"] == f"promise:{PROMISE_KEY}"
    assert message["whatsappAccountId"] == before["whatsappAccountId"]
    assert message["body"] == "As promised, here are the packages."
    assert message["authoredBy"] == "ai" and message["status"] == "queued"
    action = await env["db"][ai_billing.ACTIONS].find_one({"organizationId": org})
    assert action["actionKey"] == f"follow_up:promise:{PROMISE_KEY}"
    sent = await env["db"].activitylogs.find_one({"organizationId": org,
                                                "eventType": "ai_brain.promise_follow_up_sent"})
    assert sent is not None


@pytest.mark.asyncio
async def test_promise_gone_stale_during_the_lock_is_dropped_on_unlock_without_any_ai_call(env):
    org, conversation_id = await _workspace(env)
    clock = [NOW]
    service = _service(clock)

    await _set_lock(env, org, "lock")
    await service.sweep_once()
    clock[0] = DUE + timedelta(milliseconds=PROMISE_MAX_LATENESS_MS) + timedelta(hours=1)
    await service.sweep_once()

    await _set_lock(env, org, "inherit")
    result = await service.sweep_once()
    assert result == {"scanned": 1, "sent": 0, "skipped": 1, "failed": 0}
    usage = await _usage(env, org)
    assert usage["brain"] == 0 and usage["messages"] == 0 and usage["actions"] == 0
    assert usage["credits"] == 100 and usage["requests"] == 0
    skipped = await env["db"].activitylogs.find_one({"organizationId": org,
                                                   "eventType": "ai_brain.promise_follow_up_skipped"})
    assert skipped["metadata"]["reason"] == "too_late"
    assert (await env["db"].conversations.find_one({"_id": conversation_id}))["promisedFollowUpAt"] is None


@pytest.mark.asyncio
async def test_whatsapp_lock_also_stops_promised_follow_ups(env):
    """ai_followups requires whatsapp in the catalog, so locking WhatsApp is enough."""
    org, _ = await _workspace(env)
    await env["db"].organizations.update_one({"_id": org}, {"$set": {"featureOverrides.whatsapp": "lock"}})
    result = await _service([NOW]).sweep_once()
    assert result["skipped"] == 1
    assert (await _usage(env, org))["brain"] == 0


@pytest.mark.asyncio
async def test_lock_landing_between_claim_and_ai_call_hands_the_claim_back(env):
    org, conversation_id = await _workspace(env)
    checks: list[bool] = []

    async def lock_after_first_check(organization_id, key):
        from app.features import workspace_feature_enabled

        if checks:  # the sweep's memoised check passed; Admin locks before the fresh one
            await _set_lock(env, org, "lock")
        allowed = await workspace_feature_enabled(organization_id, key)
        checks.append(allowed)
        return allowed

    clock = [NOW]
    result = await _service(clock, feature_enabled=lock_after_first_check).sweep_once()
    assert checks == [True, False]
    assert result == {"scanned": 1, "sent": 0, "skipped": 1, "failed": 0}
    usage = await _usage(env, org)
    assert usage == {"credits": 100, "requests": 0, "actions": 0, "messages": 0, "activities": 0, "brain": 0}
    restored = await env["db"].conversations.find_one({"_id": conversation_id})
    assert _same_moment(restored["promisedFollowUpAt"], DUE)
    assert restored["promisedFollowUpKey"] == PROMISE_KEY

    await _set_lock(env, org, "inherit")
    clock[0] += timedelta(minutes=5)
    assert (await _service(clock).sweep_once())["sent"] == 1
    assert (await _usage(env, org))["messages"] == 1


@pytest.mark.asyncio
async def test_handing_back_a_claim_never_revives_a_promise_the_lead_already_answered(env):
    org, conversation_id = await _workspace(env)
    claimed = await promise_module.claim_promised_follow_up(
        conversation_id=conversation_id, organization_id=org, due_at=DUE)
    # The lead replied in between: preview update clears the promise and moves lastInboundAt.
    await env["db"].conversations.update_one({"_id": conversation_id}, {"$set": {
        "promisedFollowUpKey": None, "lastInboundAt": NOW}})
    assert await release_promised_follow_up(claimed=claimed, due_at=DUE) is False
    assert (await env["db"].conversations.find_one({"_id": conversation_id}))["promisedFollowUpAt"] is None


@pytest.mark.asyncio
async def test_handing_back_a_claim_never_overwrites_a_newer_promise(env):
    org, conversation_id = await _workspace(env)
    claimed = await promise_module.claim_promised_follow_up(
        conversation_id=conversation_id, organization_id=org, due_at=DUE)
    newer = NOW + timedelta(days=1)
    await env["db"].conversations.update_one({"_id": conversation_id}, {"$set": {
        "promisedFollowUpAt": newer, "promisedFollowUpKey": "lead-commit:msg-10"}})
    assert await release_promised_follow_up(claimed=claimed, due_at=DUE) is False
    current = await env["db"].conversations.find_one({"_id": conversation_id})
    assert _same_moment(current["promisedFollowUpAt"], newer)
    assert current["promisedFollowUpKey"] == "lead-commit:msg-10"


# ---------------------------------------------------------------------------------------------
# Checkpoints, with injected fakes
# ---------------------------------------------------------------------------------------------

def _fake_harness(feature_enabled):
    conversation = {
        "_id": "conv-1", "organizationId": "org-1", "whatsappAccountId": "account-1", "stage": "qualified",
        "aiAutomationEnabled": True, "promisedFollowUpAt": DUE, "promisedFollowUpKey": PROMISE_KEY,
    }
    fakes = {
        "find_due_promised_follow_ups": AsyncMock(side_effect=[[conversation], []]),
        "claim_promised_follow_up": AsyncMock(return_value=dict(conversation)),
        "release_promised_follow_up": AsyncMock(return_value=True),
        "find_messages_by_conversation_cursor": AsyncMock(return_value=[]),
        "outbound_message_service": MagicMock(enqueue_outbound_message=AsyncMock()),
        "build_ai_brain_context": AsyncMock(return_value={"knowledgeText": "", "styleExamples": ""}),
        "get_or_create_ai_system_user": AsyncMock(return_value={"_id": "ai-user"}),
        "get_followup": AsyncMock(return_value={"message": "hello"}),
        "create_activity": AsyncMock(),
    }
    service = create_promise_follow_up_service(
        **fakes, feature_enabled=feature_enabled, now=lambda: NOW,
        resolve_channel=AsyncMock(return_value=FollowUpChannel()))
    return service, fakes


@pytest.mark.asyncio
async def test_locked_row_is_skipped_before_the_claim():
    feature_enabled = AsyncMock(return_value=False)
    service, fakes = _fake_harness(feature_enabled)
    result = await service.sweep_once()
    assert result == {"scanned": 1, "sent": 0, "skipped": 1, "failed": 0}
    feature_enabled.assert_awaited_once_with("org-1", "ai_followups")
    fakes["claim_promised_follow_up"].assert_not_called()
    fakes["get_followup"].assert_not_called()
    fakes["create_activity"].assert_not_called()
    fakes["outbound_message_service"].enqueue_outbound_message.assert_not_called()


@pytest.mark.asyncio
async def test_fresh_lock_after_the_claim_releases_it_without_an_ai_call():
    service, fakes = _fake_harness(AsyncMock(side_effect=[True, False]))
    result = await service.sweep_once()
    assert result == {"scanned": 1, "sent": 0, "skipped": 1, "failed": 0}
    fakes["claim_promised_follow_up"].assert_awaited_once()
    release = fakes["release_promised_follow_up"]
    release.assert_awaited_once()
    assert release.call_args.kwargs["due_at"] == DUE
    assert release.call_args.kwargs["claimed"]["promisedFollowUpKey"] == PROMISE_KEY
    fakes["get_followup"].assert_not_called()
    fakes["create_activity"].assert_not_called()


@pytest.mark.asyncio
async def test_entitlement_is_memoised_per_workspace_within_a_sweep():
    feature_enabled = AsyncMock(return_value=False)
    service, fakes = _fake_harness(feature_enabled)
    rows = [{"_id": f"conv-{i}", "organizationId": "org-1", "promisedFollowUpAt": DUE} for i in range(3)]
    fakes["find_due_promised_follow_ups"].side_effect = [rows, []]
    result = await service.sweep_once()
    assert result["skipped"] == 3 and feature_enabled.await_count == 1


@pytest.mark.asyncio
async def test_module_resolver_is_used_when_nothing_is_injected(monkeypatch):
    calls = []

    async def locked(organization_id, key):
        calls.append((organization_id, key))
        return False

    monkeypatch.setattr(promise_module, "workspace_feature_enabled", locked)
    service, fakes = _fake_harness(None)
    await service.sweep_once()
    assert calls == [("org-1", "ai_followups")]
    fakes["claim_promised_follow_up"].assert_not_called()


# ---------------------------------------------------------------------------------------------
# The service the runner builds is wired to production, not to no-ops
# ---------------------------------------------------------------------------------------------

def test_default_service_uses_the_real_queue_knowledge_history_and_system_user():
    from app import ai_brain, ai_brain_context, ai_brain_system_user, conversations_repository, outbound_messages

    for service in (create_promise_follow_up_service(), create_promise_follow_up_runner().service):
        assert service._outbound_message_service.enqueue_outbound_message is outbound_messages.enqueue_outbound_message
        assert service._build_ai_brain_context is ai_brain_context.build_ai_brain_context
        assert service._get_or_create_ai_system_user is ai_brain_system_user.get_or_create_ai_system_user
        assert (service._find_messages_by_conversation_cursor
                is conversations_repository.find_messages_by_conversation_cursor)
        assert service._get_followup is ai_brain.get_followup
        assert service._release_promised_follow_up is promise_module.release_promised_follow_up


@pytest.mark.asyncio
async def test_inbound_history_from_the_real_repository_reads_as_the_lead(env):
    org, conversation_id = await _workspace(env)
    await env["db"].messages.insert_many([
        {"organizationId": org, "conversationId": conversation_id, "direction": "inbound",
         "body": "send me the packages at 11", "sentAt": NOW - timedelta(hours=20)},
        {"organizationId": org, "conversationId": conversation_id, "direction": "outbound",
         "body": "Sure, will do", "sentAt": NOW - timedelta(hours=19)},
    ])
    await _service([NOW]).sweep_once()
    posted = json.loads(env["brain"].followup_posts()[0].content)
    assert posted["transcript"] == [{"role": "lead", "text": "send me the packages at 11"},
                                    {"role": "us", "text": "Sure, will do"}]
    assert posted["knowledge_text"] != ""  # the workspace's knowledge, not an empty stub


# ---------------------------------------------------------------------------------------------
# Scheduling: the commitment extractor
# ---------------------------------------------------------------------------------------------

LC_NOW = datetime.fromisoformat("2026-10-11T06:30:00+00:00")


def _commitment_harness(entitled: dict[str, bool]):
    from app.lead_commitment import create_lead_commitment_service

    async def feature_enabled(organization_id, key):
        return entitled[key]

    fakes = {
        "classify_commitment": AsyncMock(return_value={
            "action": "contact_lead", "when": "tomorrow at 5 pm", "task": "Call Rahul back",
            "quote": "contact me tomorrow at 5", "confidence": 0.9}),
        "get_owner_actor": AsyncMock(return_value={"actor": {"_id": "owner-1"}}),
        "create_follow_up_task": AsyncMock(side_effect=lambda **kwargs: {"_id": "task-new", **kwargs}),
        "find_tasks_by_conversation": AsyncMock(return_value=[]),
        "reschedule_reminder": AsyncMock(),
        "set_promised_follow_up": AsyncMock(),
        "enqueue_commitment_retry": AsyncMock(),
    }
    service = create_lead_commitment_service(
        ai_brain_client=MagicMock(classify_commitment=fakes["classify_commitment"]),
        get_owner_actor=fakes["get_owner_actor"], create_follow_up_task=fakes["create_follow_up_task"],
        find_tasks_by_conversation=fakes["find_tasks_by_conversation"],
        reschedule_reminder=fakes["reschedule_reminder"], set_promised_follow_up=fakes["set_promised_follow_up"],
        enqueue_commitment_retry=fakes["enqueue_commitment_retry"], feature_enabled=feature_enabled,
        now=lambda: LC_NOW, logger=MagicMock(),
    )
    return service, fakes


async def _extract(service):
    return await service.extract_lead_commitment(
        organization_id="org-1", whatsapp_account_id="account-1", conversation_id="conv-1",
        text="contact me tomorrow at 5 pm", message_id="msg-1")


@pytest.mark.asyncio
async def test_commitment_with_reminders_and_ai_followups_both_locked_makes_no_ai_call(monkeypatch):
    import app.lead_commitment as lead_commitment

    monkeypatch.setattr(lead_commitment, "sync_quietly", AsyncMock())
    service, fakes = _commitment_harness({"reminders": False, "ai_followups": False})
    assert await _extract(service) == {"created": False, "updated": False}
    fakes["classify_commitment"].assert_not_called()
    fakes["create_follow_up_task"].assert_not_called()
    fakes["set_promised_follow_up"].assert_not_called()


@pytest.mark.asyncio
async def test_commitment_with_ai_followups_locked_still_reminds_the_owner_but_promises_nothing(monkeypatch):
    import app.lead_commitment as lead_commitment

    monkeypatch.setattr(lead_commitment, "sync_quietly", AsyncMock())
    service, fakes = _commitment_harness({"reminders": True, "ai_followups": False})
    assert await _extract(service) == {"created": True, "updated": False}
    fakes["create_follow_up_task"].assert_awaited_once()
    fakes["set_promised_follow_up"].assert_not_called()


@pytest.mark.asyncio
async def test_commitment_with_ai_followups_locked_moves_the_reminder_but_promises_nothing(monkeypatch):
    import app.lead_commitment as lead_commitment

    monkeypatch.setattr(lead_commitment, "sync_quietly", AsyncMock())
    service, fakes = _commitment_harness({"reminders": True, "ai_followups": False})
    fakes["find_tasks_by_conversation"].return_value = [{
        "_id": "task-old", "source": "lead_commitment", "dueAt": LC_NOW + timedelta(hours=30)}]
    assert await _extract(service) == {"created": False, "updated": True}
    fakes["reschedule_reminder"].assert_awaited_once()
    fakes["set_promised_follow_up"].assert_not_called()


@pytest.mark.asyncio
async def test_commitment_with_reminders_locked_records_the_promise_without_an_owner_task(monkeypatch):
    import app.lead_commitment as lead_commitment

    monkeypatch.setattr(lead_commitment, "sync_quietly", AsyncMock())
    service, fakes = _commitment_harness({"reminders": False, "ai_followups": True})
    assert await _extract(service) == {"created": False, "updated": False}
    fakes["create_follow_up_task"].assert_not_called()
    fakes["get_owner_actor"].assert_not_called()
    fakes["set_promised_follow_up"].assert_awaited_once()
    assert fakes["set_promised_follow_up"].call_args.kwargs["key"] == "lead-commit:msg-1"
