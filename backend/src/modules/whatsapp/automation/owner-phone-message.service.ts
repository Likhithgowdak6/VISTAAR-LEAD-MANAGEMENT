/**
 * Keeps what the owner types on their own phone.
 *
 * The router has always noticed these messages - they are what makes the AI step back - but it
 * never saved them, so the thread in the dashboard had a hole exactly where a person had taken
 * over. The AI had the same hole: switched back on, it read a conversation in which nobody had
 * answered, and asked again for things the owner had already settled. The follow-up clock had it
 * too, because our last message was never recorded as having happened.
 *
 * Only for a conversation the CRM already holds, and only when there is text to keep.
 */
import { MESSAGE_AUTHORS } from '../../../constants/message-authors.js';
import { MESSAGE_STATUSES } from '../../../constants/message-statuses.js';
import { type ObjectIdLike } from '../../../types/common.js';
import { type ConversationDocument } from '../../conversations/conversation.model.js';
import {
  recordOutboundDeliveryOutcome as defaultRecordOutboundDeliveryOutcome,
  updateConversationPreview as defaultUpdateConversationPreview,
} from '../../conversations/conversation.repository.js';
import {
  createOutboundMessageRecord as defaultCreateOutboundMessageRecord,
  findMessageByProviderId as defaultFindMessageByProviderId,
} from '../../messages/message.repository.js';
import { type NormalizedInboundMessage } from '../providers/whatsapp-provider.interface.js';
import { resolveProviderTimestamp } from '../providers/provider-timestamp.js';

/** Matches the inbound side; a longer message is kept up to here rather than refused. */
const BODY_MAX_LENGTH = 5000;

const isDuplicateKeyError = (error: unknown): boolean =>
  Boolean(error && typeof error === 'object' && 'code' in error && error.code === 11000);

export interface CreateOwnerPhoneMessageServiceOptions {
  findMessageByProviderId?: typeof defaultFindMessageByProviderId;
  createOutboundMessageRecord?: typeof defaultCreateOutboundMessageRecord;
  updateConversationPreview?: typeof defaultUpdateConversationPreview;
  recordOutboundDeliveryOutcome?: typeof defaultRecordOutboundDeliveryOutcome;
  now?: () => Date;
  logger?: { error?: (...args: unknown[]) => void };
}

export const createOwnerPhoneMessageService = ({
  findMessageByProviderId = defaultFindMessageByProviderId,
  createOutboundMessageRecord = defaultCreateOutboundMessageRecord,
  updateConversationPreview = defaultUpdateConversationPreview,
  recordOutboundDeliveryOutcome = defaultRecordOutboundDeliveryOutcome,
  now = () => new Date(),
  logger = console,
}: CreateOwnerPhoneMessageServiceOptions = {}) => {
  /**
   * Whether this message is already a row here - one this CRM sent, or one we have kept before.
   *
   * The echo guard answers the first half for an hour after a send. This answers it after that,
   * and after Redis has been restarted: without it, WhatsApp re-delivering an old reply of ours
   * reads as the owner typing, and switches the AI off for that lead.
   */
  const isStored = async ({
    organizationId,
    whatsappAccountId,
    providerMessageId,
  }: {
    organizationId?: ObjectIdLike;
    whatsappAccountId?: ObjectIdLike;
    providerMessageId?: string | null;
  }): Promise<boolean> => {
    if (!providerMessageId) {
      return false;
    }

    return Boolean(
      await findMessageByProviderId({ organizationId, whatsappAccountId, providerMessageId }),
    );
  };

  /** Never throws: a message we failed to keep must not undo the takeover it announced. */
  const record = async ({
    organizationId,
    whatsappAccountId,
    conversation,
    inboundMessage,
  }: {
    organizationId?: ObjectIdLike;
    whatsappAccountId?: ObjectIdLike;
    conversation: Pick<ConversationDocument, '_id' | 'contactId' | 'lastMessageAt' | 'lastOutboundAt'>;
    inboundMessage: NormalizedInboundMessage;
  }): Promise<boolean> => {
    const body = (inboundMessage.text ?? '').trim().slice(0, BODY_MAX_LENGTH);

    if (body === '' || !inboundMessage.messageId) {
      return false;
    }

    try {
      // The time they typed it, not the time we heard: after a reconnect these arrive late, and
      // the thread is ordered by this.
      const at = now();
      const providerTimestamp = resolveProviderTimestamp(inboundMessage.timestamp);
      const sentAt = providerTimestamp && providerTimestamp < at ? providerTimestamp : at;

      await createOutboundMessageRecord({
        organizationId,
        whatsappAccountId,
        conversationId: conversation._id,
        contactId: conversation.contactId,
        providerMessageId: inboundMessage.messageId,
        body,
        sentAt,
        status: MESSAGE_STATUSES.SENT,
        authoredBy: MESSAGE_AUTHORS.HUMAN,
      });

      const isNewest = !conversation.lastMessageAt || sentAt >= conversation.lastMessageAt;
      const isNewestOfOurs = !conversation.lastOutboundAt || sentAt >= conversation.lastOutboundAt;

      await updateConversationPreview({
        conversationId: conversation._id,
        organizationId,
        ...(isNewest ? { lastMessageAt: sentAt, lastMessagePreview: body } : {}),
        ...(isNewestOfOurs ? { lastOutboundAt: sentAt } : {}),
      });
      await recordOutboundDeliveryOutcome({
        conversationId: conversation._id,
        organizationId,
        authoredByAi: false,
        outcome: 'sent',
        now: sentAt,
      });

      return true;
    } catch (error: unknown) {
      if (!isDuplicateKeyError(error)) {
        const err = error as { code?: unknown; name?: unknown };
        logger?.error?.('Could not keep a message the owner sent from their phone.', {
          code: err?.code,
          name: err?.name,
        });
      }

      return false;
    }
  };

  return { isStored, record };
};

export type OwnerPhoneMessageService = ReturnType<typeof createOwnerPhoneMessageService>;
