import mongoose, { type Model, type Types } from 'mongoose';

import { type AiIntent, DEFAULT_AI_INTENT } from '../../constants/ai-intents.js';
import { AI_MODE_VALUES, AI_MODES, type AiMode } from '../../constants/call-outcomes.js';
import {
  CONVERSATION_CHANNEL_VALUES,
  CONVERSATION_CHANNELS,
  type ConversationChannel,
} from '../../constants/channels.js';
import { CONVERSATION_STAGES } from '../../constants/conversation-stages.js';
import {
  SALES_REJECTION_SOURCE_VALUES,
  type SalesRejectionSource,
} from '../../constants/sales-rejection.js';
import {
  DEFAULT_LEAD_QUALIFICATION_STATUS,
  type LeadQualificationSource,
  type LeadQualificationStatus,
} from '../../constants/lead-qualification.js';
import {
  CONVERSATION_STATUSES,
  CONVERSATION_STATUS_VALUES,
  type ConversationStatus,
} from '../../constants/conversation-statuses.js';
import { DEFAULT_LEAD_SCORE_BAND } from './lead-score.js';

/** The structured shape ai-brain-service's `/summary` endpoint returns, stored verbatim. */
export interface ConversationAiSummary {
  /** One line: who this is and what they want. */
  headline: string;
  whatTheyAskedFor: string;
  /** What has actually happened, what was quoted or promised and by whom. */
  whereItStands: string;
  /** What is still unanswered, from either side. Empty is a correct answer. */
  openQuestions: string[];
  suggestedNextStep: string;
}

