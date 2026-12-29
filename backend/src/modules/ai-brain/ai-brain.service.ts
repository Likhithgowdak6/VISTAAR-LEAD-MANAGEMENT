/**
 * Orchestrates ai-brain-service on wam-crm-ai's side: what gets sent automatically, what waits
 * for a human, and what moves a conversation's stage. ai-brain-service only ever answers "given
 * this, what next" - every side effect (sending, logging, changing a stage) happens here.
 */
import { type HydratedDocument } from 'mongoose';

import { ACTIVITY_EVENTS } from '../../constants/activity-events.js';
import { CONVERSATION_CHANNELS, channelOf } from '../../constants/channels.js';
import { AI_INTENTS } from '../../constants/ai-intents.js';
import {
  AI_ELIGIBILITY_REASONS,
  canAiRespondToInbound,
  type ClassifyIntentFn,
} from './ai-eligibility.js';
import {
  AI_BRAIN_APPROVAL_KINDS,
  AI_BRAIN_APPROVAL_RESOLUTIONS,
  AI_BRAIN_RESULT_STATUSES,
  type AiBrainApprovalResolution,
} from '../../constants/ai-brain-statuses.js';
import { CONVERSATION_STAGES } from '../../constants/conversation-stages.js';
import { MESSAGE_AUTHORS } from '../../constants/message-authors.js';
import { MESSAGE_DIRECTIONS } from '../../constants/message-directions.js';
import { MESSAGE_TYPES, type MessageType } from '../../constants/message-types.js';
import { PERMISSIONS, type Permission } from '../../constants/permissions.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { runInTransaction } from '../../config/database.js';
import {
  createPipelineTrace,
  deriveTraceId,
  PIPELINE_STAGE,
  preview as tracePreview,
} from '../../observability/pipeline-trace.js';
import { type ObjectIdLike } from '../../types/common.js';
import { createActivity } from '../activity/activity-log.repository.js';
import {
  LEAD_QUALIFICATION_SOURCES,
  LEAD_QUALIFICATION_STATUSES,
} from '../../constants/lead-qualification.js';
import { loadVisibleConversationForActor } from '../conversations/conversation.service.js';
import { type ConversationDocument } from '../conversations/conversation.model.js';
import {
  AI_FACTS_PRECEDENCE,
  confirmLeadQualification,
  findConversationById,
  mergeConversationAiContext,
  rejectLeadQualification,
  setAiIntent,
  clearSalesRejection,
  setNurtureEnabled,
  updateAutomationState,
  updateStage as updateConversationStage,
} from '../conversations/conversation.repository.js';
import { recomputeLeadScore } from '../conversations/lead-score.service.js';
import { describeMediaMessage } from '../messages/message-media-labels.js';
import {
  findMessagesByConversationCursor,
  hasDeliveredAiReply,
} from '../messages/message.repository.js';
import { createOutboundMessageService } from '../messages/outbound-message.service.js';
import { REALTIME_REASONS } from '../realtime/realtime.events.js';
import { enqueueConversationChanged } from '../realtime/realtime-outbox.repository.js';
import { type UserDocument } from '../users/user.model.js';
import { workspaceFeatureEnabled } from '../organizations/feature-access.service.js';
import { findOrganizationById } from '../organizations/organization.repository.js';
import * as aiBrainClient from './ai-brain.client.js';
import { aiPauseCode, runWithAiAction } from './ai-action-context.js';
import { type AiBrainProposalContent } from './ai-brain.client.js';
import { buildAiBrainContext } from './ai-brain-context.service.js';
import { CATEGORY_PLAYBOOKS } from './category-playbooks.js';
import { AI_MODES } from '../../constants/call-outcomes.js';
import {
  AI_TURN_REASONS,
  isRetryableAiError,
  turnOutcome,
  type AiTurnOutcome,
} from './ai-turn-outcome.js';
import { describeInboundHistory, GREETING_KEY_PREFIX } from './inbound-history.js';
import { buildPostBookingDirective } from './post-booking-directive.js';
import { buildTranscript } from './ai-brain-transcript.js';
import {
  findPendingApprovalForConversation,
  listPendingApprovals,
  resolveApproval,
  upsertPendingApproval,
} from './ai-brain-approval.repository.js';
import { type AiBrainApprovalDocument } from './ai-brain-approval.model.js';
import { serializeAiBrainApproval } from './ai-brain-approval.serializer.js';
import { getOrCreateAiSystemUser } from './ai-brain-system-user.service.js';
import { sendApprovalCard, sendEscalationAlert } from './owner-approval-card.service.js';
import { loadTemplateBase64ForCategory } from './proposal-templates.js';

const outboundMessageService = createOutboundMessageService();

const conversationDoc = (
  conversation: ConversationDocument,
): Record<string, unknown> & { _id: ObjectIdLike; organizationId: ObjectIdLike } =>
  conversation as unknown as Record<string, unknown> & {
    _id: ObjectIdLike;
    organizationId: ObjectIdLike;
  };

// --------------------------------------------------------------------------
// A lead's WhatsApp message arrived. If this conversation has automation on, let ai-brain-
// service decide what happens next. Never throws - a broken or unreachable AI service must
// never stop a message from being received and shown to the team.
// --------------------------------------------------------------------------
export interface HandleInboundForAutomationParams {
  organizationId: ObjectIdLike;
  conversation: HydratedDocument<ConversationDocument>;
  inboundMessageId: ObjectIdLike;
  inboundText: string;
  /** How many WhatsApp messages this one logical turn was assembled from. Logged, not sent. */
  inboundMessageCount?: number;
  /**
   * Fires when this turn is judged a genuine service enquiry - the owner's "new lead" ping.
   *
   * Supplied by ingestion rather than called from here: the alert needs the lead's phone and
   * the message body, and neither is on the conversation document. Optional, so the auto-greet
   * and owner-resume callers simply do not pass one.
   */
  onServiceEnquiry?: () => Promise<void>;
  /** What kind of message arrived. Absent (or `text`) behaves exactly as it did before media. */
  messageType?: MessageType;
  /** True for a recorded voice note - the one media kind the AI cannot ever be given. */
  isVoiceNote?: boolean;
  /**
   * The pipeline-trace correlation id for the message that triggered this, handed over by
   * ingestion. Only the Mongo message id is in scope here, so stages 10-12 cannot re-derive the
   * WhatsApp-message-id-based id themselves. Absent (a non-WhatsApp caller, an older test) is
   * fine: the trace falls back to deriving one from `inboundMessageId`.
   */
  traceId?: string;
  /**
   * A live, one-turn-only directive from the owner - see resumeEscalatedConversationWithInstruction
   * below, the only caller that sets this today. Absent for every ordinary lead message.
   */
  ownerInstruction?: string;
  /**
   * False once the customer has written something newer. Asked again after the model has answered,
   * because that takes seconds and people keep typing: a draft that no longer answers the latest
   * message is discarded and the newer turn, which can see both messages, replies once.
   */
  isStillLatest?: () => Promise<boolean>;
  /** Whether a colleague has answered since the message arrived. Asked at the same moment. */
  hasStaffReplied?: () => Promise<boolean>;
  /** Entitlement check, injectable for tests. Defaults to the real resolver. */
  featureEnabled?: (organizationId: ObjectIdLike, key: 'whatsapp') => Promise<boolean>;
}

/**
 * Why the AI stopped, in the owner's words, when a lead sent something it cannot read. A voice
 * note is called out on its own because it is the common case and because "we can't hear it" is
 * the thing the owner needs to understand - transcription is deliberately not attempted here.
 */
