"""Moving a booked meeting, driven through the real routes against a fake Google Calendar."""
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock
from urllib.parse import unquote
from zoneinfo import ZoneInfo

import httpx
import pytest
import pytest_asyncio
from bson import ObjectId
from fastapi import FastAPI
from mongomock_motor import AsyncMongoMockClient

from app import meeting_calendar as cal
from app.config import settings
from app.routers import lead_studio as studio

UTC = timezone.utc
IST = ZoneInfo("Asia/Kolkata")
LINK = "https://meet.google.com/abc-defg-hij"


def at(hour, minute=0, day=7):
    """2030-01-07 is a Monday."""
    return datetime(2030, 1, day, hour, minute, tzinfo=IST)


def parse(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


class FakeGoogle:
    """Free/busy joins touching events and carries no ids, as the real one may."""

    def __init__(self):
        self.calendars = {"main": {}, "second": {}}
        self.calls = []
        self.unreadable = set()
        self.patch = "ok"
        self.page_size = 50

    def add(self, calendar, start, end, eid=None, **extra):
        eid = eid or str(ObjectId())
        self.calendars[calendar][eid] = {
            "id": eid, "iCalUID": eid + "@google.com", "status": "confirmed",
            "start": {"dateTime": start.isoformat()}, "end": {"dateTime": end.isoformat()}, **extra}
        return self.calendars[calendar][eid]

    def writes(self):
        return [c for c in self.calls if c[0] in ("PATCH", "POST", "DELETE") and not c[1].endswith("/freeBusy")]

    @staticmethod
    def span(event):
        def one(side):
            value = event[side]
            return parse(value["dateTime"]) if "dateTime" in value else datetime.fromisoformat(value["date"]).replace(tzinfo=IST)
        return one("start"), one("end")

    @staticmethod
    def blocks_time(event):
        return (event["status"] != "cancelled" and event.get("transparency") != "transparent"
                and not any(a.get("self") and a.get("responseStatus") == "declined" for a in event.get("attendees", [])))

    def busy(self, calendar, lo, hi):
        merged = []
        for a, b in sorted(self.span(e) for e in self.calendars[calendar].values() if self.blocks_time(e)):
            if a >= hi or b <= lo:
                continue
            if merged and a <= merged[-1][1]:
                merged[-1][1] = max(merged[-1][1], b)
            else:
                merged.append([a, b])
        return [{"start": a.astimezone(UTC).isoformat().replace("+00:00", "Z"),
                 "end": b.astimezone(UTC).isoformat().replace("+00:00", "Z")} for a, b in merged]

    def handle(self, request):
        path = request.url.path
        body = json.loads(request.content) if request.content else {}
        self.calls.append((request.method, path, body))
        if path.endswith("/freeBusy"):
            lo, hi = parse(body["timeMin"]), parse(body["timeMax"])
            return httpx.Response(200, json={"calendars": {
                i["id"]: {"errors": [{"reason": "notFound"}]} if i["id"] in self.unreadable
                else {"busy": self.busy(i["id"], lo, hi)} for i in body["items"]}})
        parts = path.split("/calendars/")[1].split("/")
        calendar, eid = unquote(parts[0]), parts[2] if len(parts) > 2 else None
        events = self.calendars[calendar]
        if request.method == "GET" and not eid:
            if calendar in self.unreadable:
                return httpx.Response(403, json={})
            query = request.url.params
            assert query["singleEvents"] == "true"
            lo, hi = parse(query["timeMin"]), parse(query["timeMax"])
            items = [e for e in events.values() if e["status"] != "cancelled"
                     and self.span(e)[1] > lo and self.span(e)[0] < hi]
            skip = int(query.get("pageToken") or 0)
            page = {"timeZone": "Asia/Kolkata", "items": items[skip:skip + self.page_size]}
            if skip + self.page_size < len(items):
                page["nextPageToken"] = str(skip + self.page_size)
            return httpx.Response(200, json=page)
        if request.method == "POST":
            if self.patch == "refuse":
                return httpx.Response(403, json={})
            event = self.add(calendar, parse(body["start"]["dateTime"]), parse(body["end"]["dateTime"]), body["id"],
                             hangoutLink=LINK, summary=body["summary"], attendees=body.get("attendees", []))
            return httpx.Response(200, json=event)
        if eid not in events:
            return httpx.Response(404, json={})
        if request.method == "PATCH":
            if self.patch == "refuse":
                return httpx.Response(403, json={})
            if self.patch == "timeout":
                raise httpx.ReadTimeout("no answer", request=request)
            if self.patch == "unavailable":
                return httpx.Response(503, json={})
            events[eid].update(body)
            if self.patch == "applied, no answer":
                raise httpx.ReadTimeout("no answer", request=request)
        if request.method == "DELETE":
            events[eid]["status"] = "cancelled"
            return httpx.Response(204)
        return httpx.Response(200, json=events[eid])


@pytest_asyncio.fixture
async def crm(monkeypatch):
    database = AsyncMongoMockClient()["reschedule"]
    monkeypatch.setattr(studio.db, "get_database", lambda: database)
    await database.followuptasks.create_index([("organizationId", 1), ("idempotencyKey", 1)], unique=True, sparse=True)
    monkeypatch.setattr(settings, "google_calendar_enabled", True)
    monkeypatch.setattr(cal, "get_valid_access_token", AsyncMock(return_value="token"))

    org, user, other = ObjectId(), ObjectId(), ObjectId()
    lead = {"_id": ObjectId(), "organizationId": org, "whatsappAccountId": ObjectId(), "assignedTo": user, "deletedAt": None}
    await database.conversations.insert_one(lead)
    for account in (user, other):
        conn = (await database.googlecalendarconnections.insert_one(
            {"organizationId": org, "userId": account, "status": "connected"})).inserted_id
        for name in ("main", "second"):
            await database.googlecalendars.insert_one(
                {"connectionId": conn, "calendarId": name, "syncEnabled": True, "isPrimary": name == "main"})

    def actor(who, *permissions):
        return SimpleNamespace(organization_id=org, user_id=who,
            permissions=["crm.tasks.manage", "conversations.read_all", *permissions],
            feature_decision=AsyncMock(return_value={"reminders": {"enabled": True}}))

    state = SimpleNamespace(database=database, org=org, user=user, lead=lead, google=FakeGoogle(),
                            manager=actor(user, studio.SETTINGS_MANAGE), colleague=actor(other, studio.SETTINGS_MANAGE),
                            staff=actor(user))
    state.actor = state.manager
    app = FastAPI()
    app.include_router(studio.router, prefix="/studio")
    app.dependency_overrides[studio.manage] = lambda: state.actor

    real = httpx.AsyncClient
    monkeypatch.setattr(cal.httpx, "AsyncClient",
                        lambda **_: real(transport=httpx.MockTransport(state.google.handle)))

    async def post(path, start=None, minutes=30, **body):
        payload = {"start": start.isoformat(), "minutes": minutes, **body} if start else None
        return await client.post("/studio" + path, json=payload)

    async def change(meeting, operation, start=None, minutes=30, **body):
        return await post(f"/lead/{lead['_id']}/meeting/{meeting}/{operation}", start, minutes,
                          **({"confirmed": True, **body} if start else {}))

    async def row(meeting):
        return await database.leadmeetings.find_one({"_id": ObjectId(meeting)})

    async def reminders():
        return sorted([cal.utc(t["dueAt"]) async for t in database.followuptasks.find({"status": "pending"})])

    async def shown(meeting):
        data = (await client.get(f"/studio/lead/{lead['_id']}")).json()
        return next(m for m in data["meetings"] if m["id"] == meeting)

    state.post, state.change, state.row, state.reminders, state.shown = post, change, row, reminders, shown
    async with real(transport=httpx.ASGITransport(app=app), base_url="http://crm") as client:
        result = await post(f"/lead/{lead['_id']}/meeting", at(14), email="guest@example.com")
        assert result.status_code == 200
        state.meeting = result.json()["id"]
        result = await change(state.meeting, "approve", at(14))
        assert result.status_code == 200, result.text
        state.google.calls.clear()
        yield state


async def assert_unmoved(crm, *, pending=False):
    saved = await crm.row(crm.meeting)
    assert saved["state"] == "booked" and cal.utc(saved["start"]) == at(14) and cal.utc(saved["end"]) == at(14, 30)
    assert bool(saved.get("moving")) is pending
    assert saved["link"] == LINK
    assert await crm.reminders() == [at(13, 45)]


async def assert_moved(crm, start, minutes=30):
    saved = await crm.row(crm.meeting)
    assert saved["state"] == "booked" and cal.utc(saved["start"]) == start and saved["minutes"] == minutes
    assert cal.utc(saved["end"]) == start + timedelta(minutes=minutes)
    assert "moving" not in saved and "alertsDue" not in saved and saved["link"] == LINK
    assert await crm.reminders() == [start - timedelta(minutes=15)]
    event = crm.google.calendars["main"][crm.meeting]
    assert parse(event["start"]["dateTime"]) == start and event["hangoutLink"] == LINK


@pytest.mark.asyncio
async def test_approved_meeting_is_booked_with_one_reminder(crm):
    await assert_unmoved(crm)
    event = crm.google.calendars["main"][crm.meeting]
    assert event["attendees"] == [{"email": "guest@example.com"}] and event["hangoutLink"] == LINK


@pytest.mark.asyncio
async def test_move_into_its_own_old_time(crm):
    # A plain check has no reason to ignore the meeting.
    assert not (await crm.post("/availability", at(14, 15))).json()["available"]
    checked = (await crm.post("/availability", at(14, 15), meeting=crm.meeting)).json()
    assert checked["available"]
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 200
    await assert_moved(crm, at(14, 15))
    [(method, path, body)] = crm.google.writes()
    assert method == "PATCH" and path.endswith("/events/" + crm.meeting)
    assert set(body) == {"start", "end"}
    assert crm.google.calendars["main"][crm.meeting]["attendees"] == [{"email": "guest@example.com"}]


@pytest.mark.asyncio
@pytest.mark.parametrize("start,end", [
    ((14, 15), (14, 45)),   # overlaps the old time, so free/busy returns one joined block
    ((14, 5), (14, 25)),    # hidden completely inside the old time
    ((14, 30), (15, 0)),    # touches the old time
    ((15, 0), (15, 30)),    # separate
])
async def test_another_google_event_still_blocks(crm, start, end):
    crm.google.add("main", at(*start), at(*end))
    assert not (await crm.post("/availability", at(14, 20), meeting=crm.meeting)).json()["available"]
    assert (await crm.change(crm.meeting, "move", at(14, 20))).status_code == 409
    assert not crm.google.writes()
    await assert_unmoved(crm)


@pytest.mark.asyncio
async def test_conflict_on_a_later_page_and_all_day_event(crm):
    crm.google.page_size = 1
    crm.google.add("main", at(14, 5), at(14, 10), transparency="transparent")
    crm.google.add("main", at(14, 10), at(14, 20))
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 409
    crm.google.calendars["main"] = {crm.meeting: crm.google.calendars["main"][crm.meeting]}
    crm.google.calendars["main"]["holiday"] = {"id": "holiday", "status": "confirmed",
        "start": {"date": "2030-01-07"}, "end": {"date": "2030-01-08"}}
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 409
    await assert_unmoved(crm)


@pytest.mark.asyncio
async def test_events_that_do_not_block_time(crm):
    crm.google.add("main", at(14, 10), at(14, 50), transparency="transparent")
    crm.google.add("main", at(14, 10), at(14, 50), attendees=[{"self": True, "responseStatus": "declined"}])
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 200
    await assert_moved(crm, at(14, 15))


@pytest.mark.asyncio
async def test_busy_time_that_events_do_not_explain_stays_busy():
    async def google(*_args, **_kwargs):
        return {"items": [{"id": "own", "start": {"dateTime": at(14).isoformat()}, "end": {"dateTime": at(14, 30).isoformat()}}]}
    original, cal.google = cal.google, google
    try:
        event = {"id": "own", "start": {"dateTime": at(14).isoformat()}, "end": {"dateTime": at(14, 30).isoformat()}}
        spans = await cal.without_meeting([(at(13, 50), at(14, 45))], "main", event, "token", "Asia/Kolkata", target="main")
    finally:
        cal.google = original
    assert spans == [(at(13, 50), at(14)), (at(14, 30), at(14, 45))]


@pytest.mark.asyncio
async def test_other_selected_calendar(crm):
    # The guest's calendar holds a copy of the same meeting: not a conflict.
    crm.google.add("second", at(14), at(14, 30), iCalUID=crm.meeting + "@google.com")
    assert (await crm.post("/availability", at(14, 15), meeting=crm.meeting)).json()["available"]
    crm.google.add("second", at(14, 20), at(14, 40))
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 409
    await assert_unmoved(crm)


@pytest.mark.asyncio
async def test_unreadable_calendar_fails_closed(crm):
    crm.google.unreadable.add("second")
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 503
    assert not crm.google.writes()
    await assert_unmoved(crm)


@pytest.mark.asyncio
async def test_other_crm_booking_blocks(crm):
    booking = {"organizationId": crm.org, "userId": ObjectId(), "conversationId": ObjectId(), "calendar": "main",
               "state": "booked", "revision": 1, "title": "Other", "minutes": 30, "start": at(14, 45), "end": at(15, 15)}
    await crm.database.leadmeetings.insert_one(booking)
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 409
    # Another meeting's unconfirmed move holds the time it asked for too.
    await crm.database.leadmeetings.update_one({"_id": booking["_id"]}, {"$set": {
        "start": at(10), "end": at(10, 30), "moving": {"start": at(14, 45), "end": at(15, 15), "minutes": 30}}})
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 409
    await assert_unmoved(crm)


@pytest.mark.asyncio
async def test_buffer_hours_days_and_notice(crm):
    crm.google.add("main", at(15), at(15, 30))
    assert not (await crm.post("/availability", at(14, 20), meeting=crm.meeting)).json()["available"]  # 10 minutes apart
    assert (await crm.post("/availability", at(14, 15), meeting=crm.meeting)).json()["available"]      # 15 minutes apart
    for start in (at(17, 45), at(8, 30), at(14, day=6)):
        assert (await crm.change(crm.meeting, "move", start)).status_code == 409
    await crm.database.meetingprefs.insert_one({"organizationId": crm.org, "userId": crm.user,
        "policy": {**cal.Policy().model_dump(), "notice": 43200}})
    soon = datetime.now(IST).replace(hour=12, minute=0, second=0, microsecond=0) + timedelta(days=7)
    assert (await crm.change(crm.meeting, "move", soon)).status_code == 409
    assert not crm.google.writes()
    await assert_unmoved(crm)


@pytest.mark.asyncio
async def test_google_refuses(crm):
    crm.google.patch = "refuse"
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 502
    await assert_unmoved(crm)
    crm.google.patch = "ok"
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 200
    await assert_moved(crm, at(14, 15))


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["timeout", "unavailable"])
async def test_no_answer_and_not_applied(crm, failure):
    crm.google.patch = failure
    result = await crm.change(crm.meeting, "move", at(14, 15))
    assert result.status_code == 503 and "old time" in result.json()["detail"]["error"]["message"]
    await assert_unmoved(crm, pending=True)
    assert parse((await crm.shown(crm.meeting))["moving"]) == at(14, 15)
    crm.google.patch = "ok"
    assert (await crm.change(crm.meeting, "refresh")).status_code == 200
    await assert_unmoved(crm)
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 200
    await assert_moved(crm, at(14, 15))


