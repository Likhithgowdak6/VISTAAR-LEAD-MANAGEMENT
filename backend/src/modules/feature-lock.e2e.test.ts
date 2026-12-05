/**
 * Follow-ups locked in Admin, then unlocked - the Node auto-greet sweep, the promise sweep and the
 * outbound delivery gate driven together against one in-memory workspace.
 *
 * One switch (the mocked feature-access resolver) feeds all three checkpoints the way production
 * wires them: the sweeps get `workspaceFeatureEnabled` as their `featureEnabled` dependency (as
 * auto-greet-runner.ts and promise-follow-up.runner.ts pass it), and the delivery service uses
 * `defaultDeliveryFeatureGate`, which imports the same resolver. The store honours the repository
 * contract (due filters, $nin exclusion, compare-and-set claims, unique idempotency keys), and the
 * "brain" is a fake that meters every call, so "no AI call, no credit, no request" is counted.
 * Nothing here reaches Mongo, Redis, an AI provider or WhatsApp.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config/env.js', () => ({
  env: {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    WHATSAPP_TRACE_ENABLED: false,
    WHATSAPP_OUTBOUND_MAX_ATTEMPTS: 3,
    WHATSAPP_OUTBOUND_LEASE_MS: 120000,
    WHATSAPP_MAX_OUTBOUND_PER_MINUTE: 5,
    WHATSAPP_SEND_TEXT_POC_ENABLED: true,
    WHATSAPP_TEST_ALLOWED_NUMBERS: '',
    WHATSAPP_QUIET_HOURS_START: 0,
    WHATSAPP_QUIET_HOURS_END: 0,
    WHATSAPP_BUSINESS_TIMEZONE: 'Asia/Kolkata',
    NURTURE_STALE_AFTER_MS: 1_800_000,
  },
}));

vi.mock('../config/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../config/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('./whatsapp/automation/quiet-hours.js', () => ({
  isWithinQuietHours: vi.fn(() => false),
  nextAllowedSendTime: vi.fn(() => new Date('2026-12-05T02:00:00.000Z')),
}));

vi.mock('./organizations/feature-access.service.js', () => ({
  workspaceFeatureEnabled: vi.fn(),
}));

const { createAutoGreetSweepService, LEAD_AUTO_GREET_MAX_LATENESS_MS } = await import(
  './ai-brain/auto-greet-sweep.service.js'
);
const { createPromiseFollowUpService, PROMISE_MAX_LATENESS_MS } = await import(
  './followups/promise-follow-up.service.js'
);
const { createOutboundDeliveryService, defaultDeliveryFeatureGate } = await import(
  './whatsapp/delivery/outbound-delivery.service.js'
);
const { AUTO_GREET_KEY_PREFIX } = await import('./lead-sources/call-scheduling.service.js');
const featureAccess = await import('./organizations/feature-access.service.js');

const NOW = new Date('2026-12-05T10:00:00.000Z');
const ORG = 'org-1';
const PROMISE_KEY = 'lead-commit:msg-9';
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

type Conversation = {
  _id: { toString: () => string };
  organizationId: string;
  whatsappAccountId: string;
  contactId: string;
  stage: string;
  aiAutomationEnabled: boolean;
  aiCategory: string;
  aiFacts: Record<string, unknown>;
  optedOutAt: Date | null;
  salesRejectedAt: Date | null;
  leadSourceId: string | null;
  manualOutreachApprovedAt: Date | null;
  manualOriginNote: string | null;
  lastInboundAt: Date | null;
  autoGreetDueAt: Date | null;
  autoGreetSentAt: Date | null;
  autoGreetSkippedReason: string | null;
  promisedFollowUpAt: Date | null;
  promisedFollowUpKey: string | null;
  promisedFollowUpDirection: 'contact_lead' | 'await_lead' | null;
  promisedFollowUpQuote: string | null;
};

type QueuedMessage = {
  _id: string;
  organizationId: string;
  whatsappAccountId: string;
  conversationId: string;
  contactId: string;
  body: string;
  authoredBy: 'ai';
  idempotencyKey: string;
  status: 'queued' | 'sending' | 'sent' | 'failed_permanent';
  deliveryAttempts: number;
  lastDeliveryError?: string;
};

const id = (value: string) => ({ toString: () => value });

const conversation = (value: string, overrides: Partial<Conversation>): Conversation => ({
  _id: id(value),
  organizationId: ORG,
  whatsappAccountId: 'account-1',
  contactId: `contact-${value}`,
  stage: 'new',
  aiAutomationEnabled: true,
  aiCategory: 'event_photography',
  aiFacts: {},
  optedOutAt: null,
  salesRejectedAt: null,
  leadSourceId: null,
  manualOutreachApprovedAt: null,
  manualOriginNote: null,
  lastInboundAt: null,
  autoGreetDueAt: null,
  autoGreetSentAt: null,
  autoGreetSkippedReason: null,
  promisedFollowUpAt: null,
  promisedFollowUpKey: null,
  promisedFollowUpDirection: null,
  promisedFollowUpQuote: null,
  ...overrides,
});

/** One workspace: a form lead whose greeting is due, a lead owed a promised follow-up, and a
 * promised follow-up that was already written and queued before Admin locked the feature. */
