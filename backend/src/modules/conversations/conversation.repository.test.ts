/**
 * Exercises the nurture-sweep query/update functions added to this repository:
 * findNurturableConversations' filter shape and cursor paging, bumpNurtureStep, and
 * markConversationCold - against a mocked Conversation model, no real Mongo. Every import this
 * file pulls in from conversation.repository.ts other than the Mongoose model itself is either a
 * pure constant or a type-only import (erased at compile time), so nothing else needs mocking.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// conversation.repository.ts only type-imports config/database.js (erased at compile time by
// TypeScript, but this project's vitest/esbuild transform does not elide it at the module-graph
// level), so its real top-level env validation still runs unless this is mocked - same reason
// every other repository/service test in this codebase mocks it.
vi.mock('../../config/env.js', () => ({
  env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
}));

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  findOne: vi.fn(),
  findOneAndUpdate: vi.fn(),
  countDocuments: vi.fn(),
}));

vi.mock('./conversation.model.js', () => ({
  Conversation: {
    find: mocks.find,
    findOne: mocks.findOne,
    findOneAndUpdate: mocks.findOneAndUpdate,
    countDocuments: mocks.countDocuments,
  },
}));

const {
  AI_FACTS_PRECEDENCE,
  applyEventDateFromFacts,
  bumpNurtureStep,
  claimEventReminder,
  claimHotLeadAlert,
  claimNewLeadAlert,
  confirmLeadQualification,
  countConversationsCreatedSince,
  findConversationsDueForHandoverRead,
  findGoingColdConversations,
  findConversationsWithUpcomingEvents,
  findNurturableConversations,
  listConversations,
  findParkedConversations,
  markConversationCold,
  markOptedOut,
  mergeConversationAiContext,
  rejectLeadQualification,
  releaseEventReminderClaim,
  updateConversationPreview,
  updateConversationSummary,
  updateLeadScore,
} = await import('./conversation.repository.js');

const organizationId = 'org-1';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('findNurturableConversations', () => {
  const createFindChain = (result: unknown[]) => {
    const exec = vi.fn().mockResolvedValue(result);
    const limit = vi.fn().mockReturnValue({ exec });
    const sort = vi.fn().mockReturnValue({ limit });
    return { sort, limit, exec };
  };

  it('filters on the active pipeline stages, automation-on, and having sent at least one outbound message', async () => {
    const chain = createFindChain([]);
    mocks.find.mockReturnValue(chain);

    await findNurturableConversations({ organizationId });

    expect(mocks.find).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: { $in: ['new', 'contacted', 'qualified', 'proposal'] },
        aiAutomationEnabled: true,
        lastOutboundAt: { $ne: null },
        organizationId,
      }),
    );
    expect(chain.sort).toHaveBeenCalledWith({ _id: 1 });
  });

  it('never chases a lead whose event has already happened', async () => {
    const chain = createFindChain([]);
    mocks.find.mockReturnValue(chain);
    const now = new Date('2026-09-11T00:00:00.000Z');

    await findNurturableConversations({ organizationId, now });

    // This is an events business: after the day, "still looking for a photographer?" is not a
    // slow deal, it is a message nobody can act on. A lead who never gave a date is still open.
    expect(mocks.find).toHaveBeenCalledWith(
      expect.objectContaining({
        $or: [{ eventDate: null }, { eventDate: { $gte: now } }],
      }),
    );
  });

  it('never selects a conversation whose lead asked to stop', async () => {
    const chain = createFindChain([]);
    mocks.find.mockReturnValue(chain);

    await findNurturableConversations({ organizationId });

    expect(mocks.find).toHaveBeenCalledWith(expect.objectContaining({ optedOutAt: null }));
  });

  it('omits organizationId from the filter when sweeping across every organization', async () => {
    const chain = createFindChain([]);
    mocks.find.mockReturnValue(chain);

    await findNurturableConversations({});

    const filter = mocks.find.mock.calls[0]![0] as Record<string, unknown>;
    expect(filter.organizationId).toBeUndefined();
  });

  it('adds an _id cursor filter when afterId is given, for paging without skip()', async () => {
    const chain = createFindChain([]);
    mocks.find.mockReturnValue(chain);

    await findNurturableConversations({ organizationId, afterId: 'conv-50' });

    expect(mocks.find).toHaveBeenCalledWith(
      expect.objectContaining({ _id: { $gt: 'conv-50' } }),
    );
  });

  it('defaults the batch limit to 200 and honors an explicit one', async () => {
    const chain = createFindChain([]);
    mocks.find.mockReturnValue(chain);

    await findNurturableConversations({ organizationId });
    expect(chain.limit).toHaveBeenCalledWith(200);

    await findNurturableConversations({ organizationId, limit: 50 });
    expect(chain.limit).toHaveBeenCalledWith(50);
  });
});

describe('bumpNurtureStep', () => {
  it('sets nurtureStep on the given conversation', async () => {
    const exec = vi.fn().mockResolvedValue({ nurtureStep: 3 });
    mocks.findOneAndUpdate.mockReturnValue({ exec });

    const result = await bumpNurtureStep({ conversationId: 'conv-1', organizationId, step: 3 });

    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'conv-1', organizationId },
      { $set: { nurtureStep: 3 } },
      expect.objectContaining({ returnDocument: 'after' }),
    );
    expect(result).toEqual({ nurtureStep: 3 });
  });
});

describe('markConversationCold', () => {
  it('turns automation off and records the paused reason without touching stage', async () => {
    const exec = vi.fn().mockResolvedValue({ aiAutomationEnabled: false });
    mocks.findOneAndUpdate.mockReturnValue({ exec });

    await markConversationCold({
      conversationId: 'conv-1',
      organizationId,
      pausedReason: 'Gone quiet for 20+ days — marked cold.',
    });

    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      // Never over a pause somebody else made: silence is the one that undoes itself.
      { _id: 'conv-1', organizationId, aiAutomationEnabled: true },
      {
        $set: {
          aiAutomationEnabled: false,
          aiAutomationPausedReason: 'Gone quiet for 20+ days — marked cold.',
        },
      },
      expect.objectContaining({ returnDocument: 'after' }),
    );
  });
});

describe('markOptedOut', () => {
  it('stamps optedOutAt, turns automation off and records why, without touching the stage', async () => {
    const exec = vi.fn().mockResolvedValue({ optedOutAt: new Date() });
    mocks.findOneAndUpdate.mockReturnValue({ exec });
    const now = new Date('2026-08-25T03:00:00.000Z');

    await markOptedOut({
      conversationId: 'conv-1',
      organizationId,
      pausedReason: 'This lead asked to stop receiving messages.',
      now,
    });

    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'conv-1', organizationId },
      {
        $set: {
          optedOutAt: now,
          aiAutomationEnabled: false,
          aiAutomationPausedReason: 'This lead asked to stop receiving messages.',
        },
      },
      expect.objectContaining({ returnDocument: 'after' }),
    );
  });
});

// --------------------------------------------------------------------------
// Phase 5/6: the morning handover read's due query, the digest's sections, and the new-lead
// alert's atomic claim.
// --------------------------------------------------------------------------
describe('findConversationsDueForHandoverRead', () => {
  const createFindChain = (result: unknown[]) => {
    const exec = vi.fn().mockResolvedValue(result);
    const limit = vi.fn().mockReturnValue({ exec });
    const sort = vi.fn().mockReturnValue({ limit });
    return { sort, limit, exec };
  };

  const before = new Date('2026-08-24T18:30:00.000Z');

  it('only returns automation-off conversations the owner typed into before today started', async () => {
    const chain = createFindChain([]);
    mocks.find.mockReturnValue(chain);

    await findConversationsDueForHandoverRead({ organizationId, before });

    expect(mocks.find).toHaveBeenCalledWith(
      expect.objectContaining({
        aiAutomationEnabled: false,
        ownerLastTypedAt: { $ne: null, $lt: before },
        organizationId,
      }),
    );
    expect(chain.sort).toHaveBeenCalledWith({ _id: 1 });
  });

  it('omits organizationId when reading across every organization', async () => {
    const chain = createFindChain([]);
    mocks.find.mockReturnValue(chain);

    await findConversationsDueForHandoverRead({ before });

    const filter = mocks.find.mock.calls[0]![0] as Record<string, unknown>;
    expect(filter.organizationId).toBeUndefined();
  });

  it('adds an _id cursor filter when afterId is given', async () => {
    const chain = createFindChain([]);
    mocks.find.mockReturnValue(chain);

    await findConversationsDueForHandoverRead({ organizationId, before, afterId: 'conv-50' });

    expect(mocks.find).toHaveBeenCalledWith(expect.objectContaining({ _id: { $gt: 'conv-50' } }));
  });
});

describe('findParkedConversations', () => {
  it('returns automation-off conversations that carry a paused reason', async () => {
    const exec = vi.fn().mockResolvedValue([]);
    const limit = vi.fn().mockReturnValue({ exec });
    const sort = vi.fn().mockReturnValue({ limit });
    mocks.find.mockReturnValue({ sort, limit, exec });

    await findParkedConversations({ organizationId });

    expect(mocks.find).toHaveBeenCalledWith(
      expect.objectContaining({
        aiAutomationEnabled: false,
        aiAutomationPausedReason: { $ne: null },
        organizationId,
      }),
    );
  });
});

describe('findGoingColdConversations', () => {
  it('returns leads deep into the nurture cadence that are still in an active stage', async () => {
    const exec = vi.fn().mockResolvedValue([]);
    const limit = vi.fn().mockReturnValue({ exec });
    const sort = vi.fn().mockReturnValue({ limit });
    mocks.find.mockReturnValue({ sort, limit, exec });

    await findGoingColdConversations({ organizationId });

    expect(mocks.find).toHaveBeenCalledWith(
      expect.objectContaining({
        nurtureStep: { $gte: 2 },
        stage: { $in: ['new', 'contacted', 'qualified', 'proposal'] },
      }),
    );
  });
});

describe('countConversationsCreatedSince', () => {
  it('counts conversations created at or after the cutoff', async () => {
    const exec = vi.fn().mockResolvedValue(3);
    mocks.countDocuments.mockReturnValue({ exec });
    const since = new Date('2026-08-24T03:40:00.000Z');

    await expect(countConversationsCreatedSince({ organizationId, since })).resolves.toBe(3);

    expect(mocks.countDocuments).toHaveBeenCalledWith(
      expect.objectContaining({ createdAt: { $gte: since }, organizationId }),
    );
  });
});

describe('claimNewLeadAlert', () => {
  it('only claims a conversation whose alert has never been sent', async () => {
    const exec = vi.fn().mockResolvedValue({ _id: 'conv-1' });
    mocks.findOneAndUpdate.mockReturnValue({ exec });
    const now = new Date('2026-08-25T03:40:00.000Z');

    await claimNewLeadAlert({ conversationId: 'conv-1', organizationId, now });

    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'conv-1', organizationId, newLeadAlertSentAt: null },
      { $set: { newLeadAlertSentAt: now } },
      expect.objectContaining({ returnDocument: 'after' }),
    );
  });

  it('returns null when someone else already claimed it (the whole idempotency guarantee)', async () => {
    const exec = vi.fn().mockResolvedValue(null);
    mocks.findOneAndUpdate.mockReturnValue({ exec });

    await expect(
      claimNewLeadAlert({ conversationId: 'conv-1', organizationId }),
    ).resolves.toBeNull();
  });
});

// --------------------------------------------------------------------------
// Lead scoring: the number, its band and the breakdown, plus the claim that makes the owner's
// 🔥 alert fire exactly once per conversation however often the score crosses 80.
// --------------------------------------------------------------------------
describe('updateLeadScore', () => {
  it('sets the score, the band and the fired signals in one write', async () => {
    const exec = vi.fn().mockResolvedValue({ _id: 'conv-1' });
    mocks.findOneAndUpdate.mockReturnValue({ exec });

    await updateLeadScore({
      conversationId: 'conv-1',
      organizationId,
      score: 85,
      band: 'hot',
      signals: ['event_date', 'venue', 'replied'],
    });

    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'conv-1', organizationId },
      {
        $set: {
          leadScore: 85,
          leadScoreBand: 'hot',
          leadScoreSignals: ['event_date', 'venue', 'replied'],
        },
      },
      expect.objectContaining({ returnDocument: 'after', runValidators: true }),
    );
  });

  it('copies the signals rather than storing the caller\'s array', async () => {
    const exec = vi.fn().mockResolvedValue({ _id: 'conv-1' });
    mocks.findOneAndUpdate.mockReturnValue({ exec });
    const signals = ['replied'];

    await updateLeadScore({ conversationId: 'conv-1', organizationId, score: 20, band: 'cold', signals });

    const written = (mocks.findOneAndUpdate.mock.calls[0]?.[1] as { $set: { leadScoreSignals: string[] } })
      .$set.leadScoreSignals;

    expect(written).toEqual(['replied']);
    expect(written).not.toBe(signals);
  });
});

describe('claimHotLeadAlert', () => {
  it('only claims a conversation whose hot alert has never been sent', async () => {
    const exec = vi.fn().mockResolvedValue({ _id: 'conv-1' });
    mocks.findOneAndUpdate.mockReturnValue({ exec });
    const now = new Date('2026-08-25T03:40:00.000Z');

    await claimHotLeadAlert({ conversationId: 'conv-1', organizationId, now });

    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'conv-1', organizationId, leadScoreHotAlertSentAt: null },
      { $set: { leadScoreHotAlertSentAt: now } },
      expect.objectContaining({ returnDocument: 'after' }),
    );
  });

  it('returns null when it has already been claimed - a score oscillating around 80 stays quiet', async () => {
    const exec = vi.fn().mockResolvedValue(null);
    mocks.findOneAndUpdate.mockReturnValue({ exec });

    await expect(
      claimHotLeadAlert({ conversationId: 'conv-1', organizationId }),
    ).resolves.toBeNull();
  });
});

// --------------------------------------------------------------------------
// The event date: the one fact this business's whole follow-up cadence turns on. Lifted out of
// the `aiFacts` blob into a typed column so it can be queried and compared.
// --------------------------------------------------------------------------
describe('applyEventDateFromFacts', () => {
  const now = new Date('2026-06-15T09:30:00.000Z');

  it('writes the parsed date from a form fact', async () => {
    const exec = vi.fn().mockResolvedValue({ _id: 'conv-1' });
    mocks.findOneAndUpdate.mockReturnValue({ exec });

    await applyEventDateFromFacts({
      conversationId: 'conv-1',
      organizationId,
      facts: { event_date: '12/09/2026', city: 'Bangalore' },
      now,
    });

    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'conv-1', organizationId },
      { $set: { eventDate: new Date('2026-09-12T00:00:00.000Z') } },
      expect.objectContaining({ returnDocument: 'after' }),
    );
  });

  it('writes nothing at all when the answer is not a date', async () => {
    await expect(
      applyEventDateFromFacts({
        conversationId: 'conv-1',
        organizationId,
        facts: { event_date: 'not decided yet' },
        now,
      }),
    ).resolves.toBeNull();

    // An unreadable answer must never clear a date somebody already gave us.
    expect(mocks.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('writes nothing when the facts carry no date key', async () => {
    await applyEventDateFromFacts({
      conversationId: 'conv-1',
      organizationId,
      facts: { city: 'Bangalore' },
      now,
    });

    expect(mocks.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('mergeConversationAiContext — who wins on a key both sides have', () => {
  const mergeOperands = async (
    facts: Record<string, unknown>,
    factsPrecedence?: string,
  ): Promise<unknown[]> => {
    mocks.findOneAndUpdate.mockReturnValueOnce({
      exec: vi.fn().mockResolvedValue({ _id: 'conv-1', aiFacts: {} }),
    });

    await mergeConversationAiContext({
      conversationId: 'conv-1',
      organizationId,
      facts,
      factsPrecedence: factsPrecedence as never,
    });

    const pipeline = mocks.findOneAndUpdate.mock.calls[0]![1] as { $set: Record<string, unknown> }[];

    return (pipeline[0]!.$set.aiFacts as { $mergeObjects: unknown[] }).$mergeObjects;
  };

  it('defaults to STORED: the incoming facts go first, so nothing stored is overwritten', async () => {
    const operands = await mergeOperands({ city: 'Bangalore' });

    expect(operands).toEqual([
      { $literal: { city: 'Bangalore' } },
      { $ifNull: ['$aiFacts', {}] },
    ]);
  });

  it('puts a real incoming answer LAST under NEW_ANSWERS, so it beats a stale stored one', async () => {
    const operands = await mergeOperands(
      { event_date: '14 September 2026', city: 'Whitefield' },
      AI_FACTS_PRECEDENCE.NEW_ANSWERS,
    );

    expect(operands).toEqual([
      { $literal: {} },
      { $ifNull: ['$aiFacts', {}] },
      { $literal: { event_date: '14 September 2026', city: 'Whitefield' } },
    ]);
  });

  it('keeps an incoming "not decided yet" first, so it fills a gap but erases nothing', async () => {
    // The AI still needs to read its own "not decided yet" back next turn to know it already
    // asked - it just must never overwrite the date the lead gave last week.
    const operands = await mergeOperands(
      { event_date: 'not decided yet', city: 'Whitefield' },
      AI_FACTS_PRECEDENCE.NEW_ANSWERS,
    );

    expect(operands).toEqual([
      { $literal: { event_date: 'not decided yet' } },
      { $ifNull: ['$aiFacts', {}] },
      { $literal: { city: 'Whitefield' } },
    ]);
  });

  it('drops keys Mongo cannot store, whichever precedence is asked for', async () => {
    const operands = await mergeOperands(
      { '$bad': 'x', 'has.dot': 'y', city: 'Whitefield' },
      AI_FACTS_PRECEDENCE.NEW_ANSWERS,
    );

    expect(operands[2]).toEqual({ $literal: { city: 'Whitefield' } });
  });

  it('writes nothing at all when every incoming fact is unstorable', async () => {
    const exec = vi.fn().mockResolvedValue(null);
    mocks.findOne.mockReturnValue({ exec });

    await mergeConversationAiContext({
      conversationId: 'conv-1',
      organizationId,
      facts: { '$bad': 'x' },
      factsPrecedence: AI_FACTS_PRECEDENCE.NEW_ANSWERS,
    });

    expect(mocks.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.findOne).toHaveBeenCalled();
  });
});

describe('mergeConversationAiContext — the event date it derives', () => {
  const now = new Date('2026-06-15T09:30:00.000Z');

  it('sets eventDate from the MERGED facts after writing an imported form’s answers', async () => {
    // First call: the merge pipeline, answering with the merged document. Second: the derived
    // eventDate write, which reads that document's facts rather than the incoming ones.
    mocks.findOneAndUpdate
      .mockReturnValueOnce({
        exec: vi.fn().mockResolvedValue({
          _id: 'conv-1',
          aiFacts: { event_date: '12 September 2026', city: 'Bangalore' },
        }),
      })
      .mockReturnValueOnce({
        exec: vi.fn().mockResolvedValue({
          _id: 'conv-1',
          eventDate: new Date('2026-09-12T00:00:00.000Z'),
        }),
      });

    const result = await mergeConversationAiContext({
      conversationId: 'conv-1',
      organizationId,
      facts: { event_date: '12 September 2026', city: 'Bangalore' },
      category: 'event_photography',
      now,
    });

    expect(mocks.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(mocks.findOneAndUpdate.mock.calls[1]![1]).toEqual({
      $set: { eventDate: new Date('2026-09-12T00:00:00.000Z') },
    });
    expect(result).toEqual(
      expect.objectContaining({ eventDate: new Date('2026-09-12T00:00:00.000Z') }),
    );
  });

  it('leaves the conversation exactly as the merge left it when no date can be read', async () => {
    const merged = { _id: 'conv-1', aiFacts: { event_date: 'next Saturday' } };
    mocks.findOneAndUpdate.mockReturnValueOnce({
      exec: vi.fn().mockResolvedValue(merged),
    });

    const result = await mergeConversationAiContext({
      conversationId: 'conv-1',
      organizationId,
      facts: { event_date: 'next Saturday' },
      now,
    });

    expect(mocks.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(result).toBe(merged);
  });
});

describe('findConversationsWithUpcomingEvents', () => {
  const createFindChain = (result: unknown[]) => {
    const exec = vi.fn().mockResolvedValue(result);
    const limit = vi.fn().mockReturnValue({ exec });
    const sort = vi.fn().mockReturnValue({ limit });
    return { sort, limit, exec };
  };

  const from = new Date('2026-09-11T09:00:00.000Z');
  const to = new Date('2026-09-12T09:00:00.000Z');

  it('only returns won conversations with an event in the window that has not been reminded about', async () => {
    const chain = createFindChain([]);
    mocks.find.mockReturnValue(chain);

    await findConversationsWithUpcomingEvents({ organizationId, from, to });

    expect(mocks.find).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: 'won',
        eventDate: { $gt: from, $lte: to },
        eventReminderSentAt: null,
        organizationId,
      }),
    );
    expect(chain.sort).toHaveBeenCalledWith({ _id: 1 });
    expect(chain.limit).toHaveBeenCalledWith(200);
  });

  it('omits organizationId when sweeping across every organization, and pages by _id', async () => {
    const chain = createFindChain([]);
    mocks.find.mockReturnValue(chain);

    await findConversationsWithUpcomingEvents({ from, to, afterId: 'conv-50' });

    const filter = mocks.find.mock.calls[0]![0] as Record<string, unknown>;
    expect(filter.organizationId).toBeUndefined();
    expect(filter._id).toEqual({ $gt: 'conv-50' });
  });
});

describe('claimEventReminder', () => {
  it('only claims a booking whose reminder has never been sent', async () => {
    const exec = vi.fn().mockResolvedValue({ _id: 'conv-1' });
    mocks.findOneAndUpdate.mockReturnValue({ exec });
    const now = new Date('2026-09-11T12:00:00.000Z');

    await claimEventReminder({ conversationId: 'conv-1', organizationId, now });

    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'conv-1', organizationId, eventReminderSentAt: null },
      { $set: { eventReminderSentAt: now } },
      expect.objectContaining({ returnDocument: 'after' }),
    );
  });

  it('returns null when another sweep already claimed it', async () => {
    const exec = vi.fn().mockResolvedValue(null);
    mocks.findOneAndUpdate.mockReturnValue({ exec });

    await expect(
      claimEventReminder({ conversationId: 'conv-1', organizationId }),
    ).resolves.toBeNull();
  });
});

describe('releaseEventReminderClaim', () => {
  it('hands the claim back so a failed send is retried rather than lost', async () => {
    const exec = vi.fn().mockResolvedValue({ _id: 'conv-1', eventReminderSentAt: null });
    mocks.findOneAndUpdate.mockReturnValue({ exec });

    await releaseEventReminderClaim({ conversationId: 'conv-1', organizationId });

    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'conv-1', organizationId },
      { $set: { eventReminderSentAt: null } },
      expect.objectContaining({ returnDocument: 'after' }),
    );
  });
});

// --------------------------------------------------------------------------
// The owner's catch-up read. What matters here is that the summary and its staleness clock are
// written in one $set: a count that could be updated without the text it describes would let a
// stale summary claim to be current.
// --------------------------------------------------------------------------
describe('updateConversationSummary', () => {
  const summary = {
    headline: 'Riya wants candid wedding photography in Pune on 14 Feb.',
    whatTheyAskedFor: 'Two days of candid coverage.',
    whereItStands: 'We quoted the two-photographer option; she said she would check.',
    openQuestions: ['Is 14 Feb confirmed?'],
    suggestedNextStep: 'Ask whether 14 Feb is fixed.',
  };

  it('writes the summary, the time and the count it was read from together', async () => {
    const exec = vi.fn().mockResolvedValue({ _id: 'conv-1' });
    mocks.findOneAndUpdate.mockReturnValue({ exec });
    const generatedAt = new Date('2026-08-31T09:00:00.000Z');

    await updateConversationSummary({
      conversationId: 'conv-1',
      organizationId,
      summary,
      messageCount: 12,
      generatedAt,
    });

    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'conv-1', organizationId },
      {
        $set: {
          aiSummary: summary,
          aiSummaryGeneratedAt: generatedAt,
          aiSummaryMessageCount: 12,
        },
      },
      expect.objectContaining({ returnDocument: 'after', runValidators: true }),
    );
  });

  it('is organization-scoped - a summary can never be written across a tenant boundary', async () => {
    const exec = vi.fn().mockResolvedValue(null);
    mocks.findOneAndUpdate.mockReturnValue({ exec });

    await expect(
      updateConversationSummary({
        conversationId: 'conv-1',
        organizationId: 'someone-else',
        summary,
        messageCount: 1,
      }),
    ).resolves.toBeNull();

    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'someone-else' }),
      expect.anything(),
      expect.anything(),
    );
  });
});

describe('lead qualification transitions', () => {
  const NOW = new Date('2026-10-13T06:15:00.000Z');

  describe('confirmLeadQualification', () => {
    it('is atomic: "not already confirmed" is part of the FILTER, not a prior read', async () => {
      const exec = vi.fn().mockResolvedValue({ _id: 'conv-1' });
      mocks.findOneAndUpdate.mockReturnValue({ exec });

      await confirmLeadQualification({
        conversationId: 'conv-1',
        organizationId: 'org-1',
        now: NOW,
      });

      // Two deliveries completing at once, or a retried send, must not produce conflicting
      // transitions or a second leadQualifiedAt. Checking in JavaScript first would allow both.
      expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: 'conv-1',
          organizationId: 'org-1',
          leadQualificationStatus: { $ne: 'confirmed' },
        }),
        expect.objectContaining({
          $set: expect.objectContaining({
            leadQualificationStatus: 'confirmed',
            leadQualifiedAt: NOW,
            leadQualificationSource: 'ai_reply_sent',
          }),
        }),
        expect.anything(),
      );
    });

    it('loses the race quietly when another caller already confirmed it', async () => {
      const exec = vi.fn().mockResolvedValue(null);
      mocks.findOneAndUpdate.mockReturnValue({ exec });

      await expect(
        confirmLeadQualification({ conversationId: 'conv-1', organizationId: 'org-1' }),
      ).resolves.toBeNull();
    });

    it('promotes a previously rejected conversation', async () => {
      const exec = vi.fn().mockResolvedValue({ _id: 'conv-1' });
      mocks.findOneAndUpdate.mockReturnValue({ exec });

      await confirmLeadQualification({ conversationId: 'conv-1', organizationId: 'org-1' });

      // The filter excludes only `confirmed`, so `rejected` is promotable. A thread the
      // classifier once wrote off can ask a real question later, and when that reply lands it
      // IS an established lead.
      const [filter] = mocks.findOneAndUpdate.mock.calls.at(-1)!;
      expect(filter.leadQualificationStatus).toEqual({ $ne: 'confirmed' });
    });

    it('is organization-scoped', async () => {
      const exec = vi.fn().mockResolvedValue(null);
      mocks.findOneAndUpdate.mockReturnValue({ exec });

      await confirmLeadQualification({ conversationId: 'conv-1', organizationId: 'someone-else' });

      expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: 'someone-else' }),
        expect.anything(),
        expect.anything(),
      );
    });
  });

  describe('rejectLeadQualification', () => {
    it('can only move a conversation that is still unknown', async () => {
      const exec = vi.fn().mockResolvedValue(null);
      mocks.findOneAndUpdate.mockReturnValue({ exec });

      await rejectLeadQualification({
        conversationId: 'conv-1',
        organizationId: 'org-1',
        now: NOW,
      });

      // THE GUARD THAT MATTERS. An invoice forwarded into a live sale must not end the sale, so
      // a confirmed conversation can never be demoted by a later message looking like noise.
      expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ leadQualificationStatus: 'unknown' }),
        expect.objectContaining({
          $set: expect.objectContaining({
            leadQualificationStatus: 'rejected',
            leadQualificationSource: 'classifier_non_lead',
          }),
        }),
        expect.anything(),
      );
    });
  });
});

describe('markConversationCold cannot affect lead temperature', () => {
  it('writes only automation fields - no band, no timestamp, no temperature', async () => {
    const exec = vi.fn().mockResolvedValue({ _id: 'conv-1' });
    mocks.findOneAndUpdate.mockReturnValue({ exec });

    await markConversationCold({
      conversationId: 'conv-1',
      organizationId: 'org-1',
      pausedReason: 'no reply after the full nurture cadence',
    });

    // THE INVARIANT THAT KEEPS THE TWO CONCEPTS APART. The sweep's "cold" means "stop
    // nurturing this one"; the inbox's "Cold" means "they have not written in over a day".
    // They share a word and nothing else, and temperature is derived from lastInboundAt on
    // read - so the sweep has nothing to overwrite and cannot race ingestion. If a future edit
    // makes this write a band or a timestamp, those two meanings merge again and this fails.
    const [, update] = mocks.findOneAndUpdate.mock.calls.at(-1)!;
    const written = Object.keys((update as { $set: Record<string, unknown> }).$set);

    expect(written.sort()).toEqual(['aiAutomationEnabled', 'aiAutomationPausedReason']);
  });

  it('only turns automation off, never changes how warm the lead looks', async () => {
    const exec = vi.fn().mockResolvedValue({ _id: 'conv-1' });
    mocks.findOneAndUpdate.mockReturnValue({ exec });

    await markConversationCold({
      conversationId: 'conv-1',
      organizationId: 'org-1',
      pausedReason: 'the event has passed',
    });

    const [, update] = mocks.findOneAndUpdate.mock.calls.at(-1)!;
    expect((update as { $set: Record<string, unknown> }).$set.aiAutomationEnabled).toBe(false);
  });
});


/**
 * The silence sequence restarts when the customer speaks.
 *
 * This is the invalidation rule for the whole follow-up feature, and it lives in one line of a
 * `$set` rather than in a scheduler - which is the point: it happens atomically with the
 * timestamp the schedule is anchored on, so a sweep can never read a new anchor beside a stale
 * step. The failure it prevents is the quiet one: the lead writes in, and because the step
 * carried over from the previous sequence the next nudge is owed days later instead of hours.
 */
