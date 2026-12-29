"""
Importing a finished Google Meet transcript, driven through the real routes.

Google is a fake HTTP transport and the AI provider is a stub: nothing here leaves the process.
"""
import json
import logging
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
import pytest_asyncio
from bson import ObjectId
from fastapi import FastAPI
from mongomock_motor import AsyncMongoMockClient

from app import db, meet_transcripts
from app.config import settings
from app.deps import AuthContext, authenticate, require_password_changed
from app.errors import install_error_handlers
from app.google_calendar_models import CALENDARS_COLLECTION, CONNECTIONS_COLLECTION, upsert_connection
from app.google_calendar_oauth import (GOOGLE_CALENDAR_SCOPES, MEET_TRANSCRIPT_SCOPE, GoogleOAuthError,
    build_google_authorization_url, decrypt_google_token, encrypt_google_token, sign_google_oauth_state)
from app.permissions import AI_GENERATE, CONVERSATIONS_READ_ALL, CRM_TASKS_MANAGE, SETTINGS_MANAGE
from app.routers import google_calendar, lead_studio

UTC = timezone.utc
TOKEN = "ya29.secret-access-token"
SPOKEN = "We agreed a budget of 4 lakh"
RECORD = "conferenceRecords/r1"
SCOPES = [*GOOGLE_CALENDAR_SCOPES, MEET_TRANSCRIPT_SCOPE]


def google_error(status, reason=None):
    details = [{"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": reason}] if reason else []
    return httpx.Response(status, json={"error": {"code": status, "message": "internal detail", "details": details}})


class FakeGoogle:
    """Answers Meet REST paths. Set `replies[path]` to a list, a callable or a Response."""

    def __init__(self, start):
        self.calls = []
        ended = {"startTime": start.isoformat(), "endTime": (start + timedelta(minutes=30)).isoformat()}
        self.record = {"name": RECORD, **ended}
        self.transcript = {"name": RECORD + "/transcripts/t1", "state": "FILE_GENERATED"}
        self.replies = {
            "conferenceRecords": [self.record],
            RECORD + "/transcripts": [self.transcript],
            RECORD + "/participants": [
                {"name": RECORD + "/participants/p1", "signedinUser": {"displayName": "Asha Menon"}},
                {"name": RECORD + "/participants/p2", "anonymousUser": {"displayName": "Ravi"}}],
            RECORD + "/transcripts/t1/entries": [
                {"participant": RECORD + "/participants/p1", "text": "Hello Ravi."},
                {"participant": RECORD + "/participants/p1", "text": "Thanks for joining."},
                {"participant": RECORD + "/participants/p2", "text": SPOKEN}],
        }

    def handle(self, request):
        assert request.method == "GET" and request.url.host == "meet.googleapis.com"
        assert request.headers["authorization"] == "Bearer " + TOKEN
        path, query = request.url.path.removeprefix("/v2/"), dict(request.url.params)
        self.calls.append((path, query))
        reply = self.replies[path]
        if isinstance(reply, Exception):
            raise reply
        if isinstance(reply, httpx.Response):
            return reply
        size, at = int(query["pageSize"]), int(query.get("pageToken", 0))
        assert "pageToken" not in query or query["pageToken"]
        body = {path.split("/")[-1] if not path.endswith("entries") else "transcriptEntries": reply[at:at + size]}
        if at + size < len(reply):
            body["nextPageToken"] = str(at + size)
        return httpx.Response(200, json=body)


