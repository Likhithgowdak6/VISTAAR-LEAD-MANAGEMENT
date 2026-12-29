import { type QueryFilter, type UpdateQuery } from 'mongoose';

import { MESSAGE_AUTHORS, type MessageAuthor } from '../../constants/message-authors.js';
import { MESSAGE_DIRECTIONS } from '../../constants/message-directions.js';
import { MESSAGE_STATUSES, type MessageStatus } from '../../constants/message-statuses.js';
import { MESSAGE_TYPES, type MessageType } from '../../constants/message-types.js';
import { type DatabaseSession } from '../../config/database.js';
import { type ObjectIdLike } from '../../types/common.js';
import {
  Message,
  type MediaStorageStatus,
  type MessageCloudTemplate,
  type MessageDocument,
  type MessageMedia,
} from './message.model.js';

export interface ResolveMessageTimeParams {
  sentAt?: Date | null;
  receivedAt?: Date | null;
  providerTimestamp?: Date | null;
}

const resolveMessageTime = ({
  sentAt,
  receivedAt,
  providerTimestamp,
}: ResolveMessageTimeParams = {}) => sentAt ?? providerTimestamp ?? receivedAt ?? new Date();

export interface CreateInboundMessageParams {
  organizationId?: ObjectIdLike;
  whatsappAccountId?: ObjectIdLike;
  conversationId?: ObjectIdLike;
  contactId?: ObjectIdLike;
  providerMessageId?: string | null;
  quotedContext?: MessageDocument['quotedContext'];
  body?: string | null;
  type?: MessageType;
  mediaObjectKey?: string | null;
  media?: Partial<MessageMedia>;
  receivedAt?: Date;
  providerTimestamp?: Date | null;
  status?: MessageStatus;
}

export const createInboundMessage = ({
  organizationId,
  whatsappAccountId,
  conversationId,
  contactId,
  providerMessageId,
  quotedContext,
  body,
  type = MESSAGE_TYPES.TEXT,
  mediaObjectKey,
  media,
  receivedAt = new Date(),
  providerTimestamp,
  status = MESSAGE_STATUSES.RECEIVED,
}: CreateInboundMessageParams = {}) => {
  const resolvedSentAt = resolveMessageTime({
    receivedAt,
    providerTimestamp,
  });

  return Message.create({
    organizationId,
    whatsappAccountId,
    conversationId,
    contactId,
    providerMessageId,
    ...(quotedContext ? { quotedContext } : {}),
    direction: MESSAGE_DIRECTIONS.IN,
    type,
    body,
    mediaObjectKey,
    media,
    status,
    sentAt: resolvedSentAt,
    receivedAt,
    providerTimestamp,
    statusUpdatedAt: receivedAt,
  });
};

export interface CreateOutboundMessageRecordParams {
  organizationId?: ObjectIdLike;
  whatsappAccountId?: ObjectIdLike;
  conversationId?: ObjectIdLike;
  contactId?: ObjectIdLike;
  idempotencyKey?: string | null;
  /** Only for a message WhatsApp already has: one the owner sent from their own phone. */
  providerMessageId?: string | null;
  body?: string | null;
  type?: MessageType;
  mediaObjectKey?: string | null;
  media?: Partial<MessageMedia>;
  sentByUserId?: ObjectIdLike | null;
  sentAt?: Date;
  status?: MessageStatus;
  authoredBy?: MessageAuthor;
  scheduledAt?: Date | null;
  cloudTemplate?: MessageCloudTemplate | null;
  session?: DatabaseSession;
}

export const createOutboundMessageRecord = ({
  organizationId,
  whatsappAccountId,
  conversationId,
  contactId,
  idempotencyKey,
  providerMessageId,
  body,
  type = MESSAGE_TYPES.TEXT,
  mediaObjectKey,
  media,
  sentByUserId,
  sentAt = new Date(),
  status = MESSAGE_STATUSES.CREATED,
  authoredBy = MESSAGE_AUTHORS.HUMAN,
  scheduledAt = null,
  cloudTemplate = null,
  session,
}: CreateOutboundMessageRecordParams = {}) =>
  Message.create(
    [
      {
        organizationId,
        whatsappAccountId,
        conversationId,
        contactId,
        idempotencyKey,
        providerMessageId,
        direction: MESSAGE_DIRECTIONS.OUT,
        type,
        body,
        mediaObjectKey,
        media,
        sentByUserId,
        status,
        sentAt,
        statusUpdatedAt: sentAt,
        authoredBy,
        scheduledAt,
        cloudTemplate,
      },
    ],
    { session },
  ).then(([message]) => message!);

