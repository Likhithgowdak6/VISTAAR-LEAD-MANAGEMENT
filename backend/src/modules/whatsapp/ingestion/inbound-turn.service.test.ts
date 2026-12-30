/**
 * Every customer turn is answered once - not twice when two workers see it, and not never when the
 * process restarts or the model is down.
 *
 * The conversation repository here is a small in-memory copy of the real one's conditional writes
 * (`claimAiTurn` and friends in conversation.repository.ts), so two workers can really race for the
 * same turn. The clock is a variable: "in fifteen minutes" is one assignment.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LATE_REPLY_AFTER_MS, LATE_REPLY_TO_AI_AFTER_MS } from '../../../constants/late-reply.js';

vi.mock('../../../config/env.js', () => ({
  env: { NODE_ENV: 'test', LOG_LEVEL: 'silent', AI_BRAIN_ENABLED: true },
}));

const {
  AI_TURN_LEASE_MS,
  AI_TURN_RETRY_DELAYS_MS,
  REMINDER_MAX_AGE_MS,
  requestKind,
  answeredByStaff,
  createInboundTurnRecoveryRunner,
  createInboundTurnService,
  unansweredMessages,
} = await import('./inbound-turn.service.js');

const MINUTE = 60_000;
const START = new Date('2026-12-22T06:00:00.000Z').getTime();

interface Turn {
  messageId: string;
  status: string;
  attempts: number;
  dueAt: Date | null;
  reason: string | null;
}

let clock: number;
let thread: Record<string, unknown>[];
let conversation: Record<string, unknown> & { aiTurn: Turn };

const minutes = (value: number) => new Date(START + value * MINUTE);
const inbound = (_id: string, body: string, at: number, extra = {}) => ({
  _id, direction: 'in', body, status: 'received', sentAt: minutes(at), type: 'text', ...extra,
});
const outbound = (_id: string, body: string, at: number, extra = {}) => ({
  _id, direction: 'out', body, status: 'delivered', sentAt: minutes(at), type: 'text',
  authoredBy: 'ai', idempotencyKey: `ai-brain-asked:${_id}`, ...extra,
});

const openTurn = (messageId: string, dueAt = new Date(clock + MINUTE)) => {
  conversation.aiTurn = { messageId, status: 'pending', attempts: 0, dueAt, reason: null };
};

const repository = {
  claimAiTurn: vi.fn(async ({ messageId, leaseUntil, now }: { messageId: string; leaseUntil: Date; now: Date }) => {
    const turn = conversation.aiTurn;
    const open =
      ['pending', 'retry'].includes(turn.status) ||
      (turn.status === 'processing' && turn.dueAt !== null && turn.dueAt <= now);

    if (turn.messageId !== messageId || !open) {
      return null;
    }

    Object.assign(turn, { status: 'processing', dueAt: leaseUntil, attempts: turn.attempts + 1 });
    return { ...conversation, aiTurn: { ...turn } };
  }),
  finishAiTurn: vi.fn(async ({ messageId, status, reason, dueAt = null }: Omit<Turn, 'attempts'>) => {
    if (conversation.aiTurn.messageId === messageId) {
      Object.assign(conversation.aiTurn, { status, reason, dueAt });
    }
  }),
  findDueAiTurns: vi.fn(async ({ now }: { now: Date }) => {
    const { status, dueAt } = conversation.aiTurn;
    return ['pending', 'processing', 'retry'].includes(status) && dueAt && dueAt <= now
      ? [{ ...conversation, aiTurn: { ...conversation.aiTurn } }]
      : [];
  }),
  isLatestInboundMessage: vi.fn(
    async ({ messageId }: { messageId: string }) => conversation.aiTurn.messageId === messageId,
  ),
};

const handleAutomation = vi.fn();
const extractLeadCommitment = vi.fn();
const detectSalesRejection = vi.fn();
const publishEvent = vi.fn();
const pauseEndlessChat = vi.fn();

/** Each call is another process: nothing but the "database" above is shared between them. */
const worker = () =>
  createInboundTurnService({
    conversationRepository: repository as never,
    findRecentMessages: async () => [...thread].reverse() as never,
    handleAutomation,
    extractLeadCommitment,
    detectSalesRejection,
    pauseEndlessChat,
    publishEvent,
    logger: { error: vi.fn(), info: vi.fn() },
    now: () => new Date(clock),
  });

