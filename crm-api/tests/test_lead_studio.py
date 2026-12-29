from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock
import hashlib
import hmac
from types import SimpleNamespace

from bson import ObjectId
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient
import pytest

from app import meeting_calendar as cal
from app.routers import lead_studio as studio
from app.ai_draft import clean_draft

UTC = timezone.utc
NOW = datetime(2027, 1, 4, 3, 0, tzinfo=UTC)


def test_times_and_ambiguity():
    p = cal.Policy()
    assert cal.requested_start("tomorrow at 11 am", p, NOW).astimezone(UTC) == NOW + timedelta(days=1, hours=2, minutes=30)
    assert cal.requested_start("on 15th January 2027 at 3 PM", p, NOW).hour == 15
    for text in ["tomorrow", "15th January", "tomorrow 3pm or 4pm", "today or tomorrow at 4 pm"]:
        assert cal.requested_start(text, p, NOW) is None
    assert not cal.within(p, NOW, NOW+timedelta(minutes=15), NOW)


@pytest.mark.parametrize("prefix", ["Here\u2019s a draft reply for your review:", "Here's a draft reply for your review.", "Suggested reply:"])
def test_customer_copy(prefix):
    assert clean_draft(prefix+'\n"Hi there!"') == "Hi there!"


def test_webhook():
    sig = hmac.new(b"key", b"15.data", hashlib.sha256).hexdigest()
    assert studio.signed(b"data", "t=15,v1="+sig, "key", 16)
    assert not studio.signed(b"changed", "t=15,v1="+sig, "key", 16)
    assert not studio.signed(b"data", "t=15,v1="+sig, "key", 800)


@pytest.fixture
def database(monkeypatch):
    database = AsyncMongoMockClient()["studio"]
    monkeypatch.setattr(studio.db, "get_database", lambda: database)
    monkeypatch.setattr(cal, "access", AsyncMock(return_value=(cal.Policy(), "token", ["x"], "x")))
    return database


@pytest.mark.asyncio
async def test_conflict_buffer_and_missing_provider(database, monkeypatch):
    start = datetime(2030,1,7,6,0,tzinfo=UTC)
    remote = AsyncMock(return_value={"calendars":{"x":{"busy":[{"start":(start+timedelta(minutes=31)).isoformat(),
                                                              "end":(start+timedelta(minutes=60)).isoformat()}]}}})
    monkeypatch.setattr(cal,"google",remote)
    result = await cal.availability(ObjectId(),ObjectId(),start,30)
    assert not result["available"] and result["alternatives"]
    remote.return_value={"calendars":{"x":{"errors":[{}]}}}
    with pytest.raises(HTTPException):
        await cal.availability(ObjectId(),ObjectId(),start,30)


@pytest.mark.asyncio
async def test_one_booking_and_pending_link(database, monkeypatch):
    start = datetime(2030,1,7,6,0,tzinfo=UTC)
    org, user = ObjectId(), ObjectId()
    row = {"_id":ObjectId(), "organizationId":org, "userId":user, "state":"pending", "revision":0,
           "start":start, "end":start+timedelta(minutes=30), "minutes":30, "title":"Review"}
    await database.leadmeetings.insert_one(row)
    async def google(method, url, token, **kwargs):
        if url.endswith("freeBusy"):
            return {"calendars":{"x":{"busy":[]}}}
        return {"id":str(row["_id"]), "start":{"dateTime":start.isoformat()}}
    monkeypatch.setattr(cal,"google", google)
    await cal.book(row)
    booked = await database.leadmeetings.find_one({"_id":row["_id"]})
    assert booked["state"]=="booked" and not booked["link"]
    with pytest.raises(HTTPException):
        await cal.book(row)
    assert not (await cal.availability(org,user,start,30))["available"]


@pytest.mark.asyncio
async def test_other_tenant_hidden(database):
    auth = SimpleNamespace(organization_id=ObjectId(), user_id=ObjectId(), permissions=["crm.tasks.manage"],
                           feature_decision=AsyncMock(return_value={"reminders":{"enabled":True}}))
    result = await database.conversations.insert_one({"organizationId":ObjectId()})
    with pytest.raises(HTTPException):
        await studio.scope(auth,str(result.inserted_id))


@pytest.mark.asyncio
async def test_manager_approval_creates_one_staff_reminder(database, monkeypatch):
    org, staff = ObjectId(), ObjectId()
    lead = {"_id":ObjectId(), "organizationId":org, "whatsappAccountId":ObjectId()}
    await database.conversations.insert_one(lead)
    actor = SimpleNamespace(organization_id=org, user_id=staff, permissions=[])
    manager = SimpleNamespace(organization_id=org, user_id=ObjectId(), permissions=[studio.SETTINGS_MANAGE])
    monkeypatch.setattr(studio,"scope",AsyncMock(return_value=lead))
    monkeypatch.setattr(studio,"configuration",AsyncMock(return_value=(cal.Policy(),None,[])))
    async def google(method, url, token, **kwargs):
        if url.endswith("freeBusy"):
            return {"calendars":{"x":{"busy":[]}}}
        return kwargs["json"]
    monkeypatch.setattr(cal,"google",google)
    cid = str(lead["_id"])
    body = studio.Slot(start=datetime(2030,1,7,6,tzinfo=UTC), confirmed=True)
    result = await studio.propose(cid,body,actor)
    assert (await studio.agenda(manager))["items"][0]["state"]=="pending"
    with pytest.raises(HTTPException):
        await studio.modify(cid,result["id"],"approve",body,actor)
    await studio.modify(cid,result["id"],"approve",body,manager)
    assert (await database.followuptasks.find_one({"assignedTo":staff}))["status"]=="pending"
    with pytest.raises(HTTPException):
        await studio.modify(cid,result["id"],"approve",body,manager)
    assert await database.followuptasks.count_documents({})==1


@pytest.mark.asyncio
async def test_calendly_replays_and_cancellation(database, monkeypatch):
    import json
    import time
    pair = {"organizationId":ObjectId(), "userId":ObjectId()}
    account = (await database.meetingprefs.insert_one({**pair, "webhook":"encrypted"})).inserted_id
    cid = (await database.conversations.insert_one({"organizationId":pair["organizationId"]})).inserted_id
    await database.calendlyrefs.insert_one({**pair, "key":"opaque", "conversationId":cid})
    monkeypatch.setattr(studio,"decrypt_google_token",lambda _: "key")
    monkeypatch.setattr(studio,"configuration",AsyncMock(return_value=(cal.Policy(),None,[])))
    async def send(kind):
        raw = json.dumps({"event":kind, "payload":{"uri":"test-invitee", "tracking":{"utm_content":"opaque"},
            "scheduled_event":{"start_time":"2030-01-07T06:00:00Z","end_time":"2030-01-07T06:30:00Z"}}}).encode()
        t = str(int(time.time()))
        sig = hmac.new(b"key", t.encode()+b"."+raw, hashlib.sha256).hexdigest()
        request = SimpleNamespace(body=AsyncMock(return_value=raw), headers={"calendly-webhook-signature":f"t={t},v1={sig}"})
        await studio.calendly_event(str(account),request)
    await send("invitee.created")
    await send("invitee.created")
    assert await database.followuptasks.count_documents({"status":"pending"})==1
    await send("invitee.canceled")
    await send("invitee.created")
    assert await database.followuptasks.count_documents({"status":"pending"})==0
    assert await database.leadmeetings.count_documents({"state":"cancelled"})==1