describe('updateConversationPreview and the nurture step', () => {
  const callArgs = () => mocks.findOneAndUpdate.mock.calls[0];

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findOneAndUpdate.mockReturnValue({ exec: vi.fn().mockResolvedValue({}) });
  });

  it('resets the step to 0 when the customer writes', async () => {
    await updateConversationPreview({
      conversationId: 'conv-1',
      organizationId: 'org-1',
      lastInboundAt: new Date('2026-10-21T09:00:00.000Z'),
    });

    expect(callArgs()?.[1]?.$set).toMatchObject({ nurtureStep: 0 });
  });

  it('leaves the step ALONE on our own outbound', async () => {
    // The nudge itself goes through this call. If an outbound reset the step, every nudge
    // would re-arm the sequence it had just advanced and the cadence would never progress.
    await updateConversationPreview({
      conversationId: 'conv-1',
      organizationId: 'org-1',
      lastOutboundAt: new Date('2026-10-21T09:05:00.000Z'),
    });

    expect(callArgs()?.[1]?.$set ?? {}).not.toHaveProperty('nurtureStep');
  });

  it('is scoped to the organization', async () => {
    await updateConversationPreview({
      conversationId: 'conv-1',
      organizationId: 'org-1',
      lastInboundAt: new Date('2026-10-21T09:00:00.000Z'),
    });

    expect(callArgs()?.[0]).toMatchObject({ organizationId: 'org-1' });
  });
});

