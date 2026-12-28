import { type QueryFilter, type Types, type UpdateQuery } from 'mongoose';

import { AI_INTENTS, type AiIntent } from '../../constants/ai-intents.js';
import {
  LEAD_QUALIFICATION_SOURCES,
  LEAD_QUALIFICATION_STATUSES,
  type LeadQualificationSource,
} from '../../constants/lead-qualification.js';
import { CONVERSATION_CHANNELS } from '../../constants/channels.js';
import { CONVERSATION_STAGES } from '../../constants/conversation-stages.js';
import { type ConversationStatus } from '../../constants/conversation-statuses.js';
import {
  SALES_REJECTION_PAUSED_REASON,
  type SalesRejectionSource,
} from '../../constants/sales-rejection.js';
import { type DatabaseSession } from '../../config/database.js';
import { toObjectId } from '../../types/common.js';
import { isUnansweredValue } from '../lead-sources/lead-field-rules.js';
import {
  aiResponseStatusFilter,
  enquiryClassFilter,
  needsAttentionFilter,
} from '../analytics/classification-filters.js';
import {
  type AiResponseStatus,
  type EnquiryClass,
} from '../analytics/conversation-classification.js';
import { AI_MODES, type AiMode } from '../../constants/call-outcomes.js';
import {
  EVENT_PASSED_PAUSED_PREFIX,
  WENT_QUIET_PAUSED_REASONS,
} from '../../constants/automation-pauses.js';
import {
  AI_TURN_STATUSES,
  Conversation,
  type AiTurnStatus,
  type ConversationAiSummary,
  type ConversationDocument,
} from './conversation.model.js';
import { eventDateFromFacts } from './event-date.js';

/** Any value Mongoose will accept where an `_id` is expected. */
type ObjectIdLike = Types.ObjectId | string;

const removeUndefinedValues = <T extends object>(value: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(value).filter(([, entryValue]) => entryValue !== undefined),
  ) as Partial<T>;

/**
 * "Not deleted by the owner." Spread into every query that either shows a conversation to a human
 * or picks one up for automation.
 *
 * A NAMED CONSTANT RATHER THAN A LITERAL, because the failure it prevents is silent and specific:
 * a sweep query that forgets this keeps nurturing, greeting, reminding and payment-chasing a
 * conversation the owner deleted and can no longer see. Hidden-but-still-messaging is strictly
 * worse than never having had a delete button. Grep `NOT_DELETED` to audit the full set; the
 * exceptions are deliberate and commented at each site.
 */
const NOT_DELETED = Object.freeze({ deletedAt: null });

export const createConversation = (conversationData: Partial<ConversationDocument>) =>
  Conversation.create(conversationData);

export interface FindConversationByIdParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
}

export const findConversationById = ({
  conversationId,
  organizationId,
}: FindConversationByIdParams = {}) => {
  const filter: QueryFilter<ConversationDocument> = {
    ...NOT_DELETED,
    _id: conversationId,
  };

  if (organizationId) {
    filter.organizationId = organizationId;
  }

  return Conversation.findOne(filter).exec();
};

export interface ListConversationsParams {
  organizationId?: ObjectIdLike;
  whatsappAccountId?: ObjectIdLike;
  assignedTo?: ObjectIdLike;
  stage?: string;
  tagIds?: readonly ObjectIdLike[];
  status?: ConversationStatus;
  /** enquiry / not_enquiry / needs_review - see analytics/conversation-classification.ts. */
  enquiryClass?: EnquiryClass;
  /** ai_replied / awaiting_ai_reply / ai_paused / ai_reply_failed / ai_not_needed / needs_review. */
  aiStatus?: AiResponseStatus;
  /** Conversations a human should look at, whatever the AI made of them. */
  needsAttention?: boolean;
  /**
   * Free text matched against the lead's display name, for the Leads screen's search box.
   *
   * DISPLAY NAME ONLY, AND THAT IS A DELIBERATE LIMIT. The obvious next field is the phone
   * number, and it cannot be searched: the contact holds it encrypted and `select: false`, so
   * there is no plaintext for a regex to match and building one would mean decrypting every
   * contact in the organisation on every keystroke. Message bodies are out for the same reason
   * plus volume. `displayName` is a plain, required, indexed-adjacent string on the
   * conversation itself, which is why it is the one field this can honestly offer.
   */
  search?: string;
  limit?: number;
  skip?: number;
}

/**
 * A case-insensitive "contains" match on the lead's name.
 *
 * THE INPUT IS ESCAPED, NOT TRUSTED. It arrives from a search box, so a user typing `.*` or
 * `(((` would otherwise either match everything or throw an invalid-regex error from the driver.
 * Escaping every metacharacter makes the query mean exactly what was typed.
 *
 * NOT ANCHORED, because people search for a surname as readily as a first name. That costs an
 * index on this field - the organisation filter still narrows it first, and this runs as a
 * residual match over one studio's conversations rather than a full-collection scan.
 */
const displayNameSearchFilter = (search: string) => ({
  displayName: { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' },
});

export const listConversations = ({
  organizationId,
  whatsappAccountId,
  assignedTo,
  stage,
  tagIds,
  status,
  enquiryClass,
  aiStatus,
  needsAttention,
  search,
  limit = 50,
  skip = 0,
  now = new Date(),
}: ListConversationsParams & { now?: Date } = {}) => {
  const filter: QueryFilter<ConversationDocument> = {
    ...NOT_DELETED,
    organizationId,
  };

  if (whatsappAccountId) {
    filter.whatsappAccountId = whatsappAccountId;
  }

  if (assignedTo) {
    filter.assignedTo = assignedTo;
  }

  if (stage) {
    filter.stage = stage;
  }

  // Match-ALL: the conversation must carry every requested tag.
  if (Array.isArray(tagIds) && tagIds.length > 0) {
    filter.tags = { $all: tagIds };
  }

  if (status) {
    filter.status = status;
  }

  // The derived filters are ANDed in rather than assigned, because each can contribute its own
  // `$expr`/`$or` and a second assignment would silently drop the first. Combining "enquiries"
  // with "awaiting a reply" has to mean both, not whichever was applied last.
  const derived = [
    ...(enquiryClass ? [enquiryClassFilter(enquiryClass)] : []),
    ...(aiStatus ? [aiResponseStatusFilter(aiStatus)] : []),
    ...(needsAttention ? [needsAttentionFilter(now)] : []),
    // ANDed with the rest, so searching inside a filtered list narrows it rather than
    // replacing it: "show me Priya, among the contacted leads" has to mean both.
    // An all-whitespace box is NOT a filter - it would match every row through the empty
    // pattern and look like the search silently failed.
    ...(search && search.trim() ? [displayNameSearchFilter(search.trim())] : []),
  ];

  if (derived.length > 0) {
    filter.$and = [...((filter.$and as object[] | undefined) ?? []), ...derived];
  }

  return Conversation.find(filter)
    .sort({
      updatedAt: -1,
    })
    .skip(skip)
    .limit(limit)
    .exec();
};

export interface FindConversationByAccountAndContactParams {
  organizationId?: ObjectIdLike;
  whatsappAccountId?: ObjectIdLike;
  contactId?: ObjectIdLike;
}

export const findConversationByAccountAndContact = ({
  organizationId,
  whatsappAccountId,
  contactId,
}: FindConversationByAccountAndContactParams = {}) =>
  Conversation.findOne({
    organizationId,
    whatsappAccountId,
    contactId,
  }).exec();

export interface UpsertConversationForContactParams {
  organizationId?: ObjectIdLike;
  whatsappAccountId?: ObjectIdLike;
  contactId?: ObjectIdLike;
  leadId?: string;
  displayName?: string;
  defaults?: Partial<ConversationDocument>;
}

export const upsertConversationForContact = ({
  organizationId,
  whatsappAccountId,
  contactId,
  leadId,
  displayName,
  defaults = {},
}: UpsertConversationForContactParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      organizationId,
      whatsappAccountId,
      contactId,
    },
    {
      $setOnInsert: {
        organizationId,
        whatsappAccountId,
        contactId,
        leadId,
        displayName,
        ...defaults,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      upsert: true,
      runValidators: true,
      setDefaultsOnInsert: true,
    },
  ).exec();

export interface UpdateConversationPreviewParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  lastMessageAt?: Date | null;
  lastMessagePreview?: string | null;
  unreadCountIncrement?: number;
  nextFollowUpAt?: Date | null;
  /** Set by inbound ingestion only - separate from `lastMessageAt`, which mixes both directions. */
  lastInboundAt?: Date | null;
  /** Set by outbound enqueue only (Phase 1's existing timing: at enqueue, not at delivery). */
  lastOutboundAt?: Date | null;
  expectedCycle?: { lastInboundAt: Date | null; nurtureResumedAt: Date | null };
  session?: DatabaseSession;
}

export const updateConversationPreview = ({
  conversationId,
  organizationId,
  lastMessageAt,
  lastMessagePreview,
  unreadCountIncrement = 0,
  nextFollowUpAt,
  lastInboundAt,
  lastOutboundAt,
  expectedCycle,
  session,
}: UpdateConversationPreviewParams = {}) => {
  const update: UpdateQuery<ConversationDocument> = {
    $set: removeUndefinedValues({
      lastMessageAt,
      lastMessagePreview,
      nextFollowUpAt,
      lastInboundAt,
      lastOutboundAt,
      // A deleted chat comes back the moment the lead writes in again. Keyed on `lastInboundAt`
      // specifically - an OUTBOUND message must not resurrect it, or the very queued reply the
      // delete was meant to stop would undo the delete on its way out.
      //
      // The alternative - staying hidden - means a real customer's message lands nowhere and
      // nobody ever learns it arrived. A thread reappearing is visible and takes one click to
      // deal with; a silently swallowed enquiry is neither.
      deletedAt: lastInboundAt ? null : undefined,
      // THE SILENCE SEQUENCE RESTARTS WHEN THE CUSTOMER SPEAKS, and this is where that happens -
      // atomically with the very timestamp the schedule is anchored on, so the two can never
      // disagree. Without it the step carries over: the lead writes in, and the next nudge is
      // owed step*24h after their new message instead of two hours, which is the quiet failure
      // rather than the noisy one.
      //
      // Keyed on `lastInboundAt` for the same reason as `deletedAt` above - our own outbound
      // must not reset it, or every nudge would re-arm the sequence it just advanced.
      // See ai-brain/silence-schedule.ts.
      nurtureStep: lastInboundAt ? 0 : undefined,
      // A PROMISED FOLLOW-UP IS OFF THE MOMENT THEY WRITE BACK. The whole point of the message
      // is to restart a conversation that went quiet; if the lead is already typing, sending
      // "you said you'd confirm by Friday" on Friday is answering a question nobody asked.
      //
      // Clearing it here rather than in the sweep is what makes the cancellation reliable: it
      // is the same atomic write that records their message, so there is no window in which a
      // sweep could read a promise the lead has already superseded. Keyed on `lastInboundAt`
      // for the same reason as the two above - our own outbound must never cancel it.
      //
      // Extraction runs AFTER this on the burst flush, so a reply that contains a fresh promise
      // clears the old one here and writes the new one there, in that order. See
      // followups/promise-follow-up.service.ts.
      promisedFollowUpAt: lastInboundAt ? null : undefined,
      promisedFollowUpKey: lastInboundAt ? null : undefined,
      promisedFollowUpDirection: lastInboundAt ? null : undefined,
      promisedFollowUpQuote: lastInboundAt ? null : undefined,
    }),
  };

  if (unreadCountIncrement !== 0) {
    update.$inc = {
      unreadCount: unreadCountIncrement,
    };
  }

  if (Object.keys(update.$set ?? {}).length === 0) {
    delete update.$set;
  }

  return Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      ...expectedCycle,
    },
    update,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();
};

