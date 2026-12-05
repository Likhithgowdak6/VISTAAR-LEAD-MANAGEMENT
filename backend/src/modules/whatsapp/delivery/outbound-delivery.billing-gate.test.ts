/**
 * A payment reminder queued before a Billing lock is not sent after it. Node delivers what crm-api
 * queues, so its final-send gate checks Billing for the same two reminder keys: the one-shot
 * booking chase and the invoice chase. Nothing else is affected by a Billing lock.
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

vi.mock('../../organizations/feature-access.service.js', () => ({
  workspaceFeatureEnabled: vi.fn(),
}));

const { defaultDeliveryFeatureGate, isPaymentReminderMessage } = await import('./outbound-delivery.service.js');
const featureAccess = await import('../../organizations/feature-access.service.js');

const locked = new Set<string>();
const PAYMENT_KEYS = [
  'payment-chase:65f0c0ffee0000000000000a',
  'invoice-payment:65f0c0ffee0000000000000b:1:0:abc123',
];

beforeEach(() => {
  vi.clearAllMocks();
  locked.clear();
  vi.mocked(featureAccess.workspaceFeatureEnabled).mockImplementation(
    async (_organizationId, key) => !locked.has(key),
  );
});

describe('payment reminders under a Billing lock', () => {
  it.each(PAYMENT_KEYS)('%s is a payment reminder and is blocked while billing is locked', async (key) => {
    locked.add('billing');

    expect(isPaymentReminderMessage(key)).toBe(true);
    expect(await defaultDeliveryFeatureGate({ idempotencyKey: key }, 'org-1')).toBe('billing');
    expect(featureAccess.workspaceFeatureEnabled).toHaveBeenCalledWith('org-1', 'billing');
  });

  it.each(PAYMENT_KEYS)('%s goes out when billing is on', async (key) => {
    expect(await defaultDeliveryFeatureGate({ idempotencyKey: key }, 'org-1')).toBeNull();
  });

  it.each(PAYMENT_KEYS)('%s still reports a WhatsApp lock first', async (key) => {
    locked.add('whatsapp');
    locked.add('billing');

    expect(await defaultDeliveryFeatureGate({ idempotencyKey: key }, 'org-1')).toBe('whatsapp');
  });

  it.each([
    'ai-brain-approved:abc',
    'nurture:conv1:2',
    'call-scheduling:attempt-1:owner-reminder',
    'payment-chaser:not-a-reminder',
    null,
  ])('a Billing lock leaves %s alone', async (key) => {
    locked.add('billing');

    expect(isPaymentReminderMessage(key)).toBe(false);
    expect(await defaultDeliveryFeatureGate({ idempotencyKey: key }, 'org-1')).toBeNull();
  });
});
