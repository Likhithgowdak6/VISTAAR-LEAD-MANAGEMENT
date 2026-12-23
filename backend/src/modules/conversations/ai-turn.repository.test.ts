/**
 * The writes that keep one customer message from being answered twice, or forgotten. Everything here
 * is in the FILTER of a single update - that is what makes it safe with two workers - so the filters
 * are what is asserted.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as conversationModel from './conversation.model.js';

vi.mock('../../config/env.js', () => ({ env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' } }));

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  findOne: vi.fn(),
  findOneAndUpdate: vi.fn(),
  updateOne: vi.fn(),
}));

vi.mock('./conversation.model.js', async (importOriginal) => ({
  AI_TURN_STATUSES: (await importOriginal<typeof conversationModel>()).AI_TURN_STATUSES,
  Conversation: mocks,
}));

const {
  claimAiTurn,
  findDueAiTurns,
  finishAiTurn,
  isLatestInboundMessage,
  markOwnerTookOver,
  openAiTurn,
  reviveQuietConversation,
  setAiIntent,
} = await import('./conversation.repository.js');
const { WENT_QUIET_PAUSED_REASONS } = await import('../../constants/automation-pauses.js');

const NOW = new Date('2026-12-22T06:00:00.000Z');
const ids = {
  conversationId: '64a0000000000000000000c1',
  organizationId: '64a0000000000000000000a1',
  messageId: '64a0000000000000000000e1',
};
const scope = { _id: ids.conversationId, organizationId: ids.organizationId };
const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as Record<string, unknown>;

beforeEach(() => {
  vi.resetAllMocks();
  const exec = vi.fn().mockResolvedValue(null);
  for (const mock of [mocks.findOne, mocks.findOneAndUpdate, mocks.updateOne]) {
    mock.mockReturnValue({ exec });
  }
  mocks.find.mockReturnValue({ sort: () => ({ limit: () => ({ exec }) }) });
});

describe('the turn a customer is waiting on', () => {
  it('is replaced by a newer message, with its attempts starting again', async () => {
    await openAiTurn({ ...ids, dueAt: NOW, now: NOW });

    const [filter, update] = mocks.updateOne.mock.calls[0]!;
    // An older message finishing late - a photo whose download was slow - must not take the turn
    // away from the question typed after it, and opening the same turn twice changes nothing.
    expect(plain(filter)).toEqual({
      ...plain(scope),
      $or: [{ aiTurn: null }, { 'aiTurn.messageId': { $lt: ids.messageId } }],
    });
    expect(plain(update).$set).toMatchObject({
      aiTurn: { messageId: ids.messageId, status: 'pending', attempts: 0, dueAt: NOW.toISOString() },
    });
  });

  it('can be claimed only while it is open, or once its worker is overdue', async () => {
    const leaseUntil = new Date(NOW.getTime() + 300_000);
    await claimAiTurn({ ...ids, leaseUntil, now: NOW });

    const [filter, update] = mocks.findOneAndUpdate.mock.calls[0]!;
    expect(plain(filter)).toEqual({
      ...scope,
      'aiTurn.messageId': ids.messageId,
      $or: [
        { 'aiTurn.status': { $in: ['pending', 'retry'] } },
        { 'aiTurn.status': 'processing', 'aiTurn.dueAt': { $lte: NOW.toISOString() } },
      ],
    });
    expect(update).toMatchObject({
      $set: { 'aiTurn.status': 'processing', 'aiTurn.dueAt': leaseUntil },
      $inc: { 'aiTurn.attempts': 1 },
    });
  });

  it('is closed only by the worker of the same message', async () => {
    await finishAiTurn({ ...ids, status: 'replied', reason: 'greeted', now: NOW });

    const [filter, update] = mocks.updateOne.mock.calls[0]!;
    expect(plain(filter)).toEqual({ ...scope, 'aiTurn.messageId': ids.messageId });
    expect(update.$set).toMatchObject({ 'aiTurn.status': 'replied', 'aiTurn.dueAt': null });
  });

  it('is found again when it is due, and never in a deleted chat', async () => {
    await findDueAiTurns({ now: NOW });

    expect(mocks.find.mock.calls[0]![0]).toMatchObject({
      deletedAt: null,
      'aiTurn.dueAt': { $lte: NOW },
      'aiTurn.status': { $in: ['pending', 'processing', 'retry'] },
    });
  });

  it('belongs to the newest message', async () => {
    const saw = (aiTurn: unknown) =>
      mocks.findOne.mockReturnValue({ exec: async () => (aiTurn === undefined ? null : { aiTurn }) });

    saw({ messageId: ids.messageId });
    await expect(isLatestInboundMessage(ids)).resolves.toBe(true);
    saw({ messageId: 'newer' });
    await expect(isLatestInboundMessage(ids)).resolves.toBe(false);
    // A conversation from before turns were recorded is answered as it always was.
    saw(null);
    await expect(isLatestInboundMessage(ids)).resolves.toBe(true);
  });
});

describe('what the AI remembers about a conversation', () => {
  it('wakes one it had given up on, and only for its own reasons', async () => {
    await reviveQuietConversation(ids);

    const [filter] = mocks.findOneAndUpdate.mock.calls[0]!;
    expect(plain(filter)).toMatchObject({ ...scope, aiAutomationEnabled: false });
    expect(JSON.stringify(filter)).toContain(WENT_QUIET_PAUSED_REASONS[0]);
    expect(JSON.stringify(filter)).not.toContain('You replied here');
  });

  it('does not forget an enquiry because one later message was not one', async () => {
    await setAiIntent({ ...ids, intent: 'unclear' });
    expect(JSON.stringify(mocks.updateOne.mock.calls[0] ?? mocks.findOneAndUpdate.mock.calls[0])).toContain('"$ne":"sales_lead"');
  });
});

describe('the owner taking over a chat', () => {
  const takeOver = async (startedFromPhone?: boolean) => {
    await markOwnerTookOver({
      conversationId: ids.conversationId,
      organizationId: ids.organizationId,
      pausedReason: 'With the owner.',
      startedFromPhone,
      now: NOW,
    });

    return plain(mocks.findOneAndUpdate.mock.calls[0]![1]).$set;
  };

  it('remembers for good that they were the one who started it', async () => {
    expect(await takeOver(true)).toMatchObject({
      aiAutomationEnabled: false,
      phoneStartedAt: NOW.toISOString(),
    });
  });

  it('says nothing about who started it when they reply later on', async () => {
    // Naming the field here, even as null, would forget that the owner started the chat.
    expect(await takeOver()).not.toHaveProperty('phoneStartedAt');
  });
});