const turnFor = (messageId: string, text: string) => ({
  conversation: conversation as never,
  organizationId: 'org-1',
  whatsappAccountId: 'account-1',
  messageId,
  text,
  messageCount: 1,
  messageType: 'text' as never,
  isVoiceNote: false,
  phone: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  clock = START;
  thread = [inbound('m1', 'Hi', 0)];
  conversation = {
    _id: 'conv-1',
    organizationId: 'org-1',
    whatsappAccountId: 'account-1',
    contactId: 'contact-1',
    assignedTo: null,
    aiAutomationEnabled: true,
    aiTurn: {} as Turn,
  };
  openTurn('m1');
  handleAutomation.mockResolvedValue({ status: 'replied', reason: 'greeted' });
  extractLeadCommitment.mockResolvedValue(undefined);
  detectSalesRejection.mockResolvedValue({ rejected: false });
  publishEvent.mockResolvedValue(undefined);
  // As the real one does: the pause is written to the conversation, not just reported.
  pauseEndlessChat.mockImplementation(async ({ reason, now }: { reason: string; now: Date }) => {
    Object.assign(conversation, {
      aiAutomationEnabled: false, aiAutomationPausedReason: reason, aiLoopPausedAt: now,
    });
    return true;
  });
});

describe('one turn, one answer', () => {
  it('answers and closes the turn', async () => {
    await worker().runInboundTurn(turnFor('m1', 'Hi'));

    expect(handleAutomation).toHaveBeenCalledTimes(1);
    expect(conversation.aiTurn).toMatchObject({ status: 'replied', reason: 'greeted', dueAt: null });
  });

  it('is answered by one of two workers, never both', async () => {
    await Promise.all([
      worker().runInboundTurn(turnFor('m1', 'Hi')),
      worker().runInboundTurn(turnFor('m1', 'Hi')),
    ]);

    expect(handleAutomation).toHaveBeenCalledTimes(1);
  });

  it('is not answered again once it is finished', async () => {
    const service = worker();
    await service.runInboundTurn(turnFor('m1', 'Hi'));
    clock += 60 * MINUTE;
    await service.runInboundTurn(turnFor('m1', 'Hi'));

    expect(await service.recoverDueTurns()).toBe(0);
    expect(handleAutomation).toHaveBeenCalledTimes(1);
  });

  it('answers greetings and an enquiry sent back to back as one message', async () => {
    thread = [inbound('m1', 'Hi', 0), inbound('m2', 'Hello', 0.1), inbound('m3', 'Need a photographer on 15 December', 0.3)];
    openTurn('m3');

    // The window for "Hi" closes late: its turn has been replaced, so it does nothing.
    await worker().runInboundTurn(turnFor('m1', 'Hi'));
    await worker().runInboundTurn(turnFor('m3', 'Need a photographer on 15 December'));

    expect(handleAutomation).toHaveBeenCalledTimes(1);
    expect(handleAutomation).toHaveBeenCalledWith(
      expect.objectContaining({
        inboundMessageId: 'm3',
        inboundText: 'Hi Hello Need a photographer on 15 December',
        inboundMessageCount: 3,
      }),
    );
  });

  it('still sees the enquiry when "ok?" follows it and the first reply was dropped', async () => {
    thread = [
      inbound('m1', 'Need a photographer on 15 December', 0),
      outbound('draft', 'Congratulations!', 0.1, { status: 'failed_permanent' }),
      inbound('m2', 'ok?', 0.7),
    ];
    openTurn('m2');
    await worker().runInboundTurn(turnFor('m2', 'ok?'));

    expect(handleAutomation).toHaveBeenCalledWith(
      expect.objectContaining({ inboundText: 'Need a photographer on 15 December ok?' }),
    );
  });

  it('tells the handler when a newer message has taken over', async () => {
    let stillLatest: boolean | undefined;
    handleAutomation.mockImplementation(async ({ isStillLatest }) => {
      openTurn('m2');
      stillLatest = await isStillLatest();
      return { status: 'skipped', reason: 'overtaken' };
    });
    await worker().runInboundTurn(turnFor('m1', 'Hi'));

    expect(stillLatest).toBe(false);
    // And closing the old turn leaves the new one open.
    expect(conversation.aiTurn).toMatchObject({ messageId: 'm2', status: 'pending' });
  });

  it('tells the handler when a colleague answers while the reply is being written', async () => {
    const seen: (boolean | undefined)[] = [];
    handleAutomation.mockImplementation(async ({ hasStaffReplied }) => {
      seen.push(await hasStaffReplied());
      thread.push({
        ...inbound('s1', 'Hello, this is Asha. How can I help?', 12_000),
        direction: 'out', authoredBy: 'human', sentByUserId: 'user-1', status: 'sent',
      } as never);
      seen.push(await hasStaffReplied());
      return { status: 'skipped', reason: 'answered_by_staff' };
    });
    await worker().runInboundTurn(turnFor('m1', 'Hi'));

    expect(seen).toEqual([false, true]);
    expect(conversation.aiTurn).toMatchObject({ status: 'skipped', reason: 'answered_by_staff' });
  });
});