export interface FindMessageByProviderIdParams {
  organizationId?: ObjectIdLike;
  whatsappAccountId?: ObjectIdLike;
  providerMessageId?: string;
}

export const findMessageByProviderId = ({
  organizationId,
  whatsappAccountId,
  providerMessageId,
}: FindMessageByProviderIdParams = {}) =>
  Message.findOne({
    organizationId,
    whatsappAccountId,
    providerMessageId,
  }).exec();

export interface HasStaffReplySinceParams {
  organizationId?: ObjectIdLike;
  conversationId?: ObjectIdLike;
  since: Date;
}

/**
 * Whether a person has answered this conversation since `since`.
 *
 * `sentByUserId` is what makes it a person: calendar reminders and invoice messages are stored as
 * human-authored too, and none of those is an answer to what the customer asked.
 */
export const hasStaffReplySince = async ({
  organizationId,
  conversationId,
  since,
}: HasStaffReplySinceParams): Promise<boolean> =>
  Boolean(
    await Message.exists({
      organizationId,
      conversationId,
      direction: MESSAGE_DIRECTIONS.OUT,
      authoredBy: MESSAGE_AUTHORS.HUMAN,
      sentByUserId: { $ne: null },
      createdAt: { $gt: since },
      status: { $nin: [MESSAGE_STATUSES.FAILED, MESSAGE_STATUSES.FAILED_PERMANENT] },
    }),
  );

export interface FindMessageByIdempotencyKeyParams {
  organizationId?: ObjectIdLike;
  whatsappAccountId?: ObjectIdLike;
  idempotencyKey?: string;
}

export const findMessageByIdempotencyKey = ({
  organizationId,
  whatsappAccountId,
  idempotencyKey,
}: FindMessageByIdempotencyKeyParams = {}) =>
  Message.findOne({
    organizationId,
    whatsappAccountId,
    idempotencyKey,
  }).exec();

export interface UpdateMessageMediaStorageParams {
  organizationId?: ObjectIdLike;
  messageId?: ObjectIdLike;
  mediaObjectKey?: string | null;
  storageStatus: MediaStorageStatus;
  mimeType?: string | null;
  sizeBytes?: number | null;
  fileName?: string | null;
}

/**
 * Records the outcome of fetching an inbound attachment's bytes.
 *
 * Only the media fields are touched, with `$set` on the nested paths rather than replacing the
 * subdocument: the row was written by ingestion a moment earlier and nothing else about it -
 * body, type, the voice-note flag - is this call's business to overwrite.
 */
export const updateMessageMediaStorage = ({
  organizationId,
  messageId,
  mediaObjectKey,
  storageStatus,
  mimeType,
  sizeBytes,
  fileName,
}: UpdateMessageMediaStorageParams) =>
  Message.updateOne(
    { _id: messageId, organizationId },
    {
      $set: {
        'media.storageStatus': storageStatus,
        ...(mediaObjectKey === undefined ? {} : { mediaObjectKey }),
        ...(mimeType === undefined ? {} : { 'media.mimeType': mimeType }),
        ...(sizeBytes === undefined ? {} : { 'media.sizeBytes': sizeBytes }),
        ...(fileName === undefined ? {} : { 'media.fileName': fileName }),
      },
    },
  ).exec();

export interface FindMessageByIdParams {
  organizationId?: ObjectIdLike;
  messageId?: ObjectIdLike;
}

/**
 * One message, scoped to the organization in the same query rather than fetched and then
 * checked. The media download route is the caller: a message id from a URL must never be able to
 * reach a row belonging to another tenant, and the only way to be sure of that is to make the
 * organization part of the lookup.
 */
export const findMessageByIdForOrganization = ({
  organizationId,
  messageId,
}: FindMessageByIdParams = {}) =>
  Message.findOne({
    _id: messageId,
    organizationId,
  }).exec();

export interface FindMessagesByConversationCursorParams {
  organizationId?: ObjectIdLike;
  conversationId?: ObjectIdLike;
  beforeSentAt?: Date;
  beforeId?: ObjectIdLike;
  limit?: number;
}

export const findMessagesByConversationCursor = ({
  organizationId,
  conversationId,
  beforeSentAt,
  beforeId,
  limit = 50,
}: FindMessagesByConversationCursorParams = {}) => {
  const filter: QueryFilter<MessageDocument> = {
    organizationId,
    conversationId,
  };

  if (beforeSentAt && beforeId) {
    filter.$or = [
      {
        sentAt: {
          $lt: beforeSentAt,
        },
      },
      {
        sentAt: beforeSentAt,
        _id: {
          $lt: beforeId,
        },
      },
    ];
  } else if (beforeSentAt) {
    filter.sentAt = {
      $lt: beforeSentAt,
    };
  }

  return Message.find(filter)
    .sort({
      sentAt: -1,
      _id: -1,
    })
    .limit(limit)
    .exec();
};

