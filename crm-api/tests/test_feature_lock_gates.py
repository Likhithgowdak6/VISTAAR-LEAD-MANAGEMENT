"""
Feature locks that must stop AI work at the last step, not only at the screen.

  - The delivery gate: a queued nudge, promised follow-up or automatic greeting is not sent while
    Follow-ups is locked (or WhatsApp, which Follow-ups needs). An owner-approved send is not
    Follow-ups work and is unaffected.
  - The AI brain is WhatsApp-only: an Instagram thread never reaches it.
  - Drafting on an Instagram thread while Instagram is locked is refused before any billing.
  - Node's brain proxy refuses an action whose catalog feature is locked, before credits or the
    monthly AI request are touched.
  - A WhatsApp lock stops AI replies to leads (brain turn and proxy) and the owner's self-chat
    question/instruction, with nothing spent and nothing sent.

Synthetic workspaces on mongomock; the brain and providers are mock transports.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock

import pytest
from bson import ObjectId

from app import ai_billing, ai_brain, ai_brain_service, features
from app.call_scheduling import AUTO_GREET_KEY_PREFIX
from app.config import settings
from app.deps import AuthContext, authenticate, require_password_changed
from app.main import app
from app.outbound_delivery import OutboundDeliveryService, default_feature_gate
from app.permissions import AI_AUTOMATION_MANAGE, AI_GENERATE, AI_KNOWLEDGE_MANAGE, CONVERSATIONS_READ_ALL
from tests.test_ai_credit_routes import (  # noqa: F401 - the shared HTTP fixture and helpers
    SERVICE_KEY,
    _balance,
    _run,
    _workspace,
    env,
)
from tests.test_ai_pilot import _brain_posts, _on_plan, _requests_used, pilot  # noqa: F401

DRAFTERS = [AI_GENERATE, CONVERSATIONS_READ_ALL]


def _lock(env, org: ObjectId, *keys: str) -> dict[str, str]:
    overrides = {key: "lock" for key in keys}
    _run(env["db"].organizations.update_one({"_id": org}, {"$set": {"featureOverrides": overrides}}))
    return overrides


def _as_locked(org: ObjectId, permissions: list[str], overrides: dict[str, str]) -> AuthContext:
    """`_as` from the credit-route tests, with the workspace row carrying its feature overrides -
    which is what `authenticate` loads in production."""
    auth = AuthContext(user={"_id": ObjectId(), "name": "Synthetic Admin", "email": "admin@example.test",
                             "organizationId": org},
                       organization={"_id": org, "name": "Synthetic", "status": "active",
                                     "featureOverrides": overrides},
                       session={}, permissions=list(permissions))
    app.dependency_overrides[require_password_changed] = lambda: auth
    app.dependency_overrides[authenticate] = lambda: auth  # what `require_feature` reads
    return auth


def _actions(env, org) -> int:
    return _run(env["db"][ai_billing.ACTIONS].count_documents({"organizationId": org}))


# ---------------------------------------------------------------------------------------------
# Final send: the delivery gate
# ---------------------------------------------------------------------------------------------

FOLLOW_UP_KEYS = [
    "nurture:conv1:2",
    "promise:lead-commit:64b000000000000000000001",
    f"{AUTO_GREET_KEY_PREFIX}64b000000000000000000002",
]


def _entitlement(locked: set[str]):
    async def enabled(_org, key, **_kwargs):
        return key not in locked
    return enabled


@pytest.mark.asyncio
@pytest.mark.parametrize("key", FOLLOW_UP_KEYS)
async def test_delivery_gate_blocks_follow_up_work_while_follow_ups_are_locked(monkeypatch, key):
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement({"ai_followups"}))
    assert await default_feature_gate({"idempotencyKey": key, "authoredBy": "ai"}, ObjectId()) == "ai_followups"


@pytest.mark.asyncio
@pytest.mark.parametrize("key", FOLLOW_UP_KEYS)
async def test_delivery_gate_lets_follow_up_work_through_when_unlocked(monkeypatch, key):
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement(set()))
    assert await default_feature_gate({"idempotencyKey": key, "authoredBy": "ai"}, ObjectId()) is None


@pytest.mark.asyncio
async def test_delivery_gate_leaves_owner_approved_and_human_sends_alone(monkeypatch):
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement({"ai_followups"}))
    org = ObjectId()
    assert await default_feature_gate({"idempotencyKey": "ai-brain-approved:abc", "authoredBy": "ai"}, org) is None
    assert await default_feature_gate({"idempotencyKey": None, "authoredBy": "human"}, org) is None


@pytest.mark.asyncio
async def test_delivery_gate_still_checks_whatsapp_first(monkeypatch):
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement({"whatsapp"}))
    gate = await default_feature_gate({"idempotencyKey": "ai-brain-approved:abc", "authoredBy": "ai"}, ObjectId())
    assert gate == "whatsapp"


@pytest.mark.asyncio
async def test_a_queued_promise_is_failed_permanently_not_sent_under_a_lock(monkeypatch):
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement({"ai_followups"}))
    message = {
        "_id": ObjectId(), "organizationId": ObjectId(), "whatsappAccountId": ObjectId(),
        "conversationId": ObjectId(), "contactId": ObjectId(), "body": "As promised, here are the dates.",
        "authoredBy": "ai", "idempotencyKey": "promise:lead-commit:64b000000000000000000003",
        "deliveryAttempts": 1, "createdAt": datetime.now(timezone.utc) - timedelta(minutes=1),
    }
    sent: list[Any] = []
    failed: list[dict[str, Any]] = []

    class Session:
        async def send_text_message(self, to, text=None):
            sent.append(text)
            return {"providerMessageId": "never"}

        async def send_media_message(self, *args, **kwargs):
            sent.append(args)
            return {"providerMessageId": "never"}

    async def claim(**_kwargs):
        return message

    async def pii(**_kwargs):
        return {"phone": "919999999999"}

    async def mark_failed(**kwargs):
        failed.append(kwargs)

    async def no_conversation(**_kwargs):
        return None

    async def no_publish(**_kwargs):
        return None

    delivery = OutboundDeliveryService(
        session_service=Session(), send_enabled=True, allowed_numbers="", claim_next_fn=claim,
        find_contact_pii_fn=pii, mark_failed_fn=mark_failed, find_conversation_fn=no_conversation,
        publish_event_fn=no_publish, echo_guard_service=AsyncMock(), media_storage=object(),
        feature_gate_fn=default_feature_gate,
    )
    result = await delivery.deliver_next()
    assert result["reason"] == "feature_locked:ai_followups" and result["permanent"] is True
    assert failed[0]["error"] == "feature_locked:ai_followups" and failed[0]["permanent"] is True
    assert sent == []


# ---------------------------------------------------------------------------------------------
# The AI brain answers WhatsApp only
# ---------------------------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_an_instagram_thread_never_reaches_the_brain(monkeypatch):
    monkeypatch.setattr(settings, "ai_brain_enabled", True)
    calls: list[str] = []

    async def record(name):
        calls.append(name)
        return None

    monkeypatch.setattr(ai_brain_service, "find_pending_approval_for_conversation",
                        lambda **_kwargs: record("pending"))
    monkeypatch.setattr(ai_brain, "classify_intent", lambda *a, **k: record("intent"))
    monkeypatch.setattr(ai_brain, "send_lead_message", lambda *a, **k: record("lead_message"))
    monkeypatch.setattr(ai_brain, "_post", AsyncMock())

    await ai_brain_service.handle_inbound_message_for_automation(
        organization_id=ObjectId(),
        conversation={"_id": ObjectId(), "channel": "instagram", "aiAutomationEnabled": True, "aiMode": "on"},
        inbound_message_id="mid.1",
        inbound_text="Is the hall free on the 14th?",
    )
    assert calls == []
    ai_brain._post.assert_not_awaited()


@pytest.mark.asyncio
async def test_an_owner_instruction_cannot_resume_an_instagram_thread(monkeypatch):
    update = AsyncMock()
    monkeypatch.setattr(ai_brain_service, "update_automation_state", update)
    monkeypatch.setattr(ai_brain_service, "create_activity", AsyncMock())

    with pytest.raises(ai_brain_service.AiBrainChannelUnsupported):
        await ai_brain_service.resume_escalated_conversation_with_instruction(
            organization_id=ObjectId(),
            conversation={"_id": ObjectId(), "channel": "instagram", "aiAutomationEnabled": False},
            instruction="Offer the Saturday slot",
            owner_message_id="owner-1",
        )
    update.assert_not_awaited()


# ---------------------------------------------------------------------------------------------
# Drafting on an Instagram thread while Instagram is locked
# ---------------------------------------------------------------------------------------------

def _draft_ready(monkeypatch):
    """Everything a draft needs short of the provider, so only the channel guard can stop it."""
    from app import ai_draft

    async def context(**_kwargs):
        return {"systemPrompt": "Facts", "threadText": "Hi", "contextMessageCount": 1}

    async def not_limited(**_kwargs):
        return {"limited": False}

    monkeypatch.setattr(settings, "ai_enabled", True, raising=False)
    monkeypatch.setattr(ai_draft, "build_reply_draft_context", context)
    monkeypatch.setattr(ai_draft, "check_ai_draft_rate_limit", not_limited, raising=False)


def _thread(env, org, channel: str | None) -> ObjectId:
    conversation = ObjectId()
    row = {"_id": conversation, "organizationId": org, "status": "open"}
    if channel:
        row["channel"] = channel
    _run(env["db"].conversations.insert_one(row))
    return conversation


def test_drafting_on_an_instagram_thread_is_refused_while_instagram_is_locked(pilot, monkeypatch):
    org = _workspace(pilot)
    _on_plan(pilot, org)
    overrides = _lock(pilot, org, "instagram")
    _as_locked(org, DRAFTERS, overrides)
    _draft_ready(monkeypatch)
    conversation = _thread(pilot, org, "instagram")

    response = pilot["client"].post(f"/api/v1/conversations/{conversation}/ai-draft")

    assert response.status_code == 403, response.text
    error = response.json()["error"]
    assert error["code"] == "FEATURE_LOCKED" and error["details"]["feature"] == "instagram"
    assert _actions(pilot, org) == 0
    assert _requests_used(pilot, org) == 0
    assert _balance(pilot, org) == 100
    assert _brain_posts(pilot) == []


@pytest.mark.parametrize("channel, locked", [(None, ("instagram",)), ("instagram", ())])
def test_drafting_is_unchanged_on_whatsapp_or_with_instagram_unlocked(pilot, monkeypatch, channel, locked):
    from app import ai_draft

    org = _workspace(pilot)
    overrides = _lock(pilot, org, *locked)
    _as_locked(org, DRAFTERS, overrides)
    generate = AsyncMock(return_value={"id": "draft-1"})
    monkeypatch.setattr(ai_draft, "generate_reply_draft_for_actor", generate)
    conversation = _thread(pilot, org, channel)

    response = pilot["client"].post(f"/api/v1/conversations/{conversation}/ai-draft")

    assert response.status_code == 201, response.text
    generate.assert_awaited_once()


def test_ai_brain_routes_refuse_an_instagram_thread_while_instagram_is_locked(pilot, monkeypatch):
    from app.routers import ai_brain as ai_brain_router

    org = _workspace(pilot)
    overrides = _lock(pilot, org, "instagram")
    _as_locked(org, [*DRAFTERS, AI_AUTOMATION_MANAGE], overrides)
    outcome = AsyncMock(return_value={"outcome": "open"})
    monkeypatch.setattr(ai_brain_router, "check_outcome_for_actor", outcome)
    conversation = _thread(pilot, org, "instagram")

    response = pilot["client"].post(f"/api/v1/ai-brain/conversations/{conversation}/outcome/check")

    assert response.status_code == 403, response.text
    assert response.json()["error"]["code"] == "FEATURE_LOCKED"
    outcome.assert_not_awaited()


# ---------------------------------------------------------------------------------------------
# Node's brain proxy
# ---------------------------------------------------------------------------------------------

def _proxied(env, org, path: str):
    return env["client"].post(
        f"/internal/v1/ai-brain/{path}", json={"raw_text": "Rough note", "facts": {}},
        headers={"X-Service-Key": SERVICE_KEY, "X-AI-Organization": str(org), "X-AI-Action-Key": "node:lock:1",
                 "X-AI-Trigger": "automation", "X-AI-Count-Request": "1"})


@pytest.mark.parametrize("feature, path_for", [
    ("ai_knowledge", lambda conversation: "v1/knowledge/optimize"),
    ("ai_followups", lambda conversation: f"v1/conversations/{conversation}/followup"),
])
def test_proxy_refuses_a_locked_feature_before_any_billing(pilot, feature, path_for):
    org = _workspace(pilot)
    _on_plan(pilot, org)
    _lock(pilot, org, feature)
    conversation = _thread(pilot, org, None)

    response = _proxied(pilot, org, path_for(conversation))

    assert response.status_code == 403, response.text
    error = response.json()["error"]
    assert error["code"] == "FEATURE_LOCKED" and error["details"]["feature"] == feature
    assert error["details"]["reason"] == features.REASON_WORKSPACE_LOCK
    assert _actions(pilot, org) == 0
    assert _requests_used(pilot, org) == 0
    assert _balance(pilot, org) == 100
    assert _brain_posts(pilot) == []


def test_proxy_follow_up_is_refused_when_whatsapp_is_locked(pilot):
    """Follow-ups need WhatsApp, so a WhatsApp lock switches them off too."""
    org = _workspace(pilot)
    _lock(pilot, org, "whatsapp")
    conversation = _thread(pilot, org, None)

    response = _proxied(pilot, org, f"v1/conversations/{conversation}/followup")

    assert response.status_code == 403 and response.json()["error"]["details"]["feature"] == "ai_followups"
    assert _brain_posts(pilot) == []


def test_proxy_runs_an_unlocked_follow_up_as_before(pilot):
    org = _workspace(pilot)
    _on_plan(pilot, org)
    conversation = _thread(pilot, org, None)

    response = _proxied(pilot, org, f"v1/conversations/{conversation}/followup")

    assert response.status_code == 200, response.text
    assert len(_brain_posts(pilot)) == 1
    assert _requests_used(pilot, org) == 1


# ---------------------------------------------------------------------------------------------
# The knowledge route itself
# ---------------------------------------------------------------------------------------------

def test_optimizing_a_note_is_refused_while_ai_knowledge_is_locked(pilot, monkeypatch):
    org = _workspace(pilot)
    overrides = _lock(pilot, org, "ai_knowledge")
    _as_locked(org, [AI_KNOWLEDGE_MANAGE], overrides)
    post = AsyncMock(return_value={"label": "x", "content": "y", "category": "policy", "notes": ""})
    monkeypatch.setattr(ai_brain, "_post", post)

    response = pilot["client"].post("/api/v1/ai/knowledge/optimize", json={"rawText": "We close at 11pm."})

    assert response.status_code == 403, response.text
    assert response.json()["error"]["code"] == "FEATURE_LOCKED"
    post.assert_not_awaited()


# ---------------------------------------------------------------------------------------------
# WhatsApp lock: AI replies to leads
# ---------------------------------------------------------------------------------------------

def _brain_spies(monkeypatch) -> list[str]:
    calls: list[str] = []

    async def record(name):
        calls.append(name)
        return None

    monkeypatch.setattr(ai_brain_service, "find_pending_approval_for_conversation",
                        lambda **_kwargs: record("pending"))
    monkeypatch.setattr(ai_brain, "classify_intent", lambda *a, **k: record("intent"))
    monkeypatch.setattr(ai_brain, "send_lead_message", lambda *a, **k: record("lead_message"))
    monkeypatch.setattr(ai_brain, "_post", AsyncMock())
    return calls


async def _whatsapp_turn():
    await ai_brain_service.handle_inbound_message_for_automation(
        organization_id=ObjectId(),
        conversation={"_id": ObjectId(), "aiAutomationEnabled": True, "aiMode": "on"},
        inbound_message_id="wamid.1",
        inbound_text="Is the hall free on the 14th?",
    )


@pytest.mark.asyncio
async def test_a_whatsapp_lock_stops_the_ai_turn_before_the_brain(monkeypatch):
    monkeypatch.setattr(settings, "ai_brain_enabled", True)
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement({"whatsapp"}))
    calls = _brain_spies(monkeypatch)

    await _whatsapp_turn()

    assert calls == []
    ai_brain._post.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_failing_entitlement_check_also_stops_the_ai_turn(monkeypatch):
    monkeypatch.setattr(settings, "ai_brain_enabled", True)

    async def broken(*_args, **_kwargs):
        raise RuntimeError("synthetic outage")

    monkeypatch.setattr(features, "workspace_feature_enabled", broken)
    calls = _brain_spies(monkeypatch)

    await _whatsapp_turn()  # never throws

    assert calls == []


@pytest.mark.asyncio
async def test_an_unlocked_workspace_still_reaches_the_ai_turn(monkeypatch):
    monkeypatch.setattr(settings, "ai_brain_enabled", True)
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement(set()))
    calls = _brain_spies(monkeypatch)

    await _whatsapp_turn()

    assert calls[:1] == ["pending"]


def _lead_work(env, path: str, body: dict[str, Any], org: ObjectId | None, key: str):
    headers = {"X-Service-Key": SERVICE_KEY, "X-AI-Action-Key": key, "X-AI-Trigger": "automation",
               "X-AI-Count-Request": "1"}
    if org is not None:
        headers["X-AI-Organization"] = str(org)
    return env["client"].post(f"/internal/v1/ai-brain/{path}", json=body, headers=headers)


@pytest.mark.parametrize("path_for", [
    lambda conversation: f"v1/conversations/{conversation}/lead-message",
    lambda conversation: "v1/intent",
])
def test_proxy_refuses_lead_work_while_whatsapp_is_locked(pilot, path_for):
    org = _workspace(pilot)
    _on_plan(pilot, org)
    _lock(pilot, org, "whatsapp")
    conversation = _thread(pilot, org, None)

    response = _lead_work(pilot, path_for(conversation), {"conversation_id": str(conversation), "text": "Hi"},
                          org, "wa:1")

    assert response.status_code == 403, response.text
    error = response.json()["error"]
    assert error["code"] == "FEATURE_LOCKED" and error["details"]["feature"] == "whatsapp"
    assert _actions(pilot, org) == 0
    assert _requests_used(pilot, org) == 0
    assert _balance(pilot, org) == 100
    assert _brain_posts(pilot) == []


def test_proxy_finds_the_workspace_through_the_conversation_for_a_lead_reply(pilot):
    org = _workspace(pilot)
    _lock(pilot, org, "whatsapp")
    conversation = _thread(pilot, org, None)

    response = _lead_work(pilot, f"v1/conversations/{conversation}/lead-message", {"text": "Hi"}, None, "wa:2")

    assert response.status_code == 403 and response.json()["error"]["details"]["feature"] == "whatsapp"
    assert _brain_posts(pilot) == []


def test_proxy_runs_lead_work_as_before_with_whatsapp_unlocked(pilot):
    org = _workspace(pilot)
    _on_plan(pilot, org)
    conversation = _thread(pilot, org, None)

    response = _lead_work(pilot, f"v1/conversations/{conversation}/lead-message", {"text": "Hi"}, org, "wa:3")

    assert response.status_code == 200, response.text
    assert len(_brain_posts(pilot)) == 1
    assert _requests_used(pilot, org) == 1


def test_proxy_lead_screening_without_any_workspace_keeps_its_old_behaviour(pilot):
    """No workspace header and no conversation: nobody to check and nobody to bill - forwarded as before."""
    response = _lead_work(pilot, "v1/intent", {"text": "Hi"}, None, "wa:4")

    assert response.status_code != 403, response.text
    assert len(_brain_posts(pilot)) == 1


# ---------------------------------------------------------------------------------------------
# WhatsApp lock: the owner's self-chat assistant
# ---------------------------------------------------------------------------------------------

def _owner_chat(monkeypatch, *, locked: set[str]):
    from app import ai_brain_approval, conversations_repository

    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement(locked))
    monkeypatch.setattr(ai_brain_approval, "list_pending_approvals", AsyncMock(return_value=[]))
    escalated = {"_id": ObjectId(), "displayName": "Riya", "aiAutomationEnabled": False}
    monkeypatch.setattr(conversations_repository, "find_most_recently_escalated_conversation",
                        AsyncMock(return_value=escalated))
    resume = AsyncMock()
    monkeypatch.setattr(ai_brain_service, "resume_escalated_conversation_with_instruction", resume)
    notify = AsyncMock()
    spies = {
        "resume": resume,
        "question": AsyncMock(return_value={"kind": "answered", "message": "Three bookings this week."}),
        "payment": AsyncMock(return_value=False),
        "notify": notify,
    }
    return spies, type("Notify", (), {"notify_owner": notify})()


async def _owner_says(spies, notify_service, text="Offer them the Saturday slot"):
    from app.owner_approval_card import handle_owner_approval_reply

    await handle_owner_approval_reply(
        organization_id=ObjectId(), whatsapp_account_id=ObjectId(), text=text, message_id="owner-1",
        notify_service=notify_service, handle_payment_reply=spies["payment"],
        handle_owner_question=spies["question"],
    )


@pytest.mark.asyncio
async def test_owner_question_and_instruction_do_nothing_while_whatsapp_is_locked(monkeypatch):
    spies, notify_service = _owner_chat(monkeypatch, locked={"whatsapp"})

    await _owner_says(spies, notify_service)

    spies["question"].assert_not_awaited()  # no owner_assistant credit
    spies["resume"].assert_not_awaited()    # no lead thread resumed
    spies["notify"].assert_not_awaited()    # nothing sent, not even an apology
    spies["payment"].assert_awaited_once()  # a payment answer is still read first


@pytest.mark.asyncio
async def test_owner_instruction_resumes_the_lead_with_whatsapp_unlocked(monkeypatch):
    spies, notify_service = _owner_chat(monkeypatch, locked=set())
    spies["question"].return_value = {"kind": "not_a_question"}

    await _owner_says(spies, notify_service)

    spies["question"].assert_awaited_once()
    spies["resume"].assert_awaited_once()
    assert "back on it for Riya" in spies["notify"].call_args.kwargs["text"]


# ---------------------------------------------------------------------------------------------
# WhatsApp lock: owner decisions on a pending draft, and screening that feeds Reminders
# ---------------------------------------------------------------------------------------------

def test_proxy_refuses_an_owner_edit_while_whatsapp_is_locked(pilot):
    """An "edit" is a billed draft revision whose card and reply could never be sent."""
    org = _workspace(pilot)
    _on_plan(pilot, org)
    _lock(pilot, org, "whatsapp")
    conversation = _thread(pilot, org, None)

    response = _lead_work(pilot, f"v1/conversations/{conversation}/owner-decision",
                          {"verdict": "edit", "instruction": "Make it shorter"}, org, "wa:edit:1")

    assert response.status_code == 403, response.text
    assert response.json()["error"]["details"]["feature"] == "whatsapp"
    assert _actions(pilot, org) == 0
    assert _requests_used(pilot, org) == 0
    assert _balance(pilot, org) == 100
    assert _brain_posts(pilot) == []


@pytest.mark.parametrize("path", ["v1/commitment", "v1/rejection"])
def test_proxy_keeps_commitment_and_rejection_running_under_a_whatsapp_lock(pilot, path):
    """They feed Reminders tasks and the "lead said no" stop, not a WhatsApp reply."""
    org = _workspace(pilot)
    _on_plan(pilot, org)
    _lock(pilot, org, "whatsapp")
    conversation = _thread(pilot, org, None)

    response = _lead_work(pilot, path, {"conversation_id": str(conversation), "text": "Call me Friday"},
                          org, f"wa:{path.split('/')[-1]}")

    assert response.status_code == 200, response.text
    assert len(_brain_posts(pilot)) == 1


class _ReachedBrain(Exception):
    pass


def _pending_draft(monkeypatch, *, locked: set[str], channel: str | None = None):
    conversation = {"_id": ObjectId(), "organizationId": ObjectId(), "whatsappAccountId": ObjectId()}
    if channel:
        conversation["channel"] = channel
    monkeypatch.setattr(ai_brain_service, "load_visible_conversation_for_actor",
                        AsyncMock(return_value=conversation))
    monkeypatch.setattr(ai_brain_service, "find_pending_approval_for_conversation",
                        AsyncMock(return_value={"_id": ObjectId(), "code": "K7"}))
    # Reaching the brain is the signal; what happens after it is covered elsewhere.
    decide = AsyncMock(side_effect=_ReachedBrain())
    monkeypatch.setattr(ai_brain, "send_owner_decision", decide)
    monkeypatch.setattr(features, "workspace_feature_enabled", _entitlement(locked))
    return conversation, decide


async def _decide(conversation, verdict="edit"):
    return await ai_brain_service.resolve_approval_for_actor(
        organization_id=conversation["organizationId"], conversation_id=conversation["_id"],
        permissions=DRAFTERS, actor={"_id": ObjectId()}, verdict=verdict, instruction="Make it shorter")


@pytest.mark.asyncio
@pytest.mark.parametrize("verdict", ["edit", "approve"])
async def test_deciding_a_whatsapp_draft_is_refused_while_whatsapp_is_locked(monkeypatch, verdict):
    from fastapi import HTTPException

    conversation, decide = _pending_draft(monkeypatch, locked={"whatsapp"})

    with pytest.raises(HTTPException) as refused:
        await _decide(conversation, verdict)

    assert refused.value.status_code == 403
    assert refused.value.detail["error"]["code"] == "FEATURE_LOCKED"
    decide.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("locked, channel, verdict", [
    (set(), None, "edit"),
    ({"whatsapp"}, "instagram", "edit"),
    ({"whatsapp"}, None, "skip"),
])
async def test_deciding_a_draft_still_works_with_whatsapp_on_on_instagram_or_to_discard(
        monkeypatch, locked, channel, verdict):
    conversation, decide = _pending_draft(monkeypatch, locked=locked, channel=channel)
    with pytest.raises(_ReachedBrain):
        await _decide(conversation, verdict)
    decide.assert_awaited_once()


# ---------------------------------------------------------------------------------------------
# WhatsApp lock: the morning handover read
# ---------------------------------------------------------------------------------------------

def _morning_read(feature_enabled_fn):
    from app.handover_read import create_handover_read_service

    approval_repo = AsyncMock()
    approval_repo.find_pending_approval_for_conversation = AsyncMock(return_value=None)
    approval_repo.find_latest_handover_card = AsyncMock(return_value=None)
    return create_handover_read_service(
        conversation_repo=AsyncMock(), approval_repo=approval_repo,
        classify_outcome_fn=AsyncMock(return_value={"decision": "won", "reasoning": "Booked"}),
        send_handover_card_fn=AsyncMock(), create_activity_fn=AsyncMock(),
        enqueue_conversation_changed_fn=AsyncMock(), delay_fn=AsyncMock(), feature_enabled_fn=feature_enabled_fn)


@pytest.mark.asyncio
@pytest.mark.parametrize("feature_enabled_fn", [
    AsyncMock(return_value=False),
    AsyncMock(side_effect=RuntimeError("database down")),
])
async def test_the_morning_read_makes_no_ai_call_while_whatsapp_is_locked(monkeypatch, feature_enabled_fn):
    opened: list[str] = []

    @asynccontextmanager
    async def _ai_action(*_args, **kwargs):
        opened.append(kwargs["key"])
        yield None

    monkeypatch.setattr(ai_billing, "ai_action", _ai_action)
    svc = _morning_read(feature_enabled_fn)

    outcome = await svc.process_conversation({"_id": ObjectId(), "organizationId": ObjectId()})

    assert outcome == "skipped"
    assert opened == []
    svc.classify_outcome_fn.assert_not_awaited()
    svc.send_handover_card_fn.assert_not_awaited()
    svc.create_activity_fn.assert_not_awaited()


@pytest.mark.asyncio
async def test_the_morning_read_runs_as_before_with_whatsapp_on(monkeypatch):
    opened: list[str] = []

    @asynccontextmanager
    async def _ai_action(*_args, **kwargs):
        opened.append(kwargs["key"])
        yield None

    monkeypatch.setattr(ai_billing, "ai_action", _ai_action)
    svc = _morning_read(AsyncMock(return_value=True))
    svc.raise_handover_card = AsyncMock()

    outcome = await svc.process_conversation({"_id": ObjectId(), "organizationId": ObjectId()})

    assert outcome == "handover"
    assert len(opened) == 1
    svc.classify_outcome_fn.assert_awaited_once()