export interface TouchConversationParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  session?: DatabaseSession;
}

/**
 * Bumps `updatedAt` without changing anything else. The inbox is ordered by `updatedAt`, so a
 * lead that gets a second form submission but no new message would otherwise stay buried where
 * it was. `$currentDate` is used because an empty `$set` is not a modification at all.
 */
export const touchConversation = ({
  conversationId,
  organizationId,
  session,
}: TouchConversationParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $currentDate: {
        updatedAt: true,
      },
    },
    {
      returnDocument: 'after',
      timestamps: false,
      session,
    },
  ).exec();

export interface UpdateConversationAccountParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  whatsappAccountId: ObjectIdLike;
  actorId?: ObjectIdLike | null;
  now?: Date;
  session?: DatabaseSession;
}

/**
 * Re-homes a lead onto a different WhatsApp number, so the customer's reply to that number
 * lands back in this thread rather than opening a second one. Can fail with a duplicate-key
 * error when the contact already has a thread on the target number — the unique
 * `(organizationId, whatsappAccountId, contactId)` index is what makes that impossible to get
 * wrong silently, and the service turns it into a 409.
 */
export const updateConversationAccount = ({
  conversationId,
  organizationId,
  whatsappAccountId,
  actorId = null,
  now = new Date(),
  session,
}: UpdateConversationAccountParams) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $set: removeUndefinedValues({
        whatsappAccountId: toObjectId(whatsappAccountId),
        lastInboundAt: null,
        lastHandledBy: actorId ? toObjectId(actorId) : undefined,
        lastHandledAt: actorId ? now : undefined,
      }),
    },
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface MarkConversationReadParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  session?: DatabaseSession;
}

/**
 * Clears the unread counter when an agent opens the conversation. A no-op update (still
 * returns the current doc) when it is already 0, so callers can always use the result.
 */
export const markConversationRead = ({
  conversationId,
  organizationId,
  session,
}: MarkConversationReadParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $set: {
        unreadCount: 0,
      },
    },
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface UpdateAssignmentParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  assignedTo?: ObjectIdLike | null;
  assignedTeam?: string | null;
  lastHandledBy?: ObjectIdLike | null;
  lastHandledAt?: Date;
  session?: DatabaseSession;
}

export const updateAssignment = ({
  conversationId,
  organizationId,
  assignedTo,
  assignedTeam,
  lastHandledBy,
  lastHandledAt = new Date(),
  session,
}: UpdateAssignmentParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $set: removeUndefinedValues({
        assignedTo,
        assignedTeam,
        lastHandledBy,
        lastHandledAt,
      }),
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface ConversationTagParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  tagId?: ObjectIdLike;
  session?: DatabaseSession;
}

export const addTagToConversation = ({
  conversationId,
  organizationId,
  tagId,
  session,
}: ConversationTagParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $addToSet: {
        tags: tagId,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export const removeTagFromConversation = ({
  conversationId,
  organizationId,
  tagId,
  session,
}: ConversationTagParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $pull: {
        tags: tagId,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface SetAiModeParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  aiMode: AiMode;
  /** Set alongside the mode when silencing, so the UI can say WHY it is quiet. */
  aiAutomationPausedReason?: string | null;
  session?: DatabaseSession;
}

/**
 * Sets what the agent is for on one conversation, and the on/off switch to match.
 *
 * WRITTEN TOGETHER, NOT SEPARATELY. `aiMode: 'off'` with `aiAutomationEnabled: true` is a
 * conversation that claims to be running and sends nothing, which is indistinguishable from a
 * bug when somebody looks at the row. The two are one decision, so they are one write - and
 * doing it in a single `$set` means no reader can observe the half-applied state.
 */
export const setAiMode = ({
  conversationId,
  organizationId,
  aiMode,
  aiAutomationPausedReason = null,
  session,
}: SetAiModeParams) =>
  Conversation.findOneAndUpdate(
    { _id: conversationId, organizationId },
    {
      $set: {
        aiMode,
        aiAutomationEnabled: aiMode !== AI_MODES.OFF,
        aiAutomationPausedReason,
      },
    } as UpdateQuery<ConversationDocument>,
    { returnDocument: 'after', runValidators: true, session },
  ).exec();

export interface SetNurtureEnabledParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  nurtureEnabled: boolean;
  /**
   * The moment of resuming, written only when switching ON.
   *
   * See the model: the schedule is anchored to the customer's last message and our sends cannot
   * move it, so a lead paused for a week returns with every step overdue and would be chased
   * once per tick until it caught up. Recording when we resumed gives the anchor something
   * newer to use.
   */
  nurtureResumedAt?: Date | null;
  session?: DatabaseSession;
}

/**
 * Turns the silence sequence on or off for ONE lead.
 *
 * `nurtureStep` is reset alongside the resume timestamp rather than left where it was, so the
 * sequence restarts at +2h instead of resuming mid-cadence - the two have to move together or
 * the step count outlives the anchor it was counted against.
 *
 * Switching OFF deliberately leaves both alone: nothing is chasing the lead while it is off, so
 * there is nothing to reset, and preserving them means an owner who toggles off and straight
 * back on has not silently lost their place to a mis-tap.
 */
export const setNurtureEnabled = ({
  conversationId,
  organizationId,
  nurtureEnabled,
  nurtureResumedAt = null,
  session,
}: SetNurtureEnabledParams) =>
  Conversation.findOneAndUpdate(
    { _id: conversationId, organizationId },
    {
      $set: nurtureEnabled
        ? { nurtureEnabled: true, nurtureResumedAt, nurtureStep: 0 }
        : { nurtureEnabled: false },
    } as UpdateQuery<ConversationDocument>,
    { returnDocument: 'after', runValidators: true, session },
  ).exec();

export interface UpdateAutomationStateParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  aiAutomationEnabled: boolean;
  aiAutomationPausedReason?: string | null;
  session?: DatabaseSession;
}

/**
 * Turns AI automation on/off for one conversation. wam-crm-ai is the source of truth for this -
 * ai-brain-service has no memory of it at all, it just answers "given automation is running,
 * what should happen next" on every call.
 */
export const updateAutomationState = ({
  conversationId,
  organizationId,
  aiAutomationEnabled,
  aiAutomationPausedReason = null,
  session,
}: UpdateAutomationStateParams) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $set: {
        aiAutomationEnabled,
        aiAutomationPausedReason,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

/**
 * Stops the AI in a chat that has become a loop - see ai-brain/loop-guard.ts.
 *
 * ONLY WHILE IT IS STILL ON, so it can never write over a pause somebody else has just set; null
 * means there was nothing left to stop. The time is kept after the AI is turned back on, and only
 * messages newer than it are counted, or the same evidence would pause the chat again at once.
 */
export const pauseForEndlessChat = ({
  conversationId,
  organizationId,
  reason,
  now = new Date(),
  session,
}: {
  conversationId: ObjectIdLike;
  organizationId: ObjectIdLike;
  reason: string;
  now?: Date;
  session?: DatabaseSession;
}) =>
  Conversation.findOneAndUpdate(
    { _id: conversationId, organizationId, aiAutomationEnabled: true },
    {
      $set: { aiAutomationEnabled: false, aiAutomationPausedReason: reason, aiLoopPausedAt: now },
    },
    { returnDocument: 'after', runValidators: true, session },
  ).exec();

/**
 * Who wins when the incoming facts and the stored blob both have something under the same key.
 *
 *  - STORED       Gap-fill only: nothing already on the conversation is ever overwritten. This
 *                 is what the two form routes need. A form is a snapshot taken BEFORE the
 *                 conversation started - it must never clobber what the AI or a human has
 *                 learned since, even when it arrives later.
 *
 *  - NEW_ANSWERS  A REAL ANSWER WINS, whichever side it is on. An incoming answer overwrites a
 *                 stored non-answer ("not decided yet") and a stale stored answer alike, while
 *                 an incoming non-answer only ever fills a gap and never erases an answer. This
 *                 is what an AI turn needs: the lead who says "actually make it the 14th" has
 *                 corrected us, and the AI is handed the stored blob on every call anyway, so an
 *                 unchanged key simply comes back unchanged.
 *
 * "Is this a real answer" is `isUnansweredValue` - the same single judgement
 * lead-sources/lead-field-rules.ts defines and conversations/lead-score.ts scores by, so the
 * blob and the score can never disagree about whether the lead has told us something.
 */
export const AI_FACTS_PRECEDENCE = Object.freeze({
  STORED: 'stored',
  NEW_ANSWERS: 'new_answers',
} as const);

export type AiFactsPrecedence = (typeof AI_FACTS_PRECEDENCE)[keyof typeof AI_FACTS_PRECEDENCE];

export interface MergeConversationAiContextParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  /** Canonical facts: a lead form's answers (see lead-sources/lead-field-rules.ts) or what the
   *  AI learned this turn (ai-brain/ai-brain.service.ts). */
  facts?: Record<string, unknown>;
  /** A key of ai-brain/category-playbooks.ts, or `unknown`/null to leave the category alone. */
  category?: string | null;
  /** Defaults to STORED - the gap-filling behaviour every form route has always had. */
  factsPrecedence?: AiFactsPrecedence;
  /** "Now" for reading a bare "12 January" as next January rather than last. */
  now?: Date;
  session?: DatabaseSession;
}

/** `Conversation.aiCategory`'s default - "nobody has worked out what this lead wants yet". Kept
 *  in step with the model's own default rather than imported from a lead-source module, which
 *  would point this repository at a feature that depends on it. */
const UNKNOWN_AI_CATEGORY = 'unknown';

/** Mongo field names cannot start with `$` or contain a dot, and `aiFacts` is a Mixed blob a
 *  form question's own text can end up keying. */
const isStorableFactKey = (key: string): boolean =>
  key !== '' && !key.startsWith('$') && !key.includes('.');

/**
 * Writes what we have just learned about a lead onto the conversation - a form's answers, or the
 * facts the AI picked up in this turn - without losing what was already there.
 *
 * An aggregation-pipeline update rather than the plain `$set` its neighbours use, because a
 * merge cannot be expressed as a `$set`: dotted `aiFacts.event_date` paths would clobber, and a
 * read-then-write would race the AI writing facts at the same moment. `$mergeObjects` decides
 * who wins by ORDER - later operands overwrite earlier ones - which is how both precedences
 * below are one expression each:
 *
 *   STORED        [incoming, stored]                     -> pure gap-filling
 *   NEW_ANSWERS   [incoming non-answers, stored, incoming answers]
 *
 * The NEW_ANSWERS split is done here in JavaScript rather than in the pipeline because "is this
 * a real answer" is `isUnansweredValue`, a substring judgement over a list of phrases people
 * actually type ("abhi decide nahi kiya"), and that is not something to reimplement in Mongo
 * expressions. An incoming non-answer therefore still fills an EMPTY key - the AI needs to read
 * "not decided yet" back next turn to know it already asked - but can never erase an answer.
 *
 * `aiCategory` moves only off its `unknown` default - a category the AI or a human already
 * settled on outranks a keyword guess. Values are wrapped in `$literal` so a budget answer of
 * "$5000" is stored as text instead of being read as a field path.
 *
 * The typed `eventDate` column is refreshed from the merged result afterwards - see
 * `applyEventDateFromFacts` below - so the one fact the whole follow-up cadence turns on is
 * never left sitting only as a string inside the blob.
 */
export const mergeConversationAiContext = async ({
  conversationId,
  organizationId,
  facts = {},
  category = null,
  factsPrecedence = AI_FACTS_PRECEDENCE.STORED,
  now = new Date(),
  session,
}: MergeConversationAiContextParams = {}) => {
  const storableFacts = Object.fromEntries(
    Object.entries(facts).filter(([key]) => isStorableFactKey(key)),
  );

  const normalizedCategory = (category ?? '').trim().toLowerCase();
  const hasCategory = normalizedCategory !== '' && normalizedCategory !== UNKNOWN_AI_CATEGORY;
  const hasFacts = Object.keys(storableFacts).length > 0;

  if (!hasFacts && !hasCategory) {
    return Conversation.findOne({ _id: conversationId, organizationId }).exec();
  }

  const stage: Record<string, unknown> = {};

  if (hasFacts) {
    if (factsPrecedence === AI_FACTS_PRECEDENCE.NEW_ANSWERS) {
      const answered = Object.fromEntries(
        Object.entries(storableFacts).filter(([, value]) => !isUnansweredValue(value)),
      );
      const unanswered = Object.fromEntries(
        Object.entries(storableFacts).filter(([, value]) => isUnansweredValue(value)),
      );

      stage.aiFacts = {
        $mergeObjects: [
          { $literal: unanswered },
          { $ifNull: ['$aiFacts', {}] },
          { $literal: answered },
        ],
      };
    } else {
      stage.aiFacts = {
        $mergeObjects: [{ $literal: storableFacts }, { $ifNull: ['$aiFacts', {}] }],
      };
    }
  }

  if (hasCategory) {
    stage.aiCategory = {
      $cond: [
        { $in: [{ $ifNull: ['$aiCategory', UNKNOWN_AI_CATEGORY] }, ['', UNKNOWN_AI_CATEGORY]] },
        normalizedCategory,
        '$aiCategory',
      ],
    };
  }

  const updated = await Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    [{ $set: stage }],
    {
      returnDocument: 'after',
      session,
      // The update above is an aggregation pipeline (an array), not a plain update document -
      // Mongoose requires this flag to tell the two apart and refuses an array update without it.
      updatePipeline: true,
    },
  ).exec();

  if (!updated) {
    return updated;
  }

  // The typed `eventDate` column is derived from the facts blob, so it is refreshed from the
  // MERGED result rather than from the incoming facts: an existing answer outranks a new one here
  // exactly as it does in the merge above, and reading the merged document is what makes the two
  // agree. A second small write rather than part of the pipeline because parsing "12th September"
  // is JavaScript, not an aggregation expression.
  const withEventDate = await applyEventDateFromFacts({
    conversationId,
    organizationId,
    facts: updated.aiFacts,
    now,
    session,
  });

  return withEventDate ?? updated;
};

export interface ApplyEventDateFromFactsParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  /** Any facts blob - a form's answers, the AI's learned facts, or a merged conversation's own. */
  facts?: Record<string, unknown> | null;
  now?: Date;
  session?: DatabaseSession;
}

/**
 * Copies the event date out of a facts blob into the typed `eventDate` column.
 *
 * The single place that write happens, called from `mergeConversationAiContext` above (both form
 * routes) and from the AI-brain qualifying loop (ai-brain.service.ts) when the AI learns a date
 * mid-conversation. Returns null - and writes nothing - when the facts carry no readable date,
 * so an unparseable "not decided yet" never clears a date somebody already gave us.
 */
export const applyEventDateFromFacts = ({
  conversationId,
  organizationId,
  facts,
  now = new Date(),
  session,
}: ApplyEventDateFromFactsParams = {}) => {
  const eventDate = eventDateFromFacts(facts, now);

  if (!eventDate) {
    return Promise.resolve(null);
  }

  return Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $set: {
        eventDate,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();
};

export interface UpdateLeadScoreParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  /** 0-100, from conversations/lead-score.ts. */
  score: number;
  /** The band that score falls in - denormalised so the inbox never recomputes. */
  band: string;
  /** The LEAD_SCORE_SIGNALS keys that fired. Written whole, not merged: the caller has already
   *  folded in whatever the conversation remembered (the two behavioural signals are sticky), so
   *  this is the complete, current breakdown. */
  signals: readonly string[];
  session?: DatabaseSession;
}

/**
 * Writes a freshly computed lead score onto the conversation.
 *
 * A plain `$set` like its neighbours: the score is a pure function of the facts blob and the
 * signals the caller passes, so a last-writer-wins race between two recomputes lands on the same
 * answer either way. Nothing here decides anything - crossing into HOT is claimed separately
 * (`claimHotLeadAlert` below), so a score written twice cannot alert twice.
 */
export const updateLeadScore = ({
  conversationId,
  organizationId,
  score,
  band,
  signals,
  session,
}: UpdateLeadScoreParams) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $set: {
        leadScore: score,
        leadScoreBand: band,
        leadScoreSignals: [...signals],
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface SetAiIntentParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  intent: AiIntent;
  session?: DatabaseSession;
}

/**
 * Records what the intent gate decided, so it is decided once rather than per message.
 *
 * Last-writer-wins, unlike the first-write-wins merge `aiCategory` uses. That is deliberate: a
 * verdict is a judgement that can legitimately be revised - the owner re-enables automation on
 * a thread we called a non-lead, it turns into a real enquiry, and the next classification
 * should stick. A category, by contrast, swaps the whole playbook and must not wobble.
 *
 * WITH ONE EXCEPTION: `unclear` never replaces `sales_lead`. "Unclear" is a verdict about one
 * short message ("hmm", "ok let me see"), not evidence that the enquiry before it was a mistake,
 * and losing the enquiry here is how the AI used to forget it was talking to a customer.
 */
export const setAiIntent = ({
  conversationId,
  organizationId,
  intent,
  session,
}: SetAiIntentParams) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      ...(intent === AI_INTENTS.UNCLEAR ? { aiIntent: { $ne: AI_INTENTS.SALES_LEAD } } : {}),
    },
    { $set: { aiIntent: intent } } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface UpdateConversationSummaryParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  summary: ConversationAiSummary;
  /** How many messages the thread held when this summary was read. The staleness clock. */
  messageCount: number;
  generatedAt?: Date;
  session?: DatabaseSession;
}

/**
 * Stores a freshly generated conversation summary, whole.
 *
 * Last-writer-wins like its neighbours, and safe to be: two concurrent regenerations read the
 * same thread, so whichever lands second is at least as current as the one it replaced. The
 * message count is written in the same `$set` as the text it describes - a summary whose
 * staleness clock could be updated without its body would silently claim to be current.
 */
export const updateConversationSummary = ({
  conversationId,
  organizationId,
  summary,
  messageCount,
  generatedAt = new Date(),
  session,
}: UpdateConversationSummaryParams) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $set: {
        aiSummary: summary,
        aiSummaryGeneratedAt: generatedAt,
        aiSummaryMessageCount: messageCount,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface ClaimHotLeadAlertParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  now?: Date;
  session?: DatabaseSession;
}

/**
 * Atomically claims the right to send this conversation's one "🔥 hot lead" owner alert - the
 * same conditional-update claim as `claimNewLeadAlert` and `claimEventReminder`, on
 * `leadScoreHotAlertSentAt: null`.
 *
 * This is the whole anti-spam guarantee. A lead sitting on 80 who answers three more questions
 * recomputes to HOT three more times, and a lead who drops to 75 and climbs back is HOT again -
 * the claim is what makes all of that produce exactly one buzz on the owner's phone, ever.
 */
