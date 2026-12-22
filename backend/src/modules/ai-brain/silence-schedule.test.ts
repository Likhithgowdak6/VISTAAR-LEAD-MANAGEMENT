/**
 * When a silent customer is followed up.
 *
 * The timing itself is in contract-fixtures/follow-up-schedule-cases.json, which crm-api runs too.
 * What is here is what a table of times does not say.
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_FOLLOW_UP_HOURS,
  decideSilenceFollowUp,
  nurtureMessageStopReason,
  parseFollowUpHours,
  silenceAnchor,
  type SilenceScheduleInput,
} from './silence-schedule.js';

type RawInput = Record<string, unknown>;
interface Fixture {
  timeZone: string;
  cases: {
    name: string;
    input: RawInput;
    expect: { send: boolean; reason: string | null; step?: number; dueAt?: string; needsTemplate?: boolean };
  }[];
}

const fixture = JSON.parse(
  readFileSync(new URL('../../../../contract-fixtures/follow-up-schedule-cases.json', import.meta.url), 'utf8'),
) as Fixture;

const DATES = new Set(['lastInboundAt', 'lastOutboundAt', 'createdAt', 'nurtureResumedAt', 'eventDate', 'now']);

const toInput = (raw: RawInput): SilenceScheduleInput =>
  Object.fromEntries([
    ...Object.entries(raw).map(([key, value]) => [
      key,
      DATES.has(key) && typeof value === 'string' ? new Date(value) : value,
    ]),
    ['timeZone', fixture.timeZone],
  ]) as unknown as SilenceScheduleInput;

describe('follow-up schedule contract', () => {
  it.each(fixture.cases.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
    const decision = decideSilenceFollowUp(toInput(entry.input));

    expect({
      send: decision.send,
      reason: decision.send ? null : decision.reason,
      step: decision.step,
      dueAt: decision.dueAt?.toISOString(),
      needsTemplate: decision.needsTemplate,
    }).toEqual({
      send: entry.expect.send,
      reason: entry.expect.reason,
      step: entry.expect.step,
      dueAt: entry.expect.dueAt,
      needsTemplate: entry.expect.needsTemplate,
    });
  });
});

describe('the anchor', () => {
  const wrote = new Date('2026-12-14T08:00:00Z');
  const later = new Date('2026-12-15T08:00:00Z');

  it('is the later of their last message and staff switching follow-ups back on', () => {
    expect(silenceAnchor({ lastInboundAt: wrote, nurtureResumedAt: later, now: later })).toEqual(later);
    expect(silenceAnchor({ lastInboundAt: later, nurtureResumedAt: wrote, now: later })).toEqual(later);
  });

  it('is never our own last message, which would let a follow-up postpone the next', () => {
    expect(silenceAnchor({ lastOutboundAt: later, now: later })).toBeNull();
    expect(silenceAnchor({ lastOutboundAt: later, createdAt: wrote, now: later })).toEqual(wrote);
  });
});

it('sends a whole sequence of three and then stops, checked every five minutes', () => {
  const wrote = new Date('2026-12-14T08:00:00Z').getTime();
  let lastOutboundAt = new Date(wrote + 60_000);
  let nurtureStep = 0;
  const sent: string[] = [];

  for (let at = wrote; at < wrote + 30 * 24 * 60 * 60_000; at += 5 * 60_000) {
    const now = new Date(at);
    const decision = decideSilenceFollowUp({
      lastInboundAt: new Date(wrote), lastOutboundAt, nurtureStep, timeZone: 'Asia/Kolkata', now,
    });

    if (decision.send) {
      sent.push(now.toISOString());
      lastOutboundAt = now;
      nurtureStep = decision.step;
    }
  }

  expect(sent).toEqual([
    '2026-12-15T08:05:00.000Z', '2026-12-17T08:00:00.000Z', '2026-12-21T08:00:00.000Z',
  ]);
});

it('reads the configured hours, and never turns a typo into no follow-ups or a burst', () => {
  expect(parseFollowUpHours('24, 72,168')).toEqual([24, 72, 168]);
  expect(parseFollowUpHours('72,24,24')).toEqual([24, 72]);
  for (const bad of ['', 'soon', '0', '-5', undefined, null]) {
    expect(parseFollowUpHours(bad)).toEqual(DEFAULT_FOLLOW_UP_HOURS);
  }
});

it.each(['won', 'lost'])('a queued follow-up is dropped when the lead is %s before it goes out', (stage) => {
  const anchor = new Date('2026-12-14T08:00:00Z');
  expect(
    nurtureMessageStopReason(`nurture:c:${anchor.getTime()}:1`, {
      lastInboundAt: anchor, aiAutomationEnabled: true, stage,
    }),
  ).toBe('lead_closed');
});