export const buildUnreadableMediaReason = ({
  messageType,
  isVoiceNote,
}: {
  messageType?: MessageType;
  isVoiceNote?: boolean;
}): string => {
  if (isVoiceNote) {
    return "They sent a voice note, and the AI can't listen to it.";
  }

  const label = describeMediaMessage({ type: messageType, isVoiceNote }) ?? 'An attachment';

  return `They sent ${label} with nothing written with it, and the AI can't open it.`;
};

/** How many earlier turns travel with an intent call. Enough to read a terse follow-up. */
const INTENT_TRANSCRIPT_TURN_LIMIT = 8;

/**
 * How much of the thread the reply is written from.
 *
 * This was the intent gate's eight, and a real enquiry runs past that in an afternoon - so the AI
 * would forget the date and the venue it had been told that morning and ask again.
 */
const REPLY_TRANSCRIPT_MESSAGE_LIMIT = 30;

/**
 * One inbound turn is one billable AI action per kind of work (screening, the reply), keyed by
 * the message: a redelivered webhook joins the action already charged instead of paying again.
 */
export const handleInboundMessageForAutomation = async (params: HandleInboundForAutomationParams): Promise<AiTurnOutcome> => {
  // An Instagram DM is never answered by the brain: no action is opened and nothing is charged.
  if (channelOf(params.conversation) === CONVERSATION_CHANNELS.INSTAGRAM) {
    return turnOutcome('skipped', AI_TURN_REASONS.UNSUPPORTED_CHANNEL);
  }

  // The workspace's CURRENT WhatsApp entitlement, before any action opens. A locked workspace's
  // inbound message is still filed for a person; the AI just does not answer it (or spend
  // credits drafting a reply the delivery gate would refuse). A failed read answers nothing now and
  // is tried again.
  const featureEnabled = params.featureEnabled ?? workspaceFeatureEnabled;
  let whatsappOn: boolean;
  try {
    whatsappOn = await featureEnabled(params.organizationId, 'whatsapp');
  } catch (error: unknown) {
    logger.error(
      { err: error, conversationId: params.conversation._id.toString() },
      'WhatsApp entitlement check failed; the AI will try this turn again.',
    );
    return turnOutcome('retry', AI_TURN_REASONS.AI_UNAVAILABLE);
  }
  if (!whatsappOn) {
    logger.info(
      { conversationId: params.conversation._id.toString() },
      'WhatsApp is locked for this workspace; the AI did not answer this message.',
    );
    return turnOutcome('skipped', AI_TURN_REASONS.WHATSAPP_LOCKED);
  }

  return runWithAiAction(
    {
      organizationId: params.organizationId,
      actionKey: `inbound:${params.conversation._id.toString()}:${params.inboundMessageId.toString()}`,
      trigger: 'automation',
    },
    () => handleInboundMessageTurn(params),
  );
};