export const claimHotLeadAlert = ({
  conversationId,
  organizationId,
  now = new Date(),
  session,
}: ClaimHotLeadAlertParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      leadScoreHotAlertSentAt: null,
    },
    {
      $set: {
        leadScoreHotAlertSentAt: now,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface MarkOwnerTookOverParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  pausedReason: string;
  /** Kept for good: a later message from the owner replaces the paused reason, not this. */
  startedFromPhone?: boolean;
  now?: Date;
  session?: DatabaseSession;
}

/**
 * Records that the real business owner replied directly from their own phone (not through this
 * CRM's dashboard) and instantly switches automation off - the owner's own message takes
 * priority over anything the AI would have said next.
 */
export const markOwnerTookOver = ({
  conversationId,
  organizationId,
  pausedReason,
  startedFromPhone = false,
  now = new Date(),
  session,
}: MarkOwnerTookOverParams) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $set: {
        aiAutomationEnabled: false,
        aiAutomationPausedReason: pausedReason,
        ownerLastTypedAt: now,
        staffResume: null,
        ...(startedFromPhone ? { phoneStartedAt: now } : {}),
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface FindRecentlyEscalatedConversationParams {
  organizationId?: ObjectIdLike;
}

/**
 * The single most recently AI-escalated conversation still waiting on a human - what "the
 * escalation I just got a card for" means when an owner replies with free text and no code to
 * anchor it to. Deliberately excludes owner-takeover (`ownerLastTypedAt` set): that pause means
 * the owner is personally handling the thread already, not waiting for the AI to be told what to
 * do, and excludes opt-outs (`optedOutAt` set), which nothing may ever re-automate.
 *
 * Instagram threads are excluded too: the instruction resumes the AI on a WhatsApp thread, and
 * an Instagram DM is not one the brain answers. `$ne` keeps historical rows with no `channel`
 * (which are all WhatsApp) in the result.
 */
export const findMostRecentlyEscalatedConversation = ({
  organizationId,
}: FindRecentlyEscalatedConversationParams = {}) =>
  Conversation.findOne({
    organizationId,
    aiAutomationEnabled: false,
    aiAutomationPausedReason: { $ne: null },
    ownerLastTypedAt: null,
    optedOutAt: null,
    channel: { $ne: CONVERSATION_CHANNELS.INSTAGRAM },
    ...NOT_DELETED,
  })
    .sort({ updatedAt: -1 })
    .exec();

export interface UpdateStageParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  stage?: string;
  expectedStage?: string;
  lastHandledBy?: ObjectIdLike | null;
  lastHandledAt?: Date;
  session?: DatabaseSession;
}

export const updateStage = ({
  conversationId,
  organizationId,
  stage,
  expectedStage,
  lastHandledBy,
  lastHandledAt = new Date(),
  session,
}: UpdateStageParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      ...(expectedStage === undefined ? {} : { stage: expectedStage }),
    },
    {
      $set: removeUndefinedValues({
        stage,
        lastHandledBy,
        lastHandledAt,
      }),
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface SoftDeleteConversationParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  now?: Date;
  session?: DatabaseSession;
}

/**
 * Hides a conversation and stops every automation on it in one write.
 *
 * `aiAutomationEnabled: false` is not belt-and-braces on top of the `deletedAt` filters - it is
 * the part that holds if a future query forgets the filter, and it is also what the OUTBOUND SEND
 * GATE already checks on every AI-authored message, including ones queued minutes ago. Setting
 * both means a delete stops work that is already in flight, not just work not yet started.
 *
 * `$set` on a filter that does not itself exclude deleted rows, so deleting twice is a harmless
 * no-op rather than a 404.
 */
export const softDeleteConversation = ({
  conversationId,
  organizationId,
  now = new Date(),
  session,
}: SoftDeleteConversationParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $set: {
        deletedAt: now,
        aiAutomationEnabled: false,
        aiAutomationPausedReason: 'The owner deleted this chat.',
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface RestoreConversationParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  session?: DatabaseSession;
}

/**
 * Undoes a delete. Deliberately does NOT switch automation back on: the lead's situation has moved
 * on since it was hidden, and quietly resuming an AI sales conversation days later is a decision
 * only a person should make. The owner gets the thread back and the existing toggle to restart it.
 */
export const restoreConversation = ({
  conversationId,
  organizationId,
  session,
}: RestoreConversationParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $set: {
        deletedAt: null,
        aiAutomationPausedReason: null,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

/**
 * The one reader that sees deleted rows. Needed because `findConversationById` filters them out,
 * which is correct for every normal operation and useless for restoring one.
 */
export const findConversationByIdIncludingDeleted = ({
  conversationId,
  organizationId,
}: FindConversationByIdParams = {}) =>
  Conversation.findOne(
    removeUndefinedValues({ _id: conversationId, organizationId }),
  ).exec();

export interface SetAiCategoryParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  aiCategory?: string;
  lastHandledBy?: ObjectIdLike | null;
  session?: DatabaseSession;
}

/**
 * A HUMAN overriding the AI's classification. Deliberately a plain `$set`, unlike
 * `mergeConversationAiContext`, whose `$cond` only ever writes over `''`/`unknown`.
 *
 * That first-write-wins rule exists to stop the MODEL swapping the playbook on turn four, and it
 * is right for the model - but it also makes a misclassification permanent, which is the whole
 * reason this function exists. The owner looking at the thread knows better than the classifier
 * that read one ambiguous opening line, so when a person says "this is a wedding", it is a
 * wedding, and it takes effect on the very next turn.
 *
 * Nothing here validates the key: a category with no playbook resolves to the `unknown` fallback
 * rather than throwing (see playbookForCategory). The service layer restricts the input to keys
 * that actually exist; this is the storage primitive.
 */
export const setAiCategory = ({
  conversationId,
  organizationId,
  aiCategory,
  lastHandledBy,
  session,
}: SetAiCategoryParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $set: removeUndefinedValues({
        aiCategory,
        lastHandledBy,
        lastHandledAt: new Date(),
      }),
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

// --------------------------------------------------------------------------
// The day-2/5/9/15 nurture sweep: conversations that got at least one outbound message, are
// still in an active pipeline stage, and still have automation on (an automation-off
// conversation - including one already marked cold - is naturally excluded here).
// --------------------------------------------------------------------------
/** Everything that is neither won, lost nor closed - a deal still worth chasing. */
const ACTIVE_PIPELINE_STAGES = [
  CONVERSATION_STAGES.NEW,
  CONVERSATION_STAGES.CONTACTED,
  CONVERSATION_STAGES.QUALIFIED,
  CONVERSATION_STAGES.PROPOSAL,
];

export interface FindNurturableConversationsParams {
  organizationId?: ObjectIdLike;
  /** Cursor: only conversations with `_id` greater than this. Used to page through a large scan
   *  without `skip()`, which degrades on large offsets. */
  afterId?: ObjectIdLike;
  limit?: number;
  /** Anything whose event has already happened is past chasing. Defaults to now. */
  now?: Date;
}

export const findNurturableConversations = ({
  organizationId,
  afterId,
  limit = 200,
  now = new Date(),
}: FindNurturableConversationsParams = {}) => {
  const filter: QueryFilter<ConversationDocument> = {
    ...NOT_DELETED,
    stage: { $in: ACTIVE_PIPELINE_STAGES },
    aiAutomationEnabled: true,
    // THE PER-LEAD SWITCH, enforced in the QUERY rather than in the sweep's loop. A disabled
    // lead is never read, never claimed and never stepped, so turning it off takes effect on
    // the next tick with nothing queued to cancel - there is no pre-queued nurture message in
    // this design, every send is decided at sweep time.
    //
    // `$ne: false` rather than `true`: a conversation written before this field existed has no
    // `nurtureEnabled` key at all, and `{ nurtureEnabled: true }` would silently exclude every
    // one of them. The model defaults it to true on read; this makes the query agree.
    nurtureEnabled: { $ne: false },
    lastOutboundAt: { $ne: null },
    // Never chase someone the gate has read as not a customer. `lastOutboundAt` above already
    // keeps out threads the AI has never spoken in, but a staff member answering a vendor by
    // hand would otherwise make that thread nurturable - and a "still looking for a
    // photographer?" sent to somebody's accounts department is the same mistake in slower
    // motion. Only an explicit non_lead verdict is excluded, so the field being `unknown` on
    // every conversation written before the gate existed changes nothing.
    aiIntent: { $ne: AI_INTENTS.NON_LEAD },
    // A lead who asked to stop is never nurturable again. `aiAutomationEnabled: false` above
    // already covers them the moment they opt out, but this is the guarantee that survives
    // somebody flipping automation back on from the dashboard: opting out outranks the toggle.
    optedOutAt: null,
    // A LEAD WHO SAID NO IS NEVER NURTURED AGAIN. Sticky and separate from the automation flag
    // beside it precisely because that flag gets turned back on by paths that are not a decision
    // to reopen a rejected lead - an owner instruction, an approval card. See
    // constants/sales-rejection.ts.
    salesRejectedAt: null,
    // The event has to still be ahead of us. This is an events business: a lead whose wedding was
    // last month is not a slow deal, it is a finished one, and "still looking for a photographer?"
    // arriving after the day is the single clearest sign nobody is reading these. A lead who never
    // told us a date stays nurturable - no date is unknown, not past.
    $or: [{ eventDate: null }, { eventDate: { $gte: now } }],
  };

  if (organizationId) {
    filter.organizationId = organizationId;
  }

  if (afterId) {
    filter._id = { $gt: afterId };
  }

  return Conversation.find(filter)
    .sort({
      _id: 1,
    })
    .limit(limit)
    .exec();
};

export interface BumpNurtureStepParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  step: number;
  expectedCycle?: { lastInboundAt: Date | null; nurtureResumedAt: Date | null };
  session?: DatabaseSession;
}

export const bumpNurtureStep = ({
  conversationId,
  organizationId,
  step,
  expectedCycle,
  session,
}: BumpNurtureStepParams) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      ...expectedCycle,
    },
    {
      $set: {
        nurtureStep: step,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface SetPromisedFollowUpParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  dueAt: Date;
  key: string;
  direction: 'contact_lead' | 'await_lead';
  quote?: string | null;
  session?: DatabaseSession;
}

/**
 * Records that this lead is owed a message at `dueAt`.
 *
 * An unconditional `$set`, so a lead who moves the time ("make it 6 instead") moves the promise
 * rather than accumulating a second one - matching how the owner's reminder is rescheduled in
 * the same breath. One promise per conversation is the invariant; the conversation IS the
 * record, which is why no collection was added for this.
 */
export const setPromisedFollowUp = ({
  conversationId,
  organizationId,
  dueAt,
  key,
  direction,
  quote = null,
  session,
}: SetPromisedFollowUpParams) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $set: {
        promisedFollowUpAt: dueAt,
        promisedFollowUpKey: key,
        promisedFollowUpDirection: direction,
        promisedFollowUpQuote: quote ? quote.slice(0, 300) : null,
        lastLeadCommitment: { dueAt, key, direction, quote: quote ? quote.slice(0, 300) : null, updatedAt: new Date() },
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface FindDuePromisedFollowUpsParams {
  organizationId?: ObjectIdLike;
  afterId?: ObjectIdLike;
  limit?: number;
  now?: Date;
}

/**
 * Conversations whose promised time has arrived.
 *
 * Deliberately NOT filtered on `aiAutomationEnabled`, stage or opt-out the way
 * `findNurturableConversations` is - the sweep re-reads those per conversation at the moment of
 * sending, and the outbound pipeline checks them again after that. Filtering here as well would
 * silently drop promises instead of recording why they were skipped.
 */
export const findDuePromisedFollowUps = ({
  organizationId,
  afterId,
  limit = 200,
  now = new Date(),
}: FindDuePromisedFollowUpsParams = {}) => {
  const filter: QueryFilter<ConversationDocument> = {
    ...NOT_DELETED,
    // `$type: 'date'` rather than `$ne: null`, and it has to be: the index backing this is
    // partial on exactly that predicate (see conversation.model.ts), and MongoDB only uses a
    // partial index when the query provably matches a subset of it. Spelling the same
    // predicate here makes that implication trivial instead of leaving it to the planner to
    // infer from a `$lte` on a Date.
    promisedFollowUpAt: { $type: 'date', $lte: now },
  };

  if (organizationId) {
    filter.organizationId = organizationId;
  }

  if (afterId) {
    filter._id = { $gt: afterId };
  }

  return Conversation.find(filter).sort({ _id: 1 }).limit(limit).exec();
};

export interface ClaimPromisedFollowUpParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  /** The exact due time the caller read. The claim fails if anything has moved it since. */
  dueAt: Date;
  session?: DatabaseSession;
}

/**
 * Takes ownership of a due promise, clearing it in the same write.
 *
 * COMPARE-AND-SET ON THE DUE TIME, not a plain clear, and that is the whole point: two sweeps
 * racing on one conversation both read `promisedFollowUpAt`, both try to claim, and exactly one
 * matches. The loser gets null back and sends nothing. The same match also fails when the lead
 * replied between the read and the claim - `updateConversationPreview` has already nulled the
 * field by then - so the cancellation-on-reply rule is enforced a second time, at the latest
 * possible instant, without a separate check that could go stale.
 *
 * Cleared BEFORE the message is drafted rather than after it is enqueued. A crash in between
 * therefore loses the follow-up instead of repeating it, which is the correct way round: a
 * promise silently not kept is a missed opportunity, the same message twice is a bad experience
 * the lead actually notices. The outbound idempotency key covers the ordinary retry anyway.
 */
export const claimPromisedFollowUp = ({
  conversationId,
  organizationId,
  dueAt,
  session,
}: ClaimPromisedFollowUpParams) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      promisedFollowUpAt: dueAt,
    },
    {
      $set: {
        promisedFollowUpAt: null,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'before',
      session,
    },
  ).exec();

export interface RestorePromisedFollowUpClaimParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  /** The due time the claim cleared. Put back exactly, so the normal schedule resumes. */
  dueAt: Date;
  /** The promise key read at claim time; a reply or a new promise since then changes it. */
  key: string | null;
  /** `lastInboundAt` read at claim time; a reply since then moves it. */
  lastInboundAt: Date | null;
}

/**
 * Hands a claimed promise back, untouched, when the sweep learns after claiming that it must not
 * run now (the workspace's Follow-ups were locked in between).
 *
 * Conditional on the promise still being the one that was claimed: a lead who replied in the
 * meantime has moved `lastInboundAt` (and had the promise nulled by `updateConversationPreview`),
 * and a new promise has set its own due time - either way there is nothing to restore.
 */
export const restorePromisedFollowUpClaim = ({
  conversationId,
  organizationId,
  dueAt,
  key,
  lastInboundAt,
}: RestorePromisedFollowUpClaimParams) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      promisedFollowUpAt: null,
      promisedFollowUpKey: key,
      lastInboundAt,
    },
    { $set: { promisedFollowUpAt: dueAt } } as UpdateQuery<ConversationDocument>,
    { returnDocument: 'after' },
  ).exec();

