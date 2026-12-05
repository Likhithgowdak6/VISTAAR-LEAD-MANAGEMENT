/**
 * The call-scheduling no-response chase is a Follow-ups send: the AI messages a lead who never
 * answered, with no owner in the loop. The final-send gate must stop it under an ai_followups
 * lock, while the other `call-scheduling:` key (the owner's reminder) is not a lead message.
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

const { defaultDeliveryFeatureGate, isAiFollowUpMessage } = await import('./outbound-delivery.service.js');
const { followUpIdempotencyKey } = await import('../../lead-sources/call-scheduling-sweep.service.js');
const featureAccess = await import('../../organizations/feature-access.service.js');

const locked = new Set<string>();
const CHASE_KEY = followUpIdempotencyKey('65f0c0ffee0000000000000a');

beforeEach(() => {
  vi.clearAllMocks();
  locked.clear();
  vi.mocked(featureAccess.workspaceFeatureEnabled).mockImplementation(
    async (_organizationId, key) => !locked.has(key),
  );
});

describe('the call-scheduling chase key', () => {
  it('is the key the sweep mints, and counts as a Follow-ups send', () => {
    expect(CHASE_KEY).toBe('call-scheduling:65f0c0ffee0000000000000a:no-response-followup');
    expect(isAiFollowUpMessage(CHASE_KEY)).toBe(true);
  });

  it.each([
    'call-scheduling:attempt-1:owner-reminder',
    'call-scheduling:',
    'ai-brain-asked:x:no-response-followup',
  ])('%s does not', (key) => {
    expect(isAiFollowUpMessage(key)).toBe(false);
  });

  it('is blocked by the delivery gate while ai_followups is locked', async () => {
    locked.add('ai_followups');

    expect(await defaultDeliveryFeatureGate({ idempotencyKey: CHASE_KEY }, 'org-1')).toBe('ai_followups');
    expect(featureAccess.workspaceFeatureEnabled).toHaveBeenCalledWith('org-1', 'ai_followups');
  });

  it('passes once unlocked', async () => {
    expect(await defaultDeliveryFeatureGate({ idempotencyKey: CHASE_KEY }, 'org-1')).toBeNull();
  });
});
