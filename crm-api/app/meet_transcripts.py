"""
Reads a transcript Google Meet has ALREADY made, for one CRM meeting, when a person asks for it.

Read only. Nothing here joins, records or transcribes a call, and nothing runs on a schedule.
Checked against the Meet REST API v2 documentation; the links are in GOOGLE-MEET-TRANSCRIPTS.md.

Every refusal carries its own `MEET_*` code, because the lead workspace shows different help for
each one. Transcript text, tokens and Google's error text are never logged.
"""
import logging
import re
from datetime import datetime, timedelta, timezone

import httpx
from fastapi import HTTPException

from app.config import settings
from app.google_calendar_models import get_connection
from app.google_calendar_oauth import MEET_TRANSCRIPT_SCOPE, GoogleOAuthError
from app.google_calendar_sync import get_valid_access_token

logger = logging.getLogger("crm-api.meet-transcripts")

BASE = "https://meet.googleapis.com/v2/"
UTC = timezone.utc
# Same limit as a note, so whatever is imported can be summarised.
MAX_TEXT = 32000
MAX_PAGES = 60
RETENTION = timedelta(days=30)
START_WINDOW = timedelta(hours=1)


def stop(status, code, message, details=None):
    raise HTTPException(status, {"error": {"code": code, "message": message, "details": details}})


def transcripts_enabled():
    return bool(settings.meet_transcripts_enabled and settings.google_calendar_enabled)


def transcript_state(conn):
    """off, not_connected, permission_missing or ready. Google is not called."""
    if not transcripts_enabled():
        return "off"
    if not conn or conn.get("status") != "connected":
        return "not_connected"
    return "ready" if MEET_TRANSCRIPT_SCOPE in (conn.get("scopes") or []) else "permission_missing"


def moment(value):
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def refusal(response):
    """The machine-readable reason in a Google error body, or an empty string."""
    try:
        details = response.json()["error"].get("details") or []
        return next((d["reason"] for d in details if d.get("reason")), "")
    except (ValueError, KeyError, TypeError, AttributeError):
        return ""


async def read(client, path, token, params=None):
    try:
        response = await client.get(BASE + path, headers={"Authorization": "Bearer " + token}, params=params)
        if response.status_code < 400:
            return response.json()
    except (httpx.HTTPError, ValueError):
        stop(503, "MEET_UNAVAILABLE", "Google Meet did not answer. Try again in a few minutes.")
    status, reason = response.status_code, refusal(response)
    logger.warning("Google Meet refused a transcript request: status=%s reason=%s", status, reason or "none")
    if status == 429 or reason == "RATE_LIMIT_EXCEEDED":
        stop(429, "MEET_BUSY", "Google Meet is receiving too many requests. Try again in a minute.")
    if status == 401:
        stop(409, "MEET_RECONNECT", "Google access has expired. Reconnect Google Calendar.")
    if reason == "SERVICE_DISABLED":
        stop(409, "MEET_API_DISABLED", "The Google Meet API is not switched on for this app.")
    if reason == "ACCESS_TOKEN_SCOPE_INSUFFICIENT":
        stop(409, "MEET_PERMISSION", "Google has not given permission to read Meet transcripts.")
    if status == 403:
        stop(409, "MEET_ACCESS_DENIED", "This Google account is not allowed to read the transcript.")
    if status == 404:
        stop(409, "MEET_NOT_FOUND", "Google has no record of this meeting for the connected account.")
    stop(502, "MEET_UNAVAILABLE", "Google Meet could not complete the request. Try again later.")


async def pages(client, path, token, field, size, params=None):
    query = {**(params or {}), "pageSize": size}
    for _ in range(MAX_PAGES):
        data = await read(client, path, token, query)
        yield data.get(field) or []
        if not data.get("nextPageToken"):
            return
        query["pageToken"] = data["nextPageToken"]
    # Never hand back part of a transcript as though it were all of it.
    too_long()


def too_long(document=""):
    stop(413, "MEET_TOO_LONG", "This transcript is too long to import in one go. Paste it in parts.",
         {"document": document} if document.startswith("https://docs.google.com/") else None)


async def gather(*args):
    return [item async for page in pages(*args) for item in page]


