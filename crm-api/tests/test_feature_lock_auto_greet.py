"""
Automatic greetings obey the workspace's Follow-ups lock ('ai_followups') at every step.

  - scheduling: a locked workspace books no greeting at import;
  - before any AI call: the sweep reads the CURRENT entitlement before claiming a due row, and
    again fresh right before the billable AI action - a lock seen after the claim hands it back;
  - a locked row is skipped untouched (no claim, no activity), so unlocking resumes it once, on
    the normal schedule;
  - locked workspaces cannot starve entitled ones out of the oldest-first due query;
  - a greeting more than 12 hours late is closed out without any AI call or billing;
  - the escalated-thread lookup an owner instruction resumes never picks an Instagram thread.

Synthetic data and mongomock only. The greeting function is a stub: no AI provider is involved.
"""
from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from bson import ObjectId
from mongomock_motor import AsyncMongoMockClient

from app import ai_billing, auto_greet_sweep, db
from app.auto_greet_sweep import (
    AUTO_GREET_SKIPPED_EVENT,
    LEAD_AUTO_GREET_MAX_LATENESS_MS,
    AutoGreetSweepService,
)
from app.conversations_repository import (
    find_conversations_due_for_auto_greet,
    find_most_recently_escalated_conversation,
)
from app.lead_pipeline import create_lead_pipeline
from app.meta_lead_mapper import NormalizedMetaLead

NOW = datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc)


class _Config:
    lead_auto_greet_max_per_tick = 5
    lead_auto_greet_spacing_ms = 0


@pytest_asyncio.fixture
async def database(monkeypatch):
    mock = AsyncMongoMockClient()["feature_lock_auto_greet"]
    monkeypatch.setattr(db, "get_database", lambda: mock)
    return mock


@pytest.fixture
def ai_actions(monkeypatch):
    """Records every billable AI action the sweep opens, instead of touching credits."""
    opened: list[dict] = []

    @asynccontextmanager
    async def _fake_ai_action(organization_id, feature, **kwargs):
        opened.append({"organization_id": organization_id, "feature": feature, **kwargs})
        yield None

    monkeypatch.setattr(ai_billing, "ai_action", _fake_ai_action)
    return opened


def _due_row(org_id, *, due_at=None, **extra) -> dict:
    return {
        "_id": ObjectId(),
        "organizationId": org_id,
        "manualOutreachApprovedAt": NOW - timedelta(hours=1),
        "autoGreetDueAt": due_at or NOW - timedelta(minutes=1),
        "autoGreetSentAt": None,
        "optedOutAt": None,
        **extra,
    }


def _service(**overrides) -> AutoGreetSweepService:
    kwargs = {
        "config": _Config(),
        "find_due_fn": AsyncMock(return_value=[]),
        "claim_fn": AsyncMock(return_value=True),
        "release_claim_fn": AsyncMock(),
        "mark_skipped_fn": AsyncMock(),
        "find_lead_source_fn": AsyncMock(return_value=None),
        "greet_imported_lead_fn": AsyncMock(),
        "feature_enabled_fn": AsyncMock(return_value=True),
        "create_activity_fn": AsyncMock(),
        "delay_fn": AsyncMock(),
        "now_fn": lambda: NOW,
    }
    kwargs.update(overrides)
    return AutoGreetSweepService(**kwargs)


# ---------------------------------------------------------------------------------------------
# Unit: the sweep, with stubs
# ---------------------------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_locked_workspace_row_is_not_claimed_greeted_billed_or_logged(ai_actions):
    org = ObjectId()
    row = _due_row(org)
    feature = AsyncMock(return_value=False)
    svc = _service(find_due_fn=AsyncMock(return_value=[row]), feature_enabled_fn=feature)

    await svc.run()

    feature.assert_awaited_with(org, "ai_followups")
    svc.claim_fn.assert_not_awaited()
    svc.greet_imported_lead_fn.assert_not_awaited()
    svc.create_activity_fn.assert_not_awaited()
    svc.mark_skipped_fn.assert_not_awaited()
    assert ai_actions == []