describe('a turn nobody finished', () => {
  it('is picked up after a restart that lost the window', async () => {
    const service = worker();
    expect(await service.recoverDueTurns()).toBe(0); // the window may still be open

    clock += MINUTE;
    expect(await service.recoverDueTurns()).toBe(1);
    expect(handleAutomation).toHaveBeenCalledWith(expect.objectContaining({ inboundText: 'Hi' }));
  });

  it('is taken over from a worker that died holding it', async () => {
    Object.assign(conversation.aiTurn, { status: 'processing', attempts: 1, dueAt: new Date(clock + AI_TURN_LEASE_MS) });
    clock += AI_TURN_LEASE_MS - 1;
    expect(await worker().recoverDueTurns()).toBe(0);

    clock += 1;
    expect(await worker().recoverDueTurns()).toBe(1);
  });

  it('is tried again after 1, 5 and 15 minutes, then left for a person', async () => {
    handleAutomation.mockResolvedValue({ status: 'retry', reason: 'ai_unavailable' });
    await worker().runInboundTurn(turnFor('m1', 'Hi'));

    for (const wait of [1, 5, 15]) {
      expect(conversation.aiTurn.status).toBe('retry');
      clock += wait * MINUTE - 1;
      expect(await worker().recoverDueTurns()).toBe(0);
      clock += 1;
      expect(await worker().recoverDueTurns()).toBe(1);
    }

    expect(conversation.aiTurn).toMatchObject({ status: 'failed', reason: 'ai_unavailable', dueAt: null });
    clock += 60 * MINUTE;
    expect(await worker().recoverDueTurns()).toBe(0);
    expect(handleAutomation).toHaveBeenCalledTimes(4);
  });

  it('resolves short replies to their verified quoted source', async () => {
    thread = [inbound('m1', 'this!', 0, {quotedContext:{ id:'quoted', role:'lead', text:'Sagar referred me about the studio sale' }})];
    await worker().runInboundTurn(turnFor('m1','this!'));
    expect(handleAutomation).toHaveBeenCalledWith(expect.objectContaining({
      inboundText: expect.stringContaining('Sagar referred me'),
    }));
    expect(requestKind('call back when you got time.')).toBe('callbackRequest');
    expect(requestKind("Don't call me")).toBeNull();
    expect(requestKind('Are you available tomorrow?')).toBe('bookingRequest');
  });

  it('passes earlier delivered context exactly once to reminder detection', async () => {
    thread = [
      inbound('old', 'Can we speak?', -3),
      outbound('offer', 'Tomorrow at 11 am?', -2),
      outbound('failed', 'Or 3 pm?', -1, { status: 'failed_permanent' }),
      inbound('m1', 'Yes, 11 works', 0),
    ];
    await worker().runInboundTurn(turnFor('m1', 'Yes, 11 works'));
    expect(extractLeadCommitment).toHaveBeenCalledWith(expect.objectContaining({
      transcript: [{ role: 'lead', text: 'Can we speak?' }, { role: 'us', text: 'Tomorrow at 11 am?' }],
    }));
  });

  it('gets its answer when the AI comes back', async () => {
    handleAutomation.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await worker().runInboundTurn(turnFor('m1', 'Hi'));
    clock += MINUTE;
    await worker().recoverDueTurns();

    expect(conversation.aiTurn.status).toBe('replied');
    // Reading the message for reminders is not repeated with the reply.
    expect(extractLeadCommitment).toHaveBeenCalledTimes(1);
  });

  it('is not answered hours late', async () => {
    clock += LATE_REPLY_AFTER_MS + MINUTE;
    expect(await worker().recoverDueTurns()).toBe(0);

    expect(handleAutomation).not.toHaveBeenCalled();
    expect(conversation.aiTurn.status).toBe('failed');
  });

  it('is left alone when a colleague has answered in the meantime', async () => {
    thread.push(outbound('staff', 'Hello, this is Asha', 0.5, { authoredBy: 'human', sentByUserId: 'u1', idempotencyKey: 'k' }));
    clock += MINUTE;
    await worker().recoverDueTurns();

    expect(handleAutomation).not.toHaveBeenCalled();
    expect(conversation.aiTurn).toMatchObject({ status: 'skipped', reason: 'answered_by_staff' });
  });
});