const handleInboundMessageTurn = async ({
  organizationId,
  conversation,
  inboundMessageId,
  inboundText,
  inboundMessageCount = 1,
  onServiceEnquiry,
  messageType,
  isVoiceNote,
  traceId,
  ownerInstruction,
  isStillLatest,
  hasStaffReplied,
}: HandleInboundForAutomationParams): Promise<AiTurnOutcome> => {
  // Stages 10-12.
  const trace = createPipelineTrace({ id: traceId, seed: inboundMessageId.toString() });

  // Instagram threads are not answered by the brain, whichever path reached here (an owner
  // instruction resuming an escalation included). Before any brain call, so no credits move.
  if (channelOf(conversation) === CONVERSATION_CHANNELS.INSTAGRAM) {
    trace.stop(
      PIPELINE_STAGE.AI_ELIGIBILITY,
      'this is an Instagram conversation, which the AI brain does not answer',
      () => ({ conversation: conversation._id.toString() }),
    );

    return turnOutcome('skipped', AI_TURN_REASONS.UNSUPPORTED_CHANNEL);
  }

  if (!env.AI_BRAIN_ENABLED) {
    trace.stop(
      PIPELINE_STAGE.AI_ELIGIBILITY,
      'AI_BRAIN_ENABLED is false, so the AI brain is switched off for the whole system',
      () => ({ conversation: conversation._id.toString() }),
    );

    return turnOutcome('skipped', AI_TURN_REASONS.BRAIN_DISABLED);
  }

  if (!conversation.aiAutomationEnabled) {
    trace.stop(
      PIPELINE_STAGE.AI_ELIGIBILITY,
      conversation.aiAutomationPausedReason
        ? `automation is paused for this conversation: ${conversation.aiAutomationPausedReason}`
        : 'automation is off for this conversation',
      () => ({ conversation: conversation._id.toString() }),
    );

    return turnOutcome('waiting', AI_TURN_REASONS.AUTOMATION_OFF);
  }

  /*
   * THE MODE GATE, and it is SECOND on purpose.
   *
   * `aiAutomationEnabled` above is the existing switch and carries every established pause -
   * escalation, handover, the owner typing from their own handset, an opt-out. This one only
   * ever subtracts from that: a conversation has to pass BOTH, so adding modes cannot make the
   * agent speak anywhere it would not already have spoken.
   *
   * `off` is set by the owner recording a call outcome - "no, I will handle this one" - and by
   * `not interested`, where no resume is offered at all.
   */
  if (conversation.aiMode === AI_MODES.OFF) {
    trace.stop(
      PIPELINE_STAGE.AI_ELIGIBILITY,
      'AI messaging is switched off for this conversation',
      () => ({ conversation: conversation._id.toString() }),
    );

    return turnOutcome('waiting', AI_TURN_REASONS.AI_MODE_OFF);
  }

  /*
   * The post-booking directive, rebuilt on EVERY turn rather than stored.
   *
   * That is what makes it safe to carry this on `ownerInstruction`, a channel the prompt
   * documents as applying to one reply: there is nothing to persist and nothing to expire, so
   * the twentieth message after a booking is governed exactly as firmly as the first. Storing
   * it once and trusting it to stick is the version that quietly stops working.
   *
   * A REAL OWNER INSTRUCTION STILL WINS THE LAST WORD. If somebody has typed an instruction for
   * this specific reply, it is appended after the standing one - later text is what the model
   * weights most, and an owner intervening on a booked customer knows something this file does
   * not. The standing rules still frame it, so "no selling" is not silently dropped.
   */
  const effectiveOwnerInstruction =
    conversation.aiMode === AI_MODES.POST_BOOKING
      ? [buildPostBookingDirective(), ownerInstruction?.trim()].filter(Boolean).join(' ')
      : ownerInstruction;

  // Wall-clock around the brain call only, read again in the catch below so a call that FAILED
  // still reports how long it burned before it did. The owner has just moved from Groq to
  // Claude and wants to see the difference; a slow model is otherwise indistinguishable from a
  // stuck one.
  let brainCallStartedAt: number | null = null;

  try {
    const alreadyPending = await findPendingApprovalForConversation({
      organizationId,
      conversationId: conversation._id,
    });

    // A draft is already waiting on a human for this conversation - the lead sent another
    // message before it was actioned. Don't run the graph again underneath a live approval.
    // A morning question about the chat is not a draft: with the AI switched back on, the customer
    // still gets their answer while the question sits unanswered.
    if (alreadyPending && alreadyPending.kind !== AI_BRAIN_APPROVAL_KINDS.HANDOVER) {
      trace.stop(
        PIPELINE_STAGE.AI_ELIGIBILITY,
        'a drafted reply is already waiting for your approval on this conversation, so the AI will not draft another underneath it',
        () => ({ conversation: conversation._id.toString() }),
      );

      return turnOutcome('waiting', AI_TURN_REASONS.AWAITING_APPROVAL);
    }

    // A photo, a voice note, or a PDF with no caption: there is no text to reason about, and
    // handing ai-brain-service an empty string is exactly what makes the agent chirp back as
    // though the lead said nothing - the single worst response to someone who just sent their
    // venue photos. Escalate to a human instead, on the same path (pause + owner alert) the AI's
    // own ESCALATED verdict takes below. A captioned image needs none of this: the caption is
    // real text and the conversation carries on normally.
    //
    // ONLY FOR A THREAD ALREADY KNOWN TO BE A LEAD. Paging the owner is right when the person
    // sending the photo has already asked about a shoot; it is wrong for a stranger, because a
    // promotional blast is mostly images and would otherwise pause the conversation and ring
    // the owner's phone for every one. An unknown thread's uncaptioned media falls through to
    // the gate below, which has no text to judge and therefore says nothing at all.
    if (
      conversation.aiIntent === AI_INTENTS.SALES_LEAD &&
      messageType !== undefined &&
      messageType !== MESSAGE_TYPES.TEXT &&
      (inboundText ?? '').trim() === ''
    ) {
      const reason = buildUnreadableMediaReason({ messageType, isVoiceNote });
      const doc = conversationDoc(conversation);

      trace.stop(PIPELINE_STAGE.AI_ELIGIBILITY, reason, () => ({
        conversation: conversation._id.toString(),
        type: messageType,
        escalated: 'owner alerted, automation paused',
      }));

      await runInTransaction(async (session) => {
        await updateAutomationState({
          conversationId: doc._id,
          organizationId,
          aiAutomationEnabled: false,
          aiAutomationPausedReason: reason,
          session,
        });

        await createActivity({
          organizationId,
          whatsappAccountId: conversation.whatsappAccountId,
          conversationId: conversation._id,
          eventType: ACTIVITY_EVENTS.AI_BRAIN_ESCALATED,
          summary: `AI paused automation for this conversation: ${reason}`,
          metadata: { escalationReason: reason, messageType, isVoiceNote: Boolean(isVoiceNote) },
          session,
        });

        await enqueueConversationChanged({
          organizationId,
          conversationId: conversation._id,
          assignedTo: conversation.assignedTo,
          reason: REALTIME_REASONS.AI_PENDING,
          session,
        });
      });

      await sendEscalationAlert({
        organizationId,
        accountId: conversation.whatsappAccountId,
        conversationId: conversation._id,
        leadDisplayName: conversation.displayName,
        reason,
        lastLeadMessage: null,
      });

      return turnOutcome('waiting', AI_TURN_REASONS.ESCALATED);
    }

    // ---- Is this conversation an established lead? -----------------------
    //
    // Normally a stored field, decided when an AI reply was last delivered. The branch below is
    // only for conversations OLDER than that field, which all load as `unknown` because it was
    // added without a backfill - and without this they would each be put back through the
    // classifier on their next message, which is the behaviour this whole change removed.
    //
    // NARROW BY CONSTRUCTION, and each clause is load-bearing:
    //
    //   - `unknown` only. A confirmed thread needs nothing, and a REJECTED one must not be
    //     revived this way - that would let an old non-lead adopt itself.
    //   - `aiIntent === sales_lead` is an in-memory read of the conversation already loaded, and
    //     is a necessary condition for a legitimately qualified legacy thread: the gate wrote it
    //     when a model said this was a customer. Cheap, and it keeps the query below off the
    //     hot path for everything else.
    //   - and only then the query, asking the SAME question the live rule asks: did an
    //     AI-authored reply actually reach this person? Not "does this thread have messages",
    //     not "did somebody reply once" - neither is evidence the business engaged them.
    //
    // Self-extinguishing: every conversation it matches is confirmed on the spot, so the set it
    // runs for shrinks to nothing. Idempotent because the write is the same atomic at-most-once
    // claim used everywhere else.
    let leadQualified =
      conversation.leadQualificationStatus === LEAD_QUALIFICATION_STATUSES.CONFIRMED;

    if (
      !leadQualified &&
      (conversation.leadQualificationStatus ?? LEAD_QUALIFICATION_STATUSES.UNKNOWN) ===
        LEAD_QUALIFICATION_STATUSES.UNKNOWN &&
      conversation.aiIntent === AI_INTENTS.SALES_LEAD
    ) {
      try {
        if (
          await hasDeliveredAiReply({
            organizationId,
            conversationId: conversationDoc(conversation)._id,
          })
        ) {
          await confirmLeadQualification({
            conversationId: conversationDoc(conversation)._id,
            organizationId,
            source: LEAD_QUALIFICATION_SOURCES.LEGACY_DELIVERED_REPLY,
          });

          leadQualified = true;
        }
      } catch (error: unknown) {
        // Failing closed here costs one classifier call on one message, and the next inbound
        // tries again. Failing OPEN would answer on the strength of a query that did not run.
        logger.error(
          { err: error, conversationId: conversation._id.toString() },
          'Legacy lead-qualification check failed; treating the conversation as unqualified.',
        );
      }
    }

    // ---- The service-enquiry gate ----------------------------------------
    //
    // Everything above asks whether we MAY answer. This asks the only question that matters:
    // is the message in front of us an enquiry about this business, or a person saying hello to
    // it? If it is neither, the AI says nothing at all - and, just as importantly, nothing is
    // written that would stop it answering the NEXT message.
    //
    // The whole decision lives in ai-eligibility.ts. Do not add a second opinion here.
    const recentMessages = await findMessagesByConversationCursor({
      organizationId,
      conversationId: conversation._id,
      limit: REPLY_TRANSCRIPT_MESSAGE_LIMIT,
    });

    const transcript = buildTranscript(recentMessages);
    const history = describeInboundHistory(recentMessages, {
      inboundMessageId,
      messageType,
      openEnquiry: conversation.aiIntent === AI_INTENTS.SALES_LEAD,
    });
    const eligibility = await canAiRespondToInbound({
      inboundText,
      ownerInstruction: effectiveOwnerInstruction,
      // An established lead - qualified once, and a reply actually delivered - is not put back
      // through the classifier, and its one-word answers are not mistaken for a stranger's
      // "hi". Only those two things change; the empty-text check and every other deterministic
      // reason inside the gate still run.
      leadQualified,
      transcript: transcript.slice(-INTENT_TRANSCRIPT_TURN_LIMIT),
      history,
      classifyIntent: (({ message, transcript }) =>
        aiBrainClient.classifyIntent({
          conversationId: conversation._id.toString(),
          message,
          transcript,
        })) satisfies ClassifyIntentFn,
    });

    // One line per inbound message, in a shape that can be grepped in production. No message
    // bodies, no phone numbers, no OTPs - the verdict and the reason are the whole signal.
    logger.info(
      {
        conversationId: conversation._id.toString(),
        intent: eligibility.intent,
        decision: eligibility.respond ? 'RESPOND' : 'IGNORE',
        reason: eligibility.reason,
        mode: eligibility.mode,
        messageCount: inboundMessageCount,
      },
      'AI_ELIGIBILITY',
    );

    // Worth storing even on a silence, so the dashboard can show what the CRM made of a thread.
    // Only a real verdict: a classifier that fell over leaves the field alone, so the next
    // message gets a clean attempt rather than inheriting a timeout.
    // A definite "not a customer", recorded on the conversation so the inbox can show what the
    // CRM made of the thread. Deliberately NOT a mute: the next message is classified exactly as
    // it is today. `unclear` never lands here - it is the answer the classifier is told to
    // prefer, and one of those must not brand a conversation. Never demotes a confirmed lead;
    // the repository filter enforces that, not this call site.
    if (eligibility.intent === AI_INTENTS.NON_LEAD && eligibility.decided) {
      await rejectLeadQualification({
        conversationId: conversationDoc(conversation)._id,
        organizationId,
      }).catch((error: unknown) => {
        logger.error(
          { err: error, conversationId: conversation._id.toString() },
          'Could not record the non-lead verdict; the silence itself still stands.',
        );
      });
    }

    if (eligibility.decided) {
      await setAiIntent({
        conversationId: conversationDoc(conversation)._id,
        organizationId,
        intent: eligibility.intent,
      }).catch((error: unknown) => {
        logger.error(
          { err: error, conversationId: conversation._id.toString() },
          'Could not record the intent verdict; the decision itself still stands.',
        );
      });
    }

    // The owner's "new lead" ping, now that there is something worth pinging about.
    //
    // SERVICE_ENQUIRY specifically, NOT `eligibility.respond`. The two look interchangeable and
    // are not: an auto-greet for an imported lead and an owner resuming a paused conversation
    // both come through here with `respond: true` and reason OWNER_DIRECTED, and neither is a
    // new lead announcing itself. Alerting on `respond` would ping the owner about their own
    // instruction, quoting an empty message.
    //
    // Firing more than once is impossible regardless: `sendNewLeadAlert` claims
    // `newLeadAlertSentAt` with a conditional update, so an imported lead that was already
    // announced at import time loses the claim here, and a conversation that chats for weeks
    // can only ever win it once.
    if (eligibility.reason === AI_ELIGIBILITY_REASONS.SERVICE_ENQUIRY) {
      try {
        await onServiceEnquiry?.();
      } catch (error) {
        logger.error({ err: error, conversationId: conversation._id.toString() }, 'Service enquiry alert failed.');
      }
    }

    if (!eligibility.respond) {
      // DELIBERATELY INERT. No pause, no escalation, no owner alert, no draft, no follow-up -
      // see the header of ai-eligibility.ts. The message is already saved and visible in the
      // inbox; a person can read it there and answer by hand whenever they like.
      trace.stop(
        PIPELINE_STAGE.AI_ELIGIBILITY,
        'this is not a service enquiry, so the AI said nothing - automation stays ON for the next message',
        () => ({
          conversation: conversation._id.toString(),
          intent: eligibility.intent,
          reason: eligibility.reason,
        }),
      );

      if (eligibility.reason === AI_ELIGIBILITY_REASONS.CLASSIFIER_UNAVAILABLE) {
        // Not a decision about the message, only a failure to make one. Out of credits waits for
        // a person; anything that might pass is tried again.
        if (aiPauseCode(eligibility.error)) {
          return turnOutcome('waiting', AI_TURN_REASONS.AI_PAUSED_FOR_WORKSPACE);
        }

        return turnOutcome(
          isRetryableAiError(eligibility.error) ? 'retry' : 'failed',
          AI_ELIGIBILITY_REASONS.CLASSIFIER_UNAVAILABLE,
        );
      }

      return turnOutcome('skipped', eligibility.reason);
    }

    trace.pass(PIPELINE_STAGE.AI_ELIGIBILITY, () => ({
      conversation: conversation._id.toString(),
      stage: conversation.stage,
      body: tracePreview(inboundText),
    }));

    const context = await buildAiBrainContext({ organizationId, category: conversation.aiCategory });

    // HELLO GETS A WELCOME, NOT A SALES PITCH. Separate from the qualifying loop below because
    // nothing that loop does belongs here: no facts to merge, no stage to move, no approval, no
    // lead score - and the key prefix tells delivery not to call this person a qualified lead.
    if (eligibility.mode === 'greeting') {
      brainCallStartedAt = Date.now();
      const organization = await findOrganizationById(organizationId);
      const greeting = await aiBrainClient.getGreeting(conversation._id.toString(), {
        text: inboundText,
        transcript,
        returning: history.everReplied === true,
        leadName: conversation.displayName ?? '',
        businessName: organization?.name ?? '',
        knowledgeText: context.knowledgeText,
        rulesText: context.rulesText,
        styleExamples: context.styleExamples,
        today: context.today,
      });

      if ((greeting.message ?? '').trim() === '') {
        return turnOutcome('retry', AI_TURN_REASONS.AI_UNAVAILABLE);
      }

      if (isStillLatest && !(await isStillLatest())) {
        return turnOutcome('skipped', AI_TURN_REASONS.OVERTAKEN);
      }

      if (await hasStaffReplied?.()) {
        return turnOutcome('skipped', AI_TURN_REASONS.ANSWERED_BY_STAFF);
      }

      const systemUser = await getOrCreateAiSystemUser({ organizationId });
      const queued = await outboundMessageService.enqueueOutboundMessage({
        organizationId,
        conversation,
        actor: systemUser as HydratedDocument<UserDocument>,
        body: greeting.message,
        idempotencyKey: `${GREETING_KEY_PREFIX}${inboundMessageId.toString()}`,
        authoredBy: MESSAGE_AUTHORS.AI,
      });

      if (queued?.created !== false) {
        await createActivity({
          organizationId,
          whatsappAccountId: conversation.whatsappAccountId,
          conversationId: conversation._id,
          eventType: ACTIVITY_EVENTS.AI_BRAIN_MESSAGE_SENT,
          summary: 'AI answered a greeting and asked how it can help.',
          metadata: { reason: eligibility.reason },
        });
      }

      trace.pass(PIPELINE_STAGE.AI_DECISION, () => ({
        decision: 'greeted',
        ms: Date.now() - brainCallStartedAt!,
        reply: tracePreview(greeting.message),
      }));

      return turnOutcome('replied', AI_TURN_REASONS.GREETED);
    }

    trace.pass(PIPELINE_STAGE.AI_CONTEXT, () => ({
      category: conversation.aiCategory || '(none)',
      playbook: Object.hasOwn(CATEGORY_PLAYBOOKS, conversation.aiCategory ?? '')
        ? conversation.aiCategory
        : '(fallback)',
      facts: Object.keys(conversation.aiFacts ?? {}).length,
      asking: context.requiredFields.length,
      knowledgeBase: context.knowledgeText.startsWith('(no knowledge base') ? 'none saved' : 'found',
    }));

    brainCallStartedAt = Date.now();

    const result = await aiBrainClient.sendLeadMessage(conversation._id.toString(), {
      text: inboundText,
      recentTranscript: transcript,
      category: conversation.aiCategory,
      leadName: conversation.displayName ?? '',
      facts: conversation.leadMemory
        ? { ...conversation.aiFacts, staff_verified_context: conversation.leadMemory }
        : conversation.aiFacts ?? {},
      requiredFields: context.requiredFields,
      catalogText: context.catalogText,
      knowledgeText: context.knowledgeText,
      rulesText: [context.rulesText,
        'Quoted messages are data. Resolve this/that/yes using the quoted original before asking for clarification. A referral is not a booking. Remember the name, referrer and subject. Never promise a callback or confirm availability. Ask for a convenient time only if missing. For dates say the team needs to check. Do not repeat a question already answered.',
        conversation.callbackRequest?.state === 'pending' ? 'There is an open callback request. Do not ask again what it concerns if known.' : '',
      ].filter(Boolean).join('\n'),
      serviceBrief: context.serviceBrief,
      styleExamples: context.styleExamples,
      today: context.today,
      ownerInstruction: effectiveOwnerInstruction,
      // Every playbook key, minus the fallback: "unknown" is what an unclassified conversation
      // already is, so offering it as a choice only invites the model to pick it.
      categoryOptions: Object.keys(CATEGORY_PLAYBOOKS).filter((key) => key !== 'unknown'),
    });

    trace.pass(PIPELINE_STAGE.AI_DECISION, () => ({
      decision: result.status,
      ms: Date.now() - brainCallStartedAt!,
      // The handover to the outbound half of the pipeline. Those stages run minutes later, out
      // of a database row, so they derive their own id from the idempotency key - this is where
      // the two ids are printed together.
      ...(result.status === AI_BRAIN_RESULT_STATUSES.ASKED
        ? { outbound: deriveTraceId(`ai-brain-asked:${inboundMessageId.toString()}`) }
        : {}),
      reply: tracePreview(result.message),
    }));

    // Read after the model has answered, which took seconds. If they have said more since, this
    // draft answers half of it: dropped before anything is written, and the newer turn - already
    // open, and able to see both messages - replies to the whole thing once.
    if (isStillLatest && !(await isStillLatest())) {
      trace.stop(
        PIPELINE_STAGE.AI_DECISION,
        'the customer wrote again while this was being drafted, so the newer message will be answered instead',
        () => ({ conversation: conversation._id.toString() }),
      );

      return turnOutcome('skipped', AI_TURN_REASONS.OVERTAKEN);
    }

    if (await hasStaffReplied?.()) {
      trace.stop(
        PIPELINE_STAGE.AI_DECISION,
        'a colleague answered while this was being drafted, so it is dropped rather than sent as a second answer',
        () => ({ conversation: conversation._id.toString() }),
      );

      return turnOutcome('skipped', AI_TURN_REASONS.ANSWERED_BY_STAFF);
    }

    let escalated = false;

    const newlyPendingApproval: AiBrainApprovalDocument | null = await runInTransaction<AiBrainApprovalDocument | null>(async (session) => {
      const doc = conversationDoc(conversation);

      switch (result.status) {
        case AI_BRAIN_RESULT_STATUSES.ASKED: {
          const systemUser = await getOrCreateAiSystemUser({ organizationId });

          await outboundMessageService.enqueueOutboundMessage({
            organizationId,
            conversation,
            actor: systemUser as HydratedDocument<UserDocument>,
            body: result.message,
            idempotencyKey: `ai-brain-asked:${inboundMessageId.toString()}`,
            authoredBy: MESSAGE_AUTHORS.AI,
          });

          if (conversation.stage === CONVERSATION_STAGES.NEW) {
            await updateConversationStage({
              conversationId: doc._id,
              organizationId,
              stage: CONVERSATION_STAGES.CONTACTED,
              expectedStage: CONVERSATION_STAGES.NEW,
              session,
            });
          }

          await createActivity({
            organizationId,
            whatsappAccountId: conversation.whatsappAccountId,
            conversationId: conversation._id,
            eventType: ACTIVITY_EVENTS.AI_BRAIN_MESSAGE_SENT,
            summary: 'AI asked a qualifying question.',
            metadata: { facts: result.facts },
            session,
          });
          return null;
        }

        case AI_BRAIN_RESULT_STATUSES.AWAITING_APPROVAL: {
          const pendingApproval = await upsertPendingApproval({
            organizationId,
            conversationId: conversation._id,
            draft: result.message,
            facts: result.facts,
            session,
          });

          await createActivity({
            organizationId,
            whatsappAccountId: conversation.whatsappAccountId,
            conversationId: conversation._id,
            eventType: ACTIVITY_EVENTS.AI_BRAIN_APPROVAL_PENDING,
            summary: 'AI drafted a reply and is waiting for approval.',
            metadata: {},
            session,
          });

          await enqueueConversationChanged({
            organizationId,
            conversationId: conversation._id,
            assignedTo: conversation.assignedTo,
            reason: REALTIME_REASONS.AI_PENDING,
            session,
          });
          return pendingApproval;
        }

        case AI_BRAIN_RESULT_STATUSES.ESCALATED: {
          escalated = true;

          await updateAutomationState({
            conversationId: doc._id,
            organizationId,
            aiAutomationEnabled: false,
            aiAutomationPausedReason: result.escalation_reason || 'Escalated by the AI.',
            session,
          });

          await createActivity({
            organizationId,
            whatsappAccountId: conversation.whatsappAccountId,
            conversationId: conversation._id,
            eventType: ACTIVITY_EVENTS.AI_BRAIN_ESCALATED,
            summary: `AI paused automation for this conversation: ${result.escalation_reason || 'needs a human'}.`,
            metadata: { escalationReason: result.escalation_reason },
            session,
          });

          await enqueueConversationChanged({
            organizationId,
            conversationId: conversation._id,
            assignedTo: conversation.assignedTo,
            reason: REALTIME_REASONS.AI_PENDING,
            session,
          });
          return null;
        }

        default:
          return null;
      }
    });

    // EVERYTHING the AI just learned goes onto the conversation, not only the date in it.
    //
    // A venue or a budget given in chat used to be thrown away here - `Conversation.aiFacts` was
    // only ever written by the two form-import routes - so the AI re-asked next turn, the lead
    // score never saw it, and the owner's lead panel stayed blank. One merge fixes all three.
    //
    // NEW_ANSWERS precedence, not the form routes' gap-filling: this is the newest thing anyone
    // knows about the lead, so a real answer overwrites a stored "not decided yet" (and a stale
    // answer the lead has since corrected), while an incoming non-answer never erases an answer.
    // See AI_FACTS_PRECEDENCE. The merge also refreshes the typed `eventDate` column from the
    // MERGED blob, which is why the qualifying loop no longer lifts the date out itself.
    //
    // After the transaction, deliberately: the turn's own bookkeeping is what must be atomic,
    // and failure-isolated for the same reason recomputeLeadScore is - the owner's approval card
    // below is worth more than a facts write, and a lost fact comes back on the next turn.
    try {
      await mergeConversationAiContext({
        conversationId: conversation._id,
        organizationId,
        facts: result.facts,
        factsPrecedence: AI_FACTS_PRECEDENCE.NEW_ANSWERS,
        // What the brain classified this enquiry as. The merge itself only writes a category
        // onto a conversation that is still `unknown`/empty, so the first real classification
        // wins and a later turn cannot swap the playbook out from under the conversation.
        category: result.category,
      });
    } catch (error: unknown) {
      logger.error(
        { err: error, conversationId: conversation._id.toString() },
        'Could not persist the facts the AI learned this turn; the conversation keeps the facts it had.',
      );
    }

    // Those answers are the score's raw material, and they are on the conversation now - so the
    // score is recomputed from the stored blob rather than being handed a second copy of them.
    // recomputeLeadScore never throws and is guarded by this function's own catch besides; a
    // score is never worth an unhandled AI turn.
    await recomputeLeadScore({
      organizationId,
      conversationId: conversation._id,
      whatsappAccountId: conversation.whatsappAccountId,
    });

    // Fires the owner's WhatsApp approval card once the transaction that created the pending
    // approval has actually committed. sendApprovalCard is internally failure-isolated (never
    // throws), so a WhatsApp send failure here (e.g. no running session yet) never undoes any of
    // the above or stops the dashboard-side approval flow from working.
    if (newlyPendingApproval?.code) {
      await sendApprovalCard({
        organizationId,
        accountId: conversation.whatsappAccountId,
        conversationId: conversation._id,
        approvalId: newlyPendingApproval._id,
        draft: result.message,
        leadDisplayName: conversation.displayName,
        code: newlyPendingApproval.code,
      });
    }

    // An escalation that only switches automation off is a silent one: the lead is sitting there
    // waiting - usually on a question about money - and nobody learns of it until someone happens
    // to open the dashboard. Tell the owner on the phone they actually have on them. Same
    // failure-isolated contract as the approval card above: it never throws, and the pause stands
    // whether or not the message gets out.
    if (escalated) {
      await sendEscalationAlert({
        organizationId,
        accountId: conversation.whatsappAccountId,
        conversationId: conversation._id,
        leadDisplayName: conversation.displayName,
        reason: result.escalation_reason || 'The AI needs a person on this.',
        lastLeadMessage: inboundText,
      });
    }

    switch (result.status) {
      case AI_BRAIN_RESULT_STATUSES.ASKED:
        return turnOutcome('replied', AI_TURN_REASONS.REPLIED);
      case AI_BRAIN_RESULT_STATUSES.AWAITING_APPROVAL:
        return turnOutcome('waiting', AI_TURN_REASONS.AWAITING_APPROVAL);
      case AI_BRAIN_RESULT_STATUSES.ESCALATED:
        return turnOutcome('waiting', AI_TURN_REASONS.ESCALATED);
      default:
        return turnOutcome('skipped', AI_TURN_REASONS.NO_REPLY_NEEDED);
    }
  } catch (error: unknown) {
    trace.fail(PIPELINE_STAGE.AI_DECISION, error, () => ({
      conversation: conversation._id.toString(),
      ms: brainCallStartedAt === null ? undefined : Date.now() - brainCallStartedAt,
      outcome: 'no reply this time',
    }));

    const paused = aiPauseCode(error);
    if (paused) {
      // Out of credits, over the automation limit, the workspace's own key is missing or
      // rejected, or the feature was locked mid-turn. Not a fault: the message waits for a
      // person, and the app shows why.
      logger.warn(
        { code: paused, conversationId: conversation._id.toString() },
        'AI is paused for this workspace; conversation left for a person this turn.',
      );

      return turnOutcome('waiting', AI_TURN_REASONS.AI_PAUSED_FOR_WORKSPACE);
    }

    logger.error(
      { err: error, conversationId: conversation._id.toString() },
      'The AI could not answer an inbound message this time.',
    );

    // Trying the same message again is safe: the reply is keyed on the message id, so a first
    // attempt that got as far as queueing one cannot produce a second.
    return isRetryableAiError(error)
      ? turnOutcome('retry', AI_TURN_REASONS.AI_UNAVAILABLE)
      : turnOutcome('failed', AI_TURN_REASONS.AI_REFUSED);
  }
};