@pytest.mark.asyncio
async def test_entitlement_is_memoised_per_workspace_before_claim_and_fresh_before_ai(ai_actions):
    org = ObjectId()
    rows = [_due_row(org), _due_row(org)]
    feature = AsyncMock(return_value=True)
    svc = _service(find_due_fn=AsyncMock(return_value=rows), feature_enabled_fn=feature)

    await svc.run()

    # One memoised pre-claim read for the workspace, plus one fresh read per AI call.
    assert feature.await_count == 1 + 2
    assert svc.greet_imported_lead_fn.await_count == 2
    assert [action["key"] for action in ai_actions] == [f"greet:{rows[0]['_id']}", f"greet:{rows[1]['_id']}"]


@pytest.mark.asyncio
async def test_lock_seen_after_claim_releases_claim_without_ai(ai_actions):
    org = ObjectId()
    row = _due_row(org)
    # Entitled when the row is claimed, locked by the time the AI would be called.
    feature = AsyncMock(side_effect=[True, False])
    svc = _service(find_due_fn=AsyncMock(return_value=[row]), feature_enabled_fn=feature)

    await svc.run()

    svc.claim_fn.assert_awaited_once()
    svc.release_claim_fn.assert_awaited_once_with(conversation_id=row["_id"], organization_id=org)
    svc.greet_imported_lead_fn.assert_not_awaited()
    svc.create_activity_fn.assert_not_awaited()
    assert ai_actions == []


@pytest.mark.asyncio
async def test_entitlement_read_failure_fails_closed(ai_actions):
    row = _due_row(ObjectId())
    svc = _service(
        find_due_fn=AsyncMock(return_value=[row]),
        feature_enabled_fn=AsyncMock(side_effect=RuntimeError("db down")),
    )

    await svc.run()

    svc.claim_fn.assert_not_awaited()
    svc.greet_imported_lead_fn.assert_not_awaited()
    assert ai_actions == []


@pytest.mark.asyncio
async def test_module_level_resolver_is_used_and_patchable(monkeypatch, ai_actions):
    row = _due_row(ObjectId())
    calls: list = []

    async def _locked(org_id, key):
        calls.append((org_id, key))
        return False

    monkeypatch.setattr(auto_greet_sweep, "workspace_feature_enabled", _locked)
    svc = _service(find_due_fn=AsyncMock(return_value=[row]), feature_enabled_fn=None)

    await svc.run()

    assert calls == [(row["organizationId"], "ai_followups")]
    svc.claim_fn.assert_not_awaited()


@pytest.mark.asyncio
async def test_locked_workspaces_cannot_starve_an_entitled_one(database, ai_actions):
    locked_org, open_org = ObjectId(), ObjectId()
    locked_rows = [_due_row(locked_org, due_at=NOW - timedelta(minutes=30 - i)) for i in range(6)]
    entitled_row = _due_row(open_org, due_at=NOW - timedelta(minutes=5))
    await database.conversations.insert_many([*locked_rows, entitled_row])

    async def _feature(org_id, key):
        assert key == "ai_followups"
        return org_id == open_org

    find_due = AsyncMock(wraps=find_conversations_due_for_auto_greet)
    svc = _service(find_due_fn=find_due, claim_fn=None, release_claim_fn=None, feature_enabled_fn=_feature)

    await svc.run()

    svc.greet_imported_lead_fn.assert_awaited_once()
    assert svc.greet_imported_lead_fn.await_args.kwargs["conversation"]["_id"] == entitled_row["_id"]
    assert find_due.await_args_list[1].kwargs["exclude_organization_ids"] == [locked_org]
    # The locked workspace's rows are untouched: still due, still unclaimed, no skip reason.
    for row in await database.conversations.find({"organizationId": locked_org}).to_list(None):
        assert row["autoGreetSentAt"] is None
        assert row["autoGreetDueAt"] is not None
        assert "autoGreetSkippedReason" not in row
    assert await database.activitylogs.count_documents({}) == 0
    assert [action["key"] for action in ai_actions] == [f"greet:{entitled_row['_id']}"]


