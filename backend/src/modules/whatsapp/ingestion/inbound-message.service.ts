import { type HydratedDocument } from 'mongoose';

import { env, type Env } from '../../../config/env.js';
import {
  createInboundMediaService,
  type InboundMediaService,
} from '../../media/inbound-media.service.js';
import { logger as defaultLogger } from '../../../config/logger.js';
import { CONVERSATION_STAGES } from '../../../constants/conversation-stages.js';
import { MESSAGE_TYPES, type MessageType } from '../../../constants/message-types.js';
import {
  createPipelineTrace,
  PIPELINE_STAGE,
  preview as tracePreview,
  type PipelineTrace,
} from '../../../observability/pipeline-trace.js';
import { type ObjectIdLike } from '../../../types/common.js';
import { handleInboundMessageForAutomation as defaultHandleAutomation } from '../../ai-brain/ai-brain.service.js';
import {
  createLeadCommitmentService,
  type LeadCommitmentService,
} from '../../followups/lead-commitment.service.js';
import {
  getSalesRejectionService,
  type SalesRejectionService,
} from '../../followups/sales-rejection.service.js';
import { AI_TURN_REASONS } from '../../ai-brain/ai-turn-outcome.js';
import {
  createCallSchedulingService,
  type CallSchedulingService,
} from '../../lead-sources/call-scheduling.service.js';
import {
  createInboundBurstCollector,
  type InboundBurstCollector,
} from './inbound-burst.js';
import { pauseEndlessChat as defaultPauseEndlessChat } from '../../ai-brain/loop-guard.service.js';
import { sendNewLeadAlert as defaultSendNewLeadAlert } from '../../ai-brain/new-lead-alert.service.js';
import { sendOptOutAlert as defaultSendOptOutAlert } from '../../ai-brain/owner-approval-card.service.js';
import {
  attachContactPhoneIfMissing as defaultAttachContactPhoneIfMissing,
  findContactPrivatePiiForInternalUse,
  findOrCreateContactByProviderKey as defaultFindOrCreateContactByProviderKey,
} from '../../contacts/contact.repository.js';
import { type ContactDocument } from '../../contacts/contact.model.js';
import {
  claimAiTurn as defaultClaimAiTurn,
  findDueAiTurns as defaultFindDueAiTurns,
  finishAiTurn as defaultFinishAiTurn,
  isLatestInboundMessage as defaultIsLatestInboundMessage,
  markOptedOut as defaultMarkOptedOut,
  markOwnerTookOver as defaultMarkOwnerTookOver,
  mergeConversationAiContext as defaultMergeConversationAiContext,
  openAiTurn as defaultOpenAiTurn,
  reviveQuietConversation as defaultReviveQuietConversation,
  updateAutomationState as defaultUpdateAutomationState,
  updateConversationPreview as defaultUpdateConversationPreview,
  upsertConversationForContact as defaultUpsertConversationForContact,
} from '../../conversations/conversation.repository.js';
import { recomputeLeadScore as defaultRecomputeLeadScore } from '../../conversations/lead-score.service.js';
import {
  AI_TURN_STATUSES,
  type ConversationDocument,
} from '../../conversations/conversation.model.js';
import {
  buildLeadFormFacts,
  looksLikeForm as defaultLooksLikeForm,
  parsePastedForm,
  type LeadFormFacts,
} from '../../lead-sources/lead-field-rules.js';
import { describeMediaMessage } from '../../messages/message-media-labels.js';
import { type MessageDocument, type MessageMedia } from '../../messages/message.model.js';
import {
  createInboundMessage as defaultCreateInboundMessage,
  findMessageByProviderId as defaultFindMessageByProviderId,
  findMessagesByConversationCursor as defaultFindRecentMessages,
} from '../../messages/message.repository.js';
import {
  computeContactProviderKey as defaultComputeContactProviderKey,
  computeContactProviderKeyFromPhone as defaultComputeContactProviderKeyFromPhone,
  extractPhoneFromJid as defaultExtractPhoneFromJid,
  normalizeProviderJid as defaultNormalizeProviderJid,
} from '../../privacy/protected-pii.service.js';
import { REALTIME_REASONS } from '../../realtime/realtime.events.js';
import { publishConversationChanged as defaultPublishConversationChanged } from '../../realtime/realtime.publisher.js';
import {
  isOptOutRequest as defaultIsOptOutRequest,
  OPT_OUT_PAUSED_REASON,
} from '../automation/opt-out.js';
import {
  createPhoneStartedChatService,
  PHONE_STARTED_REASON,
  type PhoneStartedChatService,
} from '../automation/phone-started-chat.service.js';
import { type NormalizedInboundMessage } from '../providers/whatsapp-provider.interface.js';
import { resolveProviderTimestamp } from '../providers/provider-timestamp.js';
import { WhatsAppProviderError } from '../whatsapp.errors.js';
import {
  AI_TURN_GRACE_MS,
  createInboundTurnRecoveryRunner,
  createInboundTurnService,
  type CreateInboundTurnServiceOptions,
  type InboundTurnRepository,
} from './inbound-turn.service.js';

const MESSAGE_BODY_MAX_LENGTH = 5000;
const CONVERSATION_PREVIEW_MAX_LENGTH = 500;
const DISPLAY_NAME_MAX_LENGTH = 160;
const DEFAULT_DISPLAY_NAME = 'WhatsApp Lead';

