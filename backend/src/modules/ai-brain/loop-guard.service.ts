/**
 * Hands a looping chat to a person: the AI off, the reason on the conversation, and one message to
 * the owner. The decision itself is loop-guard.ts.
 */
import { type HydratedDocument } from 'mongoose';

import { runInTransaction } from '../../config/database.js';
import { logger } from '../../config/logger.js';
import { ACTIVITY_EVENTS } from '../../constants/activity-events.js';
import { createActivity } from '../activity/activity-log.repository.js';
import { type ConversationDocument } from '../conversations/conversation.model.js';
import { pauseForEndlessChat } from '../conversations/conversation.repository.js';
import { REALTIME_REASONS } from '../realtime/realtime.events.js';
import { enqueueConversationChanged } from '../realtime/realtime-outbox.repository.js';
import { type LoopSignal } from './loop-guard.js';
import { sendEscalationAlert } from './owner-approval-card.service.js';

export const pauseEndlessChat = async ({
  conversation,
  reason,
  signal,
  now,
}: {
  conversation: HydratedDocument<ConversationDocument>;
  reason: string;
  signal: LoopSignal;
  now?: Date;
}): Promise<boolean> => {
  const { _id: conversationId, organizationId, whatsappAccountId } = conversation;

  const paused = await runInTransaction(async (session) => {
    const updated = await pauseForEndlessChat({
      conversationId,
      organizationId,
      reason,
      now,
      session,
    });

    if (!updated) {
      return false;
    }

    await createActivity({
      organizationId,
      whatsappAccountId,
      conversationId,
      eventType: ACTIVITY_EVENTS.AI_BRAIN_ESCALATED,
      summary: reason,
      metadata: { escalationReason: reason, signal },
      session,
    });
    await enqueueConversationChanged({
      organizationId,
      conversationId,
      assignedTo: conversation.assignedTo,
      reason: REALTIME_REASONS.AI_PENDING,
      session,
    });
    return true;
  });

  if (!paused) {
    return false;
  }

  logger.info(
    { conversationId: conversationId.toString(), signal },
    'AI_LOOP_GUARD: stopped an endless chat.',
  );

  // Never throws, and the last message is left out: it is a bot's, or one of forty.
  await sendEscalationAlert({
    organizationId,
    accountId: whatsappAccountId,
    conversationId,
    leadDisplayName: conversation.displayName,
    reason: `${reason} If this is a real customer, reply to them or turn the AI back on.`,
    lastLeadMessage: null,
  });

  return true;
};