@pytest_asyncio.fixture
async def world(monkeypatch):
    database = AsyncMongoMockClient()["transcripts"]
    monkeypatch.setattr(db, "get_database", lambda: database)
    monkeypatch.setattr(settings, "meet_transcripts_enabled", True)
    monkeypatch.setattr(settings, "google_calendar_enabled", True)
    monkeypatch.setattr(settings, "ai_enabled", True)
    # Production has this index; it is what makes a repeated reminder a single reminder.
    await database.followuptasks.create_index([("organizationId", 1), ("idempotencyKey", 1)], unique=True)

    org, user, start = ObjectId(), ObjectId(), datetime.now(UTC).replace(microsecond=0) - timedelta(hours=3)
    lead = {"_id": ObjectId(), "organizationId": org, "deletedAt": None, "displayName": "Ravi"}
    other = {"_id": ObjectId(), "organizationId": org, "deletedAt": None, "displayName": "Someone else"}
    await database.conversations.insert_many([lead, other])
    meeting = {"_id": ObjectId(), "organizationId": org, "userId": user, "conversationId": lead["_id"],
               "title": "Review", "state": "booked", "revision": 1, "calendar": "primary", "start": start,
               "end": start + timedelta(minutes=30), "minutes": 30, "link": "https://meet.google.com/abc-defg-hij"}
    await database.leadmeetings.insert_one(meeting)
    await upsert_connection(organization_id=org, user_id=user, account_email="owner@example.com", scopes=SCOPES,
        encrypted_refresh_token=encrypt_google_token("refresh-secret"), encrypted_access_token=encrypt_google_token(TOKEN),
        access_token_expires_at=datetime.now(UTC) + timedelta(hours=1))

    fake = FakeGoogle(start)
    monkeypatch.setattr(meet_transcripts, "httpx", SimpleNamespace(HTTPError=httpx.HTTPError,
        AsyncClient=lambda **_: httpx.AsyncClient(transport=httpx.MockTransport(fake.handle))))

    drafts = []

    class Provider:
        async def generate_reply_draft(self, *, system_prompt, thread_text, route=None):
            drafts.append(thread_text)
            return {"attempts": [], "draftText": json.dumps({"summary": "Budget agreed.", "facts": ["Budget 4 lakh"],
                "actions": ["Asha to send the quote"], "nextStep": "Send the quote", "reply": "Thank you."})}

    monkeypatch.setattr(lead_studio, "DefaultAiProvider", Provider)

    app = FastAPI()
    install_error_handlers(app)
    app.include_router(lead_studio.router, prefix="/studio")
    app.include_router(google_calendar.router, prefix="/google")

    state = SimpleNamespace(database=database, google=fake, drafts=drafts, org=org, user=user, lead=lead, other=other,
                            meeting=meeting, start=start)

    def actor(org=org, user=user, permissions=(CRM_TASKS_MANAGE, AI_GENERATE, CONVERSATIONS_READ_ALL, SETTINGS_MANAGE)):
        context = AuthContext({"_id": user}, {"_id": org}, {}, list(permissions))
        context._feature_decision = {k: {"enabled": True, "reason": None} for k in ("reminders", "whatsapp", "instagram")}
        app.dependency_overrides[authenticate] = app.dependency_overrides[require_password_changed] = lambda: context

    actor()
    state.actor = actor
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://crm") as client:
        state.http = client
        yield state


def path(world, lead=None):
    return f"/studio/lead/{(lead or world.lead)['_id']}"


async def bring(world, lead=None, consent=True):
    return await world.http.post(f"{path(world, lead)}/meeting/{world.meeting['_id']}/transcript", json={"consent": consent})


async def change_meeting(world, **values):
    await world.database.leadmeetings.update_one({"_id": world.meeting["_id"]}, {"$set": values})


async def expect(world, code, status=409):
    response = await bring(world)
    assert (response.status_code, response.json()["error"]["code"]) == (status, code)
    return response.json()["error"]


