"""Calendar scheduling using the existing user OAuth grant. All changes are server scoped."""
from datetime import datetime, timedelta, timezone
from urllib.parse import quote
from zoneinfo import ZoneInfo
from typing import Literal

import httpx
from bson import ObjectId
from fastapi import HTTPException
from pydantic import BaseModel, Field, field_validator
from pymongo.errors import DuplicateKeyError

from app import db
from app.config import settings
from app.google_calendar_models import get_connection, CALENDARS_COLLECTION
from app.google_calendar_sync import get_valid_access_token

BASE = "https://www.googleapis.com/calendar/v3"
UTC = timezone.utc


def fail(code, message):
    raise HTTPException(code, {"error": {"code": "MEETING", "message": message}})


class Policy(BaseModel):
    mode: Literal["approval", "suggest", "automatic"] = "approval"
    zone: str = "Asia/Kolkata"
    start: int = Field(9, ge=0, le=23)
    end: int = Field(18, ge=1, le=24)
    days: list[int] = Field(default_factory=lambda: [0, 1, 2, 3, 4, 5], max_length=7)
    buffer: int = Field(15, ge=0, le=240)
    notice: int = Field(60, ge=0, le=43200)
    duration: int = Field(30, ge=5, le=720)
    target: str = Field("", max_length=512)
    blocked: list[str] = Field(default_factory=list, max_length=366)
    calendly: str = Field("", max_length=500, pattern=r"^(?:https://calendly\.com/[A-Za-z0-9_/-]+)?$")
    reminders: list[int] = Field(default_factory=lambda: [15], max_length=4)

    @field_validator("zone")
    @classmethod
    def valid_zone(cls, value):
        try:
            ZoneInfo(value)
        except Exception:
            raise ValueError("Unknown time zone")
        return value


def utc(value):
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def within(policy, start, end, now):
    zone = ZoneInfo(policy.zone)
    a, b = start.astimezone(zone), end.astimezone(zone)
    return (a.weekday() in policy.days and a.date().isoformat() not in policy.blocked
            and start >= now + timedelta(minutes=policy.notice) and a.hour >= policy.start
            and a.date() == b.date() and b.hour * 60 + b.minute <= policy.end * 60)


async def configuration(org, user):
    database = db.get_database()
    prefs = await database.meetingprefs.find_one({"organizationId": org, "userId": user})
    conn = await get_connection(organization_id=org, user_id=user)
    selected = []
    if settings.google_calendar_enabled and conn and conn.get("status") == "connected":
        selected = await database[CALENDARS_COLLECTION].find(
            {"connectionId": conn["_id"], "syncEnabled": True}).limit(51).to_list(length=51)
    return Policy.model_validate((prefs or {}).get("policy", {})), conn, selected


async def google(method, url, token, **kwargs):
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            response = await client.request(method, url, headers={"Authorization": "Bearer " + token}, **kwargs)
        if response.status_code == 204:
            return {}
        if response.status_code >= 500:
            # Google may still have applied the change, so this is not a refusal.
            fail(503, "Google is unavailable. No availability or booking is confirmed.")
        if response.status_code >= 400:
            fail(409 if response.status_code == 409 else 502, "Google did not confirm this action. Check permissions and reconnect if needed.")
        return response.json()
    except (httpx.HTTPError, ValueError):
        fail(503, "Google is unavailable. No availability or booking is confirmed.")


async def access(org, user):
    policy, conn, selected = await configuration(org, user)
    if not selected or len(selected) > 50:
        fail(409, "Connect Google Calendar and enable between one and 50 calendars.")
    ids = [item["calendarId"] for item in selected]
    target = policy.target or next((x["calendarId"] for x in selected if x.get("isPrimary")), ids[0])
    if target not in ids:
        fail(409, "Choose an enabled booking calendar.")
    try:
        token = await get_valid_access_token(conn)
    except Exception:
        fail(409, "Reconnect Google Calendar to check availability.")
    return policy, token, ids, target


def moment(value, zone):
    """An event boundary. All-day events use the calendar's own time zone."""
    text = (value or {}).get("dateTime") or (value or {}).get("date")
    if not text:
        fail(503, "One calendar could not be checked. Ask the owner before confirming.")
    result = datetime.fromisoformat(text.replace("Z", "+00:00"))
    return result if result.tzinfo else result.replace(tzinfo=ZoneInfo(value.get("timeZone") or zone))