export interface MarkSalesRejectedParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  quote?: string | null;
  source: SalesRejectionSource;
  pausedReason?: string;
  now?: Date;
  session?: DatabaseSession;
}

/**
 * Records that this lead said they are not going ahead, and stops everything automated.
 *
 * ONE WRITE, FIVE EFFECTS, and they have to be atomic. Splitting them would leave a window in
 * which the rejection is recorded but the pending promise is not yet cancelled - and that window
 * is exactly when a sweep would send "as promised, here are the packages" to somebody who just
 * said they booked a different photographer.
 *
 *   - `salesRejectedAt` is the sticky fact, which only a human reopen clears.
 *   - `aiAutomationEnabled: false` makes every EXISTING guard - the send gate, the auto-greet
 *     filter, the eligibility check - stop this conversation without any of them needing to
 *     learn about rejection. The sticky field is what survives those being flipped back on.
 *   - the four `promisedFollowUp*` fields are nulled, which cancels a pending customer-facing
 *     promise follow-up through the same mechanism an inbound reply uses.
 *
 * STICKY ON WRITE TOO: the filter refuses to overwrite an existing rejection, so a second
 * classifier verdict cannot quietly restate or re-date a decision already recorded - and a
 * human-sourced rejection cannot be downgraded to a classifier-sourced one. Returns null when
 * it was already rejected, which the caller reads as "nothing to do".
 *
 * NEVER SETS `optedOutAt`. That belongs to the opt-out mechanism alone; conflating them would
 * mean a service rejection silently triggering the opt-out alert and confirmation flow.
 */
export const markSalesRejected = ({
  conversationId,
  organizationId,
  quote = null,
  source,
  pausedReason = SALES_REJECTION_PAUSED_REASON,
  now = new Date(),
  session,
}: MarkSalesRejectedParams) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      salesRejectedAt: null,
    },
    {
      $set: {
        salesRejectedAt: now,
        salesRejectionQuote: quote ? quote.slice(0, 300) : null,
        salesRejectionSource: source,
        aiAutomationEnabled: false,
        aiAutomationPausedReason: pausedReason,
        promisedFollowUpAt: null,
        promisedFollowUpKey: null,
        promisedFollowUpDirection: null,
        promisedFollowUpQuote: null,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface ClearSalesRejectionParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  session?: DatabaseSession;
}

/**
 * Reopens a rejected lead. The ONLY thing that clears the sticky fact.
 *
 * Deliberately does not touch `aiAutomationEnabled` - its one caller is
 * `setAutomationForActor`, which is already turning automation on in the same transaction and
 * is already behind the `ai.automation.manage` permission. Splitting it this way means this
 * function cannot, by itself, start anything sending.
 *
 * Leaves `salesRejectionQuote` and `salesRejectionSource` in place on purpose: the lead did say
 * it, the CRM history should keep saying they said it, and `salesRejectedAt` being null is what
 * every guard reads.
 */
export const clearSalesRejection = ({
  conversationId,
  organizationId,
  session,
}: ClearSalesRejectionParams) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      salesRejectedAt: { $ne: null },
    },
    {
      $set: {
        salesRejectedAt: null,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      session,
    },
  ).exec();

export interface MarkConversationColdParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  pausedReason: string;
  expectedCycle?: { lastInboundAt: Date | null; nurtureResumedAt: Date | null };
  session?: DatabaseSession;
}

/**
 * A lead that never replied to the full nurture cadence. Deliberately does not touch `stage` -
 * a human may still revive it - it only turns automation off (like `updateAutomationState`) so
 * the dashboard shows it is no longer being chased and the nurture sweep stops scanning it.
 */
export const markConversationCold = ({
  conversationId,
  organizationId,
  pausedReason,
  expectedCycle,
  session,
}: MarkConversationColdParams) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      // Already off means a person stepped in since the sweep read this lead. Their pause must not
      // be relabelled as silence, which is the one kind that undoes itself when the lead writes.
      aiAutomationEnabled: true,
      ...expectedCycle,
    },
    {
      $set: {
        aiAutomationEnabled: false,
        aiAutomationPausedReason: pausedReason,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface ReviveQuietConversationParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
}

/**
 * Switches the AI back on for a lead who went quiet, was marked so by the system, and has now
 * written in again. Returns null when there was nothing to undo, which is nearly always.
 *
 * The whole safety argument is in the filter: only a pause the system itself set for silence is
 * matched, and never one standing beside an opt-out, a rejection or an AI switched off by hand.
 */
export const reviveQuietConversation = ({
  conversationId,
  organizationId,
}: ReviveQuietConversationParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      aiAutomationEnabled: false,
      aiMode: { $ne: AI_MODES.OFF },
      optedOutAt: null,
      salesRejectedAt: null,
      $or: [
        { aiAutomationPausedReason: { $in: [...WENT_QUIET_PAUSED_REASONS] } },
        { aiAutomationPausedReason: { $regex: `^${EVENT_PASSED_PAUSED_PREFIX}` } },
      ],
    },
    { $set: { aiAutomationEnabled: true, aiAutomationPausedReason: null } },
    { returnDocument: 'after', runValidators: true },
  ).exec();

export interface AiTurnParams {
  conversationId: ObjectIdLike;
  organizationId: ObjectIdLike;
  messageId: ObjectIdLike;
  now?: Date;
}

/**
 * Opens the turn for a message that has just arrived, replacing whatever an EARLIER one became.
 *
 * Messages are saved in the order they come in but not necessarily finished in it: a photo waits
 * for its download while the question typed after it goes straight through. The newest message owns
 * the turn, because its thread holds the older ones; the other way round the question is lost.
 *
 * `dueAt` is when the recovery sweep may take it if nothing else has: the debounce window closing
 * normally gets there first, so this only matters when the process that held the window is gone.
 */
export const openAiTurn = ({
  conversationId,
  organizationId,
  messageId,
  dueAt,
  now = new Date(),
}: AiTurnParams & { dueAt: Date }) =>
  Conversation.updateOne(
    {
      _id: conversationId,
      organizationId,
      $or: [{ aiTurn: null }, { 'aiTurn.messageId': { $lt: toObjectId(messageId) } }],
    },
    {
      $set: {
        aiTurn: {
          messageId: toObjectId(messageId),
          status: AI_TURN_STATUSES.PENDING,
          attempts: 0,
          dueAt,
          reason: null,
          updatedAt: now,
        },
      },
    } as UpdateQuery<ConversationDocument>,
  ).exec();

/**
 * Takes the turn, or returns null because somebody else has it, it is already finished, or a
 * newer message has replaced it.
 *
 * ATOMIC, AND THE ONLY WAY IN. The debounce window and the recovery sweep both come through here,
 * so one message can be worked on by one of them at a time however many processes there are. The
 * lease is what lets a turn whose worker died be taken again.
 */
export const claimAiTurn = ({
  conversationId,
  organizationId,
  messageId,
  leaseUntil,
  now = new Date(),
}: AiTurnParams & { leaseUntil: Date }) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      'aiTurn.messageId': toObjectId(messageId),
      $or: [
        { 'aiTurn.status': { $in: [AI_TURN_STATUSES.PENDING, AI_TURN_STATUSES.RETRY] } },
        { 'aiTurn.status': AI_TURN_STATUSES.PROCESSING, 'aiTurn.dueAt': { $lte: now } },
      ],
    },
    {
      $set: {
        'aiTurn.status': AI_TURN_STATUSES.PROCESSING,
        'aiTurn.dueAt': leaseUntil,
        'aiTurn.updatedAt': now,
      },
      $inc: { 'aiTurn.attempts': 1 },
    },
    { returnDocument: 'after' },
  ).exec();