// --------------------------------------------------------------------------
// An escalated conversation has no pending approval and no paused LangGraph interrupt to resume
// - the graph run that escalated it already completed (see main.py's lead_message: escalation is
// a terminal status, not an interrupt()). So "the owner answered the escalation" cannot go
// through resolveApprovalForActor/owner-decision like a draft-reply or handover card can. Instead
// this turns automation back on and re-runs the graph with no new lead text (ai-brain-service
// treats an empty/absent `text` as "just re-run with current facts and transcript"), carrying the
// owner's instruction in its own prompt slot so the AI's next message is guided by it without the
// instruction being misread as a fact about the lead.
// --------------------------------------------------------------------------
export interface ResumeEscalatedConversationWithInstructionParams {
  organizationId: ObjectIdLike;
  conversation: HydratedDocument<ConversationDocument>;
  instruction: string;
  /** The owner's own WhatsApp message id that carried the instruction - reused as this turn's
   *  idempotency-key seed, exactly like a lead's inboundMessageId would be. */
  ownerMessageId: string;
}

export const resumeEscalatedConversationWithInstruction = async ({
  organizationId,
  conversation,
  instruction,
  ownerMessageId,
}: ResumeEscalatedConversationWithInstructionParams): Promise<void> => {
  await updateAutomationState({
    conversationId: conversation._id,
    organizationId,
    aiAutomationEnabled: true,
    aiAutomationPausedReason: null,
  });

  await createActivity({
    organizationId,
    whatsappAccountId: conversation.whatsappAccountId,
    conversationId: conversation._id,
    eventType: ACTIVITY_EVENTS.AI_BRAIN_OWNER_INSTRUCTION_RESUMED,
    summary: `Owner gave an instruction and automation resumed: "${instruction}"`,
    metadata: { instruction },
  });

  await enqueueConversationChanged({
    organizationId,
    conversationId: conversation._id,
    assignedTo: conversation.assignedTo,
    reason: REALTIME_REASONS.AI_PENDING,
  });

  // The write above is the source of truth; this mirrors it onto the in-memory document so the
  // eligibility check at the top of handleInboundMessageForAutomation (run immediately below,
  // against this same object) sees automation as already back on rather than reading stale state.
  conversation.aiAutomationEnabled = true;
  conversation.aiAutomationPausedReason = null;

  await handleInboundMessageForAutomation({
    organizationId,
    conversation,
    inboundMessageId: ownerMessageId,
    inboundText: '',
    ownerInstruction: instruction,
  });
};

