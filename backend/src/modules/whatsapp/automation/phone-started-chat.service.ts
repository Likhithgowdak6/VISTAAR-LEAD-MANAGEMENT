import { getRedisClient } from '../../../config/redis.js';
import { type ObjectIdLike } from '../../../types/common.js';

const DEFAULT_TTL_SECONDS = 90 * 24 * 60 * 60;

/** Shown on the conversation, next to the switch that turns the AI back on. */
export const PHONE_STARTED_REASON =
  'You started this chat from your phone, so the AI is staying out of it.';

const chatKey = (accountId: ObjectIdLike, contactKey: string): string =>
  `wam:phone-chat:${accountId.toString()}:${contactKey}`;

export interface PhoneStartedChatParams {
  accountId?: ObjectIdLike;
  /** Every blind index this person is known by; see protected-pii.service.ts. Never a number. */
  contactKeys?: readonly (string | null | undefined)[];
}

export interface CreatePhoneStartedChatServiceOptions {
  redisClient?: Pick<ReturnType<typeof getRedisClient>, 'set' | 'mGet'>;
  logger?: { error?: (...args: unknown[]) => void };
  ttlSeconds?: number;
}

const usableKeys = (keys: PhoneStartedChatParams['contactKeys'] = []): string[] => [
  ...new Set(keys.filter((key): key is string => Boolean(key))),
];

/**
 * People the owner wrote to first, from their own phone, who have no chat in the CRM yet.
 *
 * Nothing is stored for such a message, because most of them are private. Without this note the
 * reply would look like a new customer's first message and the AI would answer it.
 *
 * Never throws. Unknown means "not started by the owner": a Redis outage must not silence the AI
 * for real new customers.
 */
export const createPhoneStartedChatService = ({
  redisClient,
  logger = console,
  ttlSeconds = DEFAULT_TTL_SECONDS,
}: CreatePhoneStartedChatServiceOptions = {}) => {
  const redis = () => redisClient ?? getRedisClient();

  const remember = async ({
    accountId,
    contactKeys,
    writtenAt,
  }: PhoneStartedChatParams & { writtenAt?: Date | null } = {}): Promise<void> => {
    if (!accountId) {
      return;
    }

    try {
      const value = (writtenAt ?? new Date()).toISOString();

      await Promise.all(
        usableKeys(contactKeys).map((key) =>
          redis().set(chatKey(accountId, key), value, { EX: ttlSeconds }),
        ),
      );
    } catch (error: unknown) {
      logger?.error?.('Phone-started chat could not be remembered; continuing.', error);
    }
  };

  /** When the owner last wrote to this person, or null when they did not start the chat. */
  const findStart = async ({
    accountId,
    contactKeys,
  }: PhoneStartedChatParams = {}): Promise<Date | null> => {
    const keys = usableKeys(contactKeys);

    if (!accountId || keys.length === 0) {
      return null;
    }

    try {
      const values = await redis().mGet(keys.map((key) => chatKey(accountId, key)));
      const found = values.find(Boolean);

      return found ? new Date(found) : null;
    } catch (error: unknown) {
      logger?.error?.('Phone-started chat lookup failed safely.', error);
      return null;
    }
  };

  return { remember, findStart };
};

export type PhoneStartedChatService = ReturnType<typeof createPhoneStartedChatService>;