/** Records how the turn ended. A no-op once a newer message has opened its own. */
export const finishAiTurn = ({
  conversationId,
  organizationId,
  messageId,
  status,
  reason = null,
  dueAt = null,
  now = new Date(),
}: AiTurnParams & { status: AiTurnStatus; reason?: string | null; dueAt?: Date | null }) =>
  Conversation.updateOne(
    { _id: conversationId, organizationId, 'aiTurn.messageId': toObjectId(messageId) },
    {
      $set: {
        'aiTurn.status': status,
        'aiTurn.reason': reason,
        'aiTurn.dueAt': dueAt,
        'aiTurn.updatedAt': now,
      },
    },
  ).exec();

/** Turns nobody finished: a window lost to a restart, a worker that died, or a retry now due. */
export const findDueAiTurns = ({ now = new Date(), limit = 20 }: { now?: Date; limit?: number } = {}) =>
  Conversation.find({
    ...NOT_DELETED,
    'aiTurn.dueAt': { $lte: now },
    'aiTurn.status': {
      $in: [AI_TURN_STATUSES.PENDING, AI_TURN_STATUSES.PROCESSING, AI_TURN_STATUSES.RETRY],
    },
  })
    .sort({ 'aiTurn.dueAt': 1 })
    .limit(limit)
    .exec();

/** False once the customer has said something newer, which will be answered in its own turn. */
export const isLatestInboundMessage = async ({
  conversationId,
  organizationId,
  messageId,
}: Omit<AiTurnParams, 'now'>): Promise<boolean> => {
  const conversation = await Conversation.findOne(
    { _id: conversationId, organizationId },
    { aiTurn: 1 },
  ).exec();

  return !conversation?.aiTurn || conversation.aiTurn.messageId.toString() === messageId.toString();
};

export interface MarkOptedOutParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  pausedReason: string;
  now?: Date;
  session?: DatabaseSession;
}

/**
 * Records that the lead themselves asked not to be contacted again, and switches automation off
 * in the same write.
 *
 * Unlike `markConversationCold` (a guess the sweep made about silence) and `markOwnerTookOver`
 * (a decision the owner made), this is the lead's own instruction, so `optedOutAt` is a separate
 * durable field rather than only a paused reason: the nurture sweep's query and the outbound send
 * gate both read it, and neither may be undone by someone flicking the dashboard's automation
 * toggle back on. The stage is left alone - the conversation still belongs in the pipeline
 * wherever a human put it.
 */
export const markOptedOut = ({
  conversationId,
  organizationId,
  pausedReason,
  now = new Date(),
  session,
}: MarkOptedOutParams) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $set: {
        optedOutAt: now,
        aiAutomationEnabled: false,
        aiAutomationPausedReason: pausedReason,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

// --------------------------------------------------------------------------
// The 9am morning handover read: conversations the owner took over by typing into the lead's
// chat themselves (Phase 1's markOwnerTookOver sets both fields below), where that last touch
// happened on an earlier day - i.e. they picked it up yesterday or before and have not come
// back to it since. Conversations that already have a pending approval card open are filtered
// out by the sweep itself (handover-read.service.ts), not here: that lives in a different
// collection, and one open question per conversation is enforced by the approval model's own
// partial unique index.
// --------------------------------------------------------------------------
export interface FindConversationsDueForHandoverReadParams {
  organizationId?: ObjectIdLike;
  /** Start of "today" in the business timezone - anything touched before this is due. */
  before: Date;
  /** Cursor: only conversations with `_id` greater than this (paging without `skip()`). */
  afterId?: ObjectIdLike;
  limit?: number;
}

export const findConversationsDueForHandoverRead = ({
  organizationId,
  before,
  afterId,
  limit = 200,
}: FindConversationsDueForHandoverReadParams) => {
  const filter: QueryFilter<ConversationDocument> = {
    ...NOT_DELETED,
    aiAutomationEnabled: false,
    ownerLastTypedAt: { $ne: null, $lt: before },
  };

  if (organizationId) {
    filter.organizationId = organizationId;
  }

  if (afterId) {
    filter._id = { $gt: afterId };
  }

  return Conversation.find(filter)
    .sort({
      _id: 1,
    })
    .limit(limit)
    .exec();
};

// --------------------------------------------------------------------------
// The 9:10am digest's sections (see digest.service.ts).
// --------------------------------------------------------------------------
export interface FindParkedConversationsParams {
  organizationId?: ObjectIdLike;
  limit?: number;
}

/** "Parked for you": automation is off AND a reason was recorded for why. */
export const findParkedConversations = ({
  organizationId,
  limit = 50,
}: FindParkedConversationsParams = {}) => {
  const filter: QueryFilter<ConversationDocument> = {
    ...NOT_DELETED,
    aiAutomationEnabled: false,
    aiAutomationPausedReason: { $ne: null },
  };

  if (organizationId) {
    filter.organizationId = organizationId;
  }

  return Conversation.find(filter)
    .sort({
      updatedAt: -1,
    })
    .limit(limit)
    .exec();
};

export interface FindGoingColdConversationsParams {
  organizationId?: ObjectIdLike;
  /** How far into the nurture cadence counts as "about to go cold". */
  minNurtureStep?: number;
  limit?: number;
}

/** "About to go cold": deep into the nurture cadence and still in an active pipeline stage. */
export const findGoingColdConversations = ({
  organizationId,
  minNurtureStep = 2,
  limit = 50,
}: FindGoingColdConversationsParams = {}) => {
  const filter: QueryFilter<ConversationDocument> = {
    ...NOT_DELETED,
    nurtureStep: { $gte: minNurtureStep },
    stage: { $in: ACTIVE_PIPELINE_STAGES },
  };

  if (organizationId) {
    filter.organizationId = organizationId;
  }

  return Conversation.find(filter)
    .sort({
      updatedAt: -1,
    })
    .limit(limit)
    .exec();
};

export interface CountConversationsCreatedSinceParams {
  organizationId?: ObjectIdLike;
  since: Date;
}

export const countConversationsCreatedSince = ({
  organizationId,
  since,
}: CountConversationsCreatedSinceParams) => {
  const filter: QueryFilter<ConversationDocument> = {
    ...NOT_DELETED,
    createdAt: { $gte: since },
  };

  if (organizationId) {
    filter.organizationId = organizationId;
  }

  return Conversation.countDocuments(filter).exec();
};

export interface ClaimNewLeadAlertParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  now?: Date;
  session?: DatabaseSession;
}

/**
 * Atomically claims the right to send this conversation's one "🔔 new lead" owner alert: the
 * `newLeadAlertSentAt: null` condition is part of the filter, so exactly one caller ever wins
 * and everyone else gets `null` back and sends nothing. Same conditional-findOneAndUpdate claim
 * pattern as message.repository.ts's claimNextOutboundMessage - a webhook retry, a duplicate
 * delivery, or two processes racing can never produce a second alert.
 */