async def own_event(row, token, target):
    """The Google event behind a CRM meeting that is about to be moved."""
    if target != row["calendar"]:
        fail(409, "Restore the original target calendar before moving this meeting.")
    event = await google("GET", event_url(target) + "/" + str(row["_id"]), token)
    if event.get("id") != str(row["_id"]):
        fail(409, "Unable to match the Google event.")
    if event.get("status") == "cancelled":
        fail(409, "This meeting was cancelled in Google Calendar. Choose Refresh link to update it.")
    return event


async def without_meeting(spans, calendar, event, token, zone, *, target):
    """Take one meeting out of a calendar's busy times.

    Free/busy has no event ids and can join neighbouring events into one block, so cutting out the
    meeting's old time could hide a real conflict. Blocks that touch the meeting are rebuilt from
    the events inside them. Any part those events do not explain stays busy.
    """
    start, end = moment(event.get("start"), zone), moment(event.get("end"), zone)
    touched = [s for s in spans if s[0] < end and s[1] > start]
    if not touched:
        return spans
    params = {"singleEvents": "true", "maxResults": 2500,
              "timeMin": min(s[0] for s in touched).isoformat(), "timeMax": max(s[1] for s in touched).isoformat(),
              "fields": "nextPageToken,timeZone,items(id,iCalUID,status,transparency,start,end,attendees(self,responseStatus))"}
    mine, others = [], []
    for _ in range(20):
        page = await google("GET", event_url(calendar), token, params=params)
        for item in page.get("items", []):
            if item.get("status") == "cancelled":
                continue
            local = page.get("timeZone") or zone
            span = moment(item.get("start"), local), moment(item.get("end"), local)
            # An attendee's copy on another calendar shares only the iCalUID.
            same = (item.get("id") == event["id"] if calendar == target
                    else event.get("iCalUID") and item.get("iCalUID") == event["iCalUID"])
            if same:
                mine.append(span)
            elif item.get("transparency") != "transparent" and not any(
                    a.get("self") and a.get("responseStatus") == "declined" for a in item.get("attendees", [])):
                others.append(span)
        if not page.get("nextPageToken"):
            break
        params = {**params, "pageToken": page["nextPageToken"]}
    else:
        fail(503, "One calendar could not be checked. Ask the owner before confirming.")
    result = [s for s in spans if s not in touched] + others
    for a, b in touched:
        for x, y in sorted(mine + others):
            if x > a:
                result.append((a, min(x, b)))
            a = max(a, y)
            if a >= b:
                break
        if a < b:
            result.append((a, b))
    return result


async def availability(org, user, start, minutes, *, moving=None, event=None):
    """`moving` is the caller's own CRM meeting. It never conflicts with itself."""
    policy, token, ids, target = await access(org, user)
    if moving and not event:
        event = await own_event(moving, token, target)
    now = datetime.now(UTC)
    pad = timedelta(minutes=policy.buffer)
    length = timedelta(minutes=minutes)
    last = start + timedelta(days=8)
    result = await google("POST", BASE + "/freeBusy", token, json={
        "timeMin": (start-pad).isoformat(), "timeMax": (last+pad+length).isoformat(),
        "items": [{"id": cid} for cid in ids]})
    busy = []
    for cid in ids:
        calendar = result.get("calendars", {}).get(cid)
        if not calendar or calendar.get("errors") or "busy" not in calendar:
            fail(503, "One calendar could not be checked. Ask the owner before confirming.")
        spans = [(datetime.fromisoformat(x["start"].replace("Z", "+00:00")),
                  datetime.fromisoformat(x["end"].replace("Z", "+00:00"))) for x in calendar["busy"]]
        if moving:
            spans = await without_meeting(spans, cid, event, token, policy.zone, target=target)
        busy.extend(spans)
    # An unconfirmed move holds both its old and its requested time.
    before, after = {"$lt": last+length+pad}, {"$gt": start-pad}
    query = {"organizationId": org, "calendar": {"$in": ids}, "state": {"$in": ["booked", "creating"]},
             "$or": [{"start": before, "end": after}, {"moving.start": before, "moving.end": after}]}
    if moving:
        query["_id"] = {"$ne": moving["_id"]}
    async for other in db.get_database().leadmeetings.find(query):
        busy.extend((utc(x["start"]), utc(x["end"])) for x in (other, other.get("moving")) if x)
    def free(t):
        return within(policy, t, t+length, now) and not any(t-pad < b and t+length+pad > a for a, b in busy)
    choices = []
    for offset in range(1, 385):
        t = start + timedelta(minutes=offset*30)
        if free(t):
            choices.append(t.isoformat())
        if len(choices) == 3:
            break
    return {"available": free(start), "alternatives": choices, "calendar": target, "mode": policy.mode}


def event_url(calendar):
    return BASE + "/calendars/" + quote(calendar, safe="") + "/events"


