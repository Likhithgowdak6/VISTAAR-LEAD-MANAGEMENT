/**
 * When the next follow-up to a silent customer is due, and when the sequence stops.
 *
 * MIRRORS crm-api/app/silence_schedule.py, which is the one that runs in production (there, Node
 * only holds the WhatsApp connections). Both are held to
 * contract-fixtures/follow-up-schedule-cases.json.
 *
 * THE SHAPE. The first follow-up goes out about a day after our unanswered message, then on day
 * three and day seven, and then it stops. Offsets are counted from the customer's last message (or
 * from when staff switched follow-ups back on), never from our own sends, so a follow-up cannot
 * move the clock it is measured against. Two rules sit on top:
 *
 *   - at least 24 hours since anything we sent, whoever sent it;
 *   - inside business hours. A follow-up due at 02:00 goes out at 10:00.
 *
 * THE OFFICIAL API CLOSES AFTER A DAY. Meta allows free text only within 24 hours of the
 * CUSTOMER'S last message, and a day after ours is always just past that. So on those numbers the
 * first follow-up is pulled forward to the last working moment before the window shuts, unless that
 * would land too soon after our own message; otherwise it needs an approved template.
 *
 * NOTHING IS SENT LATE. A step more than a day overdue is passed over rather than sent, which is
 * what stops an outage, or a deployment, from releasing a backlog of old follow-ups at once.
 */

import { getLocalDateParts, zonedTimeToUtc } from '../whatsapp/automation/quiet-hours.js';

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

/** Matches WHATSAPP_BUSINESS_TIMEZONE's own default; callers pass the configured value. */
export const DEFAULT_SILENCE_TIMEZONE = 'Asia/Kolkata';
export const DEFAULT_FOLLOW_UP_HOURS: readonly number[] = Object.freeze([24, 72, 168]);
/** Local hours a follow-up may go out: from 10:00 up to, but not including, 19:00. */
export const DEFAULT_FOLLOW_UP_WINDOW: readonly [number, number] = Object.freeze([10, 19] as const);

const MIN_GAP_AFTER_OUR_MESSAGE_MS = 24 * HOUR_MS;
const MAX_LATENESS_MS = 24 * HOUR_MS;
const REPLY_WINDOW_MS = 24 * HOUR_MS;
/** Pulled forward by this much: long enough for the sweep to come round and the text to be written. */
const REPLY_WINDOW_MARGIN_MS = 20 * MINUTE_MS;
/** Closer to the end than this, free text might be refused by the time it is delivered. */
const REPLY_WINDOW_CUTOFF_MS = 5 * MINUTE_MS;
/** Pulling a follow-up forward never puts it closer to our own message than this. */
const MIN_GAP_WHEN_PULLED_FORWARD_MS = 16 * HOUR_MS;

export interface SilenceScheduleInput {
  /** The customer's most recent message. Null when they have never written. */
  lastInboundAt?: Date | null;
  /** Our most recent outbound, at enqueue time. Null when nothing has been sent. */
  lastOutboundAt?: Date | null;
  /** Fallback anchor for a lead who has never replied. */
  createdAt?: Date | null;
  /** When staff last switched follow-ups back on for this lead, if ever. */
  nurtureResumedAt?: Date | null;
  /** How many follow-ups have already gone out on the current anchor. */
  nurtureStep?: number | null;
  /** The lead's event day, when they have told us one. Day-only, UTC midnight. */
  eventDate?: Date | null;
  timeZone?: string;
  followUpHours?: readonly number[];
  sendWindow?: readonly [number, number];
  /** True for a number on Meta's official API, which has the 24-hour reply window. */
  hasReplyWindow?: boolean;
  now: Date;
}

export type SilenceDecision =
  | {
      send: false;
      reason: 'no_anchor' | 'awaiting_our_reply' | 'not_due' | 'window_expired' | 'event_reached' | 'missed';
      /** The next one, when the reason is `not_due` and there is one. */
      step?: number;
      dueAt?: Date;
      needsTemplate?: boolean;
    }
  | { send: true; step: number; dueAt: Date; needsTemplate: boolean };

/** "24,72,168" -> [24, 72, 168]. Nonsense falls back to the default rather than to no follow-ups. */
export const parseFollowUpHours = (value: string | null | undefined): readonly number[] => {
  const hours = (value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => /^\d+$/.test(part) && Number(part) > 0)
    .map(Number);

  return hours.length > 0
    ? Array.from(new Set(hours)).sort((a, b) => a - b)
    : DEFAULT_FOLLOW_UP_HOURS;
};

/** The later of "they wrote" and "staff resumed", falling back to when the lead was created. */
export const silenceAnchor = (input: SilenceScheduleInput): Date | null => {
  const candidates = [input.nurtureResumedAt, input.lastInboundAt].filter(
    (value): value is Date => value instanceof Date,
  );

  if (candidates.length === 0) {
    return input.createdAt ?? null;
  }

  return candidates.reduce((latest, value) => (value.getTime() > latest.getTime() ? value : latest));
};