describe('a message WhatsApp delivered a day late', () => {
  beforeEach(() => {
    thread = [inbound('m1', 'Call me tomorrow at 5 about the hall', 0)];
    clock += REMINDER_MAX_AGE_MS + MINUTE;
    openTurn('m1');
  });

  it('is left for a person, and its "tomorrow" is not read as ours', async () => {
    await worker().runInboundTurn(turnFor('m1', 'Call me tomorrow at 5 about the hall'));

    expect(handleAutomation).not.toHaveBeenCalled();
    expect(extractLeadCommitment).not.toHaveBeenCalled();
    expect(conversation.aiTurn).toMatchObject({ status: 'waiting', reason: 'message_too_old' });
  });

  it('still counts when it says they are not interested', async () => {
    await worker().runInboundTurn(turnFor('m1', 'We booked someone else'));
    expect(detectSalesRejection).toHaveBeenCalledTimes(1);
  });

  it('does not hold back the answer to what they write next', async () => {
    thread.push(inbound('m2', 'Hello?', (REMINDER_MAX_AGE_MS + MINUTE) / MINUTE));
    openTurn('m2');
    await worker().runInboundTurn(turnFor('m2', 'Hello?'));
    expect(handleAutomation).toHaveBeenCalledTimes(1);
  });
});

it('answers a message that is only a few minutes late', async () => {
  clock += LATE_REPLY_AFTER_MS - MINUTE;
  await worker().runInboundTurn(turnFor('m1', 'Hi'));
  expect(handleAutomation).toHaveBeenCalledTimes(1);
});

it('leaves a message that is two hours late to a person, but still keeps its reminder', async () => {
  clock += 120 * MINUTE;
  await worker().runInboundTurn(turnFor('m1', 'Call me tomorrow at 5'));

  expect(handleAutomation).not.toHaveBeenCalled();
  expect(extractLeadCommitment).toHaveBeenCalledTimes(1);
  expect(conversation.aiTurn).toMatchObject({ status: 'waiting', reason: 'message_too_old' });
});

describe('the customer was answering the AI, and their message reached us late', () => {
  const answering = (extra = {}) => {
    thread = [
      inbound('m0', 'Do you have a hall?', -40),
      outbound('q1', 'Yes. Which date?', -39, extra),
      inbound('m1', '14 Feb', 0),
    ];
    // What the database holds for a turn that has just been opened.
    openTurn('m1');
  };
  /** Production's order: the first look, then the sweep a minute later. */
  const readTwice = async () => {
    await worker().runInboundTurn(turnFor('m1', '14 Feb'));
    clock += 2 * MINUTE;
    await worker().recoverDueTurns();
  };

  it('is answered, after a minute for the rest of the backlog to arrive', async () => {
    clock += 120 * MINUTE;
    answering();
    await worker().runInboundTurn(turnFor('m1', '14 Feb'));

    expect(handleAutomation).not.toHaveBeenCalled();
    expect(conversation.aiTurn).toMatchObject({ status: 'retry', reason: 'catching_up' });

    clock += 2 * MINUTE;
    await worker().recoverDueTurns();

    expect(handleAutomation).toHaveBeenCalledTimes(1);
    expect(conversation.aiTurn.status).toBe('replied');
  });

  it('is left alone when a colleague turns out to have answered on the phone', async () => {
    clock += 120 * MINUTE;
    answering();
    await worker().runInboundTurn(turnFor('m1', '14 Feb'));
    thread.push(outbound('staff', 'Booked for you', 5, { authoredBy: 'human', sentByUserId: 'u1', idempotencyKey: 'k' }));
    clock += 2 * MINUTE;
    await worker().recoverDueTurns();

    expect(handleAutomation).not.toHaveBeenCalled();
    expect(conversation.aiTurn.reason).toBe('answered_by_staff');
  });

  it.each([
    ['a person, not the AI, wrote last', { authoredBy: 'human', sentByUserId: 'u1', idempotencyKey: 'k' }, 120],
    ['the AI message never reached them', { status: 'failed_permanent' }, 120],
    ['the AI message is from an old conversation', { sentAt: new Date(START - 5 * 24 * 60 * MINUTE) }, 120],
    ['it is later than half a day', {}, LATE_REPLY_TO_AI_AFTER_MS / MINUTE + 1],
  ])('is left for a person when %s', async (_label, extra, late) => {
    clock += late * MINUTE;
    answering(extra);
    await readTwice();

    expect(handleAutomation).not.toHaveBeenCalled();
    expect(conversation.aiTurn).toMatchObject({ status: 'waiting', reason: 'message_too_old' });
  });

  it('is answered straight away when they simply took 35 minutes to write back', async () => {
    answering();
    await worker().runInboundTurn(turnFor('m1', '14 Feb'));

    expect(handleAutomation).toHaveBeenCalledTimes(1);
  });
});

