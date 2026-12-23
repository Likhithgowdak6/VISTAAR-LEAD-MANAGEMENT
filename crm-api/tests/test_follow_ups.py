"""
Following up an enquiry that stopped halfway.

THE CLOCK IS A VARIABLE. Every test says what time it is, so "the next day" is one line rather than a
wait, and nothing here sends anything: the last step is a row in the outbound queue of an in-memory
database, which is exactly where the real sweep stops too.
"""
import asyncio
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from bson import ObjectId
from mongomock_motor import AsyncMongoMockClient

from app import db, nurture_sweep
from app.conversations_repository import (
    GENUINE_ENQUIRY,
    find_nurturable_conversations,
    is_genuine_enquiry,
    update_conversation_preview,
)
from app.nurture_sweep import NurtureSweepService
from app.silence_schedule import SilenceScheduleInput, decide_silence_follow_up, nurture_message_stop_reason

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = json.loads((ROOT / "contract-fixtures/follow-up-schedule-cases.json").read_text(encoding="utf-8"))
INPUT_FIELDS = {
    "lastInboundAt": "last_inbound_at", "lastOutboundAt": "last_outbound_at", "createdAt": "created_at",
    "nurtureResumedAt": "nurture_resumed_at", "nurtureStep": "nurture_step", "eventDate": "event_date",
    "now": "now", "followUpHours": "follow_up_hours", "hasReplyWindow": "has_reply_window",
}