@pytest.mark.asyncio
async def test_import_note_review_and_one_reminder(world, caplog):
    caplog.set_level(logging.DEBUG)
    imported = await bring(world)
    assert imported.status_code == 200
    text = imported.json()["text"]
    assert text == f"Asha Menon: Hello Ravi. Thanks for joining.\nRavi: {SPOKEN}"
    # Importing alone stores nothing.
    assert await world.database.leadnotes.count_documents({}) == 0

    refused = await world.http.post(path(world) + "/notes", json={"kind": "meeting", "text": text})
    assert refused.status_code == 403
    saved = await world.http.post(path(world) + "/notes", json={"kind": "meeting", "text": text, "consent": True})
    assert saved.status_code == 200 and world.drafts == [text]
    again = await world.http.post(path(world) + "/notes", json={"kind": "meeting", "text": text, "consent": True})
    assert again.json() == saved.json() and len(world.drafts) == 1

    detail = (await world.http.get(path(world))).json()
    assert detail["notes"][0]["actions"] == ["Asha to send the quote"] and detail["notes"][0]["kind"] == "meeting"
    assert (await world.http.get(path(world, world.other))).json()["notes"] == []
    # A suggestion is only a suggestion until a person picks a time.
    assert await world.database.followuptasks.count_documents({}) == 0

    reminder = {"title": detail["notes"][0]["actions"][0], "source": detail["notes"][0]["id"],
                "due": (datetime.now(UTC) + timedelta(days=1)).isoformat()}
    first = await world.http.post(path(world) + "/task", json=reminder)
    second = await world.http.post(path(world) + "/task", json=reminder)
    assert first.status_code == second.status_code == 200 and first.json() == second.json()
    tasks = await world.database.followuptasks.find({}).to_list(None)
    assert [(t["conversationId"], t["assignedTo"], t["title"]) for t in tasks] == [
        (world.lead["_id"], world.user, "Asha to send the quote")]

    for secret in (TOKEN, "refresh-secret", SPOKEN, "Hello Ravi"):
        assert secret not in caplog.text


@pytest.mark.asyncio
async def test_only_the_meetings_own_lead_user_and_workspace(world):
    assert (await bring(world, lead=world.other)).status_code == 404
    world.actor(user=ObjectId())
    assert (await bring(world)).status_code == 404
    world.actor(org=ObjectId())
    assert (await bring(world)).status_code == 404
    assert world.google.calls == []


@pytest.mark.asyncio
async def test_consent_and_ai_permission_are_required(world):
    assert (await bring(world, consent=False)).status_code == 403
    assert (await world.http.post(f"{path(world)}/meeting/{world.meeting['_id']}/transcript")).status_code == 403
    world.actor(permissions=(CRM_TASKS_MANAGE, CONVERSATIONS_READ_ALL))
    assert (await bring(world)).status_code == 403
    assert world.google.calls == []


@pytest.mark.asyncio
async def test_every_list_is_read_to_the_end(world):
    entries = RECORD + "/transcripts/t1/entries"
    unrelated = {**world.google.record, "startTime": (world.start - timedelta(days=2)).isoformat()}
    world.google.replies["conferenceRecords"] = [{**unrelated, "name": f"conferenceRecords/x{i}"} for i in range(100)] + [world.google.record]
    world.google.replies[RECORD + "/participants"] = [
        {"name": f"{RECORD}/participants/p{i}", "phoneUser": {"displayName": f"Caller {i}"}} for i in range(260)]
    world.google.replies[entries] = [{"participant": f"{RECORD}/participants/p{i}", "text": f"line {i}"} for i in range(250)]
    lines = (await bring(world)).json()["text"].split("\n")
    assert len(lines) == 250 and lines[0] == "Caller 0: line 0" and lines[-1] == "Caller 249: line 249"
    assert world.google.calls[0] == ("conferenceRecords", {"filter": 'space.meeting_code = "abc-defg-hij"', "pageSize": "100"})
    assert [q.get("pageToken") for p, q in world.google.calls if p == entries] == [None, "100", "200"]
    assert not any(p.startswith("conferenceRecords/x") for p, _ in world.google.calls)


@pytest.mark.asyncio
async def test_missing_speaker_names_do_not_stop_an_import(world):
    world.google.replies[RECORD + "/participants"] = google_error(500)
    assert (await bring(world)).json()["text"] == f"Hello Ravi.\nThanks for joining.\n{SPOKEN}"


@pytest.mark.asyncio
async def test_switched_off_or_not_permitted(world, monkeypatch):
    connections = world.database[CONNECTIONS_COLLECTION]
    await connections.update_one({}, {"$set": {"scopes": list(GOOGLE_CALENDAR_SCOPES)}})
    await expect(world, "MEET_PERMISSION")
    await connections.update_one({}, {"$set": {"scopes": SCOPES, "status": "needs_reauth"}})
    await expect(world, "MEET_RECONNECT")
    await connections.delete_many({})
    await expect(world, "MEET_RECONNECT")
    monkeypatch.setattr(settings, "meet_transcripts_enabled", False)
    await expect(world, "MEET_OFF")
    assert world.google.calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize("raised,code,status", [
    (GoogleOAuthError("revoked", "TOKEN_REVOKED"), "MEET_RECONNECT", 409),
    (GoogleOAuthError("down", "REFRESH_FAILED"), "MEET_UNAVAILABLE", 503),
    (httpx.ConnectError("down"), "MEET_UNAVAILABLE", 503),
    (ValueError("No refresh token"), "MEET_RECONNECT", 409)])