export interface CountMessagesByConversationParams {
  organizationId?: ObjectIdLike;
  conversationId?: ObjectIdLike;
}

/**
 * How many messages this thread holds, in total. Used as the staleness clock for a stored
 * conversation summary (see ai-brain/conversation-summary.service.ts): a summary generated from
 * N messages is current until an N+1th arrives. A count rather than a timestamp because it is
 * the thing the summary was actually built from, and because it cannot drift when a message is
 * backdated by the provider.
 */
export const countMessagesByConversation = ({
  organizationId,
  conversationId,
}: CountMessagesByConversationParams = {}) =>
  Message.countDocuments({
    organizationId,
    conversationId,
  }).exec();

export interface ClaimNextOutboundMessageParams {
  organizationId?: ObjectIdLike;
  whatsappAccountId?: ObjectIdLike;
  now?: Date;
  maxAttempts?: number;
  leaseMs?: number;
}

export const claimNextOutboundMessage = async ({
  organizationId,
  whatsappAccountId,
  now = new Date(),
  maxAttempts = 3,
  leaseMs = 120_000,
}: ClaimNextOutboundMessageParams = {}) => {
  const leaseExpiredBefore = new Date(now.getTime() - leaseMs);

  await Message.updateMany(
    {
      organizationId,
      whatsappAccountId,
      direction: MESSAGE_DIRECTIONS.OUT,
      status: MESSAGE_STATUSES.SENDING,
      deliveryAttempts: { $gte: maxAttempts },
      statusUpdatedAt: { $lte: leaseExpiredBefore },
    },
    {
      $set: {
        status: MESSAGE_STATUSES.FAILED_PERMANENT,
        statusUpdatedAt: now,
        lastDeliveryError: 'delivery_lease_expired',
        nextAttemptAt: null,
      },
    },
    { runValidators: true },
  ).exec();

  return Message.findOneAndUpdate(
    {
      organizationId,
      whatsappAccountId,
      direction: MESSAGE_DIRECTIONS.OUT,
      $or: [
        {
          status: MESSAGE_STATUSES.QUEUED,
          $or: [{ scheduledAt: null }, { scheduledAt: { $lte: now } }],
        },
        {
          status: MESSAGE_STATUSES.FAILED,
          deliveryAttempts: {
            $lt: maxAttempts,
          },
          nextAttemptAt: {
            $lte: now,
          },
        },
        {
          status: MESSAGE_STATUSES.SENDING,
          deliveryAttempts: {
            $lt: maxAttempts,
          },
          statusUpdatedAt: {
            $lte: leaseExpiredBefore,
          },
        },
      ],
    },
    {
      $set: {
        status: MESSAGE_STATUSES.SENDING,
        statusUpdatedAt: now,
      },
      $inc: {
        deliveryAttempts: 1,
      },
    },
    {
      returnDocument: 'after',
      runValidators: true,
      sort: {
        createdAt: 1,
      },
    },
  ).exec();
};

export interface MarkOutboundMessageSentParams {
  messageId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  providerMessageId?: string | null;
  now?: Date;
}

export const markOutboundMessageSent = ({
  messageId,
  organizationId,
  providerMessageId,
  now = new Date(),
}: MarkOutboundMessageSentParams = {}) =>
  Message.findOneAndUpdate(
    {
      _id: messageId,
      organizationId,
    },
    {
      $set: {
        status: MESSAGE_STATUSES.SENT,
        providerMessageId,
        sentAt: now,
        statusUpdatedAt: now,
        lastDeliveryError: null,
        nextAttemptAt: null,
      },
    },
    {
      returnDocument: 'after',
      runValidators: true,
    },
  ).exec();

export interface MarkOutboundMessageFailedParams {
  messageId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  error?: unknown;
  permanent?: boolean;
  nextAttemptAt?: Date | null;
  now?: Date;
}

export const markOutboundMessageFailed = ({
  messageId,
  organizationId,
  error,
  permanent = false,
  nextAttemptAt = null,
  now = new Date(),
}: MarkOutboundMessageFailedParams = {}) =>
  Message.findOneAndUpdate(
    {
      _id: messageId,
      organizationId,
    },
    {
      $set: {
        status: permanent ? MESSAGE_STATUSES.FAILED_PERMANENT : MESSAGE_STATUSES.FAILED,
        statusUpdatedAt: now,
        lastDeliveryError: error ? String(error).slice(0, 300) : null,
        nextAttemptAt: permanent ? null : nextAttemptAt,
      },
    },
    {
      returnDocument: 'after',
      runValidators: true,
    },
  ).exec();