@pytest.mark.asyncio
@pytest.mark.parametrize("recovery", ["refresh", "move"])
async def test_no_answer_but_applied(crm, recovery):
    crm.google.patch = "applied, no answer"
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 503
    await assert_unmoved(crm, pending=True)
    result = await crm.change(crm.meeting, recovery, at(14, 15) if recovery == "move" else None)
    assert result.status_code == 200
    await assert_moved(crm, at(14, 15))
    assert len(crm.google.writes()) == 1


@pytest.mark.asyncio
async def test_repeated_request_changes_nothing(crm):
    for _ in range(3):
        assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 200
    await assert_moved(crm, at(14, 15))
    assert len(crm.google.writes()) == 1
    assert await crm.database.followuptasks.count_documents({}) == 2  # the old one, cancelled, and the new one


@pytest.mark.asyncio
async def test_move_there_and_back_and_change_length(crm):
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 200
    assert (await crm.change(crm.meeting, "move", at(14))).status_code == 200
    await assert_moved(crm, at(14))
    assert (await crm.change(crm.meeting, "move", at(14), 60)).status_code == 200
    await assert_moved(crm, at(14), 60)


@pytest.mark.asyncio
async def test_interrupted_reminders_are_finished_by_a_repeat(crm, monkeypatch):
    real = studio.sync_alerts
    monkeypatch.setattr(studio, "sync_alerts", AsyncMock(side_effect=RuntimeError()))
    with pytest.raises(RuntimeError):
        await crm.change(crm.meeting, "move", at(14, 15))
    monkeypatch.setattr(studio, "sync_alerts", real)
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 200
    await assert_moved(crm, at(14, 15))
    assert len(crm.google.writes()) == 1