it('has time for every retry before it is too late', () => {
  const waits = AI_TURN_RETRY_DELAYS_MS.reduce((total, delay) => total + delay, 0);
  expect(waits + AI_TURN_LEASE_MS).toBeLessThan(LATE_REPLY_AFTER_MS);
});

describe('decided while the turn was waiting', () => {
  it.each([
    ['they opted out', { optedOutAt: new Date() }, 'opted_out'],
    ['the chat was deleted', { deletedAt: new Date() }, 'conversation_deleted'],
  ])('says nothing when %s', async (_label, change, reason) => {
    Object.assign(conversation, change);
    await worker().runInboundTurn(turnFor('m1', 'Hi'));

    expect(handleAutomation).not.toHaveBeenCalled();
    expect(conversation.aiTurn).toMatchObject({ status: 'skipped', reason });
  });

  it('hands the AI the conversation as it is now, not as it was when the message arrived', async () => {
    const stale = turnFor('m1', 'Hi');
    stale.conversation = { ...conversation } as never;
    conversation.aiAutomationEnabled = false;
    await worker().runInboundTurn(stale);

    expect(handleAutomation.mock.calls[0]![0].conversation.aiAutomationEnabled).toBe(false);
  });

  it('does not pitch to somebody who has just said no', async () => {
    detectSalesRejection.mockResolvedValue({ rejected: true });
    await worker().runInboundTurn(turnFor('m1', 'We booked someone else'));

    expect(handleAutomation.mock.calls[0]![0].conversation.aiAutomationEnabled).toBe(false);
  });
});

describe('another chatbot on the other side', () => {
  const nothingWasAsked = () => {
    expect(handleAutomation).not.toHaveBeenCalled();
    expect(extractLeadCommitment).not.toHaveBeenCalled();
    expect(detectSalesRejection).not.toHaveBeenCalled();
  };

  /** Their message, our turn at it, and our reply landing a minute later. */
  const exchange = async (index: number, theirs: string) => {
    clock = START + index * 2 * MINUTE;
    const id = `loop-${index}`;
    thread.push(inbound(id, theirs, index * 2));
    openTurn(id);
    const before = handleAutomation.mock.calls.length;
    await worker().runInboundTurn(turnFor(id, theirs));
    const answered = handleAutomation.mock.calls.length > before;
    if (answered) {
      thread.push(outbound(`reply-${index}`, `Reply number ${index}`, index * 2 + 1));
    }
    return answered;
  };

  it('answers the first Welcome and none of the fifty after it', async () => {
    thread = [];
    const answered = [];
    for (let index = 0; index < 50; index += 1) {
      answered.push(await exchange(index, 'Welcome'));
    }

    expect(answered.filter(Boolean)).toHaveLength(1);
    expect(conversation.aiTurn).toMatchObject({ status: 'skipped', reason: 'conversation_closing' });
    expect(pauseEndlessChat).not.toHaveBeenCalled();
  });

  it('stops a bot that never repeats itself, tells the owner once, and spends nothing more', async () => {
    thread = [];
    let answered = 0;
    for (let index = 0; index < 60; index += 1) {
      answered += Number(await exchange(index, `Tell me something new about item ${index}, please`));
    }

    // One reply every two minutes, so the fifteenth lands inside the hour.
    expect(answered).toBe(15);
    expect(extractLeadCommitment).toHaveBeenCalledTimes(15);
    expect(detectSalesRejection).toHaveBeenCalledTimes(15);
    expect(pauseEndlessChat).toHaveBeenCalledTimes(1);
    expect(pauseEndlessChat.mock.calls[0]![0]).toMatchObject({ signal: 'hourly_limit' });
    expect(conversation.aiTurn).toMatchObject({ status: 'waiting', reason: 'endless_chat', dueAt: null });
  });

  it('answers again once somebody turns the AI back on', async () => {
    thread = [];
    for (let index = 0; index < 20; index += 1) {
      await exchange(index, `Tell me something new about item ${index}, please`);
    }
    Object.assign(conversation, { aiAutomationEnabled: true, aiAutomationPausedReason: null });

    expect(await exchange(21, 'Hello, I would like to book 5 January')).toBe(true);
    expect(pauseEndlessChat).toHaveBeenCalledTimes(1);
  });

  it('asks no model anything while the chat is stopped', async () => {
    Object.assign(conversation, {
      aiAutomationEnabled: false,
      aiAutomationPausedReason: 'Stopped to avoid an endless chat: the same messages keep repeating.',
    });
    await worker().runInboundTurn(turnFor('m1', 'Hi'));

    nothingWasAsked();
    expect(conversation.aiTurn).toMatchObject({ status: 'waiting', reason: 'endless_chat' });
  });

  it('still reads for reminders when it was the owner who paused the AI', async () => {
    Object.assign(conversation, {
      aiAutomationEnabled: false, aiAutomationPausedReason: 'You replied here.',
    });
    await worker().runInboundTurn(turnFor('m1', 'Call me tomorrow at 5'));

    expect(extractLeadCommitment).toHaveBeenCalledTimes(1);
  });

  it('does not reply when the pause could not be saved, and tries again', async () => {
    thread = [];
    for (let index = 0; index < 15; index += 1) {
      await exchange(index, `Tell me something new about item ${index}, please`);
    }
    pauseEndlessChat.mockRejectedValueOnce(new Error('database away'));

    expect(await exchange(15, 'And one more thing about the last item')).toBe(false);
    expect(conversation.aiTurn).toMatchObject({ status: 'retry' });
  });
});