/**
 * How far along the delivery ladder each status sits.
 *
 * Needed because Meta's receipts ARRIVE OUT OF ORDER. A `read` webhook routinely lands before the
 * `delivered` one for the same message, and applying them blindly would show a message the
 * customer has already read as merely delivered. Rank comparison makes the update monotonic:
 * a receipt only ever moves a message forward.
 *
 * `failed` is given the top rank deliberately. A failure reported after a delivery receipt is the
 * truth - Meta can accept a message, acknowledge it, and then refuse it - and the agent needs to
 * see that it did not arrive far more than they need the earlier optimistic tick.
 */
const DELIVERY_STATUS_RANK: Readonly<Record<string, number>> = Object.freeze({
  [MESSAGE_STATUSES.QUEUED]: 0,
  [MESSAGE_STATUSES.SENDING]: 1,
  [MESSAGE_STATUSES.SENT]: 2,
  [MESSAGE_STATUSES.DELIVERED]: 3,
  [MESSAGE_STATUSES.READ]: 4,
  [MESSAGE_STATUSES.FAILED]: 5,
  [MESSAGE_STATUSES.FAILED_PERMANENT]: 6,
});

export interface ApplyProviderDeliveryStatusParams {
  organizationId?: ObjectIdLike;
  whatsappAccountId?: ObjectIdLike;
  providerMessageId?: string | null;
  status: MessageStatus;
  error?: string | null;
  now?: Date;
}

/**
 * Applies a provider delivery receipt to an already-sent message.
 *
 * Addressed by `providerMessageId` rather than our own `_id`, because a receipt is all the
 * provider knows about: it names the id IT issued when the message was accepted.
 *
 * Returns the updated document, or null when nothing changed - which covers both "no such
 * message" (a receipt for something another system sent from the same number) and "already
 * further along". Callers treat both the same way, so they are not distinguished.
 */
export const applyProviderDeliveryStatus = async ({
  organizationId,
  whatsappAccountId,
  providerMessageId,
  status,
  error = null,
  now = new Date(),
}: ApplyProviderDeliveryStatusParams) => {
  const id = typeof providerMessageId === 'string' ? providerMessageId.trim() : '';

  if (id === '') {
    return null;
  }

  const incomingRank = DELIVERY_STATUS_RANK[status];

  if (incomingRank === undefined) {
    return null;
  }

  // The rank guard is part of the QUERY, not a read-then-write in application code: two receipts
  // for the same message can arrive on overlapping webhook deliveries, and a check-then-update
  // would let the later-but-lower one win whenever it lost the race.
  const behindStatuses = Object.entries(DELIVERY_STATUS_RANK)
    .filter(([, rank]) => rank < incomingRank)
    .map(([value]) => value as MessageStatus);

  const update: UpdateQuery<MessageDocument> = {
    $set: {
      status,
      statusUpdatedAt: now,
    },
  };

  if (error !== null) {
    (update.$set as Record<string, unknown>).lastDeliveryError = String(error).slice(0, 300);
  }

  return Message.findOneAndUpdate(
    {
      organizationId,
      whatsappAccountId,
      providerMessageId: id,
      status: { $in: behindStatuses },
    },
    update,
    {
      returnDocument: 'after',
      runValidators: true,
    },
  ).exec();
};

/** Never cancel staff messages, payment notices or an already claimed provider send. */
export const cancelWaitingAiReplies = ({ conversationId, organizationId, now = new Date() }: {
  conversationId: ObjectIdLike; organizationId?: ObjectIdLike; now?: Date;
}) => Message.updateMany(
  {
    conversationId, organizationId, direction: MESSAGE_DIRECTIONS.OUT, authoredBy: MESSAGE_AUTHORS.AI,
    status: { $in: [MESSAGE_STATUSES.CREATED, MESSAGE_STATUSES.QUEUED, MESSAGE_STATUSES.FAILED] },
    paymentContext: null, createdAt: { $lte: now },
  },
  { $set: { status: MESSAGE_STATUSES.FAILED_PERMANENT, statusUpdatedAt: now,
    lastDeliveryError: 'superseded_by_staff', nextAttemptAt: null } },
).exec();

export interface CancelQueuedMessagesForConversationParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  reason?: string;
  now?: Date;
  session?: DatabaseSession;
}