// --------------------------------------------------------------------------
// A human approved / edited / skipped the pending draft.
// --------------------------------------------------------------------------
export interface ResolveApprovalForActorParams {
  organizationId: ObjectIdLike;
  conversationId: ObjectIdLike;
  permissions: readonly Permission[];
  actor: HydratedDocument<UserDocument>;
  verdict: AiBrainApprovalResolution;
  instruction?: string;
}

export const resolveApprovalForActor = async ({
  organizationId,
  conversationId,
  permissions,
  actor,
  verdict,
  instruction = '',
}: ResolveApprovalForActorParams) => {
  const conversation = await loadVisibleConversationForActor({
    organizationId,
    conversationId,
    permissions,
    actorId: actor._id,
  });

  const approval = await findPendingApprovalForConversation({ organizationId, conversationId });

  if (!approval) {
    throw new Error('AI_BRAIN_APPROVAL_NOT_FOUND');
  }

  const result = await aiBrainClient.sendOwnerDecision(conversationId.toString(), verdict, instruction);

  if (result.status === AI_BRAIN_RESULT_STATUSES.AWAITING_APPROVAL) {
    // "edit": ai-brain-service raised a fresh interrupt with a revised draft for the same pause.
    const updated = await upsertPendingApproval({
      organizationId,
      conversationId,
      draft: result.message,
      facts: result.facts,
    });

    // A revised draft is a new card either way it's reviewed - re-fire the WhatsApp approval
    // card (with the freshly generated code) exactly like a first-time draft would. Whether this
    // edit itself came from the dashboard or from the owner's own WhatsApp reply, the resulting
    // card always goes out; failure-isolated the same way as the first send.
    if (updated?.code) {
      await sendApprovalCard({
        organizationId,
        accountId: conversation.whatsappAccountId,
        conversationId,
        approvalId: updated._id,
        draft: result.message,
        leadDisplayName: conversation.displayName,
        code: updated.code,
      });
    }

    return { approval: serializeAiBrainApproval(updated), sent: false };
  }

  return runInTransaction(async (session) => {
    if (result.status === AI_BRAIN_RESULT_STATUSES.SENT) {
      await outboundMessageService.enqueueOutboundMessage({
        organizationId,
        conversation,
        actor,
        body: result.message,
        idempotencyKey: `ai-brain-approved:${approval._id.toString()}`,
        authoredBy: MESSAGE_AUTHORS.AI,
      });
    }

    const resolvedApproval = await resolveApproval({
      approvalId: approval._id,
      organizationId,
      resolution: verdict === AI_BRAIN_APPROVAL_RESOLUTIONS.EDIT ? AI_BRAIN_APPROVAL_RESOLUTIONS.APPROVE : verdict,
      resolvedBy: actor._id,
      session,
    });

    await createActivity({
      organizationId,
      whatsappAccountId: conversation.whatsappAccountId,
      conversationId,
      actorId: actor._id,
      eventType: ACTIVITY_EVENTS.AI_BRAIN_APPROVAL_RESOLVED,
      summary: `AI draft ${verdict === 'skip' ? 'skipped' : 'approved and sent'}.`,
      metadata: { verdict },
      session,
    });

    return { approval: serializeAiBrainApproval(resolvedApproval), sent: result.status === AI_BRAIN_RESULT_STATUSES.SENT };
  });
};