export const claimNewLeadAlert = ({
  conversationId,
  organizationId,
  now = new Date(),
  session,
}: ClaimNewLeadAlertParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      newLeadAlertSentAt: null,
    },
    {
      $set: {
        newLeadAlertSentAt: now,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

// --------------------------------------------------------------------------
// Owner call escalation (see ai-brain/owner-call-escalation.service.ts): a new-lead alert that
// went out and has had no owner WhatsApp activity since, past the configured delay.
// --------------------------------------------------------------------------
export interface FindConversationsNeedingOwnerCallParams {
  organizationId?: ObjectIdLike;
  /** Alerts sent at or before this instant are old enough to qualify. */
  alertedBefore?: Date;
  limit?: number;
}

/**
 * Candidates for a "hey, check WhatsApp" phone call: alerted, past the delay, never opted out,
 * and not already escalated. Deliberately does NOT check `aiAutomationEnabled` here - a lead the
 * AI is still happily qualifying is exactly the case this alert exists for; whether the owner has
 * since engaged is a per-organization check the service layer makes against
 * Organization.lastOwnerWhatsAppActivityAt, not something this query can see.
 */
export const findConversationsNeedingOwnerCall = ({
  organizationId,
  alertedBefore = new Date(),
  limit = 25,
}: FindConversationsNeedingOwnerCallParams = {}) => {
  const filter: QueryFilter<ConversationDocument> = {
    ...NOT_DELETED,
    newLeadAlertSentAt: { $ne: null, $lte: alertedBefore },
    ownerCallEscalationSentAt: null,
    optedOutAt: null,
  };

  if (organizationId) {
    filter.organizationId = organizationId;
  }

  return Conversation.find(filter).sort({ newLeadAlertSentAt: 1 }).limit(limit).exec();
};

export interface ClaimOwnerCallEscalationParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  now?: Date;
  session?: DatabaseSession;
}

/**
 * Atomically claims the right to place this conversation's one owner-escalation call - same
 * conditional-findOneAndUpdate claim as `claimNewLeadAlert`, on `ownerCallEscalationSentAt: null`.
 * A sweep tick that overlaps a slow previous one, or two API processes racing, can never dial the
 * owner twice for the same lead.
 */
export const claimOwnerCallEscalation = ({
  conversationId,
  organizationId,
  now = new Date(),
  session,
}: ClaimOwnerCallEscalationParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      ownerCallEscalationSentAt: null,
    },
    {
      $set: {
        ownerCallEscalationSentAt: now,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface RecordOwnerCallParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  /** Vapi's call id, stored so the outcome can be read back on a later tick. */
  callId?: string | null;
  /** Vapi's own words for what became of the call. Set once the call has settled. */
  outcome?: string | null;
  session?: DatabaseSession;
}

/**
 * Records the Vapi call id right after placing it, and later the outcome read back from Vapi.
 * Not part of `claimOwnerCallEscalation`: the claim has to be won BEFORE the call is placed (or
 * two sweeps race and dial twice), and the id only exists afterwards.
 */
export const recordOwnerCallEscalationResult = ({
  conversationId,
  organizationId,
  callId,
  outcome,
  session,
}: RecordOwnerCallParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $set: removeUndefinedValues({
        ownerCallEscalationCallId: callId,
        ownerCallEscalationOutcome: outcome,
      }),
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface FindConversationsAwaitingCallOutcomeParams {
  organizationId?: ObjectIdLike;
  limit?: number;
}

/** Calls that were placed but whose fate is still unknown - a call id, no outcome yet. */
export const findConversationsAwaitingCallOutcome = ({
  organizationId,
  limit = 10,
}: FindConversationsAwaitingCallOutcomeParams = {}) => {
  const filter: QueryFilter<ConversationDocument> = {
    ...NOT_DELETED,
    ownerCallEscalationCallId: { $ne: null },
    ownerCallEscalationOutcome: null,
  };

  if (organizationId) {
    filter.organizationId = organizationId;
  }

  return Conversation.find(filter).sort({ ownerCallEscalationSentAt: 1 }).limit(limit).exec();
};

// --------------------------------------------------------------------------
// The pre-event owner reminder (see ai-brain/event-reminder.service.ts): a deal the owner has
// already won, whose event falls inside the next 24 hours, that has not been reminded about yet.
// Scans across every organization like the nurture sweep, so it is not organization-prefixed.
// --------------------------------------------------------------------------
export interface FindConversationsWithUpcomingEventsParams {
  organizationId?: ObjectIdLike;
  /** Exclusive lower bound - normally "now". An event already under way is not a reminder. */
  from: Date;
  /** Inclusive upper bound - normally now + 24h. */
  to: Date;
  /** Cursor: only conversations with `_id` greater than this (paging without `skip()`). */
  afterId?: ObjectIdLike;
  limit?: number;
}

export const findConversationsWithUpcomingEvents = ({
  organizationId,
  from,
  to,
  afterId,
  limit = 200,
}: FindConversationsWithUpcomingEventsParams) => {
  const filter: QueryFilter<ConversationDocument> = {
    ...NOT_DELETED,
    stage: CONVERSATION_STAGES.WON,
    eventDate: { $gt: from, $lte: to },
    eventReminderSentAt: null,
  };

  if (organizationId) {
    filter.organizationId = organizationId;
  }

  if (afterId) {
    filter._id = { $gt: afterId };
  }

  return Conversation.find(filter)
    .sort({
      _id: 1,
    })
    .limit(limit)
    .exec();
};

export interface ClaimEventReminderParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  now?: Date;
  session?: DatabaseSession;
}

/**
 * Atomically claims the right to send this booking's one pre-event reminder - the same
 * conditional-update claim as `claimNewLeadAlert` above, on `eventReminderSentAt: null`. Exactly
 * one caller ever wins; everyone else gets null back and stays quiet. An owner who gets the same
 * reminder four times stops reading reminders, so this claim is the whole guarantee.
 */
export const claimEventReminder = ({
  conversationId,
  organizationId,
  now = new Date(),
  session,
}: ClaimEventReminderParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      eventReminderSentAt: null,
    },
    {
      $set: {
        eventReminderSentAt: now,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface ReleaseEventReminderClaimParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  session?: DatabaseSession;
}

/**
 * Hands a claim back when the WhatsApp send it was claimed for did not happen.
 *
 * Deliberate trade-off, and the opposite of `claimNewLeadAlert`'s: a new-lead alert that goes
 * missing costs a notification the owner can find in the dashboard anyway, while a missed
 * pre-event reminder means the owner does not turn up to a wedding they were paid for. So this
 * reminder is at-least-once, not at-most-once - a send that failed (usually: no live WhatsApp
 * session yet) is retried on the next sweep, which still runs several times inside the reminder
 * window. The claim is only kept once a message has actually gone out.
 */
export const releaseEventReminderClaim = ({
  conversationId,
  organizationId,
  session,
}: ReleaseEventReminderClaimParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
    },
    {
      $set: {
        eventReminderSentAt: null,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

// --------------------------------------------------------------------------
// The owner assistant's read-only query surface.
//
// Everything the WhatsApp assistant can ask about the pipeline goes through these three, and they
// take a fixed, typed filter rather than anything resembling a query the model wrote. That is the
// whole safety story: the model chooses WHICH question to ask and with what filters, never how to
// ask it, so there is no path from a message the owner typed to an arbitrary database read.
// --------------------------------------------------------------------------

export interface ConversationQueryFilterParams {
  organizationId?: ObjectIdLike;
  stages?: readonly string[];
  categories?: readonly string[];
  scoreBands?: readonly string[];
  /** On createdAt - when the lead arrived, which is what "this month" means to the owner. */
  since?: Date;
  until?: Date;
  /** On eventDate, for "who has a shoot next week". */
  eventFrom?: Date;
  eventTo?: Date;
}

const buildConversationQueryFilter = ({
  organizationId,
  stages,
  categories,
  scoreBands,
  since,
  until,
  eventFrom,
  eventTo,
}: ConversationQueryFilterParams): QueryFilter<ConversationDocument> => {
  const filter: QueryFilter<ConversationDocument> = { ...NOT_DELETED };

  if (organizationId) {
    filter.organizationId = organizationId;
  }

  if (stages?.length) {
    filter.stage = { $in: [...stages] };
  }

  if (categories?.length) {
    filter.aiCategory = { $in: [...categories] };
  }

  if (scoreBands?.length) {
    filter.leadScoreBand = { $in: [...scoreBands] };
  }

  if (since || until) {
    filter.createdAt = {
      ...(since ? { $gte: since } : {}),
      ...(until ? { $lte: until } : {}),
    };
  }

  if (eventFrom || eventTo) {
    filter.eventDate = {
      ...(eventFrom ? { $gte: eventFrom } : {}),
      ...(eventTo ? { $lte: eventTo } : {}),
    };
  }

  return filter;
};

export const countConversationsMatching = (params: ConversationQueryFilterParams) =>
  Conversation.countDocuments(buildConversationQueryFilter(params)).exec();

export interface ListConversationsMatchingParams extends ConversationQueryFilterParams {
  limit?: number;
}

/**
 * The matching leads, newest first, projected to what the assistant may say out loud.
 *
 * Note what is NOT selected: contactId, and anything that could carry a phone number. Revealing a
 * customer's number is gated on CLIENT_PII_REVEAL and written to an audit log; an assistant that
 * printed one into a chat would route around both.
 */
export const listConversationsMatching = ({
  limit = 20,
  ...params
}: ListConversationsMatchingParams) =>
  Conversation.find(buildConversationQueryFilter(params))
    .select('displayName leadId stage aiCategory leadScore leadScoreBand eventDate lastMessageAt')
    .sort({ lastMessageAt: -1 })
    .limit(limit)
    .exec();

export interface GroupConversationCountsParams extends ConversationQueryFilterParams {
  groupBy: 'stage' | 'aiCategory' | 'leadScoreBand';
}

/** Counts grouped by one whitelisted field - the shape behind "how's the pipeline looking". */
export const groupConversationCounts = ({
  groupBy,
  ...params
}: GroupConversationCountsParams): Promise<{ key: string; count: number }[]> =>
  Conversation.aggregate<{ key: string; count: number }>([
    { $match: buildConversationQueryFilter(params) },
    { $group: { _id: `$${groupBy}`, count: { $sum: 1 } } },
    { $project: { _id: 0, key: { $ifNull: ['$_id', 'unknown'] }, count: 1 } },
    { $sort: { count: -1 } },
  ]).exec();

export interface FindConversationsDueForAutoGreetParams {
  organizationId?: ObjectIdLike;
  /** Workspaces the sweep already found locked, so their rows cannot starve everyone else's. */
  excludeOrganizationIds?: ObjectIdLike[];
  dueBefore?: Date;
  limit?: number;
}

/**
 * Imported leads whose greeting pause has elapsed, oldest first.
 *
 * `optedOutAt` is in the filter and not merely assumed: someone who has said stop must not be
 * reached by a path that opens conversations rather than continuing them.
 */
export const findConversationsDueForAutoGreet = ({
  organizationId,
  excludeOrganizationIds = [],
  dueBefore = new Date(),
  limit = 25,
}: FindConversationsDueForAutoGreetParams = {}) => {
  const filter: QueryFilter<ConversationDocument> = {
    ...NOT_DELETED,
    autoGreetDueAt: { $ne: null, $lte: dueBefore },
    autoGreetSentAt: null,
    optedOutAt: null,
    // Same reason as the nurture filter: `aiAutomationEnabled` alone is a toggle, and an
    // approval card resolved with resumeAutomation would otherwise auto-greet a rejected lead.
    salesRejectedAt: null,
    aiAutomationEnabled: true,
  };

  if (organizationId) {
    filter.organizationId = organizationId;
  }

  if (excludeOrganizationIds.length > 0) {
    filter.organizationId = organizationId
      ? { $eq: organizationId, $nin: excludeOrganizationIds }
      : { $nin: excludeOrganizationIds };
  }

  return Conversation.find(filter).sort({ autoGreetDueAt: 1 }).limit(limit).exec();
};

/** Books the moment this imported lead may be greeted. Idempotent: a re-import just re-stamps it. */
export const scheduleAutoGreet = ({
  conversationId,
  organizationId,
  dueAt,
}: {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  dueAt: Date;
}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      // Never re-arms one that has already gone out: a second import of the same lead must not
      // produce a second "hi, you filled our form".
      autoGreetSentAt: null,
    },
    { $set: { autoGreetDueAt: dueAt } } as UpdateQuery<ConversationDocument>,
    { returnDocument: 'after' },
  ).exec();

/**
 * Records that a human approved messaging a manually added lead first.
 *
 * Its own function rather than a field on the create, so that the approval is a separate write
 * from the lead existing - the sweep re-reads it at send time, and an owner who changes his mind
 * during the pause needs somewhere to un-approve without deleting the lead.
 */
export const approveManualOutreach = ({
  conversationId,
  organizationId,
  now = new Date(),
  session,
}: {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  now?: Date;
  session?: DatabaseSession;
}) =>
  Conversation.findOneAndUpdate(
    { _id: conversationId, organizationId },
    { $set: { manualOutreachApprovedAt: now } } as UpdateQuery<ConversationDocument>,
    { returnDocument: 'after', session },
  ).exec();

/** Claims the right to send this lead's one opening message. */
export const claimAutoGreet = ({
  conversationId,
  organizationId,
  now = new Date(),
}: {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  now?: Date;
}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      autoGreetSentAt: null,
    },
    { $set: { autoGreetSentAt: now } } as UpdateQuery<ConversationDocument>,
    { returnDocument: 'after', runValidators: true },
  ).exec();

/**
 * Records why a claimed greeting was closed out without being sent.
 *
 * Only on a row this sweep has claimed (`autoGreetSentAt` set), so it can never be mistaken for a
 * consent decision on a greeting that is still pending.
 */
export const markAutoGreetSkipped = ({
  conversationId,
  organizationId,
  reason,
}: {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  reason: string;
}) =>
  Conversation.findOneAndUpdate(
    { _id: conversationId, organizationId, autoGreetSentAt: { $ne: null } },
    { $set: { autoGreetSkippedReason: reason } } as UpdateQuery<ConversationDocument>,
    { returnDocument: 'after' },
  ).exec();

/**
 * Hands the claim back after a failed send.
 *
 * At-most-once would be the wrong way round for a first message: an unsent greeting is a lead who
 * heard nothing, and the owner was told the AI was handling it.
 */
export const releaseAutoGreetClaim = ({
  conversationId,
  organizationId,
}: {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
}) =>
  Conversation.findOneAndUpdate(
    { _id: conversationId, organizationId },
    { $set: { autoGreetSentAt: null } } as UpdateQuery<ConversationDocument>,
    { returnDocument: 'after' },
  ).exec();

// --------------------------------------------------------------------------
// Payment follow-up. Everything here is deliberately explicit rather than inferred: the one
// unrecoverable mistake in this area is asking a client who has already paid to pay again, and
// nothing below ever concludes "unpaid" on its own.
// --------------------------------------------------------------------------

export interface FindBookingsAwaitingPaymentPromptParams {
  organizationId?: ObjectIdLike;
  /** Events that finished on or before this. The sweep passes yesterday. */
  endedBefore: Date;
  limit?: number;
}

/** Finished bookings the owner has not yet been asked about. */
export const findBookingsAwaitingPaymentPrompt = ({
  organizationId,
  endedBefore,
  limit = 25,
}: FindBookingsAwaitingPaymentPromptParams) => {
  const filter: QueryFilter<ConversationDocument> = {
    ...NOT_DELETED,
    stage: CONVERSATION_STAGES.WON,
    eventDate: { $ne: null, $lte: endedBefore },
    paymentPromptSentAt: null,
    paymentSettledAt: null,
  };

  if (organizationId) {
    filter.organizationId = organizationId;
  }

  return Conversation.find(filter).sort({ eventDate: 1 }).limit(limit).exec();
};

export interface ClaimPaymentPromptParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  code: string;
  now?: Date;
}

/**
 * Claims the right to ask the owner about this booking's payment, exactly like `claimNewLeadAlert`:
 * the `paymentPromptSentAt: null` condition is part of the filter, so two overlapping sweeps ask
 * once between them rather than twice.
 */
export const claimPaymentPrompt = ({
  conversationId,
  organizationId,
  code,
  now = new Date(),
}: ClaimPaymentPromptParams) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      paymentPromptSentAt: null,
    },
    {
      $set: {
        paymentPromptSentAt: now,
        paymentPromptCode: code,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
    },
  ).exec();

/** Hands the claim back when the ask could not be delivered, so the next sweep retries. */
export const releasePaymentPromptClaim = ({
  conversationId,
  organizationId,
}: {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
}) =>
  Conversation.findOneAndUpdate(
    { _id: conversationId, organizationId },
    { $set: { paymentPromptSentAt: null, paymentPromptCode: null } } as UpdateQuery<ConversationDocument>,
    { returnDocument: 'after' },
  ).exec();

/** The booking a payment reply is about. Scoped by code, which is why the code exists. */
export const findConversationByPaymentCode = ({
  organizationId,
  code,
}: {
  organizationId?: ObjectIdLike;
  code: string;
}) =>
  Conversation.findOne({
    organizationId,
    paymentPromptCode: code,
    paymentSettledAt: null,
    ...NOT_DELETED,
  }).exec();

export const recordPaymentSettled = ({
  conversationId,
  organizationId,
  now = new Date(),
}: {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  now?: Date;
}) =>
  Conversation.findOneAndUpdate(
    { _id: conversationId, organizationId },
    { $set: { paymentSettledAt: now, paymentPromptCode: null } } as UpdateQuery<ConversationDocument>,
    { returnDocument: 'after' },
  ).exec();

/**
 * Claims the right to send the client its ONE payment nudge. Conditional on `paymentChaseSentAt`
 * being null, so a repeated "not collected" from the owner cannot turn into repeated chasing of
 * his customer.
 */
export const claimPaymentChase = ({
  conversationId,
  organizationId,
  now = new Date(),
}: {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  now?: Date;
}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      paymentChaseSentAt: null,
    },
    { $set: { paymentChaseSentAt: now } } as UpdateQuery<ConversationDocument>,
    { returnDocument: 'after' },
  ).exec();

