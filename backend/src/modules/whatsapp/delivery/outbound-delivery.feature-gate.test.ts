/**
 * The final-send checkpoint for Follow-ups: the production delivery gate re-reads the workspace's
 * entitlement for every queued message, so a greeting or promised follow-up that was written
 * before a lock in Admin is not delivered after it. feature-access.service is mocked because the
 * gate imports it dynamically; nothing here reaches Mongo, Redis or WhatsApp.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../config/env.js', () => ({
  env: {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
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

vi.mock('../../../config/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('../automation/quiet-hours.js', () => ({
  isWithinQuietHours: vi.fn(() => false),
  nextAllowedSendTime: vi.fn(() => new Date('2026-08-26T02:00:00.000Z')),
}));

vi.mock('../../organizations/feature-access.service.js', () => ({
  workspaceFeatureEnabled: vi.fn(),
}));

const { createOutboundDeliveryService, defaultDeliveryFeatureGate, isAiFollowUpMessage } = await import(
  './outbound-delivery.service.js'
);
const { AUTO_GREET_KEY_PREFIX } = await import('../../lead-sources/call-scheduling.service.js');
const featureAccess = await import('../../organizations/feature-access.service.js');

const locked = new Set<string>();

const PROMISE_KEY = 'promise:lead-commit:msg-9';
const GREETING_KEY = `${AUTO_GREET_KEY_PREFIX}conv-1`;
const NURTURE_KEY = 'nurture:conv-1:1760000000000:1';

beforeEach(() => {
  vi.clearAllMocks();
  locked.clear();
  vi.mocked(featureAccess.workspaceFeatureEnabled).mockImplementation(
    async (_organizationId, key) => !locked.has(key),
  );
});

describe('which messages count as Follow-ups', () => {
  it.each([NURTURE_KEY, PROMISE_KEY, GREETING_KEY])('%s is a Follow-ups send', (key) => {
    expect(isAiFollowUpMessage(key)).toBe(true);
  });

  it.each([
    // An AI reply to the lead's own message is the auto-reply feature, not Follow-ups.
    'ai-brain-asked:65f0c0ffee0000000000000a',
    'ai-brain-approved:65f0c0ffee0000000000000a',
    'owner-typed:abc',
    null,
    undefined,
  ])('%s is not', (key) => {
    expect(isAiFollowUpMessage(key)).toBe(false);
  });
});

describe('defaultDeliveryFeatureGate', () => {
  it.each([NURTURE_KEY, PROMISE_KEY, GREETING_KEY])('blocks %s while ai_followups is locked', async (key) => {
    locked.add('ai_followups');

    expect(await defaultDeliveryFeatureGate({ idempotencyKey: key }, 'org-1')).toBe('ai_followups');
    expect(featureAccess.workspaceFeatureEnabled).toHaveBeenCalledWith('org-1', 'ai_followups');
  });

  it('lets an ordinary reply through while ai_followups is locked', async () => {
    locked.add('ai_followups');

    expect(await defaultDeliveryFeatureGate({ idempotencyKey: 'ai-brain-asked:msg-1' }, 'org-1')).toBeNull();
  });

  it('blocks everything when WhatsApp itself is locked', async () => {
    locked.add('whatsapp');

    expect(await defaultDeliveryFeatureGate({ idempotencyKey: 'owner-typed:abc' }, 'org-1')).toBe('whatsapp');
  });

  it.each([NURTURE_KEY, PROMISE_KEY, GREETING_KEY])('passes %s once unlocked', async (key) => {
    expect(await defaultDeliveryFeatureGate({ idempotencyKey: key }, 'org-1')).toBeNull();
  });
});

describe('deliverNext with the production gate', () => {
  const message = (idempotencyKey: string, overrides: Record<string, unknown> = {}) => ({
    _id: 'message-1',
    organizationId: 'org-1',
    whatsappAccountId: 'account-1',
    conversationId: 'conv-1',
    contactId: 'contact-1',
    body: 'Here are the packages as promised.',
    deliveryAttempts: 1,
    authoredBy: 'ai',
    idempotencyKey,
    ...overrides,
  });

  const createHarness = () => {
    const messageRepository = {
      claimNextOutboundMessage: vi.fn(),
      markOutboundMessageSent: vi.fn().mockResolvedValue({}),
      markOutboundMessageFailed: vi.fn().mockResolvedValue(null),
      rescheduleOutboundMessage: vi.fn(),
    };
    const sessionService = {
      sendTextMessage: vi.fn().mockResolvedValue({ providerMessageId: 'wamid-1' }),
    };
    const service = createOutboundDeliveryService({
      sessionService,
      messageRepository: messageRepository as never,
      contactRepository: {
        findContactPrivatePiiForInternalUse: vi.fn().mockResolvedValue({ phone: '919999999999' }),
      } as never,
      findConversationById: vi.fn().mockResolvedValue({ aiAutomationEnabled: true, assignedTo: null }),
      hasStaffReplySince: vi.fn().mockResolvedValue(false),
      publishEvent: vi.fn().mockResolvedValue(true),
      echoGuardService: { remember: vi.fn(), isOwnMessage: vi.fn() } as never,
      confirmLeadQualification: vi.fn().mockResolvedValue({ _id: 'conv-1' }) as never,
      featureGate: defaultDeliveryFeatureGate,
      now: () => new Date('2026-08-25T10:00:00.000Z'),
      logger: { error: vi.fn() },
    } as never);

    return { service, messageRepository, sessionService };
  };

  it.each([PROMISE_KEY, GREETING_KEY])(
    'fails a queued %s permanently when Follow-ups was locked after it was written',
    async (key) => {
      const { service, messageRepository, sessionService } = createHarness();
      messageRepository.claimNextOutboundMessage.mockResolvedValue(message(key));
      locked.add('ai_followups');

      const result = await service.deliverNext({ organizationId: 'org-1', whatsappAccountId: 'account-1' });

      expect(result).toMatchObject({ delivered: false, permanent: true, reason: 'feature_locked:ai_followups' });
      expect(sessionService.sendTextMessage).not.toHaveBeenCalled();
      // Permanent, not parked: unlocking later must not deliver something written before the lock.
      expect(messageRepository.markOutboundMessageFailed).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: 'message-1', error: 'feature_locked:ai_followups', permanent: true }),
      );
      expect(messageRepository.rescheduleOutboundMessage).not.toHaveBeenCalled();
    },
  );

  it('delivers a promised follow-up exactly once while Follow-ups is unlocked', async () => {
    const { service, messageRepository, sessionService } = createHarness();
    messageRepository.claimNextOutboundMessage
      .mockResolvedValueOnce(message(PROMISE_KEY))
      .mockResolvedValue(null);

    const first = await service.deliverNext({ organizationId: 'org-1', whatsappAccountId: 'account-1' });
    await service.deliverNext({ organizationId: 'org-1', whatsappAccountId: 'account-1' });

    expect(first).toMatchObject({ delivered: true });
    expect(sessionService.sendTextMessage).toHaveBeenCalledTimes(1);
    expect(messageRepository.markOutboundMessageFailed).not.toHaveBeenCalled();
  });
});