/**
 * The Leads screen's search box, as a database filter.
 *
 * WHY THIS IS A SERVER-SIDE FILTER AT ALL. The inbox's existing box searches only the page it
 * has already loaded - it literally says "Search loaded leads" - so lead fifty-one is
 * unfindable by name. These tests pin the three properties that make the server-side version
 * trustworthy: it narrows rather than replaces the other filters, it cannot be turned into a
 * regex by whatever somebody types, and an empty box is not a filter.
 */
describe('listConversations search', () => {
  const createFindChain = (result: unknown[] = []) => {
    const exec = vi.fn().mockResolvedValue(result);
    const limit = vi.fn().mockReturnValue({ exec });
    const skip = vi.fn().mockReturnValue({ limit });
    const sort = vi.fn().mockReturnValue({ skip });
    return { sort, skip, limit, exec };
  };

  /** The `$and` clauses the call ended up building, or [] when it built none. */
  const andClauses = (): Record<string, unknown>[] =>
    (mocks.find.mock.calls[0]?.[0]?.$and ?? []) as Record<string, unknown>[];

  it('matches the display name case-insensitively', async () => {
    mocks.find.mockReturnValue(createFindChain());

    await listConversations({ organizationId, search: 'priya' });

    expect(andClauses()).toContainEqual({
      displayName: { $regex: 'priya', $options: 'i' },
    });
  });

  it('ESCAPES REGEX METACHARACTERS instead of running them', async () => {
    // Unescaped, `.*` matches every lead in the organisation and `(((` throws an invalid-regex
    // error straight from the driver. Both are reachable by typing into a search box.
    mocks.find.mockReturnValue(createFindChain());

    await listConversations({ organizationId, search: '.*' });

    expect(andClauses()).toContainEqual({
      displayName: { $regex: '\\.\\*', $options: 'i' },
    });
  });

  it('NARROWS the other filters rather than replacing them', async () => {
    // "Priya, among the contacted leads" has to mean both. Assigning instead of ANDing would
    // silently drop whichever was applied first.
    mocks.find.mockReturnValue(createFindChain());

    await listConversations({ organizationId, stage: 'contacted', search: 'priya' });

    const filter = mocks.find.mock.calls[0]?.[0] as Record<string, unknown>;

    expect(filter.stage).toBe('contacted');
    expect(andClauses()).toContainEqual({
      displayName: { $regex: 'priya', $options: 'i' },
    });
  });

  it('treats an ALL-WHITESPACE box as no search at all', async () => {
    // An empty pattern matches every row, which on screen is indistinguishable from the search
    // having silently failed.
    mocks.find.mockReturnValue(createFindChain());

    await listConversations({ organizationId, search: '   ' });

    expect(andClauses()).toHaveLength(0);
  });

  it('applies no search filter when none was asked for', async () => {
    mocks.find.mockReturnValue(createFindChain());

    await listConversations({ organizationId });

    expect(andClauses()).toHaveLength(0);
  });
});