const INBOUND_EVENT_TYPE = 'message.received';

/**
 * How old a duplicate has to be before "already saved" is checked against "actually dealt with".
 * Two deliveries racing each other land well inside this and the second is simply dropped. Shorter
 * than the webhook inbox's first retry (two seconds), which is the one that has to be recognised.
 */
const INTERRUPTED_DELIVERY_MS = 1_000;

const truncate = (value: string, maxLength: number): string =>
  value.length > maxLength ? value.slice(0, maxLength) : value;

const resolveDisplayName = (pushName: unknown): string => {
  const normalizedPushName = typeof pushName === 'string' ? pushName.trim() : '';

  if (normalizedPushName === '') {
    return DEFAULT_DISPLAY_NAME;
  }

  return truncate(normalizedPushName, DISPLAY_NAME_MAX_LENGTH);
};

const resolveProfileName = (pushName: unknown): string | null => {
  const normalizedPushName = typeof pushName === 'string' ? pushName.trim() : '';

  return normalizedPushName === '' ? null : truncate(normalizedPushName, DISPLAY_NAME_MAX_LENGTH);
};

const isDuplicateKeyError = (error: unknown): boolean =>
  Boolean(error && typeof error === 'object' && 'code' in error && error.code === 11000);

export interface ContactRepositoryLike {
  findOrCreateContactByProviderKey: (options: {
    organizationId?: ObjectIdLike;
    providerContactKey?: string | null;
    /** Other blind indexes for the same human, tried when the primary key misses. */
    alternateProviderContactKeys?: readonly (string | null | undefined)[];
    displayName?: string;
    profileName?: string | null;
    phone?: string | null;
    providerJids?: string[];
    source?: string;
  }) => Promise<{ contact: ContactDocument; created: boolean }>;
  attachContactPhoneIfMissing?: (options: {
    contactId?: ObjectIdLike;
    organizationId?: ObjectIdLike;
    phone?: string | null;
  }) => Promise<unknown>;
}

export interface ConversationRepositoryLike extends InboundTurnRepository {
  upsertConversationForContact: typeof defaultUpsertConversationForContact;
  updateConversationPreview: typeof defaultUpdateConversationPreview;
  /** Optional so an existing test double without it still works; the pasted-form branch simply
   *  does nothing when it is absent. */
  mergeConversationAiContext?: typeof defaultMergeConversationAiContext;
  /** Optional for the same reason. Absent means an opt-out is still detected and still stops the
   *  AI replying to this message, it just cannot be written down. */
  markOptedOut?: typeof defaultMarkOptedOut;
  /** Optional too. Absent, a chat the owner started from their phone is treated as any other. */
  markOwnerTookOver?: typeof defaultMarkOwnerTookOver;
  /** Optional for the same reason again. Absent means a non-lead message still gets no AI reply,
   *  the pause just cannot be recorded on the conversation. */
  updateAutomationState?: typeof defaultUpdateAutomationState;
  /** Optional too. Absent, a turn lives only in the debounce window, as it always used to. */
  openAiTurn?: typeof defaultOpenAiTurn;
  /** Switches the AI back on for a lead the system had marked as gone quiet. */
  reviveQuietConversation?: typeof defaultReviveQuietConversation;
}

export interface MessageRepositoryLike {
  createInboundMessage: (options: {
    organizationId?: ObjectIdLike;
    whatsappAccountId?: ObjectIdLike;
    conversationId?: ObjectIdLike;
    contactId?: ObjectIdLike;
    quotedContext?: MessageDocument['quotedContext'];
    providerMessageId?: string | null;
    body?: string;
    type?: MessageType;
    media?: Partial<MessageMedia>;
    receivedAt?: Date;
    providerTimestamp?: Date | null;
  }) => Promise<MessageDocument>;
  /** Optional. Lets a redelivered webhook finish what an interrupted first delivery started. */
  findMessageByProviderId?: typeof defaultFindMessageByProviderId;
  /** Optional. The thread, newest first; without it a turn is only what its window collected. */
  findRecentMessages?: CreateInboundTurnServiceOptions['findRecentMessages'];
}