@pytest.mark.asyncio
async def test_a_workspace_out_of_credits_cannot_starve_another_workspace(database, monkeypatch):
    """Regression: a paused workspace used to burn the whole per-sweep budget on every tick."""
    paused_org, open_org = ObjectId(), ObjectId()
    paused_rows = [_due_row(paused_org, due_at=NOW - timedelta(hours=1, minutes=i)) for i in range(8)]
    open_row = _due_row(open_org, due_at=NOW - timedelta(minutes=1))
    await database.conversations.insert_many([*paused_rows, open_row])
    opened: list[str] = []

    @asynccontextmanager
    async def _ai_action(organization_id, feature, **kwargs):
        if organization_id == paused_org:
            raise ai_billing.billing_error(402, "AI_CREDITS_EXHAUSTED", "Out of AI credits.")
        opened.append(kwargs["key"])
        yield None

    monkeypatch.setattr(ai_billing, "ai_action", _ai_action)
    find_due = AsyncMock(wraps=find_conversations_due_for_auto_greet)
    svc = _service(find_due_fn=find_due, claim_fn=None, release_claim_fn=None)

    await svc.run()

    svc.greet_imported_lead_fn.assert_awaited_once()
    assert svc.greet_imported_lead_fn.await_args.kwargs["conversation"]["_id"] == open_row["_id"]
    assert opened == [f"greet:{open_row['_id']}"]
    assert find_due.await_args_list[-1].kwargs["exclude_organization_ids"] == [paused_org]
    # The paused workspace's greetings are handed back, still due for when AI is available again.
    assert await database.conversations.count_documents(
        {"organizationId": paused_org, "autoGreetSentAt": None}) == 8


@pytest.mark.asyncio
async def test_more_locked_workspaces_than_the_old_query_cap_cannot_starve_an_entitled_one(database, ai_actions):
    """Regression: a fixed cap of 20 re-queries let 25 locked workspaces hide the entitled row."""
    locked_orgs = [ObjectId() for _ in range(25)]
    open_org = ObjectId()
    locked_rows = [
        _due_row(org, due_at=NOW - timedelta(hours=2, minutes=w * 5 + i))
        for w, org in enumerate(locked_orgs) for i in range(5)
    ]
    entitled_row = _due_row(open_org, due_at=NOW - timedelta(minutes=5))
    await database.conversations.insert_many([*locked_rows, entitled_row])

    async def _feature(org_id, key):
        assert key == "ai_followups"
        return org_id == open_org

    find_due = AsyncMock(wraps=find_conversations_due_for_auto_greet)
    svc = _service(find_due_fn=find_due, claim_fn=None, release_claim_fn=None, feature_enabled_fn=_feature)

    await svc.run()

    svc.greet_imported_lead_fn.assert_awaited_once()
    assert svc.greet_imported_lead_fn.await_args.kwargs["conversation"]["_id"] == entitled_row["_id"]
    assert [action["key"] for action in ai_actions] == [f"greet:{entitled_row['_id']}"]
    # One page per locked workspace, then the page with the entitled row: more than the old cap.
    assert find_due.await_count > 20
    assert sorted(map(str, find_due.await_args_list[-1].kwargs["exclude_organization_ids"])) == sorted(
        map(str, locked_orgs))
    # Every locked row is untouched: still due, still unclaimed.
    assert await database.conversations.count_documents(
        {"organizationId": {"$in": locked_orgs}, "autoGreetSentAt": None}) == 125
    assert await database.activitylogs.count_documents({}) == 0


@pytest.mark.asyncio
async def test_sweep_stops_when_a_page_shows_nothing_new(ai_actions):
    """Progress bound: a store that keeps returning the same full page is read twice, not 1000 times."""
    org = ObjectId()
    rows = [_due_row(org) for _ in range(5)]
    find_due = AsyncMock(return_value=rows)
    # Every claim is lost to another instance, so nothing is processed and the page never changes.
    svc = _service(find_due_fn=find_due, claim_fn=AsyncMock(return_value=None))

    await svc.run()

    assert find_due.await_count == 2
    svc.greet_imported_lead_fn.assert_not_awaited()
    assert ai_actions == []

@pytest.mark.asyncio
async def test_greeting_more_than_12h_late_is_closed_out_without_ai(ai_actions):
    org = ObjectId()
    stale = _due_row(org, due_at=NOW - timedelta(milliseconds=LEAD_AUTO_GREET_MAX_LATENESS_MS + 60_000))
    svc = _service(find_due_fn=AsyncMock(return_value=[stale]))

    await svc.run()

    svc.claim_fn.assert_awaited_once()
    svc.mark_skipped_fn.assert_awaited_once_with(conversation_id=stale["_id"], organization_id=org, reason="too_late")
    svc.create_activity_fn.assert_awaited_once()
    activity = svc.create_activity_fn.await_args.kwargs
    assert activity["event_type"] == AUTO_GREET_SKIPPED_EVENT == "ai_brain.auto_greet_skipped"
    assert activity["metadata"]["reason"] == "too_late"
    svc.greet_imported_lead_fn.assert_not_awaited()
    svc.release_claim_fn.assert_not_awaited()
    assert ai_actions == []


