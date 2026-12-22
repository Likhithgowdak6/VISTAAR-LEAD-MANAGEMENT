"""
Locking Follow-ups in Admin stops automatic greetings and promised follow-ups end to end, and
unlocking resumes them exactly once - measured against real billing, not assumed.

What runs is what production runs: the auto-greet and promise RUNNERS (tick), built from their
factories with only test seams injected (a controllable clock, a no-op spacing delay); the real
repository, entitlement resolver, AI billing, outbound queue and activity log on mongomock; the
real greeting path through ai_brain_service; and the real final-send gate in outbound_delivery
with a fake WhatsApp session. The AI brain is the shared FakeBrain on httpx.MockTransport. The
lock itself goes through the platform admin route that /admin uses.

Every provider here is a mock. No real AI provider, brain, WhatsApp session or payment is touched.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any
from unittest.mock import AsyncMock

import pytest
from bson import ObjectId

from app import ai_billing, db
from app.auto_greet_runner import create_auto_greet_runner
from app.auto_greet_sweep import LEAD_AUTO_GREET_MAX_LATENESS_MS, create_auto_greet_sweep_service
from app.call_scheduling import AUTO_GREET_KEY_PREFIX
from app.config import settings
from app.features import workspace_feature_enabled
from app.outbound_delivery import (
    MESSAGE_DIRECTION_OUT,
    MESSAGE_STATUS_QUEUED,
    create_outbound_delivery_service,
    default_claim_next_outbound_message,
)
from app.outbound_messages import enqueue_outbound_message
from app.promise_follow_up import PROMISE_MAX_LATENESS_MS, create_promise_follow_up_runner, create_promise_follow_up_service
from app.saas_subscription import AI_USAGE
from tests.test_ai_credit_routes import _operator, _run, _workspace, env  # noqa: F401 - shared fixture

PROMISE_KEY = "lead-commit:msg-9"
STALE_PROMISE_KEY = "lead-commit:msg-3"  # written and queued before the lock
OTHER_OVERRIDES = {"conversions_api": "unlock"}  # an unrelated Admin override a lock must keep


class FakeSession:
    """The WhatsApp socket. Records every text it is asked to send."""

    def __init__(self) -> None:
        self.sent: list[tuple[str, str]] = []

    async def send_text_message(self, to, text=None):
        self.sent.append((to, text))
        return {"providerMessageId": f"wamid.synthetic.{len(self.sent)}"}

    async def send_media_message(self, *args, **kwargs):  # pragma: no cover - nothing here sends media
        self.sent.append(("media", ""))
        return {"providerMessageId": "wamid.synthetic.media"}


@pytest.fixture
def world(env, monkeypatch):  # noqa: F811 - pytest fixture injection
    """A Mid-plan workspace with 100 welcome credits, one greeting due and one promise due."""
    # Pacing (5 per tick, 20s apart) is the sweep's built-in default; the delay itself is a no-op here.
    monkeypatch.setattr(settings, "bcrypt_rounds", 4)
    monkeypatch.setattr(settings, "whatsapp_test_allowed_numbers", "")
    org = _workspace(env)
    database = env["db"]
    now = datetime.now(timezone.utc).replace(microsecond=0)
    ids = {"org": org, "greet": ObjectId(), "promise": ObjectId(), "source": ObjectId(), "account": ObjectId(),
           "greet_contact": ObjectId(), "promise_contact": ObjectId()}

    async def seed():
        await database.organizations.update_one({"_id": org}, {"$set": {
            "saasPlan": "mid", "featureOverrides": dict(OTHER_OVERRIDES),
            "saasSubscription": {"interval": "monthly", "amountPaise": 99900, "paidUntil": now + timedelta(days=20)},
            "saasLimits": {"users": 5, "whatsappAccounts": 1, "aiRequests": 50},
            "aiAutomationSettings": {"autoGreet": True},
        }})
        await database.whatsappaccounts.insert_one({
            "_id": ids["account"], "organizationId": org, "provider": "baileys", "status": "active"})
        await database.leadsources.insert_one({
            "_id": ids["source"], "organizationId": org, "name": "Wedding enquiry form", "kind": "meta_lead_ads",
            "autoGreetEnabled": True, "callSchedulingEnabled": False, "status": "active"})
        await database.contacts.insert_many([
            {"_id": ids["greet_contact"], "organizationId": org, "phone": "919800000001"},
            {"_id": ids["promise_contact"], "organizationId": org, "phone": "919800000002"},
        ])
        # The form lead, imported two minutes ago, whose opening message is now due.
        await database.conversations.insert_one({
            "_id": ids["greet"], "organizationId": org, "whatsappAccountId": ids["account"],
            "contactId": ids["greet_contact"], "channel": "whatsapp", "displayName": "Asha", "stage": "new",
            "leadSourceId": ids["source"], "aiAutomationEnabled": True, "aiCategory": "event_photography",
            "autoGreetDueAt": now - timedelta(minutes=2), "autoGreetSentAt": None, "createdAt": now - timedelta(minutes=3),
        })
        # A qualified lead who was promised the packages at 11.
        await database.conversations.insert_one({
            "_id": ids["promise"], "organizationId": org, "whatsappAccountId": ids["account"],
            "contactId": ids["promise_contact"], "channel": "whatsapp", "displayName": "Ravi", "stage": "qualified",
            "aiAutomationEnabled": True, "aiCategory": "event_photography", "aiFacts": {"city": "Bangalore"},
            "lastInboundAt": now - timedelta(hours=20), "promisedFollowUpAt": now - timedelta(minutes=2),
            "promisedFollowUpKey": PROMISE_KEY, "promisedFollowUpDirection": "contact_lead",
            "promisedFollowUpQuote": "send me the packages at 11",
        })
        # History that must survive the lock and the unlock untouched.
        await database.messages.insert_one({
            "organizationId": org, "whatsappAccountId": ids["account"], "conversationId": ids["promise"],
            "contactId": ids["promise_contact"], "direction": "inbound", "body": "send me the packages at 11",
            "status": "received", "createdAt": now - timedelta(hours=20), "sentAt": now - timedelta(hours=20)})
        await database.activitylogs.insert_one({
            "organizationId": org, "conversationId": ids["promise"], "eventType": "ai_brain.message_sent",
            "summary": "AI asked a qualifying question.", "createdAt": now - timedelta(hours=21)})
        # A promised follow-up already written and queued for delivery before Admin locked it.
        conversation = await database.conversations.find_one({"_id": ids["promise"]})
        await enqueue_outbound_message(
            organization_id=org, conversation=conversation, actor={"_id": ObjectId()},
            body="As promised, the dates.", idempotency_key=f"promise:{STALE_PROMISE_KEY}", authored_by="ai")

    _run(seed())
    clock = [now]
    greet_runner = create_auto_greet_runner(service=create_auto_greet_sweep_service(
        delay_fn=AsyncMock(), now_fn=lambda: clock[0]))
    promise_runner = create_promise_follow_up_runner(service=create_promise_follow_up_service(now=lambda: clock[0]))
    session = FakeSession()
    delivery = create_outbound_delivery_service(
        session, send_enabled=True, quiet_hours_start=0, quiet_hours_end=0,
        publish_event_fn=AsyncMock(), echo_guard_service=AsyncMock(), media_storage=object(),
        # The staleness guard reads the stored (naive) scheduledAt as host-local time. Production
        # containers run in UTC; a dev box east of UTC would see every AI send as hours old.
        stale_after_ms=24 * 60 * 60 * 1000,
        # AI sends are scheduled a few seconds out to look human; deliver as if a minute has passed.
        now_fn=lambda: datetime.now(timezone.utc) + timedelta(minutes=1))
    return {**env, "ids": ids, "now": now, "clock": clock, "greet_runner": greet_runner,
            "promise_runner": promise_runner, "session": session, "delivery": delivery, "monkeypatch": monkeypatch}


# ---------------------------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------------------------

def _admin_overrides(world, overrides: dict[str, str]) -> None:
    """What the /admin workspace feature switch does: PUT the whole override map."""
    org = world["ids"]["org"]
    _operator(world, world["monkeypatch"], org)
    response = world["client"].put(f"/api/v1/platform/workspaces/{org}/features", json={"overrides": overrides})
    assert response.status_code == 200, response.text


def _lock(world) -> None:
    _admin_overrides(world, {**OTHER_OVERRIDES, "ai_followups": "lock"})
    assert _run(workspace_feature_enabled(world["ids"]["org"], "ai_followups")) is False


def _unlock(world) -> None:
    _admin_overrides(world, {**OTHER_OVERRIDES, "ai_followups": "inherit"})
    assert _run(workspace_feature_enabled(world["ids"]["org"], "ai_followups")) is True


def _tick(world, minutes: int = 5) -> None:
    """One pass of each worker, the way the runner loop calls them, a few minutes apart."""
    world["clock"][0] += timedelta(minutes=minutes)

    async def both():
        await world["greet_runner"].tick()
        await world["promise_runner"].tick()

    _run(both())


def _brain_posts(world) -> list[str]:
    return [r.url.path for r in world["brain"].requests if r.method == "POST"]


def _usage(world) -> dict[str, Any]:
    org, database = world["ids"]["org"], world["db"]

    async def read():
        account = await ai_billing.get_account(org, database=database)
        month = await database[AI_USAGE].find_one({"_id": f"{org}:{db.utc_now():%Y-%m}"})
        keys = sorted([a["actionKey"] async for a in database[ai_billing.ACTIONS].find({"organizationId": org})])
        return {"credits": ai_billing.available(account), "requests": int((month or {}).get("requests") or 0),
                "actions": keys}

    return _run(read())


def _ai_messages(world) -> list[dict[str, Any]]:
    """Outbound sends the Follow-ups feature pays for, excluding the one queued before the lock."""
    org = world["ids"]["org"]
    rows = _run(world["db"].messages.find({"organizationId": org, "direction": MESSAGE_DIRECTION_OUT}).to_list(length=None))
    return [m for m in rows if m.get("idempotencyKey") != f"promise:{STALE_PROMISE_KEY}"]


def _doc(world, collection: str, _id) -> dict[str, Any]:
    return _run(world["db"][collection].find_one({"_id": _id}))


def _activities(world) -> list[dict[str, Any]]:
    return _run(world["db"].activitylogs.find({"organizationId": world["ids"]["org"]}).sort("_id", 1).to_list(length=None))


def _rates(world) -> dict[str, int]:
    org = world["ids"]["org"]
    world["client"].app.dependency_overrides.clear()
    from tests.test_ai_credit_routes import _as
    from app.permissions import AI_GENERATE

    _as(org, [AI_GENERATE])
    rates = world["client"].get("/api/v1/ai/credits").json()["data"]["rates"]
    return {rate["feature"]: rate["credits"] for rate in rates}


# ---------------------------------------------------------------------------------------------
# The full flow
# ---------------------------------------------------------------------------------------------

def test_admin_lock_stops_greetings_and_promises_and_unlock_resumes_each_exactly_once(world):
    ids = world["ids"]
    rates = _rates(world)  # read the live rate card rather than assuming 1 credit each
    expected_cost = rates["lead_greeting"] + rates["follow_up"]
    greet_before = _doc(world, "conversations", ids["greet"])
    promise_before = _doc(world, "conversations", ids["promise"])
    source_before = _doc(world, "leadsources", ids["source"])
    history_messages = _run(world["db"].messages.find({"organizationId": ids["org"]}).to_list(length=None))
    history_activities = _activities(world)

    _lock(world)
    organization = _doc(world, "organizations", ids["org"])
    assert organization["featureOverrides"] == {**OTHER_OVERRIDES, "ai_followups": "lock"}

    # --- Locked: three worker ticks, then the delivery worker -------------------------------
    for _ in range(3):
        _tick(world)
    delivered = _run(world["delivery"].drain_queue(max_count=5))

    assert delivered == {"delivered": 0, "failed": 1}
    assert world["session"].sent == []  # nothing went out on WhatsApp
    stale = _run(world["db"].messages.find_one({"idempotencyKey": f"promise:{STALE_PROMISE_KEY}"}))
    assert stale["status"] == "failed_permanent" and stale["lastDeliveryError"] == "feature_locked:ai_followups"
    assert _brain_posts(world) == []  # no AI provider call
    assert _usage(world) == {"credits": 100, "requests": 0, "actions": []}  # no credits, no monthly request
    assert _ai_messages(world) == []  # no greeting or follow-up was written
    # Not claimed, not touched: the normal schedule resumes from these exact fields on unlock.
    assert _doc(world, "conversations", ids["greet"]) == greet_before
    assert _doc(world, "conversations", ids["promise"]) == promise_before
    assert _activities(world) == history_activities  # no timeline entry per tick

    # --- Unlocked: the work resumes on its normal schedule, once -----------------------------
    _unlock(world)
    _tick(world)

    sent = _ai_messages(world)
    assert sorted(m["idempotencyKey"] for m in sent) == sorted(
        [f"{AUTO_GREET_KEY_PREFIX}{ids['greet']}", f"promise:{PROMISE_KEY}"])
    assert all(m["authoredBy"] == "ai" and m["status"] == "queued" for m in sent)
    usage = _usage(world)
    assert usage["credits"] == 100 - expected_cost
    assert usage["requests"] == 2
    assert usage["actions"] == sorted([f"lead_greeting:greet:{ids['greet']}", f"follow_up:promise:{PROMISE_KEY}"])
    posts = _brain_posts(world)
    assert sorted(posts) == sorted([f"/v1/conversations/{ids['greet']}/lead-message",
                                    f"/v1/conversations/{ids['promise']}/followup"])

    # The delivery worker sends each one once; the message written before the lock stays failed.
    drained = _run(world["delivery"].drain_queue(max_count=5))
    assert drained == {"delivered": 2, "failed": 0}, [(m.get("status"), m.get("lastDeliveryError")) for m in _ai_messages(world)]
    assert sorted(to for to, _text in world["session"].sent) == ["919800000001", "919800000002"]
    stale = _run(world["db"].messages.find_one({"idempotencyKey": f"promise:{STALE_PROMISE_KEY}"}))
    assert stale["status"] == "failed_permanent"

    # --- Later ticks: no duplicate, no burst -------------------------------------------------
    for _ in range(3):
        _tick(world)
    assert _run(world["delivery"].drain_queue(max_count=5)) == {"delivered": 0, "failed": 0}
    assert len(_ai_messages(world)) == 2 and len(world["session"].sent) == 2
    assert _brain_posts(world) == posts
    assert _usage(world) == usage

    # --- Settings and history kept ------------------------------------------------------------
    organization = _doc(world, "organizations", ids["org"])
    assert organization["featureOverrides"] == OTHER_OVERRIDES
    assert organization["aiAutomationSettings"] == {"autoGreet": True}
    assert organization["saasPlan"] == "mid"
    assert _doc(world, "leadsources", ids["source"]) == source_before
    assert _doc(world, "conversations", ids["greet"])["aiAutomationEnabled"] is True
    assert _doc(world, "conversations", ids["promise"])["aiAutomationEnabled"] is True
    for message in history_messages:
        if message.get("idempotencyKey") != f"promise:{STALE_PROMISE_KEY}":
            assert _doc(world, "messages", message["_id"]) == message
    activities = _activities(world)
    assert activities[:len(history_activities)] == history_activities


def test_unlock_more_than_12h_after_due_closes_both_out_without_any_ai_call(world):
    ids = world["ids"]
    _lock(world)
    _tick(world)
    assert _brain_posts(world) == []

    # Admin unlocks the next day: both items are now more than 12 hours late.
    late = max(LEAD_AUTO_GREET_MAX_LATENESS_MS, PROMISE_MAX_LATENESS_MS)
    world["clock"][0] = world["now"] + timedelta(milliseconds=late) + timedelta(hours=1)
    _unlock(world)
    _tick(world, minutes=0)

    assert _brain_posts(world) == []
    assert _usage(world) == {"credits": 100, "requests": 0, "actions": []}
    assert _ai_messages(world) == []
    greet = _doc(world, "conversations", ids["greet"])
    assert greet["autoGreetSkippedReason"] == "too_late" and greet["autoGreetSentAt"] is not None
    promise = _doc(world, "conversations", ids["promise"])
    assert promise.get("promisedFollowUpAt") is None
    events = [a["eventType"] for a in _activities(world)]
    assert "ai_brain.auto_greet_skipped" in events

    # Closed out for good: further ticks neither retry nor bill.
    for _ in range(2):
        _tick(world)
    assert _brain_posts(world) == [] and _ai_messages(world) == []
    assert _usage(world) == {"credits": 100, "requests": 0, "actions": []}
    assert _doc(world, "organizations", ids["org"])["featureOverrides"] == OTHER_OVERRIDES


def test_a_whatsapp_lock_also_stops_both_and_unlock_resumes_once(world):
    """ai_followups requires whatsapp in the catalog, so locking WhatsApp alone turns it off too."""
    ids = world["ids"]
    _admin_overrides(world, {**OTHER_OVERRIDES, "whatsapp": "lock"})
    assert _run(workspace_feature_enabled(ids["org"], "ai_followups")) is False
    for _ in range(2):
        _tick(world)
    assert _brain_posts(world) == [] and _ai_messages(world) == []
    assert _usage(world) == {"credits": 100, "requests": 0, "actions": []}

    _admin_overrides(world, dict(OTHER_OVERRIDES))
    _tick(world)
    _tick(world)
    assert len(_ai_messages(world)) == 2
    assert _usage(world)["requests"] == 2


def test_lock_landing_between_claim_and_ai_call_holds_the_greeting_until_unlock(world):
    """The fresh pre-AI check: a lock seen after the claim releases it and spends nothing."""
    ids = world["ids"]
    real_greet = world["greet_runner"].service.greet_imported_lead_fn
    calls: list[Any] = []

    async def lock_then_greet(**kwargs):  # pragma: no cover - must never run while locked
        calls.append(kwargs)
        return await real_greet(**kwargs)

    world["greet_runner"].service.greet_imported_lead_fn = lock_then_greet
    original_claim = world["greet_runner"].service.claim_fn

    async def claim_then_admin_locks(**kwargs):
        claimed = await original_claim(**kwargs)
        await world["db"].organizations.update_one(
            {"_id": ids["org"]}, {"$set": {"featureOverrides": {**OTHER_OVERRIDES, "ai_followups": "lock"}}})
        return claimed

    world["greet_runner"].service.claim_fn = claim_then_admin_locks
    _run(world["greet_runner"].tick())
    assert calls == [] and _brain_posts(world) == []
    assert _usage(world) == {"credits": 100, "requests": 0, "actions": []}
    greet = _doc(world, "conversations", ids["greet"])
    assert greet["autoGreetSentAt"] is None and greet["autoGreetDueAt"] is not None  # claim released

    world["greet_runner"].service.claim_fn = original_claim
    _unlock(world)
    _run(world["greet_runner"].tick())
    _run(world["greet_runner"].tick())
    assert len(calls) == 1
    assert [m["idempotencyKey"] for m in _ai_messages(world)] == [f"{AUTO_GREET_KEY_PREFIX}{ids['greet']}"]
    assert _usage(world)["actions"] == [f"lead_greeting:greet:{ids['greet']}"]


def test_the_real_delivery_claim_picks_up_what_the_python_queue_writes(world):
    """Regression: enqueue_outbound_message wrote 'outbound', which no delivery runner claims."""
    stale = _run(world["db"].messages.find_one({"idempotencyKey": f"promise:{STALE_PROMISE_KEY}"}))
    assert stale["direction"] == MESSAGE_DIRECTION_OUT == "out"
    claimed = _run(default_claim_next_outbound_message(
        organization_id=world["ids"]["org"], now=datetime.now(timezone.utc) + timedelta(minutes=1)))
    assert claimed is not None and claimed["idempotencyKey"] == f"promise:{STALE_PROMISE_KEY}"
    assert claimed["status"] == "sending"


def test_the_real_delivery_sends_a_python_queued_message_end_to_end(world):
    """Nothing locked: the row the Python worker queued reaches WhatsApp through the real claim."""
    assert _run(world["delivery"].drain_queue(max_count=5)) == {"delivered": 1, "failed": 0}
    assert world["session"].sent == [("919800000002", "As promised, the dates.")]
    sent = _run(world["db"].messages.find_one({"idempotencyKey": f"promise:{STALE_PROMISE_KEY}"}))
    assert sent["status"] == "sent"


def test_a_legacy_outbound_row_stuck_in_the_queue_is_never_claimed(world):
    """Rows queued under the old spelling were never sent; claiming them now would send a stale backlog."""
    org, ids = world["ids"]["org"], world["ids"]
    _run(world["db"].messages.delete_many({"idempotencyKey": f"promise:{STALE_PROMISE_KEY}"}))
    legacy_id = ObjectId()
    queued_at = datetime.now(timezone.utc) - timedelta(days=3)
    _run(world["db"].messages.insert_one({
        "_id": legacy_id, "organizationId": org, "whatsappAccountId": ids["account"],
        "conversationId": ids["promise"], "contactId": ids["promise_contact"], "direction": "outbound",
        "senderType": "user", "body": "Hi, following up as promised.", "idempotencyKey": "nurture:legacy:0:1",
        "status": MESSAGE_STATUS_QUEUED, "authoredBy": "ai", "scheduledAt": None, "attempts": 0,
        "createdAt": queued_at, "sentAt": queued_at, "updatedAt": queued_at}))

    now = datetime.now(timezone.utc) + timedelta(minutes=1)
    assert _run(default_claim_next_outbound_message(organization_id=org, now=now)) is None
    assert _run(default_claim_next_outbound_message(now=now)) is None
    assert _run(world["delivery"].drain_queue(max_count=5)) == {"delivered": 0, "failed": 0}
    assert world["session"].sent == []
    legacy = _run(world["db"].messages.find_one({"_id": legacy_id}))
    assert legacy["status"] == MESSAGE_STATUS_QUEUED and "deliveryAttempts" not in legacy