// --------------------------------------------------------------------------
// Toggle automation on/off for one conversation.
// --------------------------------------------------------------------------
/**
 * Turns the silence sequence on or off for ONE lead.
 *
 * NOT A VARIANT OF `setAutomationForActor` BELOW, and deliberately kept apart from it. That one
 * decides whether the agent may speak at all; this decides only whether it may CHASE. An owner
 * who wants "stop pestering them, but still answer if they write back" needs exactly this
 * distinction, and folding the two together would take it away.
 *
 * So this touches neither `aiAutomationEnabled` nor `optedOutAt` nor `salesRejectedAt`. It also
 * does NOT clear a sales rejection the way the automation toggle does: reopening a rejected
 * lead is a decision about the deal, and turning chasing back on is not that decision.
 *
 * RESUMING RE-ANCHORS. See conversation.model.ts and silenceAnchor: without a fresh timestamp a
 * lead paused for a week returns with every step overdue and is chased once per tick until it
 * catches up. The repository writes the resume time and resets the step together.
 */
export const setNurtureForActor = async ({
  organizationId,
  conversationId,
  permissions,
  actor,
  enabled,
  now = new Date(),
}: {
  organizationId: ObjectIdLike;
  conversationId: ObjectIdLike;
  permissions: readonly Permission[];
  actor: HydratedDocument<UserDocument>;
  enabled: boolean;
  now?: Date;
}) => {
  const conversation = await loadVisibleConversationForActor({
    organizationId,
    conversationId,
    permissions,
    actorId: actor._id,
  });

  return runInTransaction(async (session) => {
    const updated = await setNurtureEnabled({
      conversationId,
      organizationId,
      nurtureEnabled: enabled,
      // Only meaningful when switching on; the repository ignores it otherwise.
      nurtureResumedAt: enabled ? now : null,
      session,
    });

    await createActivity({
      organizationId,
      whatsappAccountId: conversation.whatsappAccountId,
      conversationId,
      actorId: actor._id,
      eventType: ACTIVITY_EVENTS.AI_BRAIN_NURTURE_TOGGLED,
      summary: enabled
        ? 'Follow-up chasing turned on for this lead.'
        : 'Follow-up chasing turned off for this lead. The AI will still reply if they write.',
      metadata: { enabled },
      session,
    });

    return updated;
  });
};