@pytest.mark.asyncio
async def test_greeting_just_inside_12h_still_goes(ai_actions):
    row = _due_row(ObjectId(), due_at=NOW - timedelta(milliseconds=LEAD_AUTO_GREET_MAX_LATENESS_MS - 60_000))
    svc = _service(find_due_fn=AsyncMock(return_value=[row]))

    await svc.run()

    svc.greet_imported_lead_fn.assert_awaited_once()
    svc.mark_skipped_fn.assert_not_awaited()
    assert len(ai_actions) == 1


# ---------------------------------------------------------------------------------------------
# Lock -> worker -> unlock, against mongomock and the real resolver
# ---------------------------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_lock_then_unlock_resumes_once_on_the_normal_schedule(database, ai_actions):
    org = ObjectId()
    await database.organizations.insert_one({"_id": org, "featureOverrides": {"ai_followups": "lock"}})
    row = _due_row(org)
    await database.conversations.insert_one(row)
    clock = {"now": NOW}
    svc = _service(
        claim_fn=None, release_claim_fn=None, mark_skipped_fn=None, find_due_fn=None,
        feature_enabled_fn=None, create_activity_fn=None, now_fn=lambda: clock["now"],
    )

    # Locked: several worker ticks send nothing, open no AI action and write nothing.
    for _ in range(3):
        await svc.run()
        clock["now"] += timedelta(minutes=1)
    svc.greet_imported_lead_fn.assert_not_awaited()
    assert ai_actions == []
    stored = await database.conversations.find_one({"_id": row["_id"]})
    assert stored["autoGreetSentAt"] is None
    # The store hands datetimes back naive (UTC); the due time itself is unchanged.
    assert stored["autoGreetDueAt"].replace(tzinfo=timezone.utc) == row["autoGreetDueAt"]
    assert await database.activitylogs.count_documents({}) == 0

    # Unlocked: exactly one greeting, and later ticks do not repeat it.
    await database.organizations.update_one({"_id": org}, {"$set": {"featureOverrides": {}}})
    for _ in range(3):
        await svc.run()
        clock["now"] += timedelta(minutes=1)
    svc.greet_imported_lead_fn.assert_awaited_once()
    assert [action["key"] for action in ai_actions] == [f"greet:{row['_id']}"]
    stored = await database.conversations.find_one({"_id": row["_id"]})
    assert stored["autoGreetSentAt"] is not None
    # Settings were never touched by the lock.
    org_doc = await database.organizations.find_one({"_id": org})
    assert org_doc["featureOverrides"] == {}


@pytest.mark.asyncio
async def test_unlock_after_a_long_lock_closes_out_stale_greetings_without_a_burst(database, ai_actions):
    org = ObjectId()
    await database.organizations.insert_one({"_id": org, "featureOverrides": {"ai_followups": "lock"}})
    stale = [_due_row(org, due_at=NOW - timedelta(hours=13, minutes=i)) for i in range(3)]
    fresh = _due_row(org, due_at=NOW - timedelta(minutes=2))
    await database.conversations.insert_many([*stale, fresh])
    svc = _service(
        claim_fn=None, release_claim_fn=None, mark_skipped_fn=None, find_due_fn=None,
        feature_enabled_fn=None, create_activity_fn=None,
    )

    await svc.run()
    assert ai_actions == []

    await database.organizations.update_one({"_id": org}, {"$unset": {"featureOverrides": ""}})
    await svc.run()
    await svc.run()

    svc.greet_imported_lead_fn.assert_awaited_once()
    assert svc.greet_imported_lead_fn.await_args.kwargs["conversation"]["_id"] == fresh["_id"]
    assert [action["key"] for action in ai_actions] == [f"greet:{fresh['_id']}"]
    for row in stale:
        stored = await database.conversations.find_one({"_id": row["_id"]})
        assert stored["autoGreetSkippedReason"] == "too_late"
        assert stored["autoGreetSentAt"] is not None
    skips = await database.activitylogs.find({"eventType": "ai_brain.auto_greet_skipped"}).to_list(None)
    assert len(skips) == 3