async def test_expired_access(world, monkeypatch, raised, code, status):
    async def refuse(_):
        raise raised
    monkeypatch.setattr(meet_transcripts, "get_valid_access_token", refuse)
    await expect(world, code, status)


@pytest.mark.asyncio
@pytest.mark.parametrize("reply,code,status", [
    (google_error(403, "SERVICE_DISABLED"), "MEET_API_DISABLED", 409),
    (google_error(403, "ACCESS_TOKEN_SCOPE_INSUFFICIENT"), "MEET_PERMISSION", 409),
    (google_error(403), "MEET_ACCESS_DENIED", 409),
    (google_error(403, "RATE_LIMIT_EXCEEDED"), "MEET_BUSY", 429),
    (google_error(429), "MEET_BUSY", 429),
    (google_error(401), "MEET_RECONNECT", 409),
    (google_error(404), "MEET_NOT_FOUND", 409),
    (google_error(500), "MEET_UNAVAILABLE", 502),
    (httpx.Response(200, text="not json"), "MEET_UNAVAILABLE", 503),
    (httpx.ReadTimeout("slow"), "MEET_UNAVAILABLE", 503)])
async def test_google_refusals(world, reply, code, status):
    world.google.replies["conferenceRecords"] = reply
    error = await expect(world, code, status)
    assert "internal detail" not in json.dumps(error)


@pytest.mark.asyncio
async def test_meeting_not_finished(world):
    del world.google.record["endTime"]
    await expect(world, "MEET_NOT_FINISHED")
    world.google.replies["conferenceRecords"] = []
    soon = datetime.now(UTC) + timedelta(hours=2)
    await change_meeting(world, start=soon, end=soon + timedelta(minutes=30))
    await expect(world, "MEET_NOT_FINISHED")


@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["STARTED", "ENDED", "STATE_UNSPECIFIED"])
async def test_transcript_still_processing(world, state):
    world.google.transcript["state"] = state
    await expect(world, "MEET_PROCESSING")
    assert not any(p.endswith("entries") for p, _ in world.google.calls)
    world.google.transcript["state"] = "FILE_GENERATED"
    assert (await bring(world)).status_code == 200


@pytest.mark.asyncio
async def test_no_transcript_no_call_expired_and_no_link(world):
    world.google.replies[RECORD + "/transcripts/t1/entries"] = [{"text": "  "}]
    await expect(world, "MEET_NO_TRANSCRIPT")
    world.google.replies[RECORD + "/transcripts"] = []
    await expect(world, "MEET_NO_TRANSCRIPT")
    # A call on the same link at another time is never taken for this meeting.
    world.google.record["startTime"] = (world.start - timedelta(hours=2)).isoformat()
    await expect(world, "MEET_NOT_FOUND")
    old = world.start - timedelta(days=40)
    await change_meeting(world, start=old, end=old + timedelta(minutes=30))
    await expect(world, "MEET_EXPIRED")
    await change_meeting(world, link="")
    await expect(world, "MEET_NO_LINK")


@pytest.mark.asyncio
async def test_two_calls_on_one_link(world):
    second = {**world.google.record, "name": "conferenceRecords/r2"}
    world.google.replies["conferenceRecords"] = [second, world.google.record]
    world.google.replies["conferenceRecords/r2/transcripts"] = []
    # A short test call without a transcript does not get in the way.
    assert SPOKEN in (await bring(world)).json()["text"]
    world.google.replies["conferenceRecords/r2/transcripts"] = [{"name": "conferenceRecords/r2/transcripts/t", "state": "FILE_GENERATED"}]
    await expect(world, "MEET_MULTIPLE")


