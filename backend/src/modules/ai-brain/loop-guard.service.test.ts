import { beforeEach, describe, expect, it, vi } from 'vitest';

const pauseForEndlessChat = vi.fn();
const createActivity = vi.fn();
const enqueueConversationChanged = vi.fn();
const sendEscalationAlert = vi.fn();

vi.mock('../../config/env.js', () => ({ env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' } }));
vi.mock('../../config/database.js', () => ({
  runInTransaction: (command: (session: unknown) => unknown) => command('session'),
}));
vi.mock('../conversations/conversation.repository.js', () => ({ pauseForEndlessChat }));
vi.mock('../activity/activity-log.repository.js', () => ({ createActivity }));
vi.mock('../realtime/realtime-outbox.repository.js', () => ({ enqueueConversationChanged }));
vi.mock('./owner-approval-card.service.js', () => ({ sendEscalationAlert }));

const { pauseEndlessChat } = await import('./loop-guard.service.js');

const conversation = {
  _id: 'conv-1', organizationId: 'org-1', whatsappAccountId: 'account-1',
  assignedTo: null, displayName: 'Green Leaf Traders',
} as never;
const reason = 'Stopped to avoid an endless chat: the same messages keep repeating.';

beforeEach(() => vi.clearAllMocks());

describe('handing a looping chat to a person', () => {
  it('pauses the AI, records why, and tells the owner once', async () => {
    pauseForEndlessChat.mockResolvedValue({ _id: 'conv-1' });

    await expect(pauseEndlessChat({ conversation, reason, signal: 'repeating' })).resolves.toBe(true);
    expect(pauseForEndlessChat).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', organizationId: 'org-1', reason }),
    );
    expect(createActivity).toHaveBeenCalledTimes(1);
    expect(enqueueConversationChanged).toHaveBeenCalledTimes(1);
    expect(sendEscalationAlert).toHaveBeenCalledTimes(1);
    expect(sendEscalationAlert.mock.calls[0]![0].reason).toContain('turn the AI back on');
  });

  it('says nothing when somebody had already switched the AI off', async () => {
    pauseForEndlessChat.mockResolvedValue(null);

    await expect(pauseEndlessChat({ conversation, reason, signal: 'repeating' })).resolves.toBe(false);
    expect(createActivity).not.toHaveBeenCalled();
    expect(sendEscalationAlert).not.toHaveBeenCalled();
  });
});