export interface FindWonBookingsBetweenParams {
  organizationId?: ObjectIdLike;
  from: Date;
  to: Date;
  limit?: number;
}

/**
 * Confirmed bookings with an event in a window, soonest first.
 *
 * Deliberately NOT the same query as findConversationsWithUpcomingEvents. That one exists to send
 * a single reminder per booking and so filters on `eventReminderSentAt: null`, which would make a
 * booking disappear from the countdown the moment its one-shot reminder went out. This is a
 * standing view of the week ahead: the same booking should appear every morning until the day
 * arrives, which is the whole point of a countdown.
 */
export const findWonBookingsBetween = ({
  organizationId,
  from,
  to,
  limit = 100,
}: FindWonBookingsBetweenParams) => {
  const filter: QueryFilter<ConversationDocument> = {
    ...NOT_DELETED,
    stage: CONVERSATION_STAGES.WON,
    eventDate: { $gte: from, $lte: to },
  };

  if (organizationId) {
    filter.organizationId = organizationId;
  }

  return Conversation.find(filter)
    .select('displayName leadId eventDate aiCategory')
    .sort({ eventDate: 1 })
    .limit(limit)
    .exec();
};

// --------------------------------------------------------------------------
// Lead qualification (see constants/lead-qualification.ts): whether a conversation has been
// established as a genuine service lead, as distinct from what a classifier made of one message.

export interface ConfirmLeadQualificationParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  source?: LeadQualificationSource;
  now?: Date;
  session?: DatabaseSession;
}

/**
 * Promotes a conversation to `confirmed`, atomically and at most once.
 *
 * `leadQualificationStatus: { $ne: CONFIRMED }` is part of the FILTER, not something checked in
 * JavaScript first - the same conditional-findOneAndUpdate claim as `claimNewLeadAlert` above.
 * Two deliveries completing at the same moment, a retried send, or two processes racing can
 * therefore never produce conflicting transitions or a second `leadQualifiedAt`: exactly one
 * caller wins and the rest get `null` back.
 *
 * Promotes from `rejected` as well as from `unknown`. A thread the classifier once wrote off can
 * later ask a real question and be answered, and when that reply lands it IS an established
 * lead - refusing to record that would leave the gate re-interviewing a customer it is already
 * talking to, which is the whole failure this field exists to end.
 */
export interface SetConversationNextFollowUpAtParams {
  organizationId?: ObjectIdLike;
  conversationId?: ObjectIdLike;
  /** The earliest pending reminder's due time, or null when none remain. */
  nextFollowUpAt?: Date | null;
}

/**
 * Stores the conversation's next actionable reminder time.
 *
 * A derived field with exactly one writer (followups/next-follow-up.service.ts), which always
 * recomputes it from the FollowUpTask records rather than adjusting what is here. Scoped by
 * organization in the filter, not checked afterwards, so a conversation id from another tenant
 * matches nothing.
 *
 * Deliberately NOT inside the reminder's transaction: a reminder that saved must not be rolled
 * back because an inbox hint could not be refreshed, and the value is self-healing anyway.
 */
export const setConversationNextFollowUpAt = ({
  organizationId,
  conversationId,
  nextFollowUpAt = null,
}: SetConversationNextFollowUpAtParams = {}) =>
  Conversation.updateOne(
    { _id: conversationId, organizationId },
    { $set: { nextFollowUpAt } },
  ).exec();

export interface RecordOutboundDeliveryOutcomeParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  /** True when the message that just settled was written by the AI rather than a person. */
  authoredByAi?: boolean;
  preview?: { at: Date; text: string };
  /** 'sent' - it reached WhatsApp. 'failed' - it will not be retried. */
  outcome: 'sent' | 'failed';
  now?: Date;
}

/**
 * Stamps a conversation with what just happened to one of its outbound messages.
 *
 * WHY THIS IS SEPARATE FROM `lastOutboundAt`. That field is written when a message is QUEUED,
 * which is the right clock for "how long since we said anything" but the wrong one for "has
 * this customer been answered" - a queued message that never left would make an unanswered
 * enquiry look handled, and that is precisely the mistake the attention list exists to catch.
 * These three fields are written only once the socket has actually taken the message.
 *
 * Writes nothing on a retryable failure: the message is still in flight, and marking a failure
 * that is about to succeed would flicker the conversation through "AI reply failed" on the
 * dashboard. Only a permanent failure is recorded.
 */
export const recordOutboundDeliveryOutcome = ({
  conversationId,
  organizationId,
  authoredByAi = false,
  preview,
  outcome,
  now = new Date(),
}: RecordOutboundDeliveryOutcomeParams) => {
  const update: Record<string, Date> = {};

  if (outcome === 'sent') {
    update.lastDeliveredOutboundAt = now;

    if (authoredByAi) {
      update.lastAiReplyAt = now;
    }
  } else if (authoredByAi) {
    update.lastAiSendFailedAt = now;
  }

  if (Object.keys(update).length === 0) {
    return Promise.resolve(null);
  }

  return Conversation.updateOne(
    { _id: conversationId, organizationId },
    { $set: update },
  ).exec().then(async (result) => {
    if (preview && authoredByAi && outcome === 'sent') {
      await Conversation.updateOne(
        { _id: conversationId, organizationId, lastMessageAt: preview.at },
        { $set: { lastMessagePreview: preview.text.slice(0, 500) } },
      ).exec();
    }
    return result;
  });
};

export const confirmLeadQualification = ({
  conversationId,
  organizationId,
  source = LEAD_QUALIFICATION_SOURCES.AI_REPLY_SENT,
  now = new Date(),
  session,
}: ConfirmLeadQualificationParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      leadQualificationStatus: { $ne: LEAD_QUALIFICATION_STATUSES.CONFIRMED },
    },
    {
      $set: {
        leadQualificationStatus: LEAD_QUALIFICATION_STATUSES.CONFIRMED,
        leadQualifiedAt: now,
        leadQualificationSource: source,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();

export interface RejectLeadQualificationParams {
  conversationId?: ObjectIdLike;
  organizationId?: ObjectIdLike;
  now?: Date;
  session?: DatabaseSession;
}

/**
 * Records that a model said, definitely, that this is not a customer.
 *
 * NEVER DEMOTES A CONFIRMED LEAD - `leadQualificationStatus: UNKNOWN` is in the filter, so an
 * established conversation cannot be written off because one later message looked like noise.
 * An invoice forwarded into a live sale must not end the sale.
 *
 * And this does not mute anything. `rejected` is informational: the gate still classifies the
 * next message exactly as it does today, because a number that sent an invoice this morning can
 * ask about a shoot this afternoon.
 */
export const rejectLeadQualification = ({
  conversationId,
  organizationId,
  now = new Date(),
  session,
}: RejectLeadQualificationParams = {}) =>
  Conversation.findOneAndUpdate(
    {
      _id: conversationId,
      organizationId,
      leadQualificationStatus: LEAD_QUALIFICATION_STATUSES.UNKNOWN,
    },
    {
      $set: {
        leadQualificationStatus: LEAD_QUALIFICATION_STATUSES.REJECTED,
        leadQualifiedAt: now,
        leadQualificationSource: LEAD_QUALIFICATION_SOURCES.CLASSIFIER_NON_LEAD,
      },
    } as UpdateQuery<ConversationDocument>,
    {
      returnDocument: 'after',
      runValidators: true,
      session,
    },
  ).exec();