/**
 * Kills anything still waiting to go out on one conversation.
 *
 * The reason this has to exist: `claimNextOutboundMessage` filters on organization, account,
 * direction and status - it never looks at the conversation - and the delivery worker resolves
 * the recipient from the CONTACT. So nothing about hiding, closing or even deleting a conversation
 * stops a message already sitting in the queue. AI replies are deliberately held 60-120s before
 * sending, which means the window where a queued row exists is precisely the minute after an AI
 * turn - exactly when an owner reaches for delete.
 *
 * `failed_permanent` rather than a delete: the row is the evidence that a message was drafted and
 * deliberately stopped, and the delivery worker already treats that status as terminal, so no
 * retry can resurrect it.
 */
export const cancelQueuedMessagesForConversation = ({
  conversationId,
  organizationId,
  reason = 'Cancelled: the chat was deleted before this could send.',
  now = new Date(),
  session,
}: CancelQueuedMessagesForConversationParams = {}) =>
  Message.updateMany(
    {
      conversationId,
      organizationId,
      direction: MESSAGE_DIRECTIONS.OUT,
      status: {
        $in: [MESSAGE_STATUSES.CREATED, MESSAGE_STATUSES.QUEUED, MESSAGE_STATUSES.FAILED],
      },
    },
    {
      $set: {
        status: MESSAGE_STATUSES.FAILED_PERMANENT,
        statusUpdatedAt: now,
        nextAttemptAt: null,
        lastDeliveryError: reason.slice(0, 300),
      },
    },
    { session },
  ).exec();

export interface RescheduleOutboundMessageParams {
  messageId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  scheduledAt?: Date | null;
  now?: Date;
}

/**
 * Defers a just-claimed (`sending`) message back to `queued` for a later attempt, without
 * counting it as a failed delivery attempt - used by send-time guards (e.g. quiet hours) that
 * decide not to send yet rather than that the send failed.
 */
export const rescheduleOutboundMessage = ({
  messageId,
  organizationId,
  scheduledAt = null,
  now = new Date(),
}: RescheduleOutboundMessageParams = {}) =>
  Message.findOneAndUpdate(
    {
      _id: messageId,
      organizationId,
      status: MESSAGE_STATUSES.SENDING,
    },
    {
      $set: {
        status: MESSAGE_STATUSES.QUEUED,
        scheduledAt,
        statusUpdatedAt: now,
      },
    },
    {
      returnDocument: 'after',
      runValidators: true,
    },
  ).exec();

export interface UpdateMessageStatusParams {
  messageId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  status?: MessageStatus;
  statusUpdatedAt?: Date;
}

export const updateMessageStatus = ({
  messageId,
  organizationId,
  status,
  statusUpdatedAt = new Date(),
}: UpdateMessageStatusParams = {}) =>
  Message.findOneAndUpdate(
    {
      _id: messageId,
      organizationId,
    },
    {
      $set: {
        status,
        statusUpdatedAt,
      },
    },
    {
      returnDocument: 'after',
      runValidators: true,
    },
  ).exec();

export interface HasDeliveredAiReplyParams {
  organizationId?: ObjectIdLike;
  conversationId?: ObjectIdLike;
}

/**
 * Has an AI-authored reply in this conversation ever actually reached the customer?
 *
 * EXISTS ONLY FOR CONVERSATIONS THAT PREDATE `leadQualificationStatus`. Those load as `unknown`
 * because the field was added without a backfill, which would otherwise put every live thread
 * back through the classifier on its next message - the exact behaviour that was just fixed.
 *
 * This asks the SAME question the live rule asks, against data that was already being written:
 * an outbound message, authored by the AI, in a status that only a successful send can produce.
 * It is not a guess from "this conversation has messages" or "somebody replied once" - neither
 * of those is evidence that the business ever engaged this person as a lead.
 *
 * DELIVERED AND READ COUNT. They are states a message can only reach after being sent; excluding
 * them would miss precisely the oldest and most established threads. QUEUED, SENDING and the
 * FAILED states are all absent on purpose - a reply nobody received proves nothing.
 */
export const hasDeliveredAiReply = ({
  organizationId,
  conversationId,
}: HasDeliveredAiReplyParams = {}) =>
  Message.countDocuments(
    {
      organizationId,
      conversationId,
      direction: MESSAGE_DIRECTIONS.OUT,
      authoredBy: MESSAGE_AUTHORS.AI,
      status: {
        $in: [MESSAGE_STATUSES.SENT, MESSAGE_STATUSES.DELIVERED, MESSAGE_STATUSES.READ],
      },
    },
    // One is all the evidence needed; counting the rest is wasted work on a hot path.
    { limit: 1 },
  )
    .exec()
    .then((count) => count > 0);