export interface CreateInboundMessageIngestionServiceOptions {
  contactRepository?: ContactRepositoryLike;
  conversationRepository?: ConversationRepositoryLike;
  messageRepository?: MessageRepositoryLike;
  computeContactProviderKey?: (jid: unknown) => string | null;
  computeContactProviderKeyFromPhone?: (phone: unknown) => string | null;
  extractPhoneFromJid?: (jid: unknown) => string | null;
  normalizeProviderJid?: (jid: unknown) => string | null;
  publishEvent?: (options: {
    organizationId?: ObjectIdLike;
    conversationId?: ObjectIdLike;
    assignedTo?: ObjectIdLike | null;
    reason?: string;
  }) => Promise<unknown>;
  /**
   * Lets ai-brain-service's automation react to a freshly-persisted inbound message. Swappable
   * mainly for tests - in production this is always ai-brain.service's real
   * handleInboundMessageForAutomation, which itself no-ops unless the conversation has
   * automation turned on and never throws (a stalled or unreachable AI service must never stop
   * a message from being received and shown to the team).
   */
  handleAutomation?: CreateInboundTurnServiceOptions['handleAutomation'];
  /**
   * Groups a customer's rapid messages into one turn before the AI judges them. Injected so
   * tests can close the window synchronously instead of waiting out the real debounce.
   */
  burstCollector?: InboundBurstCollector;
  /**
   * Reads an inbound turn for a follow-up commitment and creates the owner's reminder.
   * Same contract as `handleAutomation`: internally failure-isolated, never throws.
   */
  extractLeadCommitment?: LeadCommitmentService['extractLeadCommitment'];
  /**
   * Reads the same turn for a decision not to go ahead ("we booked another photographer") and
   * stops every automated follow-up. Same contract as the two above: failure-isolated, never
   * throws. Runs AFTER the opt-out decision and is told about it, so a model can never land on
   * top of an explicit instruction from a customer.
   */
  detectSalesRejection?: SalesRejectionService['detectSalesRejection'];
  /** Cancels a pending call-scheduling chase. No-op unless this thread has one. */
  onInboundMessage?: CallSchedulingService['onInboundMessage'];
  /**
   * Pings the owner's WhatsApp self-chat about a brand-new lead's first message. Held to the
   * same contract as `handleAutomation`: internally failure-isolated, never throws, so a missing
   * WhatsApp session can never stop a lead's message from being received and shown to the team.
   */
  /** Who the owner wrote to first from their phone; the AI stays out of those chats. */
  phoneStartedChats?: Pick<PhoneStartedChatService, 'findStart'>;
  /** Stops the AI in a chat that has become a loop, usually with another chatbot. */
  pauseEndlessChat?: typeof defaultPauseEndlessChat;
  sendNewLeadAlert?: typeof defaultSendNewLeadAlert;
  /** "Did this lead just ask us to stop messaging them?" Pure; injected for tests. */
  isOptOutRequest?: (text: unknown) => boolean;
  /**
   * Tells the owner on WhatsApp that a lead opted out. Same contract as `sendNewLeadAlert`:
   * internally failure-isolated, never throws, and guarded again below regardless.
   */
  sendOptOutAlert?: typeof defaultSendOptOutAlert;
  /**
   * Rescores the lead now that they have said something. Same failure-isolated, never-throws
   * contract as `sendNewLeadAlert`: a scoring bug must cost the score and nothing else.
   */
  recomputeLeadScore?: typeof defaultRecomputeLeadScore;
  /** "Is this first message a pasted Meta lead form rather than someone saying hello?" */
  looksLikeForm?: (text: string | null | undefined) => boolean;
  /** Reads that pasted form into canonical facts + a category. Pure; injected for tests. */
  readPastedFormFacts?: (text: string) => LeadFormFacts;
  /**
   * Stages 7-9 of the pipeline trace, plus the opt-out stop that belongs to stage 10 because
   * this is where it is actually decided. One trace per message, seeded with the same WhatsApp
   * message id the provider and router used.
   */
  createTrace?: (options: { seed?: unknown }) => PipelineTrace;
  /** Fetches and stores an inbound attachment's bytes; see media/inbound-media.service.ts. */
  inboundMediaService?: InboundMediaService;
  config?: Env;
  logger?: { error?: (...args: unknown[]) => void; info?: (...args: unknown[]) => void };
  now?: () => Date;
}

export interface IngestInboundMessageOptions {
  organizationId?: ObjectIdLike;
  whatsappAccountId?: ObjectIdLike;
  inboundMessage?: NormalizedInboundMessage | null;
}

/**
 * Persists inbound WhatsApp messages into the CRM (Contact -> Conversation ->
 * Message). Contact identity is resolved through a deterministic blind index so
 * returning senders reuse the same contact and conversation. Duplicate provider
 * messages are idempotent: they do not double-count unread or bump the preview.
 */
/**
 * One collector for the whole process, built lazily so importing this module does not read
 * config. Shared on purpose: a burst is defined by a conversation, not by which request
 * happened to receive its third message.
 */
let callSchedulingSingleton: CallSchedulingService | null = null;
const getCallSchedulingService = (): CallSchedulingService => {
  callSchedulingSingleton ??= createCallSchedulingService();
  return callSchedulingSingleton;
};

let leadCommitmentSingleton: LeadCommitmentService | null = null;
const getLeadCommitmentService = (): LeadCommitmentService => {
  leadCommitmentSingleton ??= createLeadCommitmentService();
  return leadCommitmentSingleton;
};

let sharedBurstCollector: InboundBurstCollector | null = null;

const defaultBurstCollector: InboundBurstCollector = {
  collect: (params) => {
    sharedBurstCollector ??= createInboundBurstCollector({
      debounceMs: env.WHATSAPP_INBOUND_DEBOUNCE_MS,
      logger: defaultLogger,
    });

    return sharedBurstCollector.collect(params);
  },
  flushAll: () => sharedBurstCollector?.flushAll() ?? Promise.resolve(),
  isPending: (conversationId) => sharedBurstCollector?.isPending(conversationId) ?? false,
};