/** Queue timestamps alone cannot detect a draft that completed after the customer replied. */
export const nurtureMessageStopReason = (
  key: string | null | undefined,
  conversation: {
    lastInboundAt?: Date | null; nurtureResumedAt?: Date | null; createdAt?: Date | null;
    nurtureEnabled?: boolean; promisedFollowUpAt?: Date | null; optedOutAt?: Date | null;
    salesRejectedAt?: Date | null; aiAutomationEnabled?: boolean; stage?: string;
  } | null | undefined,
): string | null => {
  if (!key?.startsWith('nurture:')) return null;
  if (!conversation) return 'superseded_by_inbound';
  const parts = key.split(':');
  const anchor = silenceAnchor({ ...conversation, now: new Date(0) });
  if (parts.length !== 4 || !/^\d+$/.test(parts[2] ?? '') || !/^\d+$/.test(parts[3] ?? '') ||
      !anchor || Number(parts[2]) !== anchor.getTime()) return 'superseded_by_inbound';
  if (conversation.nurtureEnabled === false) return 'nurture_disabled';
  if (conversation.promisedFollowUpAt) return 'promised_follow_up_pending';
  if (conversation.optedOutAt) return 'recipient_opted_out';
  if (conversation.salesRejectedAt) return 'lead_rejected_service';
  if (conversation.stage === 'won' || conversation.stage === 'lost') return 'lead_closed';
  if (conversation.aiAutomationEnabled !== true) return 'automation_paused_before_send';
  return null;
};

/** `moment` itself if it is a working hour, otherwise the next opening time. */
const withinBusinessHours = (
  moment: Date,
  timeZone: string,
  [start, end]: readonly [number, number],
): Date => {
  const parts = getLocalDateParts(moment, timeZone);

  if (start >= end || (parts.hour >= start && parts.hour < end)) {
    return moment;
  }

  return zonedTimeToUtc(
    { ...parts, day: parts.day + (parts.hour < start ? 0 : 1), hour: start, minute: 0, second: 0 },
    timeZone,
  );
};

/** `moment` itself if it is a working hour, otherwise the closing time before it. */
const lastBusinessMoment = (
  moment: Date,
  timeZone: string,
  [start, end]: readonly [number, number],
): Date => {
  const parts = getLocalDateParts(moment, timeZone);

  if (start >= end || (parts.hour >= start && parts.hour < end)) {
    return moment;
  }

  return zonedTimeToUtc(
    { ...parts, day: parts.day - (parts.hour >= end ? 0 : 1), hour: end - 1, minute: 59, second: 0 },
    timeZone,
  );
};

/** `eventDate` is day-only at UTC midnight. Nothing may go out on the day itself. */
export const hasReachedEventDay = (eventDate: Date | null | undefined, now: Date): boolean =>
  Boolean(eventDate) && now.getTime() >= eventDate!.getTime();

/** Whether a follow-up is due right now and which one, or when the next one will be. */
export const decideSilenceFollowUp = (input: SilenceScheduleInput): SilenceDecision => {
  const anchor = silenceAnchor(input);

  if (!anchor) {
    return { send: false, reason: 'no_anchor' };
  }

  if (hasReachedEventDay(input.eventDate, input.now)) {
    return { send: false, reason: 'event_reached' };
  }

  // The customer spoke last and we have not answered. That is our silence, not theirs.
  const theirLastWord = input.lastInboundAt ?? input.createdAt ?? null;
  const ourLast = input.lastOutboundAt ?? null;

  if (!ourLast || (theirLastWord && ourLast.getTime() <= theirLastWord.getTime())) {
    return { send: false, reason: 'awaiting_our_reply' };
  }

  const timeZone = input.timeZone ?? DEFAULT_SILENCE_TIMEZONE;
  const sendWindow = input.sendWindow ?? DEFAULT_FOLLOW_UP_WINDOW;
  const hours = input.followUpHours?.length ? input.followUpHours : DEFAULT_FOLLOW_UP_HOURS;
  const step = Math.max(0, Math.floor(input.nurtureStep ?? 0));
  const now = input.now.getTime();
  const earliest = ourLast.getTime() + MIN_GAP_AFTER_OUR_MESSAGE_MS;
  const windowCloses =
    input.hasReplyWindow && input.lastInboundAt ? input.lastInboundAt.getTime() + REPLY_WINDOW_MS : null;

  if (step >= hours.length) {
    // The last one gets its day to be answered before the lead is left alone.
    return { send: false, reason: now < earliest ? 'not_due' : 'window_expired' };
  }

  for (let index = step; index < hours.length; index += 1) {
    let dueAt = withinBusinessHours(
      new Date(Math.max(anchor.getTime() + hours[index]! * HOUR_MS, earliest)),
      timeZone,
      sendWindow,
    );

    if (windowCloses !== null && dueAt.getTime() > windowCloses - REPLY_WINDOW_MARGIN_MS) {
      const early = lastBusinessMoment(
        new Date(windowCloses - REPLY_WINDOW_MARGIN_MS),
        timeZone,
        sendWindow,
      );

      if (
        early.getTime() >= ourLast.getTime() + MIN_GAP_WHEN_PULLED_FORWARD_MS &&
        early.getTime() >= anchor.getTime()
      ) {
        dueAt = early;
      }
    }

    // One held up during the day - WhatsApp disconnected, the worker down - can come free at night.
    // It waits for the morning like any other, unless that makes it too late to send at all.
    const sendAt = withinBusinessHours(
      new Date(Math.max(dueAt.getTime(), now)),
      timeZone,
      sendWindow,
    );

    if (sendAt.getTime() - dueAt.getTime() > MAX_LATENESS_MS) {
      continue;
    }

    const needsTemplate =
      input.hasReplyWindow === true &&
      (windowCloses === null || sendAt.getTime() >= windowCloses - REPLY_WINDOW_CUTOFF_MS);

    if (now < sendAt.getTime()) {
      return hasReachedEventDay(input.eventDate, sendAt)
        ? { send: false, reason: 'event_reached' }
        : { send: false, reason: 'not_due', step: index + 1, dueAt: sendAt, needsTemplate };
    }

    return { send: true, step: index + 1, dueAt, needsTemplate };
  }

  return { send: false, reason: 'missed' };
};
