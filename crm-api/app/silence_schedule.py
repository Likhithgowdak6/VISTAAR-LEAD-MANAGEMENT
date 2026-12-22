"""
When the next follow-up to a silent customer is due, and when the sequence stops.

MIRRORED IN backend/src/modules/ai-brain/silence-schedule.ts; both are held to
contract-fixtures/follow-up-schedule-cases.json. This side is the one that runs in production.

THE SHAPE. The first follow-up goes out about a day after our unanswered message, then on day three
and day seven, and then it stops. Offsets are counted from the customer's last message (or from when
staff switched follow-ups back on), never from our own sends, so a follow-up cannot move the clock it
is measured against. Two rules sit on top:

  - at least 24 hours since anything we sent, whoever sent it;
  - inside business hours. A follow-up due at 02:00 goes out at 10:00.

THE OFFICIAL API CLOSES AFTER A DAY. Meta allows free text only within 24 hours of the CUSTOMER'S
last message, and a day after ours is always just past that. So on those numbers the first follow-up
is pulled forward to the last working moment before the window shuts, unless that would land too soon
after our own message; otherwise it needs an approved template.

NOTHING IS SENT LATE. A step more than a day overdue is passed over rather than sent, which is what
stops an outage, or a deployment, from releasing a backlog of old follow-ups at once.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, NamedTuple

from app.zoned_time import ZonedDateParts, get_local_date_parts, zoned_time_to_utc

DEFAULT_SILENCE_TIMEZONE = "Asia/Kolkata"
DEFAULT_FOLLOW_UP_HOURS: tuple[int, ...] = (24, 72, 168)
# Local hours a follow-up may go out: from 10:00 up to, but not including, 19:00.
DEFAULT_FOLLOW_UP_WINDOW: tuple[int, int] = (10, 19)

MIN_GAP_AFTER_OUR_MESSAGE = timedelta(hours=24)
MAX_LATENESS = timedelta(hours=24)

REPLY_WINDOW = timedelta(hours=24)
# Pulled forward by this much: long enough for the sweep to come round and the message to be written.
REPLY_WINDOW_MARGIN = timedelta(minutes=20)
# Closer to the end than this, free text might be refused by the time it is delivered.
REPLY_WINDOW_CUTOFF = timedelta(minutes=5)
# Pulling a follow-up forward never puts it closer to our own message than this.
MIN_GAP_WHEN_PULLED_FORWARD = timedelta(hours=16)


class SilenceScheduleInput(NamedTuple):
    last_inbound_at: datetime | None = None
    last_outbound_at: datetime | None = None
    created_at: datetime | None = None
    nurture_resumed_at: datetime | None = None
    nurture_step: int | None = None
    event_date: datetime | None = None
    time_zone: str = DEFAULT_SILENCE_TIMEZONE
    now: datetime = datetime.now(timezone.utc)
    follow_up_hours: tuple[int, ...] = DEFAULT_FOLLOW_UP_HOURS
    send_window: tuple[int, int] = DEFAULT_FOLLOW_UP_WINDOW
    # True for a number on Meta's official API, which has the 24-hour reply window.
    has_reply_window: bool = False


class SilenceDecision(NamedTuple):
    send: bool
    step: int | None = None
    due_at: datetime | None = None
    reason: str | None = None
    # The reply window will be shut, so only an approved template can carry this one.
    needs_template: bool = False


def parse_follow_up_hours(value: str | None) -> tuple[int, ...]:
    """ "24,72,168" -> (24, 72, 168). Nonsense falls back to the default rather than to no follow-ups."""
    hours = {int(part) for part in str(value or "").split(",") if part.strip().isdigit() and int(part) > 0}
    return tuple(sorted(hours)) or DEFAULT_FOLLOW_UP_HOURS


def _utc(value: datetime | None) -> datetime | None:
    # PyMongo's default is naive UTC, never the worker machine's local timezone.
    return value.replace(tzinfo=timezone.utc) if isinstance(value, datetime) and value.tzinfo is None else value


def silence_anchor(input_data: SilenceScheduleInput) -> datetime | None:
    """The latest of nurtureResumedAt and lastInboundAt, falling back to createdAt."""
    candidates = [_utc(d) for d in (input_data.nurture_resumed_at, input_data.last_inbound_at) if isinstance(d, datetime)]
    return max(candidates) if candidates else _utc(input_data.created_at)


def _local_instant(parts: ZonedDateParts, day_offset: int, hour: int, minute: int, time_zone: str) -> datetime:
    day = datetime(parts.year, parts.month, parts.day) + timedelta(days=day_offset)
    return zoned_time_to_utc(ZonedDateParts(day.year, day.month, day.day, hour, minute, 0), time_zone)


def _within_business_hours(moment: datetime, time_zone: str, window: tuple[int, int]) -> datetime:
    """`moment` itself if it is a working hour, otherwise the next opening time."""
    start, end = window
    parts = get_local_date_parts(moment, time_zone)
    if start >= end or start <= parts.hour < end:
        return moment
    return _local_instant(parts, 0 if parts.hour < start else 1, start, 0, time_zone)


def _last_business_moment(moment: datetime, time_zone: str, window: tuple[int, int]) -> datetime:
    """`moment` itself if it is a working hour, otherwise the closing time before it."""
    start, end = window
    parts = get_local_date_parts(moment, time_zone)
    if start >= end or start <= parts.hour < end:
        return moment
    return _local_instant(parts, 0 if parts.hour >= end else -1, end - 1, 59, time_zone)


def is_business_hour(moment: datetime, time_zone: str, window: tuple[int, int]) -> bool:
    return _within_business_hours(moment, time_zone, window) == moment


def has_reached_event_day(event_date: datetime | None, now: datetime) -> bool:
    """True when now is on or after the event day."""
    return bool(event_date) and now.timestamp() >= event_date.timestamp()


def decide_silence_follow_up(input_data: SilenceScheduleInput) -> SilenceDecision:
    """Whether a follow-up is due right now and which one, or when the next one will be."""
    data = input_data._replace(
        last_inbound_at=_utc(input_data.last_inbound_at), last_outbound_at=_utc(input_data.last_outbound_at),
        created_at=_utc(input_data.created_at), nurture_resumed_at=_utc(input_data.nurture_resumed_at),
        event_date=_utc(input_data.event_date), now=_utc(input_data.now),
    )
    anchor = silence_anchor(data)
    if not anchor:
        return SilenceDecision(send=False, reason="no_anchor")
    if has_reached_event_day(data.event_date, data.now):
        return SilenceDecision(send=False, reason="event_reached")

    # The customer spoke last and we have not answered. That is our silence, not theirs.
    their_last_word = data.last_inbound_at or data.created_at
    our_last = data.last_outbound_at
    if not our_last or (their_last_word and our_last <= their_last_word):
        return SilenceDecision(send=False, reason="awaiting_our_reply")

    hours = data.follow_up_hours or DEFAULT_FOLLOW_UP_HOURS
    step = max(0, int(data.nurture_step or 0))
    earliest = our_last + MIN_GAP_AFTER_OUR_MESSAGE
    window_closes = data.last_inbound_at + REPLY_WINDOW if data.has_reply_window and data.last_inbound_at else None

    if step >= len(hours):
        # The last one gets its day to be answered before the lead is left alone.
        return SilenceDecision(send=False, reason="not_due" if data.now < earliest else "window_expired")

    for index in range(step, len(hours)):
        due = _within_business_hours(
            max(anchor + timedelta(hours=hours[index]), earliest), data.time_zone, data.send_window,
        )
        if window_closes and due > window_closes - REPLY_WINDOW_MARGIN:
            early = _last_business_moment(window_closes - REPLY_WINDOW_MARGIN, data.time_zone, data.send_window)
            if early >= our_last + MIN_GAP_WHEN_PULLED_FORWARD and early >= anchor:
                due = early

        # One held up during the day - WhatsApp disconnected, the worker down - can come free at
        # night. It waits for the morning like any other, unless that makes it too late to send.
        send_at = _within_business_hours(max(due, data.now), data.time_zone, data.send_window)
        if send_at - due > MAX_LATENESS:
            continue

        needs_template = data.has_reply_window and (
            window_closes is None or send_at >= window_closes - REPLY_WINDOW_CUTOFF
        )
        if data.now < send_at:
            if has_reached_event_day(data.event_date, send_at):
                return SilenceDecision(send=False, reason="event_reached")
            return SilenceDecision(False, index + 1, send_at, "not_due", needs_template)
        return SilenceDecision(True, index + 1, due, None, needs_template)

    return SilenceDecision(send=False, reason="missed")


def nurture_message_stop_reason(key: str | None, conversation: dict[str, Any] | None) -> str | None:
    """An LLM draft can finish after a reply: its queue time cannot identify the old cycle."""
    if not isinstance(key, str) or not key.startswith("nurture:"):
        return None
    if not conversation:
        return "superseded_by_inbound"
    parts = key.split(":")
    anchor = silence_anchor(SilenceScheduleInput(last_inbound_at=conversation.get("lastInboundAt"),
        nurture_resumed_at=conversation.get("nurtureResumedAt"), created_at=conversation.get("createdAt")))
    if (len(parts) != 4 or not parts[2].isdigit() or not parts[3].isdigit()
            or not anchor or int(parts[2]) != int(anchor.timestamp()*1000)):
        return "superseded_by_inbound"
    if conversation.get("nurtureEnabled") is False:
        return "nurture_disabled"
    if conversation.get("promisedFollowUpAt"):
        return "promised_follow_up_pending"
    if conversation.get("optedOutAt"):
        return "recipient_opted_out"
    if conversation.get("salesRejectedAt"):
        return "lead_rejected_service"
    if conversation.get("stage") in ("won", "lost"):
        return "lead_closed"
    if conversation.get("aiAutomationEnabled") is not True:
        return "automation_paused_before_send"
    return None
