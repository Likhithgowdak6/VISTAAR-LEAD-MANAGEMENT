"""
A Conversions API lock must neither starve other workspaces nor keep events pending forever.

  - The sweep's per-tick limit counts only workspaces that may send, so any number of locked
    workspaces ahead in the queue cannot stop an entitled one from delivering.
  - A locked workspace's events stay pending while Meta would still accept them (an unlock inside
    the window delivers them) and are retired as expired once past the 7-day backfill window.

Meta is mocked; synthetic workspaces on mongomock.
"""
from __future__ import annotations

from datetime import timedelta

import pytest
import pytest_asyncio
from bson import ObjectId
from mongomock_motor import AsyncMongoMockClient

from app.capi_events_repository import EVENTS, ensure_capi_indexes
from app.capi_service import record_milestone, run_due_deliveries
from tests.test_capi_service import LEAD_ID, NOW, FakeMeta, _connect

LOCKED = {"featureOverrides": {"conversions_api": "lock"}}


@pytest_asyncio.fixture
async def database():
    database = AsyncMongoMockClient()["vistaar_capi_lock_test"]
    await ensure_capi_indexes(database)
    return database


async def _workspace(database, *, locked: bool, occurred_at=NOW) -> ObjectId:
    org = ObjectId()
    await database["organizations"].insert_one({"_id": org, "status": "active", **(LOCKED if locked else {})})
    await _connect(database, org)
    queued = await record_milestone(organization_id=org, event_key="purchase", subject_id=f"pay-{org}",
                                    occurred_at=occurred_at, now=occurred_at, lead_id=LEAD_ID,
                                    db_override=database)
    assert queued["outcome"] == "queued"
    return org


async def _states(database, org) -> list[str]:
    return [row["state"] async for row in database[EVENTS].find({"organizationId": org})]


@pytest.mark.asyncio
async def test_locked_workspaces_do_not_use_up_the_sweep_limit(database, monkeypatch):
    meta = FakeMeta()
    monkeypatch.setattr("app.capi_service.post_events", meta)
    for _ in range(4):
        await _workspace(database, locked=True)
    entitled = await _workspace(database, locked=False)

    totals = await run_due_deliveries(limit=2, now=NOW, db_override=database)

    assert await _states(database, entitled) == ["sent"]
    assert totals["sent"] == 1 and totals["organizations"] == 1
    assert len(meta.calls) == 1


@pytest.mark.asyncio
async def test_the_limit_still_caps_entitled_workspaces(database, monkeypatch):
    monkeypatch.setattr("app.capi_service.post_events", FakeMeta())
    for _ in range(3):
        await _workspace(database, locked=False)

    totals = await run_due_deliveries(limit=2, now=NOW, db_override=database)

    assert totals["organizations"] == 2 and totals["sent"] == 2


@pytest.mark.asyncio
async def test_a_locked_workspaces_fresh_events_wait_and_are_sent_after_unlock(database, monkeypatch):
    meta = FakeMeta()
    monkeypatch.setattr("app.capi_service.post_events", meta)
    org = await _workspace(database, locked=True)

    await run_due_deliveries(now=NOW + timedelta(days=2), db_override=database)
    assert await _states(database, org) == ["pending"] and meta.calls == []

    await database["organizations"].update_one({"_id": org}, {"$unset": {"featureOverrides": ""}})
    await run_due_deliveries(now=NOW + timedelta(days=3), db_override=database)
    assert await _states(database, org) == ["sent"]


@pytest.mark.asyncio
async def test_a_locked_workspaces_events_expire_past_the_backfill_window(database, monkeypatch):
    meta = FakeMeta()
    monkeypatch.setattr("app.capi_service.post_events", meta)
    org = await _workspace(database, locked=True)

    totals = await run_due_deliveries(now=NOW + timedelta(days=8), db_override=database)

    assert await _states(database, org) == ["expired"]
    assert totals["expired"] == 1 and totals["organizations"] == 0
    assert meta.calls == []
    row = await database[EVENTS].find_one({"organizationId": org})
    assert "locked" in row["lastError"]
