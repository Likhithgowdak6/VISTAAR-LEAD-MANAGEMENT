/**
 * Reads the thread around an inbound message for the eligibility gate: did our last message reach
 * them, was it the AI's, did it ask something, and how many times have we already said hello.
 *
 * Pure, so every rule in the gate that depends on history can be tested by writing out a thread.
 *
 * ONLY MESSAGES THAT REACHED THE CUSTOMER COUNT. A greeting that was queued and then dropped
 * because they wrote again is something they never saw; treating it as "already greeted" is how a
 * second "hi" would go unanswered.
 */
import { MESSAGE_AUTHORS } from '../../constants/message-authors.js';
import { MESSAGE_DIRECTIONS } from '../../constants/message-directions.js';
import { MESSAGE_STATUSES } from '../../constants/message-statuses.js';
import { MESSAGE_TYPES, type MessageType } from '../../constants/message-types.js';
import type { InboundHistory } from './ai-eligibility.js';

/**
 * Opens the idempotency key of every greeting-mode reply. The delivery services read it to keep a
 * greeting from qualifying the contact, so it is part of the contract with outbound-delivery in
 * both languages.
 */
export const GREETING_KEY_PREFIX = 'ai-greeting:';

const HOUR_MS = 60 * 60 * 1000;
/** Past this, their message is a new conversation rather than an answer to our last one. */
export const ANSWERING_WINDOW_MS = 72 * HOUR_MS;
/** A second "hi" inside this is the same hello. */
const GREETED_WINDOW_MS = 12 * HOUR_MS;
const DAY_MS = 24 * HOUR_MS;

export const REACHED_CUSTOMER: ReadonlySet<string> = new Set([
  MESSAGE_STATUSES.SENDING,
  MESSAGE_STATUSES.SENT,
  MESSAGE_STATUSES.DELIVERED,
  MESSAGE_STATUSES.READ,
]);

export interface HistoryMessage {
  _id?: { toString: () => string };
  direction?: string;
  body?: string | null;
  status?: string;
  authoredBy?: string;
  sentByUserId?: unknown;
  idempotencyKey?: string | null;
  sentAt?: Date | null;
}

/**
 * A person means a dashboard user, or the owner's own phone - whose messages carry no key, because
 * this CRM never queued them. Reminders and invoices are stored as human-authored and are neither.
 */
export const isStaffReply = (message: HistoryMessage): boolean =>
  message.direction === MESSAGE_DIRECTIONS.OUT &&
  message.authoredBy === MESSAGE_AUTHORS.HUMAN &&
  (Boolean(message.sentByUserId) || !message.idempotencyKey) &&
  message.status !== MESSAGE_STATUSES.FAILED &&
  message.status !== MESSAGE_STATUSES.FAILED_PERMANENT;

export const describeInboundHistory = (
  /** Newest first, as the repository returns them. */
  messages: readonly HistoryMessage[],
  {
    inboundMessageId,
    messageType,
    openEnquiry = false,
    now = new Date(),
  }: {
    inboundMessageId?: { toString: () => string };
    messageType?: MessageType;
    openEnquiry?: boolean;
    now?: Date;
  } = {},
): InboundHistory => {
  const delivered = messages.filter(
    (message) =>
      message.direction === MESSAGE_DIRECTIONS.OUT && REACHED_CUSTOMER.has(message.status ?? ''),
  );
  const ageOf = (message?: HistoryMessage): number =>
    message?.sentAt ? now.getTime() - message.sentAt.getTime() : Number.POSITIVE_INFINITY;
  const isGreetingReply = (message?: HistoryMessage): boolean =>
    message?.idempotencyKey?.startsWith(GREETING_KEY_PREFIX) === true;

  const lastSent = delivered[0];
  const answeringAi =
    lastSent?.authoredBy === MESSAGE_AUTHORS.AI && ageOf(lastSent) <= ANSWERING_WINDOW_MS;
  const inbound = messages.find((message) => message._id?.toString() === inboundMessageId?.toString());

  return {
    openEnquiry,
    answeringAi,
    answeringQuestion: answeringAi && /[?？]/.test(lastSent?.body ?? ''),
    everReplied: delivered.length > 0,
    greetedRecently: isGreetingReply(lastSent) && ageOf(lastSent) <= GREETED_WINDOW_MS,
    unqualifiedReplies: delivered.filter(
      (message) => isGreetingReply(message) && ageOf(message) <= DAY_MS,
    ).length,
    messageAgeMs: inbound?.sentAt ? Math.max(0, ageOf(inbound)) : 0,
    isTextMessage: messageType === undefined || messageType === MESSAGE_TYPES.TEXT,
  };
};
