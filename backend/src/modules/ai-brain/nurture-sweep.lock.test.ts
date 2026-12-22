/**
 * Follow-ups locked while the nurture sweep is running. The per-workspace read at the top of the
 * sweep is memoised, so a lock that lands between it and the brain call is only caught by the
 * fresh re-read right before getFollowup. Every collaborator is injected; nothing reaches Mongo.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config/env.js', () => ({
  env: { LOG_LEVEL: 'silent', NODE_ENV: 'test' },
}));

const { createNurtureSweepService } = await import('./nurture-sweep.service.js');

const NOW = new Date('2026-08-25T10:00:00.000Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000);

// Same shape as nurture-sweep.service.test.ts: due for its first nudge, no event date.
const conversation = (id: string, organizationId = 'org-1') => ({
  _id: id,
  organizationId,
  whatsappAccountId: `wa-${organizationId}`,
  aiCategory: 'event_photography',
  aiFacts: {},
  nurtureStep: 0,
  createdAt: hoursAgo(24 * 14),
  lastInboundAt: hoursAgo(26),
  lastOutboundAt: hoursAgo(25),
});

const harness = (rows: unknown[]) => {
  const locked = new Set<string>();
  const conversationRepository = {
    findNurturableConversations: vi.fn().mockResolvedValueOnce(rows).mockResolvedValue([]),
    bumpNurtureStep: vi.fn().mockResolvedValue({}),
    markConversationCold: vi.fn().mockResolvedValue({}),
  };
  const outboundMessageService = { enqueueOutboundMessage: vi.fn().mockResolvedValue({ created: true }) };
  const getFollowup = vi.fn().mockResolvedValue({ message: 'Still there?' });
  const createActivity = vi.fn().mockResolvedValue(undefined);
  const featureEnabled = vi.fn(async (organizationId: unknown) => !locked.has(String(organizationId)));
  const buildAiBrainContext = vi.fn().mockResolvedValue({ knowledgeText: '', styleExamples: '' });

  const service = createNurtureSweepService({
    featureEnabled: featureEnabled as never,
    conversationRepository: conversationRepository as never,
    messageRepository: { findMessagesByConversationCursor: vi.fn().mockResolvedValue([]) } as never,
    outboundMessageService: outboundMessageService as never,
    buildAiBrainContext: buildAiBrainContext as never,
    getOrCreateAiSystemUser: vi.fn().mockResolvedValue({ _id: 'ai-user' }) as never,
    getFollowup: getFollowup as never,
    createActivity: createActivity as never,
    logger: { error: vi.fn() },
    now: () => NOW,
  });

  return {
    service, locked, featureEnabled, conversationRepository, outboundMessageService, getFollowup,
    createActivity, buildAiBrainContext,
  };
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('nurture sweep: Follow-ups locked mid-sweep', () => {
  it('re-reads the entitlement right before the brain and skips without bumping the step', async () => {
    const h = harness([conversation('c1')]);
    // Entitled at the top of the sweep; Admin locks while the context is being built.
    h.buildAiBrainContext.mockImplementation(async () => {
      h.locked.add('org-1');
      return { knowledgeText: '', styleExamples: '' };
    });

    const result = await h.service.sweepOnce();

    expect(h.featureEnabled).toHaveBeenCalledTimes(2);
    expect(h.featureEnabled).toHaveBeenLastCalledWith('org-1', 'ai_followups');
    expect(h.getFollowup).not.toHaveBeenCalled();
    expect(h.outboundMessageService.enqueueOutboundMessage).not.toHaveBeenCalled();
    expect(h.conversationRepository.bumpNurtureStep).not.toHaveBeenCalled();
    expect(h.createActivity).not.toHaveBeenCalled();
    expect(result).toMatchObject({ scanned: 1, nudged: 0, skipped: 1, failed: 0 });
  });

  it('marks the workspace locked, so its later rows are skipped without another read', async () => {
    const h = harness([conversation('c1'), conversation('c2'), conversation('other', 'org-2')]);
    h.buildAiBrainContext.mockImplementationOnce(async () => {
      h.locked.add('org-1');
      return { knowledgeText: '', styleExamples: '' };
    });

    const result = await h.service.sweepOnce();

    // org-1: the memoised read, then the fresh one that found the lock. c2 needs neither.
    // org-2: its own memoised read and fresh read, and it is still nudged.
    expect(h.featureEnabled.mock.calls.filter(([org]) => org === 'org-1')).toHaveLength(2);
    expect(h.getFollowup).toHaveBeenCalledTimes(1);
    expect(h.getFollowup).toHaveBeenCalledWith('other', expect.anything());
    expect(h.conversationRepository.bumpNurtureStep).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ scanned: 3, nudged: 1, skipped: 2, failed: 0 });
  });

  it('still nudges, with one fresh read, when nothing is locked', async () => {
    const h = harness([conversation('c1')]);

    const result = await h.service.sweepOnce();

    expect(h.featureEnabled).toHaveBeenCalledTimes(2);
    expect(h.getFollowup).toHaveBeenCalledTimes(1);
    expect(h.conversationRepository.bumpNurtureStep).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ nudged: 1, skipped: 0 });
  });
});