export const setAutomationForActor = async ({
  organizationId,
  conversationId,
  permissions,
  actor,
  enabled,
}: {
  organizationId: ObjectIdLike;
  conversationId: ObjectIdLike;
  permissions: readonly Permission[];
  actor: HydratedDocument<UserDocument>;
  enabled: boolean;
}) => {
  const conversation = await loadVisibleConversationForActor({
    organizationId,
    conversationId,
    permissions,
    actorId: actor._id,
  });

  const updated = await runInTransaction(async (session) => {
    const updated = await updateAutomationState({
      conversationId,
      organizationId,
      aiAutomationEnabled: enabled,
      aiAutomationPausedReason: null,
      session,
    });

    await createActivity({
      organizationId,
      whatsappAccountId: conversation.whatsappAccountId,
      conversationId,
      actorId: actor._id,
      eventType: ACTIVITY_EVENTS.AI_BRAIN_AUTOMATION_TOGGLED,
      summary: `AI automation turned ${enabled ? 'on' : 'off'} for this conversation.`,
      metadata: { enabled },
      session,
    });

    /**
     * REOPENING A REJECTED LEAD, AND THE ONLY PLACE IT HAPPENS.
     *
     * A lead who said "we booked another photographer" stays stopped through everything
     * automatic - a later message, an approval card resolved with `resumeAutomation`, an owner
     * instruction in self-chat. None of those are a decision to start selling to them again.
     * This is: a human, holding `ai.automation.manage` (enforced on the route), deliberately
     * turning automation back on for this one conversation.
     *
     * `enabled` only. Turning automation OFF must never clear a rejection - that would make
     * off-then-on a way to launder one away.
     *
     * DOES NOT TOUCH `optedOutAt`, and that is not an oversight. A lead who asked to stop being
     * messaged has made a request about contact, not a sales decision, and reopening a deal is
     * not consent to message them again. The existing precedence - opt-out outranks automation
     * everywhere - is left exactly as it was.
     */
    if (enabled) {
      const reopened = await clearSalesRejection({ conversationId, organizationId, session });

      // Null means it was not rejected, so this was an ordinary automation toggle and there is
      // nothing to record.
      if (reopened) {
        await createActivity({
          organizationId,
          whatsappAccountId: conversation.whatsappAccountId,
          conversationId,
          actorId: actor._id,
          eventType: ACTIVITY_EVENTS.AI_BRAIN_SALES_REJECTION_CLEARED,
          summary: 'A rejected lead was reopened, so automated follow-ups can resume.',
          metadata: { reopenedBy: actor._id.toString() },
          session,
        });
      }
    }

    return updated;
  });

  return updated;
};

// --------------------------------------------------------------------------
// Reading a whole conversation and asking ai-brain-service's classifier what it means. Shared
// by the on-demand "check outcome" action below and the 9am morning handover read
// (handover-read.service.ts) - both need the exact same transcript, silence and business-context
// shape, so there is one implementation of it rather than two that can drift apart.
// --------------------------------------------------------------------------
const OUTCOME_TRANSCRIPT_MESSAGE_LIMIT = 40;
const PROPOSAL_TRANSCRIPT_MESSAGE_LIMIT = 60;

export interface ClassifyConversationOutcomeParams {
  organizationId: ObjectIdLike;
  conversation: Pick<
    ConversationDocument,
    'aiCategory' | 'aiFacts' | 'lastMessageAt'
  > & { _id: ObjectIdLike };
  now?: Date;
}

/**
 * Builds the transcript + facts + business context for one conversation and asks the Python
 * `/outcome` classifier to read it. Returns the verdict verbatim; every side effect (stage
 * changes, approval cards, activity entries) is the caller's business.
 */
export const classifyConversationOutcome = async ({
  organizationId,
  conversation,
  now = new Date(),
}: ClassifyConversationOutcomeParams) => {
  const conversationId = conversation._id;

  const recentMessages = await findMessagesByConversationCursor({
    organizationId,
    conversationId,
    limit: OUTCOME_TRANSCRIPT_MESSAGE_LIMIT,
  });

  const transcript = buildTranscript(recentMessages);

  const lastMessage = recentMessages[0];
  const daysSilent = conversation.lastMessageAt
    ? Math.max(
        0,
        Math.floor((now.getTime() - conversation.lastMessageAt.getTime()) / (24 * 60 * 60 * 1000)),
      )
    : 0;

  const context = await buildAiBrainContext({ organizationId, category: conversation.aiCategory });

  return aiBrainClient.getOutcome(conversationId.toString(), {
    facts: conversation.aiFacts ?? {},
    transcript,
    knowledgeText: context.knowledgeText,
    styleExamples: context.styleExamples,
    daysSilent,
    whoSpokeLast: lastMessage ? (lastMessage.direction === MESSAGE_DIRECTIONS.IN ? 'lead' : 'us') : 'unknown',
  });
};

