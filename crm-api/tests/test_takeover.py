from datetime import datetime, timedelta, timezone

import pytest
from bson import ObjectId
from mongomock_motor import AsyncMongoMockClient
from app import takeover


def test_duration():
    now = datetime(2026, 12, 25, 7, tzinfo=timezone.utc)
    assert takeover.deadline(now, "manual") is None
    assert takeover.deadline(now, "next").weekday() == 0
    for mins in [15, 30, 60]:
        assert takeover.deadline(now, str(mins)) == now + timedelta(minutes=mins)


@pytest.mark.asyncio
@pytest.mark.parametrize("guard", ["normal", "revoked", "optedOutAt", "salesRejectedAt", "ownerLastTypedAt"])
async def test_resume_only_unchanged_staff_pause(monkeypatch, guard):
    database = AsyncMongoMockClient()["takeover"]
    monkeypatch.setattr(takeover.db, "get_database", lambda: database)
    org, cid, user = ObjectId(), ObjectId(), ObjectId()
    now = datetime.now(timezone.utc)
    anchor = now - timedelta(hours=1)
    await database.users.insert_one({"_id": user, "organizationId": org, "role": "admin",
                                     "status": "disabled" if guard == "revoked" else "active"})
    await database.conversations.insert_one({"_id": cid, "organizationId": org, "aiAutomationEnabled": True})
    for author in ["human", "ai"]:
        await database.messages.insert_one({"organizationId": org, "conversationId": cid, "authoredBy": author,
                                            "direction": "out", "status": "queued", "createdAt": anchor})
    await takeover.staff_sent(database, org, cid, anchor)
    assert (await database.messages.find_one({"authoredBy": "human"}))["status"] == "queued"
    assert (await database.messages.find_one({"authoredBy": "ai"}))["lastDeliveryError"] == "superseded_by_staff"
    update = {"staffResume": {"at": anchor, "anchor": anchor, "actor": user}}
    if guard not in ("normal", "revoked"):
        update[guard] = now
    await database.conversations.update_one({"_id": cid}, {"$set": update})
    await takeover.resume_due()
    row = await database.conversations.find_one({"_id": cid})
    assert row["aiAutomationEnabled"] == (guard == "normal")
    assert not row.get("staffResume")
