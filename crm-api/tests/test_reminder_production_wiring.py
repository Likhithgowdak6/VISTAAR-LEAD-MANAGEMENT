"""
The reminder path as production builds it, with nothing injected that production does not inject.

Every bug here had a passing test beside it that supplied its own fake: the owner sender was a
stub, the plan check was never passed, the retry queue was never drained, and the extractor
called the storage layer with an argument it does not take.
"""

from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
from bson import ObjectId
from mongomock_motor import AsyncMongoMockClient

from app import ai_brain, ai_brain_approval, commitment_retry, db, followup_tasks, reminder_push
from app.config import settings
from app.lead_commitment import create_lead_commitment_service
from app.reminder_runner import create_reminder_runner

ORG, ACCOUNT, CONVERSATION, OWNER = ObjectId(), ObjectId(), ObjectId(), ObjectId()
NOW = datetime(2026, 12, 28, 5, 0, tzinfo=timezone.utc)  # 10:30 am in India


@pytest.fixture
def database(monkeypatch):
    mock = AsyncMongoMockClient()["reminders"]
    monkeypatch.setattr(db, "get_database", lambda: mock)
    return mock


async def seed(database, **organization):
    await database.organizations.insert_one(
        {"_id": ORG, "status": "active", "ownerWhatsappNumber": "+910000000001", **organization}
    )
    await database.whatsappaccounts.insert_one(
        {"_id": ACCOUNT, "organizationId": ORG, "status": "active", "createdAt": NOW}
    )
    await database.users.insert_one(
        {"_id": OWNER, "organizationId": ORG, "role": "super_admin", "status": "active"}
    )
    await database.conversations.insert_one(
        {"_id": CONVERSATION, "organizationId": ORG, "displayName": "Test Lead"}
    )


async def due_task(**over):
    return await followup_tasks.create_follow_up_task(
        organization_id=ORG, whatsapp_account_id=ACCOUNT, conversation_id=CONVERSATION,
        assigned_to=OWNER, created_by=OWNER, type="call",
        title="Call back", due_at=datetime.now(timezone.utc) - timedelta(minutes=1),
        timezone_name="Asia/Kolkata", source="lead_commitment",
        source_quote="call me at 11", **over,
    )


@pytest.fixture
def gateway(monkeypatch):
    """The real owner-notify and push code, stopped at the network."""
    calls = []

    class Client:
        def __init__(self, **_): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *_): return False

        async def post(self, url, headers=None, json=None):
            calls.append({"url": url, "json": json})
            body = {"sent": 1} if url.endswith("reminder-push") else {"providerMessageId": "wamid-1"}
            return httpx.Response(200, json={"data": body}, request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx, "AsyncClient", Client)
    monkeypatch.setattr(settings, "node_env", "production")
    monkeypatch.setattr(settings, "whatsapp_gateway_service_key", "test-key")
    return calls


@pytest.mark.asyncio
async def test_the_default_runner_really_messages_the_owner(database, gateway):
    await seed(database)
    task = await due_task()

    await create_reminder_runner().tick()

    assert [call["url"].rsplit("/", 1)[1] for call in gateway] == ["owner-notify"]
    text = gateway[0]["json"]["text"]
    assert "Test Lead" in text and "Call back" in text and "call me at 11" in text
    stored = await database[followup_tasks.COLLECTION].find_one({"_id": task["_id"]})
    assert stored["whatsappDelivery"]["status"] == "sent"
    assert stored["lastNotificationAt"] is not None

    await create_reminder_runner().tick()
    assert len(gateway) == 1, "one reminder, one message"


@pytest.mark.asyncio
async def test_a_plan_without_reminders_sends_nothing(database, gateway):
    await seed(database, featureOverrides={"reminders": "lock"})
    task = await due_task()

    await create_reminder_runner().tick()

    assert gateway == []
    stored = await database[followup_tasks.COLLECTION].find_one({"_id": task["_id"]})
    assert stored["whatsappDelivery"]["error"] == "FEATURE_LOCKED"


@pytest.mark.asyncio
async def test_the_phone_push_names_the_lead_and_never_quotes_them(database, gateway, monkeypatch):
    await seed(database)
    task = await due_task()
    monkeypatch.setattr(settings, "push_enabled", True)

    assert (await reminder_push.push_reminder_due(task))["sent"] == 1

    assert gateway[0]["json"] == {
        "organizationId": str(ORG), "taskId": str(task["_id"]), "title": "Test Lead: Call back",
    }


