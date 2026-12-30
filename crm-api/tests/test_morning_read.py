"""
The 9 am question: which chats the owner is asked about, and what they are told.

Runs the real repository, approval store and card text against an in-memory Mongo that, like the real
one, hands dates back without a time zone. Only the AI's reading and the WhatsApp send are stubbed.
"""

from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from bson import ObjectId
from mongomock_motor import AsyncMongoMockClient

from app import ai_billing, ai_brain, ai_brain_service, db, owner_approval_card
from app.digest import compose_digest_text, create_digest_service
from app.handover_read import create_handover_read_service

# 9 am in India on 24 December.
NOW = datetime(2026, 12, 24, 3, 30, tzinfo=timezone.utc)
YESTERDAY = NOW - timedelta(hours=18)


class Morning:
    def __init__(self, database, brain, cards):
        self.db, self.brain, self.cards = database, brain, cards
        self.org, self.account = ObjectId(), ObjectId()
        self.activity = AsyncMock()

    async def chat(self, **fields):
        conversation = {
            "_id": ObjectId(), "organizationId": self.org, "whatsappAccountId": self.account,
            "displayName": "Riya Sharma", "stage": "contacted", "aiIntent": "unclear",
            "leadQualificationStatus": "unknown", "aiAutomationEnabled": False,
            "aiAutomationPausedReason": "You replied here, so the AI stepped back.",
            "ownerLastTypedAt": YESTERDAY, "lastMessageAt": YESTERDAY - timedelta(hours=1),
            "lastInboundAt": YESTERDAY - timedelta(hours=1), **fields,
        }
        await self.db.conversations.insert_one(conversation)
        await self.db.messages.insert_one({
            "organizationId": self.org, "conversationId": conversation["_id"], "direction": "in",
            "body": "What is the price for two days?", "sentAt": conversation["lastMessageAt"],
        })
        return conversation["_id"]

    async def read(self, now=NOW):
        # The read happens at `now`, not on whatever day the tests are run.
        async def classify(**kwargs):
            return await ai_brain_service.classify_conversation_outcome(now=now, **kwargs)

        service = create_handover_read_service(
            classify_outcome_fn=classify,
            create_activity_fn=self.activity, enqueue_conversation_changed_fn=AsyncMock(),
            delay_fn=AsyncMock(), now_fn=lambda: now, feature_enabled_fn=AsyncMock(return_value=True))
        return await service.run_morning_read()

    async def answer(self, conversation, resolution, at):
        await self.db.aibrainapprovals.update_one(
            {"conversationId": conversation, "status": "pending"},
            {"$set": {"status": "resolved", "resolution": resolution, "resolvedAt": at}})

    def texts(self):
        return [call.kwargs["text"] for call in self.cards.await_args_list]


@pytest_asyncio.fixture
async def morning(monkeypatch):
    database = AsyncMongoMockClient()["morning_read"]
    monkeypatch.setattr(db, "get_database", lambda: database)
    brain = AsyncMock(return_value={"decision": "unclear", "message": "", "reasoning": "They asked for a price."})
    monkeypatch.setattr(ai_brain, "get_outcome", brain)
    monkeypatch.setattr(ai_brain_service, "build_ai_brain_context", AsyncMock(return_value={}))

    @asynccontextmanager
    async def billed(*_args, **_kwargs):
        yield None

    monkeypatch.setattr(ai_billing, "ai_action", billed)
    cards = AsyncMock(return_value={"providerMessageId": "CARD-1"})
    monkeypatch.setattr(owner_approval_card, "get_owner_notify_service",
                        lambda: type("Notify", (), {"notify_owner": staticmethod(cards)})())
    return Morning(database, brain, cards)


@pytest.mark.asyncio
async def test_the_owner_is_asked_about_a_chat_they_took_over_yesterday(morning):
    """In production every one of these failed on the dates, so no card was ever sent."""
    await morning.chat()

    result = await morning.read()

    assert (result["handoverCards"], result["failed"]) == (1, 0)
    [text] = morning.texts()
    assert text == (
        "*Riya Sharma*\nThey asked for a price.\n\n"
        "Is this chat still active? Swipe to reply to this message with:\n"
        "1 = Yes, I'm handling it\n2 = Let the AI continue\n3 = Finished, close it")
    buttons = morning.cards.await_args.kwargs["buttons"]
    assert buttons["text"] == "*Riya Sharma*\nThey asked for a price.\n\nIs this chat still active?"
    assert [(b["id"], b["text"]) for b in buttons["buttons"]] == [
        ("1", "Yes, I'm handling it"), ("2", "Let the AI continue"), ("3", "Finished, close it")]
    # Without this the owner's swipe could not be matched to the customer.
    [approval] = await morning.db.aibrainapprovals.find({}).to_list(length=5)
    assert approval["cardMessageIds"] == ["CARD-1"]
    assert approval["code"] not in text
    assert morning.activity.await_args.kwargs["event_type"] == "ai_brain.handover_read"