# ---------------------------------------------------------------------------------------------
# Scheduling
# ---------------------------------------------------------------------------------------------
def _lead(external_id: str) -> NormalizedMetaLead:
    return NormalizedMetaLead(
        external_id=external_id, submitted_at=NOW, display_name="Test Lead", full_name="Test Lead",
        phone="+91 98765 43210", email=None, inbox_url=None, lead_status=None, platform="fb",
        is_organic=False, campaign_id=None, campaign_name=None, ad_id=None, ad_name=None,
        adset_id=None, adset_name=None, form_id="form_1", form_name="Form", custom_fields=[],
        canonical_facts={}, category=None, raw={},
    )


def _source(org) -> dict:
    return {
        "_id": ObjectId(), "organizationId": org, "whatsappAccountId": ObjectId(), "name": "Form",
        "defaultCountryCode": "91", "autoGreetEnabled": True,
    }


@pytest.mark.asyncio
async def test_import_does_not_schedule_a_greeting_while_locked(database):
    org = ObjectId()
    schedule = AsyncMock()
    feature = AsyncMock(return_value=False)
    pipeline = create_lead_pipeline(fn_schedule_auto_greet=schedule, fn_feature_enabled=feature)

    outcome = await pipeline.import_lead(_source(org), _lead("locked_1"), now=NOW)

    assert outcome == "imported"
    feature.assert_awaited_once_with(org, "ai_followups")
    schedule.assert_not_awaited()


@pytest.mark.asyncio
async def test_import_schedules_a_greeting_when_entitled(database):
    org = ObjectId()
    await database.organizations.insert_one({"_id": org})  # legacy workspace: every feature on
    pipeline = create_lead_pipeline()

    assert await pipeline.import_lead(_source(org), _lead("open_1"), now=NOW) == "imported"

    conv = await database.conversations.find_one({"organizationId": org})
    assert conv["autoGreetDueAt"] is not None


@pytest.mark.asyncio
async def test_import_with_real_resolver_skips_scheduling_for_a_locked_workspace(database):
    org = ObjectId()
    await database.organizations.insert_one({"_id": org, "featureOverrides": {"ai_followups": "lock"}})
    pipeline = create_lead_pipeline()

    assert await pipeline.import_lead(_source(org), _lead("locked_2"), now=NOW) == "imported"

    conv = await database.conversations.find_one({"organizationId": org})
    assert conv is not None
    assert conv.get("autoGreetDueAt") is None


# ---------------------------------------------------------------------------------------------
# Owner instruction resume target
# ---------------------------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_escalated_lookup_ignores_instagram_threads(database):
    org = ObjectId()
    escalated = {
        "organizationId": org, "aiAutomationEnabled": False, "aiAutomationPausedReason": "escalated",
        "ownerLastTypedAt": None, "optedOutAt": None,
    }
    whatsapp_id, instagram_id = ObjectId(), ObjectId()
    await database.conversations.insert_many([
        {"_id": whatsapp_id, **escalated, "updatedAt": NOW - timedelta(hours=1)},
        {"_id": instagram_id, **escalated, "channel": "instagram", "updatedAt": NOW},
    ])

    found = await find_most_recently_escalated_conversation(organization_id=org)

    assert found is not None and found["_id"] == whatsapp_id


@pytest.mark.asyncio
async def test_escalated_lookup_returns_nothing_when_only_instagram_is_escalated(database):
    org = ObjectId()
    await database.conversations.insert_one({
        "organizationId": org, "channel": "instagram", "aiAutomationEnabled": False,
        "aiAutomationPausedReason": "escalated", "ownerLastTypedAt": None, "optedOutAt": None,
        "updatedAt": NOW,
    })

    assert await find_most_recently_escalated_conversation(organization_id=org) is None


@pytest.mark.asyncio
async def test_due_query_excludes_workspaces(database):
    a, b = ObjectId(), ObjectId()
    await database.conversations.insert_many([_due_row(a), _due_row(b)])

    rows = await find_conversations_due_for_auto_greet(due_before=NOW, exclude_organization_ids=[a])
    assert [row["organizationId"] for row in rows] == [b]

    rows = await find_conversations_due_for_auto_greet(organization_id=a, due_before=NOW, exclude_organization_ids=[a])
    assert rows == []