@pytest.mark.asyncio
async def test_push_failure_never_reaches_the_sweep(database, monkeypatch):
    await seed(database)
    task = await due_task()
    monkeypatch.setattr(settings, "push_enabled", True)
    monkeypatch.setattr(settings, "node_env", "production")
    monkeypatch.setattr(settings, "whatsapp_gateway_service_key", "test-key")
    monkeypatch.setattr(httpx, "AsyncClient", MagicMock(side_effect=httpx.ConnectError("down")))

    assert await reminder_push.push_reminder_due(task) == {"sent": 0, "failed": 1, "disabled": 0}


@pytest.mark.parametrize("title,name,expected", [
    ("Call back", "Rahul", "Rahul: Call back"),
    ("Call Rahul back", "rahul", "Call Rahul back"),
    ("Call the bank", None, "Call the bank"),
    (None, "Rahul", "Rahul: Reminder"),
])
def test_alarm_title(title, name, expected):
    assert reminder_push.reminder_alert_title({"title": title}, name) == expected


def verdict(when, **over):
    return {"action": "contact_lead", "when": when, "task": "Call the customer",
            "quote": "their words", "confidence": 0.9, **over}


@pytest.mark.asyncio
async def test_extraction_saves_and_then_moves_a_real_reminder(database):
    await seed(database)
    brain = MagicMock(classify_commitment=AsyncMock(return_value=verdict("tomorrow at 11 am")))
    service = create_lead_commitment_service(ai_brain_client=brain, now=lambda: NOW)
    turn = {"organization_id": ORG, "whatsapp_account_id": ACCOUNT, "conversation_id": CONVERSATION}

    result = await service.extract_lead_commitment(**turn, text="tomorrow at 11", message_id="m1")
    assert result == {"created": True, "updated": False}

    brain.classify_commitment.return_value = verdict("tomorrow at 2 pm")
    result = await service.extract_lead_commitment(**turn, text="make it 2 pm", message_id="m2")
    assert result == {"created": False, "updated": True}

    tasks = await database[followup_tasks.COLLECTION].find({}).to_list(10)
    assert len(tasks) == 1
    assert tasks[0]["dueAt"].replace(tzinfo=None) == datetime(2026, 12, 29, 8, 30)
    assert tasks[0]["timezone"] == "Asia/Kolkata"


@pytest.mark.asyncio
async def test_a_retried_turn_counts_from_when_it_was_said(database, monkeypatch):
    """The AI was down at 10:30. The retry ten minutes later must still mean 11:00, not 11:10."""
    await seed(database)
    said_at = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(minutes=10)
    turn = [{"role": "business", "text": "When should we call?"}]
    await commitment_retry.enqueue_commitment_retry(
        organization_id=ORG, whatsapp_account_id=ACCOUNT, conversation_id=CONVERSATION,
        message_id="m1", text="call me in 30 minutes", sent_at=said_at, transcript=turn,
        now=said_at,
    )
    classify = AsyncMock(return_value=verdict("in 30 minutes"))
    monkeypatch.setattr(ai_brain, "classify_commitment", classify)

    await create_reminder_runner().tick()

    assert classify.await_args.kwargs["transcript"] == turn
    task = await database[followup_tasks.COLLECTION].find_one({})
    assert task["dueAt"].replace(tzinfo=timezone.utc) == said_at + timedelta(minutes=30)
    assert await database[commitment_retry.COLLECTION].count_documents({}) == 0


@pytest.mark.asyncio
async def test_a_moved_reminder_may_push_again(database):
    task = await due_task()
    await followup_tasks.mark_reminder_pushed(task_id=task["_id"])

    moved = await followup_tasks.reschedule_reminder(
        task_id=task["_id"], organization_id=ORG, due_at=NOW + timedelta(minutes=10)
    )

    assert moved["pushNotifiedAt"] is None


@pytest.mark.asyncio
async def test_the_nine_am_card_can_be_saved(database):
    """The exact call that failed every morning with "Database objects do not implement bool()"."""
    with pytest.raises(NotImplementedError):
        bool(database)

    card = await ai_brain_approval.upsert_pending_approval(
        organization_id=ORG, conversation_id=CONVERSATION, draft="Shall I follow up?",
        facts={}, kind="handover", db_override=database,
    )

    assert card["code"]
    assert await database[ai_brain_approval.AI_BRAIN_APPROVAL_COLLECTION].count_documents({}) == 1