@pytest.mark.asyncio
async def test_cancelled_in_google_and_confirmation_checks(crm):
    assert (await crm.change(crm.meeting, "move", at(14, 15), confirmed=False)).status_code == 409
    crm.actor = crm.staff
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 403
    crm.actor = crm.manager
    crm.google.calendars["main"][crm.meeting]["status"] = "cancelled"
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 409
    assert not crm.google.writes()
    assert (await crm.change(crm.meeting, "refresh")).status_code == 200
    assert (await crm.row(crm.meeting))["state"] == "cancelled" and await crm.reminders() == []


@pytest.mark.asyncio
async def test_opted_out_customer(crm):
    await crm.database.conversations.update_one({"_id": crm.lead["_id"]}, {"$set": {"optedOutAt": at(9)}})
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 409
    await assert_unmoved(crm)


@pytest.mark.asyncio
async def test_only_the_owner_can_leave_a_meeting_out(crm):
    crm.actor = crm.colleague
    someone_elses = await crm.post("/availability", at(14, 15), meeting=crm.meeting)
    unknown = await crm.post("/availability", at(14, 15), meeting=str(ObjectId()))
    assert someone_elses.status_code == unknown.status_code == 404 and someone_elses.json() == unknown.json()
    assert (await crm.change(crm.meeting, "move", at(14, 15))).status_code == 404
    # A new request cannot use the exception to book over an existing meeting.
    crm.actor = crm.manager
    result = await crm.post(f"/lead/{crm.lead['_id']}/meeting", at(14, 15), meeting=crm.meeting)
    assert result.status_code == 409


@pytest.mark.asyncio
async def test_refused_approval_can_be_approved_again(crm):
    created = await crm.post(f"/lead/{crm.lead['_id']}/meeting", at(11))
    meeting = created.json()["id"]
    crm.google.patch = "refuse"
    assert (await crm.change(meeting, "approve", at(11))).status_code == 502
    assert (await crm.row(meeting))["state"] == "pending"
    crm.google.patch = "ok"
    assert (await crm.change(meeting, "approve", at(11))).status_code == 200
    assert (await crm.row(meeting))["state"] == "booked"
    assert await crm.reminders() == [at(10, 45), at(13, 45)]
