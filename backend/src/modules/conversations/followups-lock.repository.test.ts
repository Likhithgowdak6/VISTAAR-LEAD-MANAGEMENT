/**
 * The storage half of the Follow-ups lock: the auto-greet due query can leave out workspaces the
 * sweep found locked, a stale greeting is closed out only once claimed, a claimed promise can be
 * handed back unchanged, and an owner's free-text instruction never resumes an Instagram thread.
 *
 * Mocked Conversation model, no real Mongo - same approach as conversation.repository.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config/env.js', () => ({
  env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
}));

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  findOne: vi.fn(),
  findOneAndUpdate: vi.fn(),
}));

vi.mock('./conversation.model.js', () => ({
  Conversation: {
    find: mocks.find,
    findOne: mocks.findOne,
    findOneAndUpdate: mocks.findOneAndUpdate,
  },
}));

const {
  findConversationsDueForAutoGreet,
  findMostRecentlyEscalatedConversation,
  markAutoGreetSkipped,
  restorePromisedFollowUpClaim,
} = await import('./conversation.repository.js');

const NOW = new Date('2026-12-05T10:00:00.000Z');

const findChain = () => {
  const exec = vi.fn().mockResolvedValue([]);
  const limit = vi.fn().mockReturnValue({ exec });
  const sort = vi.fn().mockReturnValue({ limit });
  mocks.find.mockReturnValue({ sort });
  return { sort, limit };
};

const recordedFind = () => mocks.find.mock.calls[0]?.[0] as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findOneAndUpdate.mockReturnValue({ exec: vi.fn().mockResolvedValue(null) });
});

describe('findConversationsDueForAutoGreet and locked workspaces', () => {
  it('leaves out the workspaces the sweep already found locked', async () => {
    const chain = findChain();

    await findConversationsDueForAutoGreet({ dueBefore: NOW, limit: 5, excludeOrganizationIds: ['org-a', 'org-b'] });

    expect(recordedFind()).toMatchObject({
      organizationId: { $nin: ['org-a', 'org-b'] },
      autoGreetDueAt: { $ne: null, $lte: NOW },
      autoGreetSentAt: null,
    });
    expect(chain.sort).toHaveBeenCalledWith({ autoGreetDueAt: 1 });
    expect(chain.limit).toHaveBeenCalledWith(5);
  });

  it('keeps a single-workspace query scoped while still honouring the exclusion', async () => {
    findChain();

    await findConversationsDueForAutoGreet({ organizationId: 'org-a', dueBefore: NOW, excludeOrganizationIds: ['org-b'] });

    expect(recordedFind().organizationId).toEqual({ $eq: 'org-a', $nin: ['org-b'] });
  });

  it('is unchanged when nothing is excluded', async () => {
    findChain();

    await findConversationsDueForAutoGreet({ dueBefore: NOW });

    expect(recordedFind()).not.toHaveProperty('organizationId');
  });
});

describe('markAutoGreetSkipped', () => {
  it('records the reason only on a claimed greeting', async () => {
    await markAutoGreetSkipped({ conversationId: 'conv-1', organizationId: 'org-a', reason: 'too_late' });

    const [filter, update] = mocks.findOneAndUpdate.mock.calls[0]!;
    expect(filter).toEqual({ _id: 'conv-1', organizationId: 'org-a', autoGreetSentAt: { $ne: null } });
    expect(update).toEqual({ $set: { autoGreetSkippedReason: 'too_late' } });
  });
});

describe('restorePromisedFollowUpClaim', () => {
  it('puts back the exact due time, only if the same promise is still pending and no reply came in', async () => {
    const dueAt = new Date('2026-12-05T09:58:00.000Z');
    const lastInboundAt = new Date('2026-12-04T12:00:00.000Z');

    await restorePromisedFollowUpClaim({
      conversationId: 'conv-1',
      organizationId: 'org-a',
      dueAt,
      key: 'lead-commit:msg-9',
      lastInboundAt,
    });

    const [filter, update] = mocks.findOneAndUpdate.mock.calls[0]!;
    expect(filter).toEqual({
      _id: 'conv-1',
      organizationId: 'org-a',
      promisedFollowUpAt: null,
      promisedFollowUpKey: 'lead-commit:msg-9',
      lastInboundAt,
    });
    expect(update).toEqual({ $set: { promisedFollowUpAt: dueAt } });
  });
});

describe('findMostRecentlyEscalatedConversation', () => {
  it('never picks an Instagram thread for an owner instruction', async () => {
    const exec = vi.fn().mockResolvedValue(null);
    const sort = vi.fn().mockReturnValue({ exec });
    mocks.findOne.mockReturnValue({ sort });

    await findMostRecentlyEscalatedConversation({ organizationId: 'org-a' });

    // `$ne` rather than `channel: 'whatsapp'`: historical WhatsApp rows have no channel at all.
    expect(mocks.findOne.mock.calls[0]![0]).toMatchObject({
      organizationId: 'org-a',
      aiAutomationEnabled: false,
      channel: { $ne: 'instagram' },
    });
    expect(sort).toHaveBeenCalledWith({ updatedAt: -1 });
  });
});
