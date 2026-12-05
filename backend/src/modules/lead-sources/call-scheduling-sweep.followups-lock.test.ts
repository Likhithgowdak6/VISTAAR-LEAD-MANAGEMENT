/**
 * The call-scheduling chase while Follow-ups is locked: the owner still gets the "call them
 * today" reminder, but the AI does not send the customer the no-response message. Every
 * collaborator is injected; nothing reaches Mongo or WhatsApp.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config/env.js', () => ({
  env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
}));

const { createCallSchedulingSweepService } = await import('./call-scheduling-sweep.service.js');

const SENT_AT = new Date('2026-10-16T11:00:00.000Z');
const NOW = new Date('2026-10-16T12:00:00.000Z');

const attempt = (overrides: Record<string, unknown> = {}) => ({
  _id: 'attempt-1',
  organizationId: 'org-1',
  conversationId: 'conv-1',
  whatsappAccountId: 'account-1',
  initialMessageId: 'msg-greeting',
  sentAt: SENT_AT,
  status: 'waiting',
  ownerReminderTaskId: null,
  followUpMessageId: null,
  attempts: 1,
  claimToken: 'token-1',
  lastError: null,
  ...overrides,
});

const harness = (featureEnabled?: ReturnType<typeof vi.fn>, rows = [attempt()]) => {
  const queue = [...rows];
  const deps = {
    claimDueCallSchedulingAttempt: vi.fn(async () => queue.shift() ?? null),
    claimFollowUpSend: vi.fn(async () => ({ _id: 'attempt-1' })),
    releaseFollowUpSendClaim: vi.fn(async () => null),
    recordCallSchedulingAction: vi.fn(async () => null),
    settleCallSchedulingAttempt: vi.fn(async (_p?: unknown) => null),
    releaseCallSchedulingClaim: vi.fn(async () => null),
    findConversationById: vi.fn(async () => ({ _id: 'conv-1', lastInboundAt: null })),
    createFollowUpTask: vi.fn(async () => ({ _id: 'task-1' })),
    getOwnerActor: vi.fn(async () => ({ actor: { _id: 'owner-1' } })),
    getAiSystemUser: vi.fn(async () => ({ _id: 'ai-user' })),
    enqueueOutboundMessage: vi.fn(async (_p?: unknown) => ({ _id: 'msg-followup' })),
    logger: { info: vi.fn(), error: vi.fn() },
  };
  const service = createCallSchedulingSweepService({
    ...(deps as unknown as Record<string, never>),
    ...(featureEnabled ? { featureEnabled: featureEnabled as never } : {}),
    now: () => NOW,
  });
  return { service, ...deps };
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('call-scheduling chase under a Follow-ups lock', () => {
  it('keeps the owner reminder but does not message the customer', async () => {
    const featureEnabled = vi.fn().mockResolvedValue(false);
    const h = harness(featureEnabled);

    const result = await h.service.sweepOnce({});

    expect(featureEnabled).toHaveBeenCalledWith('org-1', 'ai_followups');
    expect(h.createFollowUpTask).toHaveBeenCalledTimes(1);
    expect(h.claimFollowUpSend).not.toHaveBeenCalled();
    expect(h.enqueueOutboundMessage).not.toHaveBeenCalled();
    // Settled, not held for an unlock: "we will call you today" days later would be wrong.
    expect(h.settleCallSchedulingAttempt).toHaveBeenCalledTimes(1);
    expect(h.settleCallSchedulingAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        attemptId: 'attempt-1',
        status: 'completed',
        lastError: expect.stringContaining('feature_locked:ai_followups'),
      }),
    );
    expect(result).toMatchObject({ remindersCreated: 1, followUpsQueued: 0, retrying: 0 });
  });

  it('sends the chase as before when Follow-ups is on', async () => {
    const featureEnabled = vi.fn().mockResolvedValue(true);
    const h = harness(featureEnabled);

    const result = await h.service.sweepOnce({});

    expect(h.enqueueOutboundMessage).toHaveBeenCalledTimes(1);
    expect(h.enqueueOutboundMessage).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'call-scheduling:msg-greeting:no-response-followup' }),
    );
    expect(result).toMatchObject({ remindersCreated: 1, followUpsQueued: 1 });
  });

  it('sends nothing to the customer when the entitlement read fails, and retries later', async () => {
    const featureEnabled = vi.fn().mockRejectedValue(new Error('mongo down'));
    const h = harness(featureEnabled);

    const result = await h.service.sweepOnce({});

    expect(h.enqueueOutboundMessage).not.toHaveBeenCalled();
    expect(h.releaseCallSchedulingClaim).toHaveBeenCalledTimes(1);
    expect(h.settleCallSchedulingAttempt).not.toHaveBeenCalled();
    expect(result).toMatchObject({ retrying: 1, followUpsQueued: 0 });
  });

  it('does not re-read the entitlement when the chase was already queued on an earlier pass', async () => {
    const featureEnabled = vi.fn().mockResolvedValue(false);
    const h = harness(featureEnabled, [attempt({ ownerReminderTaskId: 'task-0', followUpMessageId: 'msg-0' })]);

    await h.service.sweepOnce({});

    expect(featureEnabled).not.toHaveBeenCalled();
    expect(h.settleCallSchedulingAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'completed' }),
    );
  });
});
