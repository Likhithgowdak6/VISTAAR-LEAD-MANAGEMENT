/**
 * The note that keeps the AI out of chats the owner started from their own phone: that it survives
 * the person being known by a number on the way out and by a private id on the way back, that it
 * stays inside one account, and that a Redis failure neither loses a message nor silences the AI.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../config/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

const { createPhoneStartedChatService } = await import('./phone-started-chat.service.js');

const createFakeRedisClient = () => {
  const store = new Map<string, string>();
  return {
    store,
    set: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
      return 'OK';
    }),
    mGet: vi.fn(async (keys: string[]) => keys.map((key) => store.get(key) ?? null)),
  };
};

const writtenAt = new Date('2026-12-23T10:00:00.000Z');

describe('createPhoneStartedChatService', () => {
  it('finds the chat again by either way the person is known', async () => {
    const service = createPhoneStartedChatService({ redisClient: createFakeRedisClient() as never });

    await service.remember({ accountId: 'acct-1', contactKeys: ['lid', 'phone'], writtenAt });

    for (const contactKeys of [['lid'], ['phone'], ['other', null, 'phone']]) {
      await expect(service.findStart({ accountId: 'acct-1', contactKeys })).resolves.toEqual(
        writtenAt,
      );
    }
  });

  it('knows nothing about other people or other accounts', async () => {
    const service = createPhoneStartedChatService({ redisClient: createFakeRedisClient() as never });
    await service.remember({ accountId: 'acct-1', contactKeys: ['phone'], writtenAt });

    await expect(
      service.findStart({ accountId: 'acct-1', contactKeys: ['stranger'] }),
    ).resolves.toBeNull();
    await expect(
      service.findStart({ accountId: 'acct-2', contactKeys: ['phone'] }),
    ).resolves.toBeNull();
  });

  it('forgets after a while', async () => {
    const redisClient = createFakeRedisClient();
    const service = createPhoneStartedChatService({ redisClient: redisClient as never });
    await service.remember({ accountId: 'acct-1', contactKeys: ['phone'], writtenAt });

    expect(redisClient.set).toHaveBeenCalledWith(
      expect.any(String),
      writtenAt.toISOString(),
      { EX: 90 * 24 * 60 * 60 },
    );
  });

  it('asks Redis nothing when there is nobody to ask about', async () => {
    const redisClient = createFakeRedisClient();
    const service = createPhoneStartedChatService({ redisClient: redisClient as never });

    await service.remember({ contactKeys: ['phone'] });
    await expect(service.findStart({ accountId: 'a', contactKeys: [null] })).resolves.toBeNull();
    expect(redisClient.set).not.toHaveBeenCalled();
    expect(redisClient.mGet).not.toHaveBeenCalled();
  });

  it('never throws, and an unknown chat counts as a new customer', async () => {
    const logger = { error: vi.fn() };
    const service = createPhoneStartedChatService({
      redisClient: {
        set: vi.fn().mockRejectedValue(new Error('down')),
        mGet: vi.fn().mockRejectedValue(new Error('down')),
      } as never,
      logger,
    });

    await expect(
      service.remember({ accountId: 'acct-1', contactKeys: ['phone'] }),
    ).resolves.toBeUndefined();
    await expect(
      service.findStart({ accountId: 'acct-1', contactKeys: ['phone'] }),
    ).resolves.toBeNull();
    expect(logger.error).toHaveBeenCalledTimes(2);
  });
});