describe('reading the thread', () => {
  const newestFirst = (...messages: Record<string, unknown>[]) => messages.reverse() as never;

  it('stops at the last thing of ours that reached them, and at a long gap', () => {
    const ids = (messages: { _id: unknown }[]) => messages.map((message) => message._id);

    expect(ids(unansweredMessages(newestFirst(inbound('a', 'x', 0), outbound('b', 'y', 1), inbound('c', 'z', 2)), 'c'))).toEqual(['c']);
    expect(ids(unansweredMessages(newestFirst(inbound('a', 'x', 0), inbound('c', 'z', 31)), 'c'))).toEqual(['c']);
    expect(ids(unansweredMessages(newestFirst(inbound('a', 'x', 0), inbound('c', 'z', 29)), 'c'))).toEqual(['a', 'c']);
    expect(unansweredMessages(newestFirst(inbound('a', 'x', 0)), 'gone')).toEqual([]);
  });

  it('counts a person, not a reminder this CRM sent, and not a message that failed', () => {
    const after = (extra: Record<string, unknown>) =>
      answeredByStaff(newestFirst(inbound('a', 'x', 0), outbound('b', 'y', 1, extra)), 'a');

    expect(after({ authoredBy: 'human', sentByUserId: 'u1' })).toBe(true);
    expect(after({ authoredBy: 'human', idempotencyKey: null })).toBe(true); // typed on the phone
    expect(after({ authoredBy: 'human', idempotencyKey: 'calendar:1' })).toBe(false);
    expect(after({ authoredBy: 'ai' })).toBe(false);
    expect(after({ authoredBy: 'human', sentByUserId: 'u1', status: 'failed_permanent' })).toBe(false);
  });
});

describe('the recovery runner', () => {
  it('starts once, only when the AI is on, and survives a failing sweep', async () => {
    vi.useFakeTimers();
    try {
      const recoverDueTurns = vi.fn().mockRejectedValueOnce(new Error('mongo down')).mockResolvedValue(0);
      const logger = { error: vi.fn() };

      expect(createInboundTurnRecoveryRunner({ recoverDueTurns, enabled: false }).start()).toBe(false);

      const runner = createInboundTurnRecoveryRunner({ recoverDueTurns, enabled: true, intervalMs: 1000, logger });
      expect(runner.start()).toBe(true);
      expect(runner.start()).toBe(false);
      await vi.advanceTimersByTimeAsync(2000);
      expect(recoverDueTurns).toHaveBeenCalledTimes(2);
      expect(logger.error).toHaveBeenCalledTimes(1);

      runner.stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(recoverDueTurns).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