export interface ConversationDocument {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  /**
   * Which messaging surface this thread lives on.
   *
   * OPTIONAL IN THE TYPE because it is absent from every conversation written before the field
   * existed. Read it through `channelOf()` from constants/channels.ts, never directly - a direct
   * read gives `undefined` for most of the database.
   */
  channel?: ConversationChannel;
  /**
   * Required for WhatsApp, absent for Instagram.
   *
   * Conditionally required rather than relaxed to optional, so every existing row and every
   * WhatsApp write keeps the invariant it has always had.
   */
  whatsappAccountId: Types.ObjectId;
  /** Set only on Instagram threads. The workspace's connected Instagram professional account. */
  instagramAccountId?: Types.ObjectId | null;
  contactId: Types.ObjectId;
  leadId: string;
  displayName: string;
  assignedTo: Types.ObjectId | null;
  assignedTeam: string | null;
  lastHandledBy: Types.ObjectId | null;
  lastHandledAt: Date | null;
  /** Built-in stage value or an admin-defined custom stage key; see the schema note below. */
  stage: string;
  tags: Types.ObjectId[];
  summary: string | null;
  unreadCount: number;
  lastMessageAt: Date | null;
  lastMessagePreview: string | null;
  /** Timestamp of the most recent INBOUND message - separate from `lastMessageAt`, which mixes
   *  both directions, so nurture sweeps can tell "lead replied" from "we sent something". */
  lastInboundAt: Date | null;
  /** Timestamp of the most recent OUTBOUND message (any author), set at enqueue time - the
   *  clock nurture follow-ups measure silence from. */
  lastOutboundAt: Date | null;
  /**
   * The last outbound message that actually REACHED WhatsApp, of any author.
   *
   * Deliberately separate from `lastOutboundAt` above, which is stamped when a message is
   * queued. The difference is the whole point: a queued message that never sent would make an
   * unanswered customer look answered, and "has this customer been replied to" is the question
   * the attention list is built on. Null on every row written before this field existed, which
   * reads as "not established" rather than "never replied".
   */
  lastDeliveredOutboundAt: Date | null;
  /** As above, but only AI-authored sends - what "AI replied" means. See analytics/. */
  lastAiReplyAt: Date | null;
  /** The last AI send that failed for good (no further attempts). Null if none. */
  lastAiSendFailedAt: Date | null;
  nextFollowUpAt: Date | null;
  status: ConversationStatus;
  /** Whether ai-brain-service may auto-run the qualifying chat for this conversation. */
  aiAutomationEnabled: boolean;
  /** Set when the AI escalated and stopped automating; cleared when a human re-enables it. */
  aiAutomationPausedReason: string | null;
  /** When the endless-chat guard last paused this thread. Only newer messages are counted. */
  aiLoopPausedAt?: Date | null;
  /**
   * What the agent is FOR on this thread - a different question from whether it may speak.
   *
   * `aiAutomationEnabled` above answers "at all?" and carries every existing pause. This
   * answers "doing what?", and BOTH have to allow a send. Ordered that way on purpose: a mode
   * can only ever make the agent quieter than it is today, so no existing guard can be widened
   * by adding one. `post_booking` is the reason this exists - resuming the ordinary qualifying
   * agent after somebody books would start selling to a customer who has already bought.
   */
  aiMode: AiMode;
  /** When the owner was last detected typing manually into this chat from their own phone. */
  staffResume?: { at: Date; anchor: Date; actor: Types.ObjectId } | null;
  ownerLastTypedAt: Date | null;
  /** The owner wrote first, from their phone. Such a chat is never read or asked about. */
  phoneStartedAt: Date | null;
  /** When this lead asked to stop being contacted ("stop", "band karo", ...). Once set, no
   *  automation may ever message them again - the nurture sweep skips them and the send gate
   *  refuses AI-authored messages. Stays null for everyone who never asked. */
  optedOutAt: Date | null;
  /**
   * When the owner deleted this chat from the inbox. A SOFT delete, and the distinction is load
   * bearing rather than squeamish:
   *
   *  - A hard delete cannot stop a message already queued. AI replies sit in the outbound queue
   *    for 60-120s and are claimed by contact, not by conversation, so the row can vanish while
   *    the message still goes out.
   *  - LeadSubmission is simultaneously the import ledger and the idempotency guard. Removing a
   *    conversation's rows makes a Meta/Sheet lead re-import as brand new and get greeted twice.
   *  - Deleting the Contact can take a live thread on a second WhatsApp number with it.
   *
   * So: hidden from the inbox, excluded from every automation sweep, automation forced off. It
   * comes BACK if the lead messages again - silently swallowing a real customer's message is a
   * worse failure than an unwanted thread reappearing, and the dashboard is the only place the
   * owner would ever find out.
   */
  deletedAt: Date | null;
  /**
   * When a human explicitly approved messaging a MANUALLY ADDED lead first. Null for every lead
   * that arrived on its own, and for a manual lead the owner chose not to message.
   *
   * This exists because the auto-greet consent gate reads `LeadSource.autoGreetEnabled`, and a
   * hand-typed lead has no LeadSource at all - so the gate is skipped and the greeting would fire
   * unconditionally, making cold outbound permanently on and invisible for exactly the leads where
   * someone typed the number in themselves. This is that lead's own copy of the switch.
   */
  manualOutreachApprovedAt: Date | null;
  /**
   * How the owner knows a manually added lead, in his own words ("met at the wedding expo").
   * Goes into the opening message so a stranger can place us; without it the AI is instructed to
   * introduce the studio plainly rather than invent a reason it is in their chat.
   */
  manualOriginNote: string | null;
  /** Lead category (e.g. "event_photography") - which rate card / required fields apply. */
  aiCategory: string;
  /**
   * Whether this is a prospective customer at all - a different and prior question to
   * `aiCategory`. Set once by the intent gate so the classifier is not re-run on every message.
   */
  aiIntent: AiIntent;
  /**
   * Whether this conversation has been ESTABLISHED as a service lead, as opposed to what the
   * classifier made of the last message. Set to `confirmed` only once a qualifying AI reply has
   * actually been delivered - see constants/lead-qualification.ts for why that is the bar.
   *
   * Read by the eligibility gate to skip re-classifying later messages in a thread that is
   * already a known lead. It does NOT grant permission to reply: automation, manual takeover,
   * opt-out and quiet hours are separate and all still apply.
   */
  leadQualificationStatus: LeadQualificationStatus;
  /** When it became `confirmed` or `rejected`. Null while unknown. */
  leadQualifiedAt: Date | null;
  /** What caused the current status. See LEAD_QUALIFICATION_SOURCES. */
  leadQualificationSource: LeadQualificationSource | null;
  /** Facts the AI has learned about this lead so far - sent back to ai-brain-service every call. */
  leadMemory?: string;
  callbackRequest?: { state: string; source: string; context: string; at: Date };
  bookingRequest?: { state: string; source: string; context: string; at: Date };
  aiFacts: Record<string, unknown>;
  /** How many nurture follow-ups (day-2/5/9/15 style) have already fired for this conversation. */
  nurtureStep: number;
  /**
   * Whether the silence sequence may chase THIS lead. On unless the owner says otherwise.
   *
   * DELIBERATELY NOT `aiAutomationEnabled`. That flag decides whether the agent may speak at
   * all, so using it to stop chasing would also stop the agent REPLYING to a lead who writes in
   * - and "stop pestering them, but still answer if they come back" is the thing an owner
   * actually wants. Two different questions, two fields.
   *
   * The global NURTURE_ENABLED still outranks this: per-lead `true` on a deployment with the
   * sweep switched off sends nothing. This can only ever subtract.
   */
  nurtureEnabled: boolean;
  /**
   * When the owner last switched nurture back ON, and the reason this is a timestamp rather
   * than a boolean's side effect.
   *
   * The schedule is anchored to the customer's last message and our own sends cannot move it -
   * which is the property that stops the cadence drifting. The cost is that a lead paused for a
   * week comes back with every intervening step already overdue, and the sweep would work
   * through them one per tick: roughly fourteen messages over seven hours. Resetting the step
   * alone does not help, because step 0 is `anchor + 2h` and that is still weeks in the past.
   *
   * So resuming records its own moment, and the anchor becomes the LATER of this and the
   * customer's last message. Re-enabling restarts the sequence at +2h from now; a reply after
   * that takes the anchor back, exactly as it always did.
   */
  nurtureResumedAt: Date | null;
  /**
   * When a follow-up the lead was PROMISED is due to be sent to them. Null means none is owed.
   *
   * This is the durable record of a promise - "I'll send the packages tomorrow at 5", or the
   * lead's own "I'll confirm by Friday" - and it is deliberately a due time rather than a queued
   * message: nothing is drafted until the moment arrives, so the text is written against the
   * conversation as it actually stands then. Cleared the instant the lead writes again (see
   * updateConversationPreview) and claimed atomically by the sweep, so one promise can produce
   * at most one message. See followups/promise-follow-up.service.ts.
   */
  promisedFollowUpAt: Date | null;
  lastLeadCommitment?: { dueAt: Date; key: string; direction: string; quote: string | null; updatedAt: Date } | null;
  paymentInvoiceApproval?: { invoiceId: Types.ObjectId; generation: string; approvedAt: Date } | null;
  /** Identity of the promise, seeding the outbound idempotency key so a retry cannot double-send. */
  promisedFollowUpKey: string | null;
  /** Who owed whom: `contact_lead` = we promised to reach out, `await_lead` = they promised to. */
  promisedFollowUpDirection: 'contact_lead' | 'await_lead' | null;
  /** The lead's own words, quoted back into the prompt so the message references a real promise. */
  promisedFollowUpQuote: string | null;
  /**
   * When this lead said they are not going ahead - "we booked another photographer".
   *
   * STICKY. Nothing automatic ever clears it: not a later message, not automation being toggled
   * back on by an approval card or an owner instruction. Only an authorised human reopening the
   * lead does (see setAutomationForActor). Distinct from `optedOutAt`, which is a request about
   * contact rather than a decision about the service - see constants/sales-rejection.ts.
   */
  salesRejectedAt: Date | null;
  /** The lead's own words, so the owner can see what was read as a rejection. */
  salesRejectionQuote: string | null;
  /** Classifier or human. See SALES_REJECTION_SOURCES. */
  salesRejectionSource: SalesRejectionSource | null;
  /** The day the lead's event actually happens, read off `aiFacts` by conversations/event-date.ts
   *  (day-only, anchored at UTC midnight). Null whenever the lead has not given a date we can
   *  read - the common case for a fresh enquiry, and the case where every follow-up behaves
   *  exactly as it did before this column existed. */
  eventDate: Date | null;
  /** When the owner's "shoot tomorrow" reminder was sent for this booking. Claimed atomically,
   *  exactly like `newLeadAlertSentAt`, so a booking can never be reminded about twice. */
  eventReminderSentAt: Date | null;
  /**
   * The lead source this conversation was imported from, if any. Null for a lead who simply
   * messaged the studio.
   *
   * Kept so the auto-greet sweep can re-read the source at send time rather than trusting what was
   * true at import - the point of a pause is that the owner can still change his mind inside it.
   */
  leadSourceId: Types.ObjectId | null;
  /**
   * When the AI may open the conversation with an imported lead - submission time plus a
   * deliberate pause. Null when the source did not ask for it, which is the default.
   *
   * Deferred rather than sent during the import for two reasons. The import poll is every ten
   * minutes, so greeting inline means a lead who filled the form thirty seconds before a tick is
   * messaged thirty seconds later - which reads as surveillance, not service. And a pause that
   * only exists in memory is lost on restart, taking the greet with it.
   */
  autoGreetDueAt: Date | null;
  /** When it actually went. Claimed atomically, so overlapping sweeps greet once between them. */
  autoGreetSentAt: Date | null;
  /** Why a claimed greeting was closed out without sending (e.g. 'too_late'). Null when it went. */
  autoGreetSkippedReason: string | null;
  /** When the owner was asked whether this booking's payment came in - the day after the event.
   *  Claimed atomically like every other one-shot here, so he is asked once, not once per sweep. */
  paymentPromptSentAt: Date | null;
  /** The code he replies with, e.g. "B4 collected". Two shoots finishing the same weekend make a
   *  bare "collected" ambiguous, and crediting the wrong booking would leave real money
   *  uncollected while the system believed otherwise. */
  paymentPromptCode: string | null;
  /** When he confirmed the money arrived. Set only by his explicit reply - never inferred. */
  paymentSettledAt: Date | null;
  /** When the single polite nudge went to the client. One, then it is a human's job: past one
   *  message about money a bot is not the right sender. */
  paymentChaseSentAt: Date | null;
  /** When the owner's "🔔 new lead" WhatsApp alert was sent for this conversation. Stays null
   *  until it goes out, and is claimed atomically, so a webhook retry can never double-alert. */
  newLeadAlertSentAt: Date | null;
  /** When the owner's phone was actually called (via Vapi/VoiceLink) because this lead's alert
   *  went unanswered - see ai-brain/owner-call-escalation.service.ts. Claimed atomically, exactly
   *  like `newLeadAlertSentAt`, so the same lead can never dial the owner twice. */
  ownerCallEscalationSentAt: Date | null;
  /** Vapi's id for that call, kept only until its outcome has been read back. Accepting a call
   *  request is not the same as the phone ringing - a dead SIP trunk, no wallet balance or a
   *  rejected number all return a happy 2xx from Vapi and then fail silently downstream. */
  ownerCallEscalationCallId: string | null;
  /** What actually became of the call, in Vapi's own words ('ended'/'customer-did-not-answer'/a
   *  SIP failure). Null while still unknown; set once and never polled again. */
  ownerCallEscalationOutcome: string | null;
  /** 0-100, recomputed from `aiFacts` plus `leadScoreSignals` by conversations/lead-score.ts
   *  every time an input changes. 0 for a lead who has told us nothing at all. */
  leadScore: number;
  /** `hot` / `warm` / `cold` / `low_intent` - which band `leadScore` falls in, denormalised so
   *  the inbox list and the nurture sweep can read it without recomputing. */
  leadScoreBand: string;
  /** WHICH signals fired, as LEAD_SCORE_SIGNALS keys. Two jobs: it is the breakdown the lead
   *  panel renders (the missing ones tell the owner what to ask next), and it is the memory that
   *  makes the two behavioural signals sticky - "they asked for a price" is a fact about this
   *  lead's history, not about their latest message. */
  leadScoreSignals: string[];
  /** When the owner's "🔥 hot lead" WhatsApp alert was sent. Claimed atomically, exactly like
   *  `newLeadAlertSentAt`, so a score oscillating around 80 can only ever alert once. */
  leadScoreHotAlertSentAt: Date | null;
  /** The AI's catch-up read of this whole thread - what the owner sees instead of scrolling
   *  twenty messages. Named `aiSummary` rather than `summary` because `summary` above is the
   *  human-written CRM note and the two must not overwrite each other. Null until someone asks
   *  for one: it is generated on demand, never on every inbound message. */
  aiSummary: ConversationAiSummary | null;
  /**
   * What became of the customer's latest message, as far as the AI is concerned. Null until a
   * message arrives after this field existed.
   *
   * TWO JOBS. It is the durable half of the inbound turn: the debounce window that groups a
   * customer's messages lives in memory, so a restart (or a brain call that failed) used to lose
   * the turn and the customer was never answered. A turn that is still open past `dueAt` is
   * picked up again. And it is the answer to "why has nobody replied?", which staff otherwise
   * had to read server logs for. See whatsapp/ingestion/inbound-turn.service.ts.
   */
  aiTurn: ConversationAiTurn | null;
  /** When `aiSummary` was written. */
  aiSummaryGeneratedAt: Date | null;
  /** How many messages the thread held when `aiSummary` was written. A summary is stale - and
   *  only then worth paying the AI to redo - once the thread has more messages than this. */
  aiSummaryMessageCount: number | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Where one inbound turn stands. `pending`, `processing` and `retry` are open; the rest are final. */
export const AI_TURN_STATUSES = Object.freeze({
  PENDING: 'pending',
  PROCESSING: 'processing',
  RETRY: 'retry',
  /** A reply was queued for the customer. */
  REPLIED: 'replied',
  /** A person has to act first: an approval, an escalation, a paused workspace. */
  WAITING: 'waiting',
  /** The AI looked and deliberately said nothing. */
  SKIPPED: 'skipped',
  /** It should have answered and could not, after every retry. */
  FAILED: 'failed',
} as const);

export type AiTurnStatus = (typeof AI_TURN_STATUSES)[keyof typeof AI_TURN_STATUSES];

export interface ConversationAiTurn {
  /** The inbound message this turn answers - the last one, when several arrived together. */
  messageId: Types.ObjectId;
  status: AiTurnStatus;
  attempts: number;
  /** When an open turn may be picked up again. Null once it is final. */
  dueAt: Date | null;
  /** A code, never customer text. crm-api/app/ai_status.py puts it into words. */
  reason: string | null;
  updatedAt: Date;
}

const conversationAiTurnSchema = new mongoose.Schema<ConversationAiTurn>(
  {
    messageId: { type: mongoose.Schema.Types.ObjectId, ref: 'Message', required: true },
    status: { type: String, enum: Object.values(AI_TURN_STATUSES), required: true },
    attempts: { type: Number, default: 0, min: 0 },
    dueAt: { type: Date, default: null },
    reason: { type: String, trim: true, maxlength: 80, default: null },
    updatedAt: { type: Date, required: true },
  },
  { _id: false },
);

const conversationSchema = new mongoose.Schema<ConversationDocument>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },

    channel: {
      type: String,
      enum: CONVERSATION_CHANNEL_VALUES,
      // No `default`. A default would write 'whatsapp' onto every new document, which is
      // harmless - but it would also tempt readers into trusting the field directly, and the
      // historical rows still have nothing. Absent stays absent, and `channelOf()` is the single
      // place that decides what absent means.
      index: true,
    },

    whatsappAccountId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'WhatsAppAccount',
      // CONDITIONALLY REQUIRED, not optional. Relaxing it outright would let a WhatsApp thread be
      // written without an account - the invariant every existing query depends on - to make room
      // for a channel that does not use the field at all.
      required(this: { channel?: unknown }) {
        return this.channel !== CONVERSATION_CHANNELS.INSTAGRAM;
      },
      index: true,
    },

    instagramAccountId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InstagramAccount',
      default: null,
      index: true,
    },

    contactId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Contact',
      required: true,
      index: true,
    },

    leadId: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      match: /^LEAD-\d{8}-[A-Z0-9]{6}$/,
    },

    displayName: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 160,
    },

    assignedTo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },

    assignedTeam: {
      type: String,
      trim: true,
      maxlength: 120,
      default: null,
    },

    lastHandledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },

    lastHandledAt: {
      type: Date,
      default: null,
    },

    // Not a Mongoose enum: a stage may be a built-in value or an admin-defined custom stage's
    // key (see modules/stages). Usability is checked at the service layer, not the schema.
    stage: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      minlength: 1,
      maxlength: 60,
      default: CONVERSATION_STAGES.NEW,
    },

    tags: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'Tag',
        },
      ],
      default: [],
    },

    summary: {
      type: String,
      trim: true,
      maxlength: 2000,
      default: null,
    },

    unreadCount: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },

    lastMessageAt: {
      type: Date,
      default: null,
    },

    lastMessagePreview: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },

    lastInboundAt: {
      type: Date,
      default: null,
    },

    lastOutboundAt: {
      type: Date,
      default: null,
    },

    lastDeliveredOutboundAt: {
      type: Date,
      default: null,
    },

    lastAiReplyAt: {
      type: Date,
      default: null,
    },

    lastAiSendFailedAt: {
      type: Date,
      default: null,
    },

    nextFollowUpAt: {
      type: Date,
      default: null,
    },

    status: {
      type: String,
      required: true,
      enum: CONVERSATION_STATUS_VALUES,
      default: CONVERSATION_STATUSES.OPEN,
    },

    aiAutomationEnabled: {
      type: Boolean,
      required: true,
      // On unless someone turns it off. Every path that creates a conversation already set this
      // explicitly to true, so the `false` this used to default to only ever applied to a thread
      // created some way nobody had thought about - and a lead the AI silently ignores is the
      // hardest kind of bug to notice, because nothing appears to go wrong.
      default: true,
    },

    aiAutomationPausedReason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },

    aiLoopPausedAt: {
      type: Date,
      default: null,
    },

    aiMode: {
      type: String,
      required: true,
      enum: AI_MODE_VALUES,
      // Every conversation that already exists reads as `qualifying`, which is exactly what it
      // has been doing. Adding this field changes no live behaviour on deploy.
      default: AI_MODES.QUALIFYING,
    },

    staffResume: { type: mongoose.Schema.Types.Mixed, default: undefined },
    ownerLastTypedAt: {
      type: Date,
      default: null,
    },

    phoneStartedAt: {
      type: Date,
      default: null,
    },

    optedOutAt: {
      type: Date,
      default: null,
    },

    deletedAt: {
      type: Date,
      default: null,
    },

    manualOutreachApprovedAt: {
      type: Date,
      default: null,
    },

    manualOriginNote: {
      type: String,
      default: null,
      trim: true,
      maxlength: 200,
    },

    aiCategory: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: 60,
      default: 'unknown',
    },

    // Not a Mongoose enum, for the same reason `leadScoreBand` and `stage` are not: every
    // conversation written before this field existed must still load, and the gate owns what
    // counts as a valid verdict. See constants/ai-intents.ts for why this is not `aiCategory`.
    aiIntent: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 30,
      default: DEFAULT_AI_INTENT,
    },

    // Not a Mongoose enum, for exactly the reason aiIntent is not one: every conversation
    // written before this field existed must still load. Mongoose applies `default` on read for
    // a missing path, so a legacy document behaves as `unknown` - gated normally, the way all
    // conversations were before this existed - without a migration.
    leadQualificationStatus: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 20,
      default: DEFAULT_LEAD_QUALIFICATION_STATUS,
    },

    leadQualifiedAt: {
      type: Date,
      default: null,
    },

    leadQualificationSource: {
      type: String,
      trim: true,
      maxlength: 40,
      default: null,
    },

    leadMemory: { type: String, maxlength: 3500 },
    callbackRequest: { type: mongoose.Schema.Types.Mixed },
    bookingRequest: { type: mongoose.Schema.Types.Mixed },
    aiFacts: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },

    nurtureStep: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },

    nurtureEnabled: {
      type: Boolean,
      required: true,
      // ON for every new lead, and for every conversation written before this field existed -
      // Mongoose returns the default for an absent field, so no backfill is needed and none is
      // implied. Both creation paths inherit it: `Conversation.create` directly, and
      // `upsertConversationForContact` through its `setDefaultsOnInsert: true`.
      default: true,
    },

    nurtureResumedAt: {
      type: Date,
      default: null,
    },

    promisedFollowUpAt: {
      type: Date,
      default: null,
    },
    lastLeadCommitment: { type: mongoose.Schema.Types.Mixed, default: null },
    paymentInvoiceApproval: { type: mongoose.Schema.Types.Mixed, default: null },

    promisedFollowUpKey: {
      type: String,
      default: null,
      trim: true,
      maxlength: 200,
    },

    promisedFollowUpDirection: {
      type: String,
      enum: ['contact_lead', 'await_lead', null],
      default: null,
    },

    promisedFollowUpQuote: {
      type: String,
      default: null,
      trim: true,
      maxlength: 300,
    },

    salesRejectedAt: {
      type: Date,
      default: null,
    },

    salesRejectionQuote: {
      type: String,
      default: null,
      trim: true,
      maxlength: 300,
    },

    salesRejectionSource: {
      type: String,
      enum: [...SALES_REJECTION_SOURCE_VALUES, null],
      default: null,
    },

    eventDate: {
      type: Date,
      default: null,
    },

    eventReminderSentAt: {
      type: Date,
      default: null,
    },

    leadSourceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'LeadSource',
      default: null,
    },

    autoGreetDueAt: {
      type: Date,
      default: null,
    },

    autoGreetSentAt: {
      type: Date,
      default: null,
    },

    autoGreetSkippedReason: {
      type: String,
      default: null,
    },

    paymentPromptSentAt: {
      type: Date,
      default: null,
    },

    paymentPromptCode: {
      type: String,
      trim: true,
      uppercase: true,
      maxlength: 2,
      default: null,
    },

    paymentSettledAt: {
      type: Date,
      default: null,
    },

    paymentChaseSentAt: {
      type: Date,
      default: null,
    },

    newLeadAlertSentAt: {
      type: Date,
      default: null,
    },

    ownerCallEscalationSentAt: {
      type: Date,
      default: null,
    },

    ownerCallEscalationCallId: {
      type: String,
      trim: true,
      maxlength: 120,
      default: null,
    },

    ownerCallEscalationOutcome: {
      type: String,
      trim: true,
      maxlength: 200,
      default: null,
    },

    leadScore: {
      type: Number,
      required: true,
      min: 0,
      max: 100,
      default: 0,
    },

    // Not a Mongoose enum, for the same reason `stage` is not: the band is derived from a
    // number by conversations/lead-score.ts, and a document written before a band was added
    // must still load. Validity is the scorer's business, not the schema's.
    leadScoreBand: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 30,
      default: DEFAULT_LEAD_SCORE_BAND,
    },

    leadScoreSignals: {
      type: [String],
      default: () => [],
    },

    leadScoreHotAlertSentAt: {
      type: Date,
      default: null,
    },

    // Stored as a nested object rather than five flat columns because it is written and read as
    // one thing - the AI produces all five fields in a single call, and a half-updated summary
    // would be worse than none. `_id: false`: it is a value, not a sub-document with identity.
    aiTurn: {
      type: conversationAiTurnSchema,
      default: null,
    },

    aiSummary: {
      type: new mongoose.Schema<ConversationAiSummary>(
        {
          headline: { type: String, trim: true, maxlength: 200, default: '' },
          whatTheyAskedFor: { type: String, trim: true, maxlength: 2000, default: '' },
          whereItStands: { type: String, trim: true, maxlength: 2000, default: '' },
          openQuestions: { type: [String], default: () => [] },
          suggestedNextStep: { type: String, trim: true, maxlength: 500, default: '' },
        },
        { _id: false },
      ),
      default: null,
    },

    aiSummaryGeneratedAt: {
      type: Date,
      default: null,
    },

    aiSummaryMessageCount: {
      type: Number,
      min: 0,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

// The recovery sweep's own query: open turns whose time has come. Partial, so the index holds only
// the handful of turns in flight rather than every conversation ever answered.
conversationSchema.index(
  { 'aiTurn.dueAt': 1 },
  { name: 'ai_turn_due', partialFilterExpression: { 'aiTurn.dueAt': { $type: 'date' } } },
);

conversationSchema.index(
  {
    organizationId: 1,
    whatsappAccountId: 1,
    contactId: 1,
  },
  {
    unique: true,
  },
);

conversationSchema.index({
  organizationId: 1,
  whatsappAccountId: 1,
  updatedAt: -1,
});

conversationSchema.index({
  organizationId: 1,
  assignedTo: 1,
  updatedAt: -1,
});

conversationSchema.index({
  organizationId: 1,
  stage: 1,
  updatedAt: -1,
});

conversationSchema.index({
  organizationId: 1,
  tags: 1,
  updatedAt: -1,
});

conversationSchema.index({
  organizationId: 1,
  nextFollowUpAt: 1,
});

// The nurture sweep scans across every organization (see nurture-sweep.service.ts), so this
// index is not organization-prefixed like the others above.
conversationSchema.index({
  aiAutomationEnabled: 1,
  stage: 1,
  lastOutboundAt: 1,
});

// The pre-event owner reminder scans across every organization as well (see
// event-reminder.service.ts): won conversations with an event inside the next 24 hours that have
// not been reminded about yet.
conversationSchema.index({
  stage: 1,
  eventDate: 1,
  eventReminderSentAt: 1,
});

// The promised-follow-up sweep scans across every organization as well (see
// followups/promise-follow-up.service.ts). Sparse because the overwhelming majority of
// conversations owe nothing: only the few with a live promise are ever in this index.
conversationSchema.index(
  { promisedFollowUpAt: 1 },
  { partialFilterExpression: { promisedFollowUpAt: { $type: 'date' } } },
);

// The morning handover read scans across every organization too (see handover-read.service.ts):
// automation-off conversations the owner last typed into before today.
conversationSchema.index({
  aiAutomationEnabled: 1,
  ownerLastTypedAt: 1,
});

export const Conversation: Model<ConversationDocument> =
  (mongoose.models.Conversation as Model<ConversationDocument> | undefined) ??
  mongoose.model<ConversationDocument>('Conversation', conversationSchema);
