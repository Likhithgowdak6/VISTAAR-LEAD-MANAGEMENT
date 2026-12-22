import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../config/env.js', () => ({ env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' } }));

const { createOwnerPhoneMessageService } = await import('./owner-phone-message.service.js');

const NOW = new Date('2026-12-22T06:00:00.000Z');
const typedAt = new Date('2026-12-22T05:58:00.000Z');

const deps = {
  findMessageByProviderId: vi.fn(),
  createOutboundMessageRecord: vi.fn(),
  updateConversationPreview: vi.fn(),
  recordOutboundDeliveryOutcome: vi.fn(),
  logger: { error: vi.fn() },
};
const service = createOwnerPhoneMessageService({ ...deps, now: () => NOW } as never);

const record = (message: Record<string, unknown> = {}, conversation: Record<string, unknown> = {}) =>
  service.record({
    organizationId: 'org-1',
    whatsappAccountId: 'account-1',
    conversation: { _id: 'conv-1', contactId: 'contact-1', lastMessageAt: null, lastOutboundAt: null, ...conversation } as never,
    inboundMessage: {
      messageId: 'PHONE-1',
      text: 'Yes, 15 December is free',
      timestamp: typedAt.getTime() / 1000,
      ...message,
    } as never,
  });

beforeEach(() => {
  vi.resetAllMocks();
});

describe('a reply the owner types on their own phone', () => {
  it('is kept as a sent message from a person, at the time it was typed', async () => {
    await expect(record()).resolves.toBe(true);

    expect(deps.createOutboundMessageRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-1',
        contactId: 'contact-1',
        providerMessageId: 'PHONE-1',
        body: 'Yes, 15 December is free',
        status: 'sent',
        authoredBy: 'human',
        sentAt: typedAt,
      }),
    );
    // What the inbox shows, and what the next follow-up is timed from.
    expect(deps.updateConversationPreview).toHaveBeenCalledWith({
      conversationId: 'conv-1',
      organizationId: 'org-1',
      lastMessageAt: typedAt,
      lastMessagePreview: 'Yes, 15 December is free',
      lastOutboundAt: typedAt,
    });
  });

  it('delivered late, does not push the conversation back in time', async () => {
    await record({}, { lastMessageAt: NOW, lastOutboundAt: NOW });

    expect(deps.updateConversationPreview).toHaveBeenCalledWith({ conversationId: 'conv-1', organizationId: 'org-1' });
  });

  it.each([{ text: '' }, { text: '   ' }, { messageId: null }])('keeps nothing for %j', async (message) => {
    await expect(record(message)).resolves.toBe(false);
    expect(deps.createOutboundMessageRecord).not.toHaveBeenCalled();
  });

  it('is kept once however often it is delivered', async () => {
    deps.createOutboundMessageRecord.mockRejectedValue(Object.assign(new Error('E11000'), { code: 11000 }));

    await expect(record()).resolves.toBe(false);
    expect(deps.updateConversationPreview).not.toHaveBeenCalled();
    expect(deps.logger.error).not.toHaveBeenCalled();
  });

  it('never throws, and never logs what was written', async () => {
    deps.createOutboundMessageRecord.mockRejectedValue(new Error('mongo down'));

    await expect(record()).resolves.toBe(false);
    expect(JSON.stringify(deps.logger.error.mock.calls)).not.toContain('December');
  });

  it('recognises a message already in the thread', async () => {
    const lookup = { organizationId: 'org-1', whatsappAccountId: 'account-1' };
    deps.findMessageByProviderId.mockResolvedValueOnce({ _id: 'm' }).mockResolvedValueOnce(null);

    await expect(service.isStored({ ...lookup, providerMessageId: 'A' })).resolves.toBe(true);
    await expect(service.isStored({ ...lookup, providerMessageId: 'B' })).resolves.toBe(false);
    await expect(service.isStored({ ...lookup, providerMessageId: null })).resolves.toBe(false);
  });
});
