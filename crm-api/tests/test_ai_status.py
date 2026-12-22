"""What the lead panel says the AI is doing, and why a conversation is waiting."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from bson import ObjectId
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

from app import ai_status, db
from app.ai_status import TURN_REASONS, describe_ai_status, turn_reason_text
from app.config import settings
from app.deps import AuthContext, require_password_changed
from app.follow_up_reasons import FOLLOW_UP_REASONS, follow_up_reason_text
from app.main import app
from app.permissions import CONVERSATIONS_READ_ALL, CONVERSATIONS_READ_ASSIGNED

ROOT = Path(__file__).resolve().parents[2]
ASKED = datetime(2026, 12, 14, 8, tzinfo=timezone.utc)
ANSWERED = ASKED + timedelta(minutes=5)
NOW = ANSWERED + timedelta(hours=2)
ORG, USER, SESSION, ACCOUNT = ObjectId(), ObjectId(), ObjectId(), ObjectId()


def test_every_reason_the_gateway_can_store_has_a_sentence():
    reasons = json.loads((ROOT / "contract-fixtures/ai-turn-reasons.json").read_text(encoding="utf-8"))["reasons"]
    assert set(reasons) == set(TURN_REASONS)
    assert all(text.endswith(".") for text in TURN_REASONS.values())


def test_every_reason_delivery_can_give_an_ai_message_has_a_sentence():
    source = (ROOT / "backend/src/modules/whatsapp/delivery/outbound-delivery.service.ts").read_text(encoding="utf-8")
    source += (ROOT / "backend/src/modules/ai-brain/silence-schedule.ts").read_text(encoding="utf-8")
    for reason in ("superseded_by_inbound", "superseded_by_staff", "stale_ai_message_dropped", "window_closed",
                   "automation_paused_before_send", "recipient_opted_out", "lead_rejected_service", "lead_closed",
                   "nurture_disabled", "promised_follow_up_pending", "template_unsupported"):
        assert f"'{reason}'" in source, reason
        assert reason in FOLLOW_UP_REASONS
    # Never a bare code on screen, whatever a provider invents.
    assert follow_up_reason_text("ECONNRESET") == "WhatsApp did not accept it."
    assert follow_up_reason_text("feature_locked:ai_followups") == "the feature is not included in the current plan."


def test_a_turn_still_open_says_so_whatever_reason_it_carries():
    assert turn_reason_text("pending", None) == ai_status.IN_PROGRESS
    assert turn_reason_text("processing", "ai_unavailable") == ai_status.IN_PROGRESS
    assert turn_reason_text("retry", "ai_unavailable") == ai_status.RETRYING
    assert turn_reason_text("failed", "ai_unavailable") == TURN_REASONS["ai_unavailable"]
    assert turn_reason_text("skipped", "from_a_newer_version") is None


@pytest_asyncio.fixture
async def database(monkeypatch):
    fake = AsyncMongoMockClient(tz_aware=True)["ai_status"]
    monkeypatch.setattr(db, "get_database", lambda: fake)
    monkeypatch.setattr(ai_status, "workspace_feature_enabled", AsyncMock(return_value=True))
    monkeypatch.setattr(settings, "ai_brain_enabled", True)
    monkeypatch.setattr(settings, "nurture_enabled", True)
    monkeypatch.setattr(settings, "promise_follow_up_enabled", True)
    await fake.whatsappaccounts.insert_one(
        {"_id": ACCOUNT, "organizationId": ORG, "status": "active", "provider": "baileys"})
    return fake


def conversation(**fields):
    return {"_id": ObjectId(), "organizationId": ORG, "whatsappAccountId": ACCOUNT, "stage": "contacted",
            "aiIntent": "sales_lead", "aiAutomationEnabled": True, "createdAt": ASKED, "lastInboundAt": ASKED,
            "lastOutboundAt": ANSWERED, **fields}


@pytest.mark.asyncio
async def test_a_healthy_conversation(database):
    lead = conversation(aiTurn={"status": "replied", "reason": "replied", "updatedAt": ANSWERED})
    await database.messages.insert_one({"organizationId": ORG, "conversationId": lead["_id"], "authoredBy": "ai",
                                        "status": "read", "sentAt": ANSWERED, "createdAt": ANSWERED})
    status = await describe_ai_status(lead, now=NOW)
    assert status["ai"] == {"state": "active", "reason": None}
    assert (status["lastReply"]["status"], status["lastReply"]["statusText"], status["lastReply"]["reason"]) == (
        "read", "Read", None)
    assert status["lastMessage"]["text"] == "The AI replied."
    following = status["followUp"]["next"]
    assert following["at"].startswith("2026-12-15T08:05:00")
    assert (following["kind"], following["step"], following["total"]) == ("scheduled", 1, 3)
    assert status["followUp"]["reason"] is None and status["followUp"]["last"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("fields, state, reason", [
    ({"aiAutomationEnabled": False, "aiAutomationPausedReason": "You replied here, so the AI stepped back."},
     "paused", "You replied here, so the AI stepped back."),
    ({"aiMode": "off"}, "off", TURN_REASONS["ai_mode_off"]),
    ({"optedOutAt": ASKED, "aiAutomationEnabled": False}, "opted_out", TURN_REASONS["opted_out"]),
    ({"channel": "instagram"}, "off", TURN_REASONS["unsupported_channel"]),
])
async def test_an_ai_that_is_not_answering_says_why(database, fields, state, reason):
    status = await describe_ai_status(conversation(**fields), now=NOW)
    assert status["ai"] == {"state": state, "reason": reason}
    assert status["followUp"]["next"] is None and status["followUp"]["reason"]


@pytest.mark.asyncio
@pytest.mark.parametrize("fields, reason", [
    ({"salesRejectedAt": ASKED}, "They said they are not going ahead."),
    ({"stage": "won"}, "This lead is closed."),
    ({"nurtureEnabled": False}, "Follow-ups are switched off for this lead."),
    ({"aiIntent": "unclear"}, "Follow-ups start once they have made an enquiry."),
    ({"lastInboundAt": NOW}, "Starts if they go quiet after our next message."),
    ({"nurtureStep": 3}, "All follow-ups have been sent."),
])
async def test_why_no_follow_up_is_planned(database, fields, reason):
    follow_up = (await describe_ai_status(conversation(**fields), now=NOW))["followUp"]
    assert (follow_up["next"], follow_up["reason"]) == (None, reason)


@pytest.mark.asyncio
async def test_a_plan_without_follow_ups(database, monkeypatch):
    monkeypatch.setattr(ai_status, "workspace_feature_enabled", AsyncMock(return_value=False))
    follow_up = (await describe_ai_status(conversation(), now=NOW))["followUp"]
    assert follow_up["reason"] == "Follow-ups are not included in the current plan."


@pytest.mark.asyncio
async def test_a_time_the_customer_asked_for_comes_first(database):
    at = NOW + timedelta(days=3)
    follow_up = (await describe_ai_status(conversation(promisedFollowUpAt=at), now=NOW))["followUp"]
    assert follow_up["next"]["kind"] == "promised" and follow_up["next"]["at"].startswith("2026-12-17")
    assert follow_up["reason"] == "At the time agreed in the conversation."


@pytest.mark.asyncio
async def test_a_follow_up_that_is_due_and_held_up_says_what_would_release_it(database):
    due = ANSWERED + timedelta(hours=25)
    lead = conversation(followUp={"step": 1, "status": "blocked", "reason": "awaiting_approval"})
    follow_up = (await describe_ai_status(lead, now=due))["followUp"]
    assert follow_up["next"]["step"] == 1
    assert follow_up["reason"] == "A drafted reply is waiting for approval."

    await database.whatsappaccounts.update_one({"_id": ACCOUNT}, {"$set": {"status": "disconnected"}})
    follow_up = (await describe_ai_status(conversation(), now=NOW))["followUp"]
    assert "not connected" in follow_up["reason"]


@pytest.mark.asyncio
async def test_official_api_warns_before_the_window_closes_not_after(database):
    await database.whatsappaccounts.update_one({"_id": ACCOUNT}, {"$set": {"provider": "cloud"}})
    # Our answer came hours after their message, so a day later is outside their 24 hours.
    late = conversation(lastOutboundAt=ASKED + timedelta(hours=10))
    follow_up = (await describe_ai_status(late, now=ASKED + timedelta(hours=11)))["followUp"]
    assert "approved template" in follow_up["reason"]


@pytest.mark.asyncio
async def test_what_did_not_arrive_is_explained(database):
    lead = conversation()
    base = {"organizationId": ORG, "conversationId": lead["_id"], "authoredBy": "ai"}
    await database.messages.insert_many([
        {**base, "status": "failed_permanent", "lastDeliveryError": "superseded_by_staff", "createdAt": ANSWERED,
         "sentAt": ANSWERED, "idempotencyKey": "ai-brain-asked:1"},
        {**base, "status": "failed_permanent", "lastDeliveryError": "window_closed",
         "createdAt": ANSWERED - timedelta(days=1), "sentAt": ANSWERED - timedelta(days=1), "idempotencyKey": "nurture:1"},
    ])
    status = await describe_ai_status(lead, now=NOW)
    assert (status["lastReply"]["statusText"], status["lastReply"]["reason"]) == (
        "Not sent", "A colleague answered first, so it was dropped.")
    assert status["followUp"]["last"]["reason"] == "WhatsApp's 24-hour reply window had closed."


@pytest.mark.asyncio
async def test_please_reply_yourself_goes_away_once_somebody_has(database):
    turn = {"status": "failed", "reason": "ai_unavailable", "updatedAt": ASKED + timedelta(minutes=20)}
    waiting = await describe_ai_status(conversation(aiTurn=turn), now=NOW)
    assert waiting["lastMessage"]["text"] == TURN_REASONS["ai_unavailable"]
    answered = await describe_ai_status(
        conversation(aiTurn=turn, lastOutboundAt=ASKED + timedelta(minutes=30)), now=NOW)
    assert answered["lastMessage"] is None


@pytest.mark.asyncio
async def test_a_conversation_from_before_any_of_this_existed(database):
    status = await describe_ai_status(
        {"_id": ObjectId(), "organizationId": ORG, "stage": "new", "aiAutomationEnabled": True}, now=NOW)
    assert status["lastReply"] is None and status["lastMessage"] is None and status["followUp"]["next"] is None


# --- Over HTTP -------------------------------------------------------------------------------------


def get(lead_id, permissions=None, organization=ORG):
    """The real route with the real permission check; only the sign-in itself is stood in for."""
    context = AuthContext(user={"_id": USER, "organizationId": organization}, organization={"_id": organization},
                          session={"_id": SESSION}, permissions=permissions or [])
    if permissions is not None:
        app.dependency_overrides[require_password_changed] = lambda: context
    try:
        return TestClient(app).get(f"/api/v1/conversations/{lead_id}/ai-status")
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_the_route_uses_the_same_permissions_as_the_conversation_itself(database):
    lead = conversation(assignedTo=ObjectId())
    await database.conversations.insert_one(lead)

    response = get(lead["_id"], [CONVERSATIONS_READ_ALL])
    assert response.status_code == 200
    assert set(response.json()["data"]) == {"ai", "lastReply", "lastMessage", "followUp"}

    assert get(lead["_id"]).status_code == 401
    assert get(lead["_id"], []).status_code == 403
    # Assigned to a colleague, and in somebody else's workspace.
    assert get(lead["_id"], [CONVERSATIONS_READ_ASSIGNED]).status_code in (403, 404)
    assert get(lead["_id"], [CONVERSATIONS_READ_ALL], organization=ObjectId()).status_code == 404


@pytest.mark.asyncio
async def test_no_customer_text_leaves_through_it(database):
    lead = conversation(lastMessagePreview="my number is 98", aiFacts={"budget": "secret"})
    await database.conversations.insert_one(lead)
    await database.messages.insert_one({"organizationId": ORG, "conversationId": lead["_id"], "authoredBy": "ai",
                                        "status": "sent", "body": "private words", "createdAt": ANSWERED})
    body = get(lead["_id"], [CONVERSATIONS_READ_ALL]).text
    assert "private words" not in body and "secret" not in body and "my number" not in body


def test_the_panel_and_the_worker_read_the_same_follow_up_settings():
    """The containers see only what the compose file lists, and the panel once read a switch it was
    never given: it would have told staff that follow-ups were off while the worker sent them."""
    yaml = pytest.importorskip("yaml")
    compose = Path(__file__).resolve().parents[2] / "docker-compose.yml"
    if not compose.exists():
        pytest.skip("the image does not carry the compose file")
    services = yaml.safe_load(compose.read_text(encoding="utf-8"))["services"]
    names = ("NURTURE_ENABLED", "NURTURE_FOLLOW_UP_HOURS", "FOLLOW_UP_WINDOW_START", "FOLLOW_UP_WINDOW_END",
             "PROMISE_FOLLOW_UP_ENABLED", "WHATSAPP_BUSINESS_TIMEZONE", "AI_BRAIN_ENABLED")
    api, worker = (services[name]["environment"] for name in ("crm-api", "crm-worker"))
    assert {name: api.get(name) for name in names} == {name: worker.get(name) for name in names}
    assert all(api.get(name) for name in names)