/**
 * The per-lead nurture switch, as a database filter.
 *
 * ENFORCED IN THE QUERY, not in the sweep's loop, which is what makes "off" immediate: a
 * disabled lead is never read, never claimed and never stepped. There are no pre-queued nurture
 * messages in this design - every send is decided at sweep time - so excluding the row IS the
 * cancellation.
 */
describe('findNurturableConversations and the per-lead switch', () => {
  const createFindChain = (result: unknown[] = []) => {
    const exec = vi.fn().mockResolvedValue(result);
    const limit = vi.fn().mockReturnValue({ exec });
    const sort = vi.fn().mockReturnValue({ limit });
    return { sort, limit, exec };
  };

  const filterUsed = (): Record<string, unknown> =>
    (mocks.find.mock.calls[0]?.[0] ?? {}) as Record<string, unknown>;

  it('EXCLUDES A LEAD WHOSE OWNER TURNED CHASING OFF', () => {
    mocks.find.mockReturnValue(createFindChain());

    findNurturableConversations({ organizationId });

    expect(filterUsed().nurtureEnabled).toEqual({ $ne: false });
  });

  it('INCLUDES CONVERSATIONS WRITTEN BEFORE THE FIELD EXISTED', () => {
    // `$ne: false` rather than `true` on purpose: an older row has no `nurtureEnabled` key at
    // all, and matching on `true` would silently drop every one of them - a feature that
    // quietly stops nurturing the entire existing database.
    mocks.find.mockReturnValue(createFindChain());

    findNurturableConversations({ organizationId });

    expect(filterUsed().nurtureEnabled).not.toBe(true);
  });

  it('keeps every existing safety rule alongside it', () => {
    // The switch narrows; it must not have replaced anything.
    mocks.find.mockReturnValue(createFindChain());

    findNurturableConversations({ organizationId });

    const filter = filterUsed();

    expect(filter.aiAutomationEnabled).toBe(true);
    expect(filter.optedOutAt).toBeNull();
    expect(filter.salesRejectedAt).toBeNull();
  });
});