@pytest.mark.asyncio
async def test_too_long_is_refused_whole(world):
    world.google.transcript["docsDestination"] = {"exportUri": "https://docs.google.com/document/d/1/view"}
    entries = RECORD + "/transcripts/t1/entries"
    world.google.replies[entries] = [{"text": "x" * 32000}]
    assert len((await bring(world)).json()["text"]) == 32000
    world.google.replies[entries] = [{"text": "x" * 32001}]
    error = await expect(world, "MEET_TOO_LONG", 413)
    assert error["details"] == {"document": "https://docs.google.com/document/d/1/view"}


@pytest.mark.asyncio
async def test_status_reports_the_real_state(world, monkeypatch):
    async def state():
        return (await world.http.get("/google/status")).json()["data"]["meetTranscripts"]
    assert await state() == "ready"
    await world.database[CONNECTIONS_COLLECTION].update_one({}, {"$set": {"scopes": list(GOOGLE_CALENDAR_SCOPES)}})
    assert await state() == "permission_missing"
    await world.database[CONNECTIONS_COLLECTION].delete_many({})
    assert await state() == "not_connected"
    monkeypatch.setattr(settings, "meet_transcripts_enabled", False)
    assert await state() == "off"


def test_permission_is_only_asked_for_when_switched_on(monkeypatch):
    def asked():
        url = build_google_authorization_url("o", "u", client_id="c", redirect_uri="https://x/cb", secret="s")
        return parse_qs(urlparse(url).query)["scope"][0].split()
    monkeypatch.setattr(settings, "meet_transcripts_enabled", False)
    assert asked() == list(GOOGLE_CALENDAR_SCOPES)
    monkeypatch.setattr(settings, "meet_transcripts_enabled", True)
    assert asked() == SCOPES


async def reconnect(world, monkeypatch, scopes):
    async def exchange(_code):
        return {"accessToken": "new-token", "refreshToken": None, "scopes": scopes, "accountEmail": "owner@example.com",
                "expiresAt": datetime.now(UTC) + timedelta(hours=1)}

    class Calendars:
        def __init__(self, _token): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *_): return None
        async def list_calendars(self):
            return [{"calendarId": i, "summary": i, "description": "", "timeZone": "Asia/Kolkata", "isPrimary": i == "primary"}
                    for i in ("primary", "team")]

    monkeypatch.setattr(google_calendar, "exchange_google_code_for_tokens", exchange)
    monkeypatch.setattr(google_calendar, "GoogleCalendarClient", Calendars)
    monkeypatch.setattr(settings, "google_client_secret", "signing-secret")
    state = sign_google_oauth_state(str(world.org), str(world.user))
    response = await world.http.get("/google/callback", params={"code": "c", "state": state})
    return response, await world.database[CONNECTIONS_COLLECTION].find_one({})


@pytest.mark.asyncio
async def test_reconnecting_keeps_calendars_reminders_and_refresh_token(world, monkeypatch):
    before = await world.database[CONNECTIONS_COLLECTION].find_one({})
    await world.database[CONNECTIONS_COLLECTION].update_one({}, {"$set": {"customReminderMinutes": 240}})
    await world.database[CALENDARS_COLLECTION].insert_many([
        {"connectionId": before["_id"], "calendarId": "primary", "syncEnabled": False},
        {"connectionId": before["_id"], "calendarId": "team", "syncEnabled": True}])
    # The transcript permission was left unticked: the calendar still connects.
    response, conn = await reconnect(world, monkeypatch, list(GOOGLE_CALENDAR_SCOPES))
    assert response.status_code == 200 and conn["status"] == "connected" and conn["_id"] == before["_id"]
    assert decrypt_google_token(conn["encryptedRefreshToken"]) == "refresh-secret"
    assert conn["customReminderMinutes"] == 240
    chosen = {c["calendarId"]: c["syncEnabled"] async for c in world.database[CALENDARS_COLLECTION].find({})}
    assert chosen == {"primary": False, "team": True}
    await expect(world, "MEET_PERMISSION")


@pytest.mark.asyncio
async def test_declining_the_calendar_keeps_the_old_connection(world, monkeypatch):
    before = await world.database[CONNECTIONS_COLLECTION].find_one({})
    response, conn = await reconnect(world, monkeypatch, [MEET_TRANSCRIPT_SCOPE])
    assert response.status_code == 400 and "calendar_permission_missing" in response.text
    assert conn == before
