import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { type HistoryMessage } from './inbound-history.js';
import { checkForEndlessChat, LOOP_GUARD_PAUSED_PREFIX, loopPausedReason } from './loop-guard.js';

type Row = ['them' | 'ai' | 'staff' | 'unsent', string, number];

interface Case {
  name: string;
  thread: Row[];
  pausedAgo?: number;
  expect: Record<string, string>;
}

const { cases } = JSON.parse(
  readFileSync(new URL('./loop-guard.cases.json', import.meta.url), 'utf8'),
) as { cases: Case[] };

const NOW = new Date('2026-12-23T06:00:00.000Z');
const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000);

const toMessage = ([who, body, seconds]: Row, index: number): HistoryMessage => ({
  _id: `m${index}`,
  body,
  sentAt: ago(seconds),
  ...(who === 'them'
    ? { direction: 'in', authoredBy: 'human', status: 'received' }
    : {
        direction: 'out',
        authoredBy: who === 'staff' ? 'human' : 'ai',
        sentByUserId: 'user-1',
        idempotencyKey: `key-${index}`,
        status: who === 'unsent' ? 'failed_permanent' : 'sent',
      }),
});

const check = ({ thread, pausedAgo }: Pick<Case, 'thread' | 'pausedAgo'>) =>
  checkForEndlessChat(thread.map(toMessage).reverse(), {
    messageId: `m${thread.length - 1}`,
    pausedAt: pausedAgo === undefined ? null : ago(pausedAgo),
    now: NOW,
  });

describe('is this chat going round in circles?', () => {
  it.each(cases)('$name', (row) => {
    expect(check(row)).toEqual(row.expect);
  });

  it('answers when the thread could not be read', () => {
    expect(checkForEndlessChat([], { messageId: 'm1', now: NOW })).toEqual({ action: 'answer' });
  });

  it('gives every pause a reason the turn service can recognise and the field can hold', () => {
    const signals = [
      'automated_replies', 'repeating', 'instant_replies', 'hourly_limit', 'daily_limit',
    ] as const;

    for (const signal of signals) {
      expect(loopPausedReason(signal).startsWith(LOOP_GUARD_PAUSED_PREFIX)).toBe(true);
      expect(loopPausedReason(signal).length).toBeLessThan(500);
    }
  });
});