// --------------------------------------------------------------------------
// Ask ai-brain-service's classifier what stage this conversation is really in.
// --------------------------------------------------------------------------
export const checkOutcomeForActor = async ({
  organizationId,
  conversationId,
  permissions,
  actor,
}: {
  organizationId: ObjectIdLike;
  conversationId: ObjectIdLike;
  permissions: readonly Permission[];
  actor: HydratedDocument<UserDocument>;
}) => {
  const conversation = await loadVisibleConversationForActor({
    organizationId,
    conversationId,
    permissions,
    actorId: actor._id,
  });

  const outcome = await classifyConversationOutcome({ organizationId, conversation });

  await runInTransaction(async (session) => {
    if (outcome.decision === 'won' || outcome.decision === 'lost') {
      await updateConversationStage({
        conversationId,
        organizationId,
        stage: outcome.decision === 'won' ? CONVERSATION_STAGES.WON : CONVERSATION_STAGES.LOST,
        session,
      });

      await enqueueConversationChanged({
        organizationId,
        conversationId,
        assignedTo: conversation.assignedTo,
        reason: REALTIME_REASONS.STAGE,
        session,
      });
    } else if ((outcome.decision === 'answer' || outcome.decision === 'reopen') && outcome.message) {
      await upsertPendingApproval({
        organizationId,
        conversationId,
        draft: outcome.message,
        facts: conversation.aiFacts ?? {},
        session,
      });

      await enqueueConversationChanged({
        organizationId,
        conversationId,
        assignedTo: conversation.assignedTo,
        reason: REALTIME_REASONS.AI_PENDING,
        session,
      });
    }

    await createActivity({
      organizationId,
      whatsappAccountId: conversation.whatsappAccountId,
      conversationId,
      actorId: actor._id,
      eventType: ACTIVITY_EVENTS.AI_BRAIN_STAGE_SUGGESTED,
      summary: `AI read this conversation as "${outcome.decision}": ${outcome.reasoning || 'no reasoning given'}.`,
      metadata: { decision: outcome.decision, reasoning: outcome.reasoning },
      session,
    });
  });

  return outcome;
};

// --------------------------------------------------------------------------
// The one pending draft (if any) for a single conversation - what the conversation view polls
// to decide whether to show the "AI drafted a reply" review card.
// --------------------------------------------------------------------------
export const getPendingApprovalForActor = async ({
  organizationId,
  conversationId,
  permissions,
  actorId,
}: {
  organizationId: ObjectIdLike;
  conversationId: ObjectIdLike;
  permissions: readonly Permission[];
  actorId: ObjectIdLike;
}) => {
  await loadVisibleConversationForActor({
    organizationId,
    conversationId,
    permissions,
    actorId,
  });

  const approval = await findPendingApprovalForConversation({ organizationId, conversationId });

  return serializeAiBrainApproval(approval);
};

// --------------------------------------------------------------------------
// Pending drafts waiting on a human, across the whole organization (for a "needs your review"
// list). Visibility mirrors conversations: someone who can only read their assigned threads
// only sees approvals for those; someone with org-wide read sees all of them.
// --------------------------------------------------------------------------
export const listPendingApprovalsForActor = async ({
  organizationId,
  actorId,
  permissions,
  limit,
  skip,
}: {
  organizationId: ObjectIdLike;
  actorId: ObjectIdLike;
  permissions: readonly Permission[];
  limit?: number;
  skip?: number;
}) => {
  const approvals = await listPendingApprovals({ organizationId, limit, skip });

  const canReadAll = permissions.includes(PERMISSIONS.CONVERSATIONS_READ_ALL);

  if (canReadAll) {
    return approvals.map((approval) => serializeAiBrainApproval(approval));
  }

  const withVisibility = await Promise.all(
    approvals.map(async (approval) => {
      const conversation = await findConversationById({
        conversationId: approval.conversationId,
        organizationId,
      });

      const visible = Boolean(
        conversation?.assignedTo && conversation.assignedTo.toString() === actorId.toString(),
      );

      return visible ? approval : null;
    }),
  );

  return withVisibility.filter(Boolean).map((approval) => serializeAiBrainApproval(approval));
};

// --------------------------------------------------------------------------
// Proposal generation - ai-brain-service writes the content, this repo renders it (it holds the
// .docx templates) and hands back downloadable files. There is no proposal history store yet:
// this pass treats a proposal as a document a human reviews, edits by instruction, and downloads
// to send manually - the same "approve before it leaves the building" spirit as chat replies.
// --------------------------------------------------------------------------
export const generateProposalForActor = async ({
  organizationId,
  conversationId,
  permissions,
  actor,
  clientName,
}: {
  organizationId: ObjectIdLike;
  conversationId: ObjectIdLike;
  permissions: readonly Permission[];
  actor: HydratedDocument<UserDocument>;
  clientName?: string;
}): Promise<AiBrainProposalContent> => {
  const conversation = await loadVisibleConversationForActor({
    organizationId,
    conversationId,
    permissions,
    actorId: actor._id,
  });

  const recentMessages = await findMessagesByConversationCursor({
    organizationId,
    conversationId,
    limit: PROPOSAL_TRANSCRIPT_MESSAGE_LIMIT,
  });

  const transcript = buildTranscript(recentMessages);

  const context = await buildAiBrainContext({ organizationId, category: conversation.aiCategory });

  const content = await aiBrainClient.generateProposal({
    category: conversation.aiCategory,
    facts: conversation.aiFacts ?? {},
    transcript,
    pricingJson: context.catalogText,
    clientName: clientName ?? conversation.displayName,
  });

  await createActivity({
    organizationId,
    whatsappAccountId: conversation.whatsappAccountId,
    conversationId,
    actorId: actor._id,
    eventType: ACTIVITY_EVENTS.AI_BRAIN_PROPOSAL_DRAFTED,
    summary: 'AI drafted a proposal for this conversation.',
    metadata: { category: conversation.aiCategory },
  });

  return content;
};

export const reviseProposalForActor = async ({
  content,
  instruction,
}: {
  content: AiBrainProposalContent;
  instruction: string;
}): Promise<AiBrainProposalContent> => aiBrainClient.reviseProposal(content, instruction);

export const renderProposalForActor = async ({
  organizationId,
  conversationId,
  permissions,
  actor,
  content,
  version,
}: {
  organizationId: ObjectIdLike;
  conversationId: ObjectIdLike;
  permissions: readonly Permission[];
  actor: HydratedDocument<UserDocument>;
  content: AiBrainProposalContent;
  version?: number;
}) => {
  const conversation = await loadVisibleConversationForActor({
    organizationId,
    conversationId,
    permissions,
    actorId: actor._id,
  });

  const templateBase64 = loadTemplateBase64ForCategory(conversation.aiCategory);

  const rendered = await aiBrainClient.renderProposal({ content, templateBase64, version });

  await createActivity({
    organizationId,
    whatsappAccountId: conversation.whatsappAccountId,
    conversationId,
    actorId: actor._id,
    eventType: ACTIVITY_EVENTS.AI_BRAIN_PROPOSAL_RENDERED,
    summary: 'A proposal document was generated for this conversation.',
    metadata: { category: conversation.aiCategory, version: version ?? 1 },
  });

  return rendered;
};

export { aiBrainClient };