def placed(event, when):
    """Whether Google holds the event at exactly this time."""
    def same(side):
        text = (event.get(side) or {}).get("dateTime")
        return bool(text) and moment({"dateTime": text}, "UTC") == utc(when[side]).replace(microsecond=0)
    return same("start") and same("end")


async def book(row, *, moving=None):
    """Create the event for a pending row, or move a booked one to `moving` (start, end, minutes)."""
    database = db.get_database()
    want = moving or row
    org, user, start = row["organizationId"], row["userId"], utc(want["start"])
    policy, token, ids, target = await access(org, user)
    lock = ObjectId()
    now = datetime.now(UTC)
    try:
        await database.bookinglocks.update_one({"_id": org, "until": {"$lt": now}},
            {"$set": {"owner": lock, "until": now + timedelta(minutes=3)}}, upsert=True)
    except DuplicateKeyError:
        fail(409, "Another booking is being checked. Try again in a moment.")
    try:
        current = await database.leadmeetings.find_one({"_id": row["_id"], "organizationId": org,
            "userId": user, "state": "booked" if moving else "pending", "revision": row["revision"]})
        if not current:
            fail(409, "This meeting changed. Refresh before continuing.")
        event = await own_event(row, token, target) if moving else None
        if moving and placed(event, moving):
            # A repeat, or an earlier attempt that Google applied without answering.
            await reconcile({**row, "moving": moving}, event)
            return
        status = await availability(org, user, start, want["minutes"], moving=row if moving else None, event=event)
        if not status["available"] or status["calendar"] != target:
            fail(409, "Slot unavailable. Choose a different time.")
        eid = str(row["_id"])
        url = event_url(target)
        payload = {"start": {"dateTime": start.isoformat()}, "end": {"dateTime": utc(want["end"]).isoformat()}}
        # A move sends only the times, so Google keeps the Meet link, guests and title.
        if not moving:
            payload.update(id=eid, summary=row["title"], extendedProperties={"private": {"aiwareLeadMeeting": eid}},
                conferenceData={"createRequest": {"requestId": eid,
                "conferenceSolutionKey": {"type": "hangoutsMeet"}}})
            if row.get("email"):
                payload["attendees"] = [{"email": row["email"]}]
        params = {"conferenceDataVersion": 1, "sendUpdates": "none"}
        # Persist the operation before calling Google. Ambiguous responses require reconciliation.
        # A move keeps the old time on the row until Google confirms the new one.
        claim = await database.leadmeetings.update_one({"_id": row["_id"], "revision": row["revision"], "state": current["state"]},
            {"$set": {"moving": moving} if moving else
                {"state": "creating", "calendar": target, "start": start, "end": row["end"], "minutes": row["minutes"]},
             "$inc": {"revision": 1}})
        if not claim.modified_count:
            fail(409, "This request was already handled.")
        claimed = {**row, "moving": moving, "revision": row["revision"] + 1}
        try:
            event = await google("PATCH" if moving else "POST", url + ("/"+eid if moving else ""), token, json=payload, params=params)
        except HTTPException as exc:
            # Creating again with the same id gives 409, so that event may already exist.
            if exc.status_code != 503 and (moving or exc.status_code != 409):
                await database.leadmeetings.update_one({"_id": row["_id"], "revision": claimed["revision"]},
                    {"$set": {"state": current["state"]}, "$unset": {"moving": ""}})
            elif moving:
                fail(503, "Google did not confirm the new time. The old time and reminders are kept. Choose Refresh link to check.")
            raise
        if moving and not placed(event, moving):
            fail(409, "Google did not confirm the new time. Choose Refresh link to check.")
        await reconcile(claimed, event)
    finally:
        await database.bookinglocks.delete_one({"_id": org, "owner": lock})


async def reconcile(row, event):
    if event.get("id") != str(row["_id"]):
        fail(409, "Unable to match the Google event.")
    link = event.get("hangoutLink") or ""
    start = (event.get("start") or {}).get("dateTime")
    state = "cancelled" if event.get("status") == "cancelled" else "booked"
    values = {"state": state, "link": link if link.startswith("https://meet.google.com/") else ""}
    changed = state != row["state"]
    if state == "booked" and row.get("moving") and placed(event, row["moving"]):
        values.update({k: row["moving"][k] for k in ("start", "end", "minutes")})
        changed = changed or any(utc(values[k]) != utc(row[k]) for k in ("start", "end"))
    elif state == "booked" and (not start or datetime.fromisoformat(start.replace("Z", "+00:00")) != utc(row["start"])):
        fail(409, "The event time changed externally. Check the Google calendar.")
    if changed:
        # Reminders are rebuilt from this flag, so an interrupted request can finish them later.
        values["alertsDue"] = True
    saved = await db.get_database().leadmeetings.update_one(
        {"_id": row["_id"], "organizationId": row["organizationId"], "revision": row["revision"]},
        {"$set": values, "$unset": {"moving": ""}, "$inc": {"revision": int(changed)}})
    if not saved.matched_count:
        fail(409, "This meeting changed. Refresh before continuing.")