export const createInboundMessageIngestionService = ({
  contactRepository = {
    findOrCreateContactByProviderKey:
      defaultFindOrCreateContactByProviderKey as ContactRepositoryLike['findOrCreateContactByProviderKey'],
    attachContactPhoneIfMissing:
      defaultAttachContactPhoneIfMissing as ContactRepositoryLike['attachContactPhoneIfMissing'],
  },
  conversationRepository = {
    upsertConversationForContact: defaultUpsertConversationForContact,
    updateConversationPreview: defaultUpdateConversationPreview,
    // Was missing here, so a pasted lead form was recognised, read, and then thrown away: the AI
    // went on to ask for the date and the event type the customer had just typed out.
    mergeConversationAiContext: defaultMergeConversationAiContext,
    markOptedOut: defaultMarkOptedOut,
    markOwnerTookOver: defaultMarkOwnerTookOver,
    updateAutomationState: defaultUpdateAutomationState,
    openAiTurn: defaultOpenAiTurn,
    claimAiTurn: defaultClaimAiTurn,
    finishAiTurn: defaultFinishAiTurn,
    findDueAiTurns: defaultFindDueAiTurns,
    isLatestInboundMessage: defaultIsLatestInboundMessage,
    reviveQuietConversation: defaultReviveQuietConversation,
  },
  messageRepository = {
    createInboundMessage:
      defaultCreateInboundMessage as MessageRepositoryLike['createInboundMessage'],
    findMessageByProviderId: defaultFindMessageByProviderId,
    findRecentMessages: defaultFindRecentMessages,
  },
  computeContactProviderKey = defaultComputeContactProviderKey as (jid: unknown) => string | null,
  computeContactProviderKeyFromPhone = defaultComputeContactProviderKeyFromPhone as (
    phone: unknown,
  ) => string | null,
  extractPhoneFromJid = defaultExtractPhoneFromJid as (jid: unknown) => string | null,
  normalizeProviderJid = defaultNormalizeProviderJid as (jid: unknown) => string | null,
  publishEvent = defaultPublishConversationChanged as CreateInboundMessageIngestionServiceOptions['publishEvent'],
  handleAutomation = defaultHandleAutomation,
  burstCollector = defaultBurstCollector,
  extractLeadCommitment = (params) => getLeadCommitmentService().extractLeadCommitment(params),
  detectSalesRejection = (params) => getSalesRejectionService().detectSalesRejection(params),
  onInboundMessage = (params) => getCallSchedulingService().onInboundMessage(params),
  pauseEndlessChat = defaultPauseEndlessChat,
  sendNewLeadAlert = defaultSendNewLeadAlert,
  isOptOutRequest = defaultIsOptOutRequest,
  sendOptOutAlert = defaultSendOptOutAlert,
  recomputeLeadScore = defaultRecomputeLeadScore,
  looksLikeForm = defaultLooksLikeForm,
  readPastedFormFacts = (text: string) => buildLeadFormFacts(parsePastedForm(text)),
  createTrace = createPipelineTrace,
  inboundMediaService = createInboundMediaService(),
  config = env,
  logger = defaultLogger,
  phoneStartedChats = createPhoneStartedChatService({ logger }),
  now = () => new Date(),
}: CreateInboundMessageIngestionServiceOptions = {}) => {
  const { runInboundTurn, recoverDueTurns } = createInboundTurnService({
    conversationRepository,
    findRecentMessages: messageRepository.findRecentMessages,
    handleAutomation,
    extractLeadCommitment,
    detectSalesRejection,
    pauseEndlessChat,
    sendNewLeadAlert,
    findPhone: async ({ organizationId, contactId }) =>
      (await findContactPrivatePiiForInternalUse({ organizationId, contactId }))?.phone ?? null,
    publishEvent,
    logger,
    now,
  });

  const ingestInboundMessage = async ({
    organizationId,
    whatsappAccountId,
    inboundMessage,
  }: IngestInboundMessageOptions = {}) => {
    // Stages 7-9. Same seed as the provider and router stages, so all nine share one id.
    const trace = createTrace({ seed: inboundMessage?.messageId });

    if (!inboundMessage || inboundMessage.eventType !== INBOUND_EVENT_TYPE) {
      trace.stop(
        PIPELINE_STAGE.INGEST_CONTACT,
        `not an inbound message event (eventType=${inboundMessage?.eventType ?? 'none'})`,
      );

      return {
        persisted: false,
        ignored: true,
      };
    }

    if (!organizationId || !whatsappAccountId) {
      trace.stop(
        PIPELINE_STAGE.INGEST_CONTACT,
        'no organization or WhatsApp account on the ingestion call - the session is not wired up',
      );

      throw new WhatsAppProviderError('Inbound ingestion requires organization and account ids.', {
        code: 'WHATSAPP_INGESTION_CONTEXT_REQUIRED',
      });
    }

    const senderJid = inboundMessage.senderJid ?? inboundMessage.remoteJid;
    const providerContactKey = computeContactProviderKey(senderJid);

    if (!providerContactKey) {
      trace.stop(
        PIPELINE_STAGE.INGEST_CONTACT,
        'the sender JID produced no contact key, so there is nobody to attach this message to',
      );

      throw new WhatsAppProviderError('Inbound message is missing a usable sender JID.', {
        code: 'WHATSAPP_INGESTION_SENDER_MISSING',
      });
    }

    const normalizedJid = normalizeProviderJid(senderJid);

    // `senderJid` may be an opaque `@lid` that carries no phone. The provider resolves it to a
    // phone JID when WhatsApp supplies one, so prefer that.
    const phone =
      extractPhoneFromJid(inboundMessage.senderPhoneJid) ?? extractPhoneFromJid(senderJid);

    // The SAME human, keyed the other way. A lead imported from a Meta form or a sheet is stored
    // under the blind index of `<phone>@s.whatsapp.net`; when they reply, WhatsApp hands us a
    // `<id>@lid` whose blind index is unrelated. Keyed on the JID alone the reply is a stranger -
    // which is exactly what happened in production: one person, two contacts, two conversations,
    // and an AI that re-asked for a date it had already been told.
    //
    // Offered as an ALTERNATE rather than swapped in as the primary, deliberately. Contacts
    // already stored under a `@lid` key keep matching on it, so this repairs the split without
    // forking every contact created before the phone was resolvable.
    const phoneContactKey = phone ? computeContactProviderKeyFromPhone(phone) : null;

    const { contact, created: contactCreated } =
      await contactRepository.findOrCreateContactByProviderKey({
        organizationId,
        providerContactKey,
        alternateProviderContactKeys: [phoneContactKey],
        displayName: resolveDisplayName(inboundMessage.pushName),
        profileName: resolveProfileName(inboundMessage.pushName),
        phone,
        providerJids: normalizedJid ? [normalizedJid] : [],
        source: 'whatsapp',
      });

    trace.pass(PIPELINE_STAGE.INGEST_CONTACT, () => ({
      contact: contact._id.toString(),
      how: contactCreated ? 'created' : 'existing',
      name: tracePreview(contact.displayName, 40),
    }));

    // A contact created before its LID mapping was known has no stored phone. Fill it in on the
    // next inbound message so existing rows heal without a migration. The "only if missing"
    // guard lives in the query, so this never overwrites a known number.
    if (phone && contact && contactRepository.attachContactPhoneIfMissing) {
      await contactRepository.attachContactPhoneIfMissing({
        contactId: contact._id,
        organizationId,
        phone,
      });
    }

    const openedConversation = (await conversationRepository.upsertConversationForContact({
      organizationId,
      whatsappAccountId,
      contactId: contact._id,
      leadId: contact.leadId,
      displayName: contact.displayName,
      defaults: {
        stage: CONVERSATION_STAGES.NEW,
        // Only applied on insert ($setOnInsert) - a brand-new lead thread starts with automation
        // on, matching the "AI auto-sends qualifying questions" default described in the README.
        // An existing conversation an owner has taken over, opted out, or paused keeps its state.
        aiAutomationEnabled: true,
      },
    })) as ConversationDocument;

    // Nothing said in this thread yet, by either side: the one moment it can turn out to be the
    // answer to something the owner wrote from their phone. Recorded as an owner takeover, not a
    // plain pause, which would read as a lead the AI handed over and is waiting for orders on.
    const ownerWroteAt =
      openedConversation.lastInboundAt || openedConversation.lastOutboundAt
        ? null
        : await phoneStartedChats.findStart({
            accountId: whatsappAccountId,
            contactKeys: [
              providerContactKey,
              phoneContactKey,
              computeContactProviderKey(inboundMessage.senderPhoneJid),
            ],
          });

    const conversation: ConversationDocument =
      (ownerWroteAt &&
        (await conversationRepository.markOwnerTookOver?.({
          conversationId: openedConversation._id,
          organizationId,
          pausedReason: PHONE_STARTED_REASON,
          startedFromPhone: true,
          now: ownerWroteAt,
        }))) ||
      openedConversation;

    trace.pass(PIPELINE_STAGE.INGEST_CONVERSATION, () => ({
      conversation: conversation._id.toString(),
      // upsertConversationForContact cannot report whether it inserted, so this reports the
      // thing the owner actually wants to know instead: is this a brand-new thread?
      how: conversation.lastMessageAt ? 'existing' : 'new thread',
      stage: conversation.stage,
      automation: conversation.aiAutomationEnabled ? 'on' : 'off',
    }));

    // Read BEFORE this message is persisted and the preview is updated: no inbound message has
    // ever landed in this thread, so the one being ingested right now is the lead's first-ever
    // contact. This covers both a brand-new contact and a previously imported lead (from a lead
    // sheet, say) messaging in for the first time, which a contact-level `created` flag would
    // miss. Actually sending the alert is still gated on the atomic `newLeadAlertSentAt` claim,
    // so a duplicate delivery of that same first message cannot alert twice.
    const isFirstInboundMessage = !conversation.lastInboundAt;

    // Read for the same reason and at the same moment: "replied to the AI" means this inbound
    // message answers something we already sent them. `lastOutboundAt` is set at enqueue time for
    // every outbound message, AI-authored or not, and is untouched by the write below - so
    // reading it here, before this message is persisted, is what makes the question answerable
    // at all. A lead's unprompted first message is not a reply, however long it is.
    const isReplyToUs = Boolean(conversation.lastOutboundAt);

    const receivedAt = now();
    const providerTimestamp = resolveProviderTimestamp(inboundMessage.timestamp);
    const body = truncate(inboundMessage.text ?? '', MESSAGE_BODY_MAX_LENGTH);

    // A provider that predates media detection (or a fixture) sends no messageType at all, and
    // every message it ever produced was text - so that is the default.
    const messageType = inboundMessage.messageType ?? MESSAGE_TYPES.TEXT;
    const inboundMedia = inboundMessage.media ?? null;

    // `pending` only when a download is actually about to be attempted: the provider offered a
    // way to fetch the bytes and the operator has turned fetching on. Otherwise
    // `not_applicable`, which is the honest answer - it does not claim a job exists that will
    // eventually flip this to `stored`.
    const willFetchMedia =
      Boolean(inboundMedia) &&
      typeof inboundMessage.downloadMedia === 'function' &&
      config.MEDIA_INBOUND_DOWNLOAD_ENABLED === true;

    const media: Partial<MessageMedia> | undefined = inboundMedia
      ? {
          mimeType: inboundMedia.mimeType,
          fileName: inboundMedia.fileName,
          sizeBytes: inboundMedia.sizeBytes,
          storageStatus: willFetchMedia ? 'pending' : 'not_applicable',
          // Persisted so the thread can say "voice note" rather than "audio", and so an owner's
          // own reply can be sent back as one. Only WhatsApp knows this; it is not in the bytes.
          isVoiceNote: inboundMedia.isVoiceNote === true,
        }
      : undefined;

    /** "📷 Photo" / "🎤 Voice note" - what a human sees where there is no text to show. */
    const mediaLabel = describeMediaMessage({
      type: messageType,
      isVoiceNote: inboundMedia?.isVoiceNote,
    });

    let message: MessageDocument;

    /**
     * The first delivery saved the message and then died before the conversation heard about it.
     *
     * WhatsApp sends the message again, and answering "already saved" there is how a customer's
     * message ends up in the thread with nobody ever told and no reply ever written. Told apart
     * from an ordinary duplicate by the conversation itself, whose last-inbound time is written
     * as soon as the message's turn is open.
     */
    const findInterruptedDelivery = async (): Promise<MessageDocument | null> => {
      const saved = inboundMessage.messageId
        ? await messageRepository.findMessageByProviderId?.({
            organizationId,
            whatsappAccountId,
            providerMessageId: inboundMessage.messageId,
          })
        : null;

      if (!saved?.createdAt || !saved.sentAt) {
        return null;
      }

      const interrupted =
        receivedAt.getTime() - saved.createdAt.getTime() > INTERRUPTED_DELIVERY_MS &&
        (conversation.lastInboundAt?.getTime() ?? 0) < saved.sentAt.getTime();

      return interrupted ? saved : null;
    };

    try {
      // Only quote a message that we can independently locate in this very thread.
      const ref = inboundMessage.quotedProviderId;
      const original = ref && whatsappAccountId && organizationId
        ? await messageRepository.findMessageByProviderId?.({ organizationId, whatsappAccountId, providerMessageId: ref }).catch(() => null)
        : null;
      const quote = ref && original?.body && String(original.conversationId) === String(conversation._id)
        && (original.direction === 'in' || ['sent', 'delivered', 'read'].includes(original.status))
        ? { id: ref, role: original.direction === 'in' ? 'lead' as const : 'us' as const, text: original.body.slice(0, 900) }
        : undefined;
      message = await messageRepository.createInboundMessage({
        ...(quote ? { quotedContext: quote } : {}),
        organizationId,
        whatsappAccountId,
        conversationId: conversation._id,
        contactId: contact._id,
        providerMessageId: inboundMessage.messageId ?? null,
        body,
        type: messageType,
        media,
        receivedAt,
        providerTimestamp,
      });
    } catch (error: unknown) {
      const interrupted = isDuplicateKeyError(error) ? await findInterruptedDelivery() : null;

      if (interrupted) {
        message = interrupted;
      } else if (isDuplicateKeyError(error)) {
        trace.stop(
          PIPELINE_STAGE.INGEST_MESSAGE,
          'WhatsApp delivered this same message id again - already saved, so nothing more happens',
          () => ({ conversation: conversation._id.toString() }),
        );

        return {
          persisted: false,
          duplicate: true,
          contactId: contact._id.toString(),
          conversationId: conversation._id.toString(),
          leadId: conversation.leadId,
        };
      } else {
        trace.fail(PIPELINE_STAGE.INGEST_MESSAGE, error, () => ({
          conversation: conversation._id.toString(),
        }));

        throw error;
      }
    }

    trace.pass(PIPELINE_STAGE.INGEST_MESSAGE, () => ({
      message: message._id.toString(),
      conversation: conversation._id.toString(),
      type: messageType,
      body: tracePreview(body),
    }));

    // The AI stays silent on a message with nothing in it, which from the outside looks exactly
    // like the AI being broken. Naming the kind is what tells the two apart afterwards.
    if (body.trim() === '' && messageType === MESSAGE_TYPES.TEXT) {
      logger?.info?.(
        {
          conversationId: conversation._id.toString(),
          payloadKind: inboundMessage.payloadKind ?? 'unknown',
        },
        'WHATSAPP_INBOUND: nothing readable in this message, so the AI will not answer it.',
      );
    }

    // The lead asking to stop is enforced here, at the front door, and again in the nurture
    // sweep's query and at the outbound send gate - three places because they fail differently:
    // this one cannot help a message already queued, the sweep's cannot help a reply the AI is
    // about to draft, and the send gate cannot stop the AI from answering "stop" with a sales
    // question. Note the ordering: the message itself is already persisted above, because their
    // "stop" is the evidence that they asked. Only the reply to it is suppressed.
    //
    // BEFORE THE TURN IS OPENED, because an open turn is one the recovery sweep will answer. If
    // this process dies in between, the sweep has to find the opt-out already on the conversation.
    //
    // `optedOutAt` already set means they asked at some earlier point and nothing has changed.
    const justOptedOut = !conversation.optedOutAt && isOptOutRequest(body);
    // Suppressing a reply is free; sending one is not. So this holds even if the write below fails.
    const optedOut = Boolean(conversation.optedOutAt) || justOptedOut;

    if (justOptedOut) {
      try {
        await conversationRepository.markOptedOut?.({
          conversationId: conversation._id,
          organizationId,
          pausedReason: OPT_OUT_PAUSED_REASON,
          now: receivedAt,
        });
      } catch (error: unknown) {
        const err = error as { code?: unknown; name?: unknown };
        logger?.error?.(
          { code: err?.code, name: err?.name, conversationId: conversation._id.toString() },
          'Opt-out could not be recorded; the message is saved and automation is suppressed for it anyway.',
        );
      }
    }

    // Written down before anything can go wrong with it, and before the media download, which can
    // take many seconds. The window below is only in memory; this is what lets the message still be
    // answered if the process holding that window goes away. Ahead of the preview too: a delivery
    // that fails here leaves the conversation looking untouched, which is how the next one knows
    // there is something to finish.
    await conversationRepository.openAiTurn?.({
      conversationId: conversation._id,
      organizationId,
      messageId: message._id,
      dueAt: new Date(
        receivedAt.getTime() + (config.WHATSAPP_INBOUND_DEBOUNCE_MS ?? 0) + AI_TURN_GRACE_MS,
      ),
      now: receivedAt,
    });

    // A caption wins over the label - it says more about the message than "📷 Photo" does. Only
    // a media message with nothing written on it falls back to the label, which is the whole
    // point: a photo used to leave a blank row in the conversation list.
    const preview = body.trim() !== '' ? body : (mediaLabel ?? body);

    await conversationRepository.updateConversationPreview({
      conversationId: conversation._id,
      organizationId,
      lastMessageAt: message.sentAt ?? receivedAt,
      lastMessagePreview: truncate(preview, CONVERSATION_PREVIEW_MAX_LENGTH),
      unreadCountIncrement: 1,
      lastInboundAt: message.sentAt ?? receivedAt,
    });

    // Awaited rather than left running: the realtime event below is what makes the thread
    // repaint, and a photo that arrives in the UI a second later as a label and then silently
    // becomes an image is worse than one that simply appears. The service swallows its own
    // failures and reports them in the result, so nothing here can fail an ingested message.
    if (willFetchMedia && inboundMedia) {
      const outcome = await inboundMediaService.storeInboundMedia({
        organizationId,
        conversationId: conversation._id,
        messageId: message._id,
        messageType,
        mimeType: inboundMedia.mimeType,
        fileName: inboundMedia.fileName,
        sizeBytes: inboundMedia.sizeBytes,
        download: inboundMessage.downloadMedia!,
      });

      trace.pass(PIPELINE_STAGE.INGEST_MESSAGE, () => ({
        step: 'media',
        message: message._id.toString(),
        // Never the filename or the object key - both are customer data.
        outcome: outcome.stored ? `stored ${outcome.sizeBytes} bytes` : outcome.reason,
      }));
    }

    // ANY reply stops the one-hour call-scheduling chase. "Okay", "I'm busy", a thumbs-up -
    // all of them answer the only question that chase was asking, which is whether this person
    // is there. Whether they named a TIME is a separate matter, handled independently by
    // commitment extraction further down.
    //
    // Placed here, immediately after the message is persisted and before any automation, so a
    // reply counts even if the AI declines to answer it, the owner has taken over, or the
    // burst window is still open. Uses the message's own timestamp, so a webhook that reaches
    // us late still cancels a chase the customer beat on the clock.
    await onInboundMessage?.({
      organizationId,
      conversationId: conversation._id,
      receivedAt: message.sentAt ?? receivedAt,
    });

    await publishEvent?.({
      organizationId,
      conversationId: conversation._id,
      assignedTo: conversation.assignedTo,
      reason: REALTIME_REASONS.INBOUND,
    });

    // Meta's click-to-WhatsApp forms are handed to the LEAD, who pastes the whole block of
    // "Label: value" lines in as their first message. Read now, before the automation handler
    // below sees this conversation, so the AI's very first look already knows the event type and
    // date the lead typed into the form instead of asking for them again. No `aiContextEnabled`
    // gate here, unlike the sheet importer: the lead sent this content into the chat themselves,
    // it is not third-party data the CRM went and fetched. Failure-isolated like every other
    // best-effort side effect on this path - a parser or write fault must never cost the message.
    let conversationForAutomation = conversation as HydratedDocument<ConversationDocument>;

    if (isFirstInboundMessage && looksLikeForm(body)) {
      try {
        const { facts, category } = readPastedFormFacts(body);

        if (Object.keys(facts).length > 0) {
          const merged = await conversationRepository.mergeConversationAiContext?.({
            conversationId: conversation._id,
            organizationId,
            facts,
            category,
          });

          if (merged) {
            conversationForAutomation = merged as HydratedDocument<ConversationDocument>;
          }
        }
      } catch (error: unknown) {
        const err = error as { code?: unknown; name?: unknown };
        logger?.error?.(
          { code: err?.code, name: err?.name, conversationId: conversation._id.toString() },
          'Pasted lead form could not be read; inbound ingestion continued.',
        );
      }
    }

    // Everything that feeds the lead score has now happened: the form they pasted has been read
    // into the facts blob above, this message is on record, and we know whether it answers
    // something we sent. Rescoring here - after the new-lead alert, before the AI is given the
    // conversation - means the panel, the inbox band and the owner's 🔥 alert are all working off
    // this message rather than the one before it. `recomputeLeadScore` is internally
    // failure-isolated (it never throws); the outer guard is here for the same reason the
    // new-lead alert has one - nothing about a score is worth losing a lead's message over.
    try {
      await recomputeLeadScore?.({
        organizationId,
        conversationId: conversation._id,
        whatsappAccountId,
        inboundText: body,
        repliedToAi: isReplyToUs,
      });
    } catch (error: unknown) {
      const err = error as { code?: unknown; name?: unknown };
      logger?.error?.(
        { code: err?.code, name: err?.name, conversationId: conversation._id.toString() },
        'Lead score recompute threw unexpectedly; inbound ingestion continued.',
      );
    }

    if (justOptedOut) {
      try {
        // Same failure-isolated, never-throws contract as the new-lead alert above, and guarded
        // again here for the same reason: a courtesy ping is never worth a lead's message.
        await sendOptOutAlert?.({
          organizationId,
          accountId: whatsappAccountId,
          conversationId: conversation._id,
          leadDisplayName: conversation.displayName,
          lastLeadMessage: body,
        });
      } catch (error: unknown) {
        const err = error as { code?: unknown; name?: unknown };
        logger?.error?.(
          { code: err?.code, name: err?.name, conversationId: conversation._id.toString() },
          'The owner could not be told about an opt-out; it is recorded and automation is suppressed.',
        );
      }
    }

    // NO NON-LEAD FILTER HERE ANY MORE, and that is deliberate.
    //
    // This used to classify the message and, on a bank OTP or a promo blast, switch automation
    // OFF for the conversation. Two things were wrong with that. It was a second, subtly
    // different copy of a rule that also lived in the brain - and between the two of them an
    // empty-bodied template message slipped past both. And pausing was far too final a
    // punishment for one irrelevant message: a person who sends "hi", or whose number also
    // carries their bank's alerts, was silenced for good, so the real enquiry that arrived
    // afterwards was never answered.
    //
    // The decision now lives in exactly one place - ai-brain/ai-eligibility.ts - and it is
    // judged per message with automation left alone. Ingestion's job is to persist the message
    // and hand it on; deciding whether to speak is not its business.
    if (optedOut) {
      // Decided here rather than in ai-brain.service, so this is where it has to be said: the
      // message IS saved and visible in the dashboard, but no AI reply will ever follow it.
      trace.stop(
        PIPELINE_STAGE.AI_ELIGIBILITY,
        'this lead has opted out, so the message is saved but the AI will not reply to it',
        () => ({ conversation: conversation._id.toString() }),
      );
      await conversationRepository.finishAiTurn?.({
        conversationId: conversation._id,
        organizationId,
        messageId: message._id,
        status: AI_TURN_STATUSES.SKIPPED,
        reason: AI_TURN_REASONS.OPTED_OUT,
        now: receivedAt,
      });
    } else {
      // Someone the system had given up on has just written in. The pause said "it will answer if
      // they write again"; this is what makes that true. Never undoes a pause a person made.
      const revived = await conversationRepository.reviveQuietConversation?.({
        conversationId: conversation._id,
        organizationId,
      });

      if (revived) {
        conversationForAutomation = revived as HydratedDocument<ConversationDocument>;
      }

      // NOT handed straight to the AI: handed to the burst window first, which closes a few
      // seconds after this person stops typing and then passes everything they said as ONE
      // turn. See inbound-burst.ts. A single message is simply a burst of one, so the only
      // cost to the common case is the debounce itself.
      //
      // Deliberately not awaited - the window outlives this request by design, and holding
      // ingestion open for three seconds per message would serialise the inbound pipeline.
      burstCollector.collect({
        conversationId: conversation._id,
        messageId: message._id,
        text: body,
        // Everything that happens to the turn from here on is in inbound-turn.service.ts, because
        // the recovery sweep has to be able to do exactly the same.
        flush: (turn) =>
          runInboundTurn({
            conversation: conversationForAutomation,
            organizationId,
            whatsappAccountId,
            messageId: turn.lastMessageId,
            text: turn.text,
            messageCount: turn.messageCount,
            messageType,
            isVoiceNote: inboundMedia?.isVoiceNote ?? false,
            phone,
            // Hands the AI stages this message's correlation id. They cannot derive it
            // themselves: by then only the Mongo message id is in scope, not the WhatsApp one.
            traceId: trace.id,
          }),
      });
    }

    return {
      persisted: true,
      duplicate: false,
      optedOut,
      contactId: contact._id.toString(),
      conversationId: conversation._id.toString(),
      leadId: conversation.leadId,
      messageId: message._id.toString(),
    };
  };

  return {
    ingestInboundMessage,
    recoverDueTurns,
  };
};

/** Answers the turns a restart or an unavailable model left open. Started by server-lifecycle. */
export const createInboundTurnRunner = () =>
  createInboundTurnRecoveryRunner({
    recoverDueTurns: createInboundMessageIngestionService().recoverDueTurns,
  });