@pytest.mark.asyncio
@pytest.mark.parametrize("fields", [
    {"phoneStartedAt": YESTERDAY},
    {"optedOutAt": YESTERDAY},
    {"salesRejectedAt": YESTERDAY},
    {"leadQualificationStatus": "rejected"},
    {"aiIntent": "non_lead"},
    {"stage": "won"},
    {"stage": "lost"},
    {"stage": "closed"},
    {"channel": "instagram"},
    {"deletedAt": YESTERDAY},
    {"aiAutomationEnabled": True},
    {"ownerLastTypedAt": None},
    {"ownerLastTypedAt": NOW - timedelta(hours=1)},
], ids=str)
async def test_chats_that_are_not_an_open_question_are_left_alone(morning, fields):
    await morning.chat(**fields)

    assert (await morning.read())["scanned"] == 0
    morning.brain.assert_not_awaited()
    morning.cards.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_confirmed_lead_whose_last_message_was_small_talk_is_still_asked_about(morning):
    await morning.chat(aiIntent="non_lead", leadQualificationStatus="confirmed")
    assert (await morning.read())["handoverCards"] == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("decision", ["answer", "reopen"])
async def test_a_message_the_ai_would_send_becomes_a_question_not_a_draft(morning, decision):
    morning.brain.return_value = {"decision": decision, "message": "Hi! Still planning?", "reasoning": "Gone quiet."}
    await morning.chat()

    await morning.read()

    [approval] = await morning.db.aibrainapprovals.find({}).to_list(length=5)
    assert (approval["kind"], approval["handoverVerdict"]) == ("handover", "unclear")
    [text] = morning.texts()
    assert "Still planning" not in text and "to send" not in text


@pytest.mark.asyncio
async def test_a_reply_typed_on_the_phone_counts_as_answering(morning):
    await morning.chat()

    await morning.read()

    payload = morning.brain.await_args.args[1]
    assert payload["whoSpokeLast"] == "us"
    assert payload["transcript"][-1]["role"] == "us"
    assert payload["daysSilent"] == 0


@pytest.mark.asyncio
async def test_a_customer_who_wrote_after_the_owner_is_still_waiting(morning):
    later = YESTERDAY + timedelta(hours=2)
    await morning.chat(lastMessageAt=later, lastInboundAt=later)

    await morning.read()

    assert morning.brain.await_args.args[1]["whoSpokeLast"] == "lead"


@pytest.mark.asyncio
async def test_an_unanswered_card_is_not_sent_again(morning):
    await morning.chat()
    await morning.read()
    await morning.read(NOW + timedelta(days=1))

    assert len(morning.texts()) == 1
    assert morning.brain.await_count == 1


async def ask_then_answer(morning, resolution, card_at=NOW):
    conversation = await morning.chat()
    await morning.read()
    await morning.db.aibrainapprovals.update_many({}, {"$set": {"createdAt": card_at}})
    await morning.answer(conversation, resolution, card_at + timedelta(minutes=10))
    return conversation


@pytest.mark.asyncio
async def test_an_answered_card_is_not_repeated_while_nothing_more_is_said(morning):
    await ask_then_answer(morning, "skip")
    await morning.read(NOW + timedelta(days=30))
    assert len(morning.texts()) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("resolution, days, cards", [
    ("skip", 1, 1),      # "I'm on it" yesterday: leave them to it, even though they are talking.
    ("skip", 8, 2),      # A week later it is worth asking again.
    ("approve", 1, 2),   # Handed back, then taken over again.
])
async def test_asking_again_once_something_new_was_said(morning, resolution, days, cards):
    conversation = await ask_then_answer(morning, resolution)
    typed = NOW + timedelta(hours=3)
    await morning.db.conversations.update_one({"_id": conversation}, {"$set": {"ownerLastTypedAt": typed}})

    await morning.read(NOW + timedelta(days=days))

    assert len(morning.texts()) == cards


@pytest.mark.asyncio
async def test_a_chat_still_in_motion_sends_no_card(morning):
    morning.brain.return_value = {"decision": "wait", "reasoning": "They will call on Friday."}
    conversation = await morning.chat()

    assert (await morning.read())["waiting"] == 1

    morning.cards.assert_not_awaited()
    stored = await morning.db.conversations.find_one({"_id": conversation})
    assert stored["aiAutomationEnabled"] is False
    assert stored["aiAutomationPausedReason"] == "They will call on Friday."


@pytest.mark.asyncio
async def test_the_digest_does_not_explain_a_question_as_if_it_were_a_draft(morning):
    """On a draft 3 skips it. On a question about a chat, 3 can close the lead."""
    await morning.chat()
    await morning.chat(displayName="Mum", phoneStartedAt=YESTERDAY)
    await morning.read()

    content = await create_digest_service().build_content_for_organization(morning.org, NOW)
    text = compose_digest_text(content)

    assert "*Are these chats still active?*" in text and "Answer on each customer's message." in text
    assert "*send*" not in text and "waiting for your OK" not in text
    assert "Mum" not in text
    # Asked about above, so not listed a second time as parked.
    assert text.count("• Riya Sharma") == 1


@pytest.mark.asyncio
async def test_checking_a_chat_from_the_app_never_opens_a_draft_that_cannot_be_approved(morning, monkeypatch):
    morning.brain.return_value = {"decision": "answer", "message": "Yes, we do.", "reasoning": "Unanswered."}
    conversation = await morning.db.conversations.find_one({"_id": await morning.chat()})
    monkeypatch.setattr(ai_brain_service, "load_visible_conversation_for_actor", AsyncMock(return_value=conversation))
    monkeypatch.setattr(ai_brain_service, "create_activity", AsyncMock())

    outcome = await ai_brain_service.check_outcome_for_actor(
        organization_id=morning.org, conversation_id=conversation["_id"], permissions=[], actor={"_id": ObjectId()})

    assert outcome["message"] == "Yes, we do."
    assert await morning.db.aibrainapprovals.count_documents({}) == 0