def moment(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def _input_value(key, value):
    if isinstance(value, str):
        return moment(value)
    return tuple(value) if key == "followUpHours" else value


@pytest.mark.parametrize("case", FIXTURE["cases"], ids=lambda case: case["name"])
def test_schedule_contract(case):
    decision = decide_silence_follow_up(SilenceScheduleInput(
        time_zone=FIXTURE["timeZone"],
        **{INPUT_FIELDS[key]: _input_value(key, value) for key, value in case["input"].items()},
    ))
    expected = case["expect"]

    assert decision.send is expected["send"]
    assert (None if decision.send else decision.reason) == expected["reason"]
    assert decision.step == expected.get("step")
    assert decision.due_at == (moment(expected["dueAt"]) if expected.get("dueAt") else None)
    assert decision.needs_template == expected.get("needsTemplate", False)


def test_the_gateway_wakes_every_conversation_this_sweep_puts_to_sleep():
    source = (ROOT / "backend/src/constants/automation-pauses.ts").read_text(encoding="utf-8")
    assert nurture_sweep.WENT_QUIET_PAUSED_REASON in source
    assert nurture_sweep.BANQUET_COMPLETED_PAUSED_REASON in source
    prefix = re.search(r"EVENT_PASSED_PAUSED_PREFIX = '([^']+)'", source).group(1)
    assert nurture_sweep.event_passed_paused_reason(datetime(2026, 12, 14, tzinfo=timezone.utc)).startswith(prefix)


# ---------------------------------------------------------------------------
# The sweep, against an in-memory database
# ---------------------------------------------------------------------------

# Monday 14 December, 13:30 in India. They asked, we answered five minutes later, and nothing since.
ASKED = moment("2026-12-14T08:00:00Z")
ANSWERED = ASKED + timedelta(minutes=5)
NEXT_DAY = ANSWERED + timedelta(hours=24)

ACTIVITY = []


class World:
    """One workspace with one enquiry. `sweep()` is another worker process each time it is called."""

    def __init__(self, database):
        self.db = database
        self.org, self.account, self.conversation = ObjectId(), ObjectId(), ObjectId()
        self.ai = AsyncMock(return_value={"message": "Have you finalised the venue yet?"})

    async def create(self):
        await self.db.whatsappaccounts.insert_one(
            {"_id": self.account, "organizationId": self.org, "status": "active", "provider": "baileys"})
        await self.db.conversations.insert_one({
            "_id": self.conversation, "organizationId": self.org, "whatsappAccountId": self.account,
            "contactId": ObjectId(), "displayName": "Asha Rao", "stage": "contacted", "aiIntent": "sales_lead",
            "aiAutomationEnabled": True, "aiFacts": {"event_type": "Wedding", "event_date": "15 December"},
            "createdAt": ASKED, "lastInboundAt": ASKED, "lastOutboundAt": ANSWERED,
        })
        await self.say("in", "I need wedding photography for December 15", ASKED, status="received")
        await self.say("out", "Congratulations! Have you fixed the venue?", ANSWERED)
        return self

    async def say(self, direction, body, at, status="delivered", **extra):
        await self.db.messages.insert_one({
            "organizationId": self.org, "conversationId": self.conversation, "direction": direction, "body": body,
            "status": status, "sentAt": at, "createdAt": at, **({"authoredBy": "ai"} if direction == "out" else {}),
            **extra,
        })

    async def customer_replies(self, body, at):
        await self.say("in", body, at, status="received")
        await update_conversation_preview(self.conversation, self.org, last_inbound_at=at, last_message_at=at)

    async def set(self, **fields):
        await self.db.conversations.update_one({"_id": self.conversation}, {"$set": fields})

    async def read(self):
        return await self.db.conversations.find_one({"_id": self.conversation})

    async def sweep(self, now, **overrides):
        service = NurtureSweepService(
            get_followup_fn=self.ai, now_fn=lambda: now,
            feature_enabled_fn=overrides.pop("feature_enabled_fn", AsyncMock(return_value=True)),
            create_activity_fn=self._activity, **overrides)
        return await service.sweep_once()

    async def _activity(self, **fields):
        ACTIVITY.append(fields)

    async def queued(self):
        return await self.db.messages.find({"idempotencyKey": {"$regex": "^nurture:"}}).to_list(length=20)


@pytest_asyncio.fixture
async def world(monkeypatch):
    database = AsyncMongoMockClient(tz_aware=True)["follow_ups"]
    monkeypatch.setattr(db, "get_database", lambda: database)
    monkeypatch.setattr(nurture_sweep, "build_ai_brain_context", AsyncMock(return_value={
        "businessName": "Greenfield Studio", "knowledgeText": "Open every day.", "rulesText": "Be brief.",
        "styleExamples": "", "today": "2026-12-15",
    }))
    monkeypatch.setattr(nurture_sweep, "get_or_create_ai_system_user", AsyncMock(return_value={"_id": ObjectId()}))
    ACTIVITY.clear()
    return await World(database).create()


@pytest.mark.asyncio
async def test_an_enquiry_that_stops_halfway_is_followed_up_the_next_day(world):
    assert (await world.sweep(NEXT_DAY - timedelta(minutes=1)))["nudged"] == 0
    assert (await world.sweep(NEXT_DAY))["nudged"] == 1

    [message] = await world.queued()
    assert message["body"] == "Have you finalised the venue yet?"
    assert message["status"] == "queued" and message["authoredBy"] == "ai"
    state = (await world.read())["followUp"]
    assert (state["status"], state["step"]) == ("queued", 1)
    assert [entry["event_type"] for entry in ACTIVITY] == ["ai_brain.nurture_sent"]


@pytest.mark.asyncio
async def test_it_is_written_from_the_conversation_not_from_a_script(world):
    await world.sweep(NEXT_DAY)
    given = world.ai.call_args.kwargs
    assert given["transcript"] == [
        {"role": "lead", "text": "I need wedding photography for December 15"},
        {"role": "us", "text": "Congratulations! Have you fixed the venue?"},
    ]
    assert given["facts"] == {"event_type": "Wedding", "event_date": "15 December"}
    assert (given["business_name"], given["rules_text"], given["step"], given["total"]) == (
        "Greenfield Studio", "Be brief.", 1, 3)


@pytest.mark.asyncio
async def test_the_customer_replying_first_cancels_it_and_starts_the_clock_again(world):
    replied = NEXT_DAY - timedelta(minutes=10)
    await world.customer_replies("Not yet, still looking", replied)
    assert (await world.sweep(NEXT_DAY))["nudged"] == 0

    answered = replied + timedelta(minutes=2)
    await world.say("out", "No problem. Which area are you looking in?", answered)
    await world.set(lastOutboundAt=answered)
    assert (await world.sweep(NEXT_DAY + timedelta(hours=1)))["nudged"] == 0
    assert (await world.sweep(answered + timedelta(hours=24)))["nudged"] == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("change", [
    {"aiAutomationEnabled": False, "aiAutomationPausedReason": "You replied here, so the AI stepped back."},
    {"aiAutomationEnabled": False},
    {"aiMode": "off"},
    {"nurtureEnabled": False},
    {"optedOutAt": ASKED},
    {"salesRejectedAt": ASKED},
    {"stage": "won"},
    {"stage": "lost"},
    {"deletedAt": ASKED},
    {"aiIntent": "non_lead"},
    {"aiIntent": "unclear"},
    {"channel": "instagram"},
    {"promisedFollowUpAt": NEXT_DAY + timedelta(days=2)},
], ids=str)
async def test_nobody_is_followed_up_when_they_should_not_be(world, change):
    await world.set(**change)
    assert (await world.sweep(NEXT_DAY))["nudged"] == 0
    assert await world.queued() == []
    world.ai.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("change", [
    {"optedOutAt": NEXT_DAY}, {"aiAutomationEnabled": False}, {"stage": "lost"}, {"lastInboundAt": NEXT_DAY},
    {"salesRejectedAt": NEXT_DAY}, {"deletedAt": NEXT_DAY}, {"aiMode": "off"},
], ids=str)
async def test_a_change_after_the_sweep_read_them_still_stops_it(world, change):
    """Between the query and the message there are seconds of work. The claim looks again."""
    stale = await world.read()
    await world.set(**change)
    service = NurtureSweepService(get_followup_fn=world.ai, create_activity_fn=AsyncMock(),
                                  feature_enabled_fn=AsyncMock(return_value=True))
    assert await service.process_conversation(stale, NEXT_DAY) == "skipped"
    assert await world.queued() == []
    world.ai.assert_not_awaited()


@pytest.mark.asyncio
async def test_two_workers_send_one(world):
    async def slow(**_):
        await asyncio.sleep(0.02)
        return {"message": "Have you finalised the venue yet?"}

    world.ai.side_effect = slow
    results = await asyncio.gather(world.sweep(NEXT_DAY), world.sweep(NEXT_DAY), world.sweep(NEXT_DAY))
    assert sum(result["nudged"] for result in results) == 1
    assert world.ai.await_count == 1
    assert len(await world.queued()) == 1


@pytest.mark.asyncio
async def test_it_is_not_repeated_by_later_sweeps(world):
    for minutes in range(0, 60, 5):
        await world.sweep(NEXT_DAY + timedelta(minutes=minutes))
    assert len(await world.queued()) == 1


@pytest.mark.asyncio
async def test_a_restart_loses_nothing_and_a_dead_worker_is_replaced(world):
    """Nothing about what is due lives in memory, so every sweep here is already a fresh process."""
    conversation = await world.read()
    key = f"nurture:{world.conversation}:{int(ASKED.timestamp() * 1000)}:1"
    claimed = await nurture_sweep.default_claim_follow_up(
        conversation=conversation, key=key, step=1, due_at=NEXT_DAY, now=NEXT_DAY)
    assert claimed  # ...and the worker holding it is killed here.

    assert (await world.sweep(NEXT_DAY + timedelta(minutes=5)))["nudged"] == 0
    assert (await world.sweep(NEXT_DAY + timedelta(minutes=11)))["nudged"] == 1
    assert len(await world.queued()) == 1


@pytest.mark.asyncio
async def test_when_the_ai_fails_it_is_tried_again_and_then_given_up_on_visibly(world):
    world.ai.side_effect = RuntimeError("503")
    at = NEXT_DAY
    for wait in (5, 15, 60):
        assert (await world.sweep(at))["failed"] == 1
        assert (await world.read())["followUp"]["status"] == "retry"
        # Not before its time, however often the sweep comes round.
        assert (await world.sweep(at + timedelta(minutes=wait - 1)))["failed"] == 0
        at += timedelta(minutes=wait)
    assert (await world.sweep(at))["failed"] == 1
    state = (await world.read())["followUp"]
    assert (state["status"], state["reason"], state["attempts"]) == ("failed", "ai_unavailable", 4)
    assert (await world.sweep(at + timedelta(hours=2)))["failed"] == 0
    assert await world.queued() == []


@pytest.mark.asyncio
async def test_a_temporary_failure_is_only_a_delay(world):
    world.ai.side_effect = [RuntimeError("503"), {"message": "Have you finalised the venue yet?"}]
    await world.sweep(NEXT_DAY)
    assert (await world.sweep(NEXT_DAY + timedelta(minutes=5)))["nudged"] == 1


@pytest.mark.asyncio
async def test_nothing_is_sent_when_the_ai_finds_nothing_to_ask(world):
    world.ai.return_value = {"message": "", "skip_reason": "nothing_to_follow_up"}
    await world.sweep(NEXT_DAY)
    await world.sweep(NEXT_DAY + timedelta(minutes=5))
    assert world.ai.await_count == 1
    assert (await world.read())["followUp"]["reason"] == "nothing_to_follow_up"


@pytest.mark.asyncio
async def test_one_due_at_night_waits_for_the_morning(world):
    asked = moment("2026-12-14T17:00:00Z")  # 22:30 in India
    await world.set(lastInboundAt=asked, lastOutboundAt=asked + timedelta(minutes=1))
    assert (await world.sweep(moment("2026-12-15T17:05:00Z")))["nudged"] == 0
    assert (await world.sweep(moment("2026-12-16T04:29:00Z")))["nudged"] == 0
    assert (await world.sweep(moment("2026-12-16T04:30:00Z")))["nudged"] == 1  # 10:00 in India


@pytest.mark.asyncio
async def test_a_deployment_does_not_message_old_conversations(world):
    for days in (9, 20, 60, 200):
        old = NEXT_DAY - timedelta(days=days)
        await world.db.conversations.insert_one({
            **await world.read(), "_id": ObjectId(), "createdAt": old, "lastInboundAt": old,
            "lastOutboundAt": old + timedelta(minutes=5),
        })
    await world.set(lastInboundAt=NEXT_DAY, lastOutboundAt=ANSWERED)
    assert (await world.sweep(NEXT_DAY))["nudged"] == 0
    assert await world.queued() == []


@pytest.mark.asyncio
async def test_a_busy_day_goes_out_a_few_at_a_time(world):
    for _ in range(7):
        await world.db.conversations.insert_one({**await world.read(), "_id": ObjectId()})
    # The copies share no messages with the original; give each the thread it would have.
    copies = [c["_id"] async for c in world.db.conversations.find({"_id": {"$ne": world.conversation}})]
    for copy in copies:
        await world.db.messages.insert_one({"organizationId": world.org, "conversationId": copy, "direction": "out",
                                            "body": "Hello", "status": "delivered", "sentAt": ANSWERED,
                                            "createdAt": ANSWERED, "authoredBy": "ai"})
    assert (await world.sweep(NEXT_DAY))["nudged"] == nurture_sweep.MAX_FOLLOW_UPS_PER_SWEEP
    assert (await world.sweep(NEXT_DAY + timedelta(minutes=5)))["nudged"] == 3


@pytest.mark.asyncio
async def test_after_the_last_one_it_stops_and_says_so(world):
    await world.set(nurtureStep=3, lastOutboundAt=ASKED + timedelta(hours=168))
    assert (await world.sweep(ASKED + timedelta(hours=193)))["markedCold"] == 1
    conversation = await world.read()
    assert conversation["aiAutomationEnabled"] is False
    assert conversation["aiAutomationPausedReason"] == nurture_sweep.WENT_QUIET_PAUSED_REASON


# --- Held up, for a reason somebody can act on ---------------------------------------------------


async def blocked_reason(world, now=NEXT_DAY):
    await world.sweep(now)
    await world.sweep(now + timedelta(minutes=5))
    state = (await world.read()).get("followUp") or {}
    assert state.get("status") == "blocked"
    assert await world.queued() == []
    world.ai.assert_not_awaited()
    # Said once on the timeline, not once per sweep.
    assert [entry["event_type"] for entry in ACTIVITY] == ["ai_brain.nurture_not_sent"]
    return state["reason"]


@pytest.mark.asyncio
async def test_a_disconnected_number_holds_it_and_reconnecting_releases_it(world):
    await world.db.whatsappaccounts.update_one({"_id": world.account}, {"$set": {"status": "disconnected"}})
    assert await blocked_reason(world) == "whatsapp_disconnected"
    await world.db.whatsappaccounts.update_one({"_id": world.account}, {"$set": {"status": "active"}})
    assert (await world.sweep(NEXT_DAY + timedelta(hours=1)))["nudged"] == 1


@pytest.mark.asyncio
async def test_a_draft_waiting_for_approval_holds_it(world):
    await world.db.aibrainapprovals.insert_one({
        "organizationId": world.org, "conversationId": world.conversation, "status": "pending", "draft": "..."})
    from app import ai_brain_approval
    if not await ai_brain_approval.find_pending_approval_for_conversation(
            organization_id=world.org, conversation_id=world.conversation):
        pytest.fail("the approval seeded here is not one the application recognises")
    assert await blocked_reason(world) == "awaiting_approval"


@pytest.mark.asyncio
async def test_an_unanswered_morning_question_does_not_hold_it(world):
    await world.db.aibrainapprovals.insert_one({
        "organizationId": world.org, "conversationId": world.conversation, "status": "pending",
        "kind": "handover", "handoverVerdict": "unclear", "draft": "..."})
    assert (await world.sweep(NEXT_DAY))["nudged"] == 1


@pytest.mark.asyncio
async def test_silence_after_a_message_they_never_got_is_not_silence(world):
    await world.db.messages.update_many({"direction": "out"}, {"$set": {"status": "failed_permanent"}})
    assert await blocked_reason(world) == "last_message_not_delivered"


# --- The official API ----------------------------------------------------------------------------


async def official_api(world, **template):
    await world.db.whatsappaccounts.update_one({"_id": world.account}, {"$set": {"provider": "cloud"}})
    if template:
        await world.db.whatsapptemplates.insert_one({
            "organizationId": world.org, "whatsappAccountId": world.account, "status": "APPROVED",
            "name": "enquiry_follow_up", "language": "en", "bodyText": "Hi {{1}}, are you still looking?",
            "components": [{"type": "BODY", "text": "Hi {{1}}, are you still looking?"}], **template,
        })


@pytest.mark.asyncio
async def test_official_api_writes_freely_while_the_window_is_open(world):
    await official_api(world)
    # Twenty minutes before the customer's 24 hours run out.
    assert (await world.sweep(ASKED + timedelta(hours=23, minutes=39)))["nudged"] == 0
    assert (await world.sweep(ASKED + timedelta(hours=23, minutes=40)))["nudged"] == 1
    [message] = await world.queued()
    assert not message.get("cloudTemplate")


@pytest.mark.asyncio
async def test_official_api_uses_the_approved_template_once_the_window_has_closed(world):
    await official_api(world, name="enquiry_follow_up")
    assert (await world.sweep(NEXT_DAY + timedelta(hours=1)))["nudged"] == 1
    [message] = await world.queued()
    assert message["cloudTemplate"] == {
        "name": "enquiry_follow_up", "language": "en", "bodyParameters": ["Asha"], "headerParameters": []}
    assert message["body"] == "Hi Asha, are you still looking?"
    world.ai.assert_not_awaited()  # Meta sends the approved wording, so nothing is written or charged.


@pytest.mark.asyncio
@pytest.mark.parametrize("template", [
    {}, {"status": "PENDING"}, {"status": "REJECTED"}, {"name": "invoice_ready"},
    {"bodyText": "Hi {{1}}, about {{2}}"},
], ids=str)
async def test_official_api_sends_nothing_without_a_suitable_template(world, template):
    await official_api(world, **template)
    assert await blocked_reason(world, NEXT_DAY + timedelta(hours=1)) == "no_approved_template"


# --- Delivery, the last look ---------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_queued_follow_up_is_dropped_when_things_change_before_it_leaves(world):
    await world.sweep(NEXT_DAY)
    [message] = await world.queued()
    key = message["idempotencyKey"]
    assert nurture_message_stop_reason(key, await world.read()) is None
    await world.set(stage="lost")
    assert nurture_message_stop_reason(key, await world.read()) == "lead_closed"
    await world.set(stage="contacted")
    await world.customer_replies("Yes, booked it!", NEXT_DAY + timedelta(seconds=5))
    assert nurture_message_stop_reason(key, await world.read()) == "superseded_by_inbound"


# --- Who counts as an enquiry --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_query_and_the_panel_agree_on_who_made_an_enquiry(world):
    base = await world.read()
    await world.db.conversations.delete_many({})
    for intent in ("sales_lead", "unclear", "non_lead", "unknown", None):
        for qualification in ("confirmed", "unknown", "rejected", None):
            for stage in ("new", "contacted", "qualified", "proposal"):
                await world.db.conversations.insert_one({
                    **base, "_id": ObjectId(), "aiIntent": intent, "leadQualificationStatus": qualification,
                    "stage": stage})
    everyone = await world.db.conversations.find({}).to_list(length=200)
    chased = {c["_id"] for c in await find_nurturable_conversations(limit=200, now=NEXT_DAY)}
    assert chased == {c["_id"] for c in everyone if is_genuine_enquiry(c)}
    assert 0 < len(chased) < len(everyone)
    assert GENUINE_ENQUIRY[0] == {"aiIntent": "sales_lead"}