async def transcripts(row):
    import re
    if not settings.meet_transcripts_enabled:
        fail(409, "Meet transcript import is off. Paste authorised notes instead.")
    if not re.fullmatch(r"https://meet.google.com/[a-z]{3}-[a-z]{4}-[a-z]{3}", row.get("link", "")):
        fail(409, "No verified Google Meet code.")
    _, token, _, _ = await access(row["organizationId"], row["userId"])
    base = "https://meet.googleapis.com/v2/"
    code = row["link"].split("/")[-1]
    records = await google("GET", base+"conferenceRecords", token, params={"filter": f'space.meeting_code = "{code}"'})
    rows = [r for r in records.get("conferenceRecords", []) if r.get("endTime") and
            abs((datetime.fromisoformat(r["startTime"].replace("Z", "+00:00"))-utc(row["start"])).total_seconds()) <= 3600]
    if len(rows) != 1:
        fail(409, "No unique completed conference. Paste an authorised transcript instead.")
    result = await google("GET", base+rows[0]["name"]+"/transcripts", token)
    lines = []
    for transcript in result.get("transcripts", []):
        if transcript.get("state") not in ("ENDED", "FILE_GENERATED"):
            continue
        page = ""
        for _ in range(20):
            data = await google("GET", base+transcript["name"]+"/entries", token, params={"pageToken": page, "pageSize": 100})
            lines.extend(entry.get("text", "") for entry in data.get("transcriptEntries", []))
            page = data.get("nextPageToken")
            if not page:
                break
        if page:
            fail(413, "Import this long meeting in sections.")
    text = "\n".join(lines)
    if not text or len(text) > 32000:
        fail(409, "No usable transcript. Paste authorised notes in sections.")
    return text


def requested_start(message, policy, now):
    """Only resolve an explicit date and hour, never infer a missing AM/PM."""
    import re
    text = message.lower()
    days = re.findall(r"\b(?:today|tomorrow|\d{4}-\d{2}-\d{2}|\d{1,2}(?:st|nd|rd|th)? [a-z]+ 20\d\d)\b", text)
    times = re.findall(r"\b(0?[1-9]|1[0-2])(?::([0-5]\d))?\s*(am|pm)\b", text)
    if len(days) != 1 or len(times) != 1:
        return None
    zone = ZoneInfo(policy.zone)
    when = days[0]
    if when in ("today", "tomorrow"):
        day = now.astimezone(zone).date()+timedelta(days=int(when == "tomorrow"))
    else:
        try:
            day = datetime.strptime(re.sub(r"(?<=\d)(st|nd|rd|th) ", " ", when),
                                    "%Y-%m-%d" if "-" in when else "%d %B %Y").date()
        except ValueError:
            return None
    hour, minutes, period = times[0]
    return datetime(day.year, day.month, day.day, int(hour)%12 + 12*(period == "pm"), int(minutes or 0), tzinfo=zone)


async def sales_slot_hint(org, cid, text):
    """Pass only free/busy and potential times into the customer-facing model."""
    import re
    if not isinstance(text, str) or not re.search(r"\b(available|availability|book|meet|meeting|free on|schedule|slot)\b", text, re.I):
        return ""
    lead = await db.get_database().conversations.find_one({"_id": cid, "organizationId": org, "deletedAt": None})
    if not lead or lead.get("optedOutAt"):
        return ""
    account = lead.get("assignedTo")
    if not account:
        return "Ask the team to confirm availability. There is no assigned calendar."
    policy, conn, _ = await configuration(org, account)
    requested = requested_start(text, policy, datetime.now(UTC))
    if not requested:
        return "Ask for missing date, year, time or duration. Do not assert availability."
    if not conn:
        return "Calendar not connected. Refer the request to the team."
    result = await availability(org, account, requested, policy.duration)
    hint = f"Calendar check for {requested.isoformat()}, {policy.duration} minutes only: " + ("provisionally free." if result["available"] else "unavailable.")
    if policy.mode != "approval":
        hint += " Possible alternatives: " + ", ".join(result["alternatives"])
    return hint+" No reservation made. Ask for team confirmation. Never infer longer event availability."