const workspace = () => {
  const locked = new Set<string>();
  let clock = minutes(0);
  const conversations: Conversation[] = [
    conversation('greet-1', { leadSourceId: 'src-1', autoGreetDueAt: minutes(-2) }),
    conversation('promise-1', {
      stage: 'qualified',
      lastInboundAt: minutes(-20 * 60),
      promisedFollowUpAt: minutes(-2),
      promisedFollowUpKey: PROMISE_KEY,
      promisedFollowUpDirection: 'contact_lead',
      promisedFollowUpQuote: 'send me the packages at 11',
    }),
  ];
  const queue: QueuedMessage[] = [];
  const activities: Array<{ eventType: string }> = [];
  const sentOnWhatsApp: string[] = [];
  const meter = { brainCalls: [] as string[], credits: 100, monthlyRequests: 0 };
  const byId = (value: unknown) => conversations.find((c) => c._id.toString() === String(value))!;

  /** The AI provider plus metering: every call costs a credit and a monthly request. */
  const brain = (what: string) => {
    meter.brainCalls.push(what);
    meter.credits -= 1;
    meter.monthlyRequests += 1;
  };

  const enqueue = (c: Conversation, idempotencyKey: string, body: string) => {
    if (queue.some((m) => m.idempotencyKey === idempotencyKey)) {
      throw Object.assign(new Error('duplicate idempotency key'), { code: 11000 });
    }
    queue.push({
      _id: `message-${queue.length + 1}`,
      organizationId: c.organizationId,
      whatsappAccountId: c.whatsappAccountId,
      conversationId: c._id.toString(),
      contactId: c.contactId,
      body,
      authoredBy: 'ai',
      idempotencyKey,
      status: 'queued',
      deliveryAttempts: 0,
    });
  };

  enqueue(byId('promise-1'), 'promise:lead-commit:msg-3', 'As promised, the dates.');

  // The real resolver's rules for this one workspace: ai_followups requires whatsapp.
  vi.mocked(featureAccess.workspaceFeatureEnabled).mockImplementation(async (_org, key) => {
    if (locked.has('whatsapp')) return false;
    return !locked.has(String(key));
  });
  const featureEnabled = featureAccess.workspaceFeatureEnabled as unknown as (
    organizationId: unknown,
    key: 'ai_followups',
  ) => Promise<boolean>;

  const greetSweep = createAutoGreetSweepService({
    config: { LEAD_AUTO_GREET_MAX_PER_TICK: 5, LEAD_AUTO_GREET_SPACING_MS: 20000 } as never,
    featureEnabled: featureEnabled as never,
    findConversationsDueForAutoGreet: (async ({
      dueBefore,
      limit,
      excludeOrganizationIds = [],
    }: {
      dueBefore: Date;
      limit: number;
      excludeOrganizationIds?: unknown[];
    }) =>
      conversations
        .filter(
          (c) =>
            c.autoGreetDueAt !== null &&
            c.autoGreetDueAt <= dueBefore &&
            c.autoGreetSentAt === null &&
            c.optedOutAt === null &&
            !excludeOrganizationIds.map(String).includes(c.organizationId),
        )
        .sort((a, b) => a.autoGreetDueAt!.getTime() - b.autoGreetDueAt!.getTime())
        .slice(0, limit)) as never,
    claimAutoGreet: (async ({ conversationId }: { conversationId: unknown }) => {
      const c = byId(conversationId);
      if (c.autoGreetSentAt !== null) return null;
      c.autoGreetSentAt = clock;
      return c;
    }) as never,
    releaseAutoGreetClaim: (async ({ conversationId }: { conversationId: unknown }) => {
      byId(conversationId).autoGreetSentAt = null;
      return null;
    }) as never,
    markAutoGreetSkipped: (async ({ conversationId, reason }: { conversationId: unknown; reason: string }) => {
      byId(conversationId).autoGreetSkippedReason = reason;
      return null;
    }) as never,
    createActivity: (async (activity: { eventType: string }) => {
      activities.push(activity);
      return [];
    }) as never,
    findLeadSourceById: (async () => ({ name: 'Wedding enquiry form', autoGreetEnabled: true })) as never,
    // The greeting turn: one brain call, then the enqueue under the auto-greet key.
    greetImportedLead: (async ({ conversation: c }: { conversation: Conversation }) => {
      brain(`greet:${c._id.toString()}`);
      enqueue(c, `${AUTO_GREET_KEY_PREFIX}${c._id.toString()}`, 'Hi Asha, thanks for your enquiry.');
    }) as never,
    delay: async () => {},
    logger: { info: vi.fn(), error: vi.fn() },
    now: () => clock,
  });

  const promiseSweep = createPromiseFollowUpService({
    featureEnabled: featureEnabled as never,
    findDuePromisedFollowUps: (async ({ afterId, now }: { afterId?: unknown; now: Date }) =>
      afterId
        ? []
        : conversations.filter((c) => c.promisedFollowUpAt !== null && c.promisedFollowUpAt <= now)) as never,
    claimPromisedFollowUp: (async ({ conversationId, dueAt }: { conversationId: unknown; dueAt: Date }) => {
      const c = byId(conversationId);
      if (c.promisedFollowUpAt?.getTime() !== dueAt.getTime()) return null;
      const snapshot = { ...c };
      c.promisedFollowUpAt = null;
      return snapshot;
    }) as never,
    restorePromisedFollowUpClaim: (async ({
      conversationId,
      dueAt,
      key,
    }: {
      conversationId: unknown;
      dueAt: Date;
      key: string | null;
    }) => {
      const c = byId(conversationId);
      if (c.promisedFollowUpAt === null && c.promisedFollowUpKey === key) c.promisedFollowUpAt = dueAt;
      return null;
    }) as never,
    findMessagesByConversationCursor: (async () => []) as never,
    buildAiBrainContext: (async () => ({ knowledgeText: 'Packages from 50k.', styleExamples: '' })) as never,
    getOrCreateAiSystemUser: (async () => ({ _id: 'ai-user' })) as never,
    getFollowup: (async (conversationId: string) => {
      brain(`followup:${conversationId}`);
      return { message: 'As promised, here are the packages.' };
    }) as never,
    outboundMessageService: {
      enqueueOutboundMessage: (async ({
        conversation: c,
        idempotencyKey,
        body,
      }: {
        conversation: Conversation;
        idempotencyKey: string;
        body: string;
      }) => enqueue(c, idempotencyKey, body)) as never,
    },
    createActivity: (async (activity: { eventType: string }) => {
      activities.push(activity);
      return [];
    }) as never,
    logger: { error: vi.fn() },
    now: () => clock,
  });

  const delivery = createOutboundDeliveryService({
    sessionService: {
      sendTextMessage: vi.fn(async ({ to }: { to: string; text: string }) => {
        sentOnWhatsApp.push(to);
        return { providerMessageId: `wamid-${sentOnWhatsApp.length}` };
      }),
    },
    messageRepository: {
      claimNextOutboundMessage: vi.fn(async () => {
        const next = queue.find((m) => m.status === 'queued');
        if (!next) return null;
        next.status = 'sending';
        next.deliveryAttempts += 1;
        return { ...next };
      }),
      markOutboundMessageSent: vi.fn(async ({ messageId }: { messageId: string }) => {
        queue.find((m) => m._id === messageId)!.status = 'sent';
        return {};
      }),
      markOutboundMessageFailed: vi.fn(async ({ messageId, error }: { messageId: string; error: string }) => {
        const m = queue.find((row) => row._id === messageId)!;
        m.status = 'failed_permanent';
        m.lastDeliveryError = error;
        return null;
      }),
      rescheduleOutboundMessage: vi.fn(),
    } as never,
    contactRepository: {
      findContactPrivatePiiForInternalUse: vi.fn(async ({ contactId }: { contactId: string }) => ({
        phone: contactId === 'contact-greet-1' ? '919800000001' : '919800000002',
      })),
    } as never,
    findConversationById: vi.fn(async ({ conversationId }: { conversationId: unknown }) => byId(conversationId)),
    publishEvent: vi.fn().mockResolvedValue(true),
    echoGuardService: { remember: vi.fn(), isOwnMessage: vi.fn() } as never,
    confirmLeadQualification: vi.fn().mockResolvedValue({ _id: 'conv' }) as never,
    featureGate: defaultDeliveryFeatureGate,
    now: () => clock,
    logger: { error: vi.fn() },
  } as never);

  return {
    conversations,
    queue,
    activities,
    sentOnWhatsApp,
    meter,
    locked,
    byId,
    at: (date: Date) => {
      clock = date;
    },
    advance: (n: number) => {
      clock = new Date(clock.getTime() + n * 60_000);
    },
    /** One tick of each worker: the two sweeps, then the delivery worker drains the queue. */
    tick: async () => {
      await greetSweep.run();
      await promiseSweep.sweepOnce();
      for (let i = 0; i < 5; i += 1) {
        const result = (await delivery.deliverNext({ organizationId: ORG, whatsappAccountId: 'account-1' })) as {
          empty?: boolean;
        };
        if (result.empty) break;
      }
    },
    followUpMessages: () => queue.filter((m) => m.idempotencyKey !== 'promise:lead-commit:msg-3'),
  };
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Follow-ups lock and unlock across both sweeps and the delivery gate', () => {
  it('queue -> lock -> nothing -> unlock -> exactly once -> rerun nothing', async () => {
    const w = workspace();
    const greetBefore = { ...w.byId('greet-1') };
    const promiseBefore = { ...w.byId('promise-1') };

    w.locked.add('ai_followups');
    for (let i = 0; i < 3; i += 1) {
      w.advance(5);
      await w.tick();
    }

    // Locked: no AI call, no credit, no request, nothing written, nothing sent, no timeline rows.
    expect(w.meter).toEqual({ brainCalls: [], credits: 100, monthlyRequests: 0 });
    expect(w.followUpMessages()).toEqual([]);
    expect(w.sentOnWhatsApp).toEqual([]);
    expect(w.activities).toEqual([]);
    // Due fields untouched, so the normal schedule resumes from them.
    expect(w.byId('greet-1')).toEqual(greetBefore);
    expect(w.byId('promise-1')).toEqual(promiseBefore);
    // The follow-up written before the lock was refused at the final send, permanently.
    expect(w.queue[0]).toMatchObject({ status: 'failed_permanent', lastDeliveryError: 'feature_locked:ai_followups' });

    w.locked.delete('ai_followups');
    w.advance(5);
    await w.tick();

    expect(w.meter.brainCalls.sort()).toEqual(['followup:promise-1', 'greet:greet-1']);
    expect(w.meter).toMatchObject({ credits: 98, monthlyRequests: 2 });
    expect(w.followUpMessages().map((m) => [m.idempotencyKey, m.status]).sort()).toEqual([
      [`${AUTO_GREET_KEY_PREFIX}greet-1`, 'sent'],
      [`promise:${PROMISE_KEY}`, 'sent'],
    ]);
    expect(w.sentOnWhatsApp.sort()).toEqual(['919800000001', '919800000002']);
    // The message from before the lock stays failed: unlocking does not resurrect it.
    expect(w.queue[0].status).toBe('failed_permanent');

    for (let i = 0; i < 3; i += 1) {
      w.advance(5);
      await w.tick();
    }
    expect(w.meter.brainCalls).toHaveLength(2);
    expect(w.followUpMessages()).toHaveLength(2);
    expect(w.sentOnWhatsApp).toHaveLength(2);
    expect(w.meter.credits).toBe(98);
  });

  it('a WhatsApp lock stops both too, because Follow-ups needs WhatsApp', async () => {
    const w = workspace();
    w.locked.add('whatsapp');
    await w.tick();
    expect(w.meter.brainCalls).toEqual([]);
    expect(w.queue[0].lastDeliveryError).toBe('feature_locked:whatsapp');

    w.locked.delete('whatsapp');
    w.advance(5);
    await w.tick();
    await w.tick();
    expect(w.meter.brainCalls).toHaveLength(2);
    expect(w.sentOnWhatsApp).toHaveLength(2);
  });

  it('an unlock more than 12h after due closes both out without any AI call', async () => {
    const w = workspace();
    w.locked.add('ai_followups');
    await w.tick();

    w.at(new Date(NOW.getTime() + Math.max(LEAD_AUTO_GREET_MAX_LATENESS_MS, PROMISE_MAX_LATENESS_MS) + 60 * 60_000));
    w.locked.delete('ai_followups');
    await w.tick();
    await w.tick();

    expect(w.meter).toEqual({ brainCalls: [], credits: 100, monthlyRequests: 0 });
    expect(w.followUpMessages()).toEqual([]);
    expect(w.sentOnWhatsApp).toEqual([]);
    expect(w.byId('greet-1').autoGreetSkippedReason).toBe('too_late');
    expect(w.byId('promise-1').promisedFollowUpAt).toBeNull();
    expect(w.activities.map((a) => a.eventType).sort()).toEqual([
      'ai_brain.auto_greet_skipped',
      'ai_brain.promise_follow_up_skipped',
    ]);
  });
});