async def token_for(row):
    conn = await get_connection(organization_id=row["organizationId"], user_id=row["userId"])
    state = transcript_state(conn)
    if state == "off":
        stop(409, "MEET_OFF", "Meet transcript import is switched off on this server.")
    if state == "not_connected":
        stop(409, "MEET_RECONNECT", "Google Calendar is not connected. Reconnect it first.")
    if state == "permission_missing":
        stop(409, "MEET_PERMISSION", "Google has not given permission to read Meet transcripts.")
    try:
        return await get_valid_access_token(conn)
    except httpx.HTTPError:
        stop(503, "MEET_UNAVAILABLE", "Google did not answer. Try again in a few minutes.")
    except GoogleOAuthError as exc:
        if exc.code == "REFRESH_FAILED":
            stop(503, "MEET_UNAVAILABLE", "Google did not answer. Try again in a few minutes.")
        stop(409, "MEET_RECONNECT", "Google access has expired. Reconnect Google Calendar.")
    except Exception:
        stop(409, "MEET_RECONNECT", "Google access has expired. Reconnect Google Calendar.")


async def speakers(client, record, token):
    """Participant id to name. Labels are a convenience, so a failure here never stops an import."""
    names = {}
    try:
        for person in await gather(client, record + "/participants", token, "participants", 250):
            user = person.get("signedinUser") or person.get("anonymousUser") or person.get("phoneUser") or {}
            names[person.get("name")] = " ".join(str(user.get("displayName") or "").split())[:80]
    except HTTPException:
        pass
    return names


async def transcripts(row):
    """The finished transcript of this one CRM meeting, as plain text with speaker names."""
    if not transcripts_enabled():
        stop(409, "MEET_OFF", "Meet transcript import is switched off on this server.")
    link = re.fullmatch(r"https://meet\.google\.com/([a-z]{3}-[a-z]{4}-[a-z]{3})", row.get("link") or "")
    if row.get("state") != "booked" or not link:
        stop(409, "MEET_NO_LINK", "This meeting has no Google Meet link yet.")
    token = await token_for(row)
    start, now = moment(row["start"]), datetime.now(UTC)
    end = moment(row["end"]) if row.get("end") else start + timedelta(minutes=row.get("minutes") or 0)
    async with httpx.AsyncClient(timeout=15) as client:
        # Google lists only conferences the connected account organised.
        found = [r for r in await gather(client, "conferenceRecords", token, "conferenceRecords", 100,
                                         {"filter": f'space.meeting_code = "{link[1]}"'})
                 if abs(moment(r["startTime"]) - start) <= START_WINDOW]
        if any(not r.get("endTime") for r in found) or (not found and now < end):
            stop(409, "MEET_NOT_FINISHED", "This meeting has not finished yet.")
        if not found:
            if now > end + RETENTION:
                stop(409, "MEET_EXPIRED", "Google deletes meeting transcripts after 30 days.")
            stop(409, "MEET_NOT_FOUND", "Google has no record of this meeting for the connected account.")
        # One link can hold several calls, for example a short test before the real one. The call
        # that was transcribed is the one to import, and two transcribed calls are never merged.
        spoken = []
        for record in found:
            parts = await gather(client, record["name"] + "/transcripts", token, "transcripts", 100)
            if parts:
                spoken.append((record["name"], parts))
        if not spoken and now < start:
            stop(409, "MEET_NOT_FINISHED", "This meeting has not finished yet.")
        if not spoken:
            stop(409, "MEET_NO_TRANSCRIPT", "This meeting has no transcript.")
        if len(spoken) > 1:
            stop(409, "MEET_MULTIPLE", "Google has more than one transcribed call for this meeting.")
        record, parts = spoken[0]
        if any(part.get("state") != "FILE_GENERATED" for part in parts):
            stop(409, "MEET_PROCESSING", "Google is still preparing this transcript.")
        names = await speakers(client, record, token)
        lines, size, last = [], 0, None
        for part in parts:
            document = (part.get("docsDestination") or {}).get("exportUri") or ""
            async for page in pages(client, part["name"] + "/entries", token, "transcriptEntries", 100):
                for entry in page:
                    words = " ".join((entry.get("text") or "").split())
                    if not words:
                        continue
                    who = names.get(entry.get("participant")) or ""
                    # One label per turn: Google splits a single turn into many short entries.
                    if who and who == last:
                        lines[-1] += " " + words
                        size += len(words) + 1
                    else:
                        lines.append(f"{who}: {words}" if who else words)
                        size += len(lines[-1]) + 1
                    last = who
                if size - 1 > MAX_TEXT:
                    too_long(document)
    if not lines:
        stop(409, "MEET_NO_TRANSCRIPT", "This meeting has no transcript.")
    return "\n".join(lines)
