/**
 * THE ONE RULE: the AI speaks to a customer only when the message in front of it is a genuine
 * enquiry about this business, or a person saying hello to it. Everything else is met with silence.
 *
 * A GREETING IS ANSWERED, BUT IT IS NOT A LEAD. "Hi" is how most enquiries on a business number
 * begin, and ignoring it lost real customers. So a greeting (and a vague message from somebody
 * already talking to us) gets a short welcome in `greeting` mode - which asks how we can help and
 * nothing more. It does not qualify the contact, move the stage or start any follow-up; only a
 * genuine enquiry does that. See `mode` on the verdict.
 *
 * WHY THIS MODULE EXISTS. The rule used to live in two places that disagreed. A deterministic
 * phrase filter ran during ingestion and a model-backed intent gate ran inside the brain, each
 * with its own idea of what "not a lead" meant and its own escape hatch, and between the two of
 * them was a gap wide enough to drive fifty cold messages through. See `canAiRespondToInbound`
 * for what actually went wrong. One function now owns the decision; nothing else may form its
 * own opinion about whether to answer.
 *
 * QUALIFY ONCE, THEN STOP ASKING. The gate judges a message on its own merits only while the
 * conversation is still unproven. Once a thread has been qualified AND a reply has actually
 * reached the customer, the classifier is no longer consulted for it - see check 4. The cheaper
 * safety checks never stop running, so an empty body is silence on an established lead exactly
 * as it is on a stranger.
 *
 * SILENCE IS NOT A PAUSE. This is the part that is easy to get wrong in the other direction.
 * Ignoring a message must leave the conversation exactly as able to be served as it was a second
 * earlier, because the person who just sent "ok" is very often the person who sends "I need a
 * photographer for December" a minute later. So an IGNORE writes nothing that could stop that
 * second message landing: no paused flag, no escalation, no owner alert, no draft, no follow-up.
 * It declines to speak, and that is all it does.
 *
 * FAIL CLOSED. No text, a verdict the service could not express, a message from a stranger the
 * model is unsure about - all silence. The cost of a wrong reply is a cold intro sent to
 * someone's bank, which is how a WhatsApp number gets banned. A classifier that fell over is
 * silence for NOW: the reason says so, and the caller tries the same message again shortly.
 *
 * crm-api/app/ai_eligibility.py is the same gate. Change the two together.
 */
import { AI_INTENTS, type AiIntent } from '../../constants/ai-intents.js';
import { logger as defaultLogger } from '../../config/logger.js';
import {
  classifyNonLead as defaultClassifyNonLead,
  NON_LEAD_REASONS,
} from '../whatsapp/automation/non-lead.js';
import {
  classifyGreeting,
  hasReadableText,
  opensWithGreeting,
} from '../whatsapp/automation/greeting.js';
import { normalizeOptOutText } from '../whatsapp/automation/opt-out.js';

/** Why the gate decided what it decided. Logged, never shown to a customer. */
export const AI_ELIGIBILITY_REASONS = Object.freeze({
  OWNER_DIRECTED: 'owner_directed',
  NO_TEXT: 'no_text',
  DETERMINISTIC_NON_LEAD: 'deterministic_non_lead',
  INTENT_NOT_SALES_LEAD: 'intent_not_sales_lead',
  CLASSIFIER_UNAVAILABLE: 'classifier_unavailable',
  SERVICE_ENQUIRY: 'service_enquiry',
  /** An established lead: already qualified, so the classifier was not consulted again. */
  CONFIRMED_LEAD: 'confirmed_lead',
  /** An enquiry is already open on this thread, so this message continues it. */
  OPEN_ENQUIRY: 'open_enquiry',
  /** Nothing but hello. Answered with a welcome, never treated as a qualified lead. */
  GREETING: 'greeting',
  /** We already answered their hello and they have said nothing new since. */
  GREETING_ALREADY_ANSWERED: 'greeting_already_answered',
  /** Vague, but from someone who is plainly talking to us - answering a question we asked, or
   *  opening politely. Gets a short "how can we help", not a sales reply. */
  ENGAGED_CONTACT: 'engaged_contact',
  /** Enough short replies to somebody who has not said what they want. */
  UNQUALIFIED_REPLY_LIMIT: 'unqualified_reply_limit',
  /** A greeting WhatsApp delivered hours late, usually after a reconnect. */
  MESSAGE_TOO_OLD: 'message_too_old',
} as const);

/** `reply` is the full sales conversation; `greeting` is a short welcome that qualifies nobody. */
export type AiReplyMode = 'reply' | 'greeting';

/**
 * How many short replies an unqualified contact gets in a day. Two bots greeting each other would
 * otherwise go on forever, and a person who has not said what they want after three needs a human.
 */
export const MAX_UNQUALIFIED_REPLIES_PER_DAY = 3;

/**
 * A hello answered this late reads as a mistake. It is also the guard for a reconnect, when
 * WhatsApp can hand over days of old messages at once and every "hi" among them would be welcomed.
 */
export const GREETING_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/** What the gate needs to know about the thread besides the words in this message. */
export interface InboundHistory {
  /** A model already called this thread a customer, whether or not a reply has landed yet. */
  openEnquiry?: boolean;
  /** The newest message that reached them is ours, written by the AI, and recent. */
  answeringAi?: boolean;
  /** ...and it asked them something, so "yes" and "ok" are answers. */
  answeringQuestion?: boolean;
  /** Anything of ours ever reached this customer. */
  everReplied?: boolean;
  /** The newest thing we sent was itself a greeting reply, and recent. */
  greetedRecently?: boolean;
  /** Greeting-mode replies in the last day. */
  unqualifiedReplies?: number;
  /** How long ago the customer sent this. */
  messageAgeMs?: number;
  /** False for a photo or a video with a caption - a "good morning" picture is not a hello. */
  isTextMessage?: boolean;
}

export type AiEligibilityReason =
  (typeof AI_ELIGIBILITY_REASONS)[keyof typeof AI_ELIGIBILITY_REASONS];

export interface AiEligibilityVerdict {
  /** The only field callers may branch on. True means "this is a service enquiry, go ahead". */
  respond: boolean;
  intent: AiIntent;
  reason: AiEligibilityReason;
  /** Present only when a model produced a verdict worth storing on the conversation. */
  decided: boolean;
  /** Which kind of answer. Null exactly when `respond` is false. */
  mode: AiReplyMode | null;
  /** The classifier's failure, so the caller can tell "try again" from "out of credits". */
  error?: unknown;
}

export interface ClassifyIntentFn {
  (params: { message: string; transcript: { role: string; text: string }[] }): Promise<{
    intent?: string;
    confidence?: number;
    reason?: string;
  } | null>;
}

export interface CanAiRespondToInboundParams {
  inboundText?: string | null;
  /**
   * True when this conversation is an established service lead - qualified once, and a reply
   * actually delivered. Skips the CLASSIFIER only; every cheaper safety check above it still
   * runs. See the `leadQualified` branch below for why that distinction matters.
   */
  leadQualified?: boolean;
  /** A directive from a human or from the importer's greeting job - not a customer message. */
  ownerInstruction?: string | null;
  /** Recent turns, oldest first, so "how much?" can be read against what came before it. */
  transcript?: { role: string; text: string }[];
  /** The thread around this message. Omitted means a contact we know nothing about. */
  history?: InboundHistory;
  classifyIntent: ClassifyIntentFn;
  classifyNonLead?: typeof defaultClassifyNonLead;
  logger?: { error?: (...args: unknown[]) => void };
}

const ignore = (reason: AiEligibilityReason, intent: AiIntent): AiEligibilityVerdict => ({
  respond: false,
  intent,
  reason,
  decided: false,
  mode: null,
});

const answer = (
  mode: AiReplyMode,
  reason: AiEligibilityReason,
  intent: AiIntent,
  decided = false,
): AiEligibilityVerdict => ({ respond: true, intent, reason, decided, mode });

/** Said to end a conversation, not to continue one. Never an answer to a question we asked. */
const CLOSING_PLEASANTRIES: ReadonlySet<string> = new Set([
  'thanks', 'thank you', 'thank u', 'thanx', 'thx', 'tq', 'dhanyavad', 'welcome', 'bye',
  'good night', 'gn',
]);

/**
 * May the AI answer this inbound message?
 *
 * THE BUG THIS WAS WRITTEN FOR, because the shape of it should not be forgotten. A marketing
 * broadcast with a "Shop Now" button arrives as a `templateMessage`; a bot menu arrives as a
 * `listMessage`. The Baileys text extractor reads five shapes - `conversation`,
 * `extendedTextMessage` and three media captions - and none of those is one of them, so the body
 * came through as an empty string. `resolveBaileysMessageType` then falls back to TEXT (correct,
 * and deliberate: it stops protocol noise paging the owner), which meant the no-caption media
 * escalation did not fire either. And the old intent gate SKIPPED itself on empty text, reasoning
 * there was nothing to classify - so an empty body sailed past the deterministic filter, past the
 * media guard, past the intent gate, and reached the brain, which did the only thing it could
 * with no transcript and introduced the studio. Fifty times, in four minutes, after a reconnect
 * replayed months of marketing history as fresh inbound.
 *
 * "Nothing to classify" must therefore mean SILENCE, never "carry on". That is the third check
 * below, and it is the single most important line in this file.
 */
export const canAiRespondToInbound = async ({
  inboundText,
  ownerInstruction,
  leadQualified = false,
  transcript = [],
  history = {},
  classifyIntent,
  classifyNonLead = defaultClassifyNonLead,
  logger = defaultLogger,
}: CanAiRespondToInboundParams): Promise<AiEligibilityVerdict> => {
  // 1. A human (or the importer's greeting job) told the AI to speak. This is an internal
  //    control path, not a customer message, and it is the only bypass that exists. It cannot be
  //    reached from anything a customer sends - `ownerInstruction` is set by the owner-reply
  //    handler and by imported-lead-greeting, never from inbound text.
  if ((ownerInstruction ?? '').trim() !== '') {
    return answer('reply', AI_ELIGIBILITY_REASONS.OWNER_DIRECTED, AI_INTENTS.SALES_LEAD);
  }

  const isText = history.isTextMessage !== false;
  // Somebody mid-enquiry. `leadQualified` is stronger - a reply actually reached them - but a
  // thread the model already called a customer is no stranger either, even when our reply to the
  // first message was overtaken by their second and never went out.
  const openEnquiry = leadQualified || history.openEnquiry === true;
  const underReplyLimit =
    (history.unqualifiedReplies ?? 0) < MAX_UNQUALIFIED_REPLIES_PER_DAY;

  // 2. Hello. Asked before "is there any text", because a wave is a greeting with no letters.
  //    The folded hands are a greeting only from somebody we have never spoken to.
  const greeting = classifyGreeting(inboundText);
  const isGreeting = isText && greeting.isGreeting && !(greeting.ambiguous && history.everReplied);

  if (isGreeting && !openEnquiry) {
    if (history.greetedRecently) {
      return ignore(AI_ELIGIBILITY_REASONS.GREETING_ALREADY_ANSWERED, AI_INTENTS.UNCLEAR);
    }

    if ((history.messageAgeMs ?? 0) > GREETING_MAX_AGE_MS) {
      return ignore(AI_ELIGIBILITY_REASONS.MESSAGE_TOO_OLD, AI_INTENTS.UNCLEAR);
    }

    if (!underReplyLimit) {
      return ignore(AI_ELIGIBILITY_REASONS.UNQUALIFIED_REPLY_LIMIT, AI_INTENTS.UNCLEAR);
    }

    return answer('greeting', AI_ELIGIBILITY_REASONS.GREETING, AI_INTENTS.UNCLEAR);
  }

  // 3. Nothing readable to judge. Empty bodies, template/button/list messages the extractor
  //    cannot read, and messages that are only an emoji or only punctuation all land here.
  //    EVERY SCRIPT COUNTS AS READABLE: this used to test for [a-z0-9], which made an enquiry
  //    typed in Kannada or Hindi look exactly like an empty message.
  if (!isGreeting && !hasReadableText(inboundText)) {
    return ignore(AI_ELIGIBILITY_REASONS.NO_TEXT, AI_INTENTS.NON_LEAD);
  }

  // 4. The cheap layer: obvious noise, no model call. Its own positive override means a message
  //    naming the work still gets through even if it also mentions an invoice.
  const deterministic = classifyNonLead(inboundText);

  if (deterministic.isNonLead) {
    // "YES" IS AN ANSWER WHEN SOMEBODY WAS ASKED A QUESTION.
    //
    // The pleasantry list matches a whole message equal to "ok", "yes", "sure", "thanks". It is
    // the right rule for a conversation that has not started and the wrong one once it has: the
    // AI asks "photography, or videography as well?", the customer answers "yes", and the thread
    // dies on the one message that was a direct reply to our own question.
    //
    // So this single reason is waived for anyone mid-enquiry, and for a contact answering a
    // question we just asked - except a goodbye or a thank-you, which answers nothing.
    //
    // EVERY OTHER REASON STILL STANDS, for confirmed and unconfirmed threads alike - banking and
    // OTPs, vendor paperwork, marketing blasts, automated notices, bare links. A forwarded OTP
    // is an OTP whoever sends it, and widening more than one reason here would re-open the hole
    // this file was written to close.
    const answersOurQuestion =
      history.answeringQuestion === true &&
      !CLOSING_PLEASANTRIES.has(normalizeOptOutText(inboundText));
    const waived =
      deterministic.reason === NON_LEAD_REASONS.PLEASANTRY && (openEnquiry || answersOurQuestion);

    if (!waived) {
      return ignore(AI_ELIGIBILITY_REASONS.DETERMINISTIC_NON_LEAD, AI_INTENTS.NON_LEAD);
    }
  }

  // 5. AN ESTABLISHED LEAD DOES NOT GET RE-INTERVIEWED.
  //
  //    The classifier is told to prefer "unclear" and judges one message, so an answer inside a
  //    live sale - "I'll confirm tomorrow", "which package do you recommend?" - comes back
  //    unclear and the AI would go silent in the middle of a conversation it started.
  //
  //    ONLY THE CLASSIFIER IS SKIPPED, and every check above it still ran: an empty body is
  //    silence even on a confirmed lead, and deterministic noise is still noise.
  if (leadQualified) {
    // Nothing new was decided, so nothing is written back. The conversation is already
    // confirmed; re-stamping it on every message would be churn with no information in it.
    return answer('reply', AI_ELIGIBILITY_REASONS.CONFIRMED_LEAD, AI_INTENTS.SALES_LEAD);
  }

  // A hello from someone whose enquiry is open and unanswered: they are chasing us. There is
  // nothing in "hello?" for a model to classify, and the enquiry is what needs answering.
  if (isGreeting) {
    return answer('reply', AI_ELIGIBILITY_REASONS.OPEN_ENQUIRY, AI_INTENTS.SALES_LEAD);
  }

  // 6. The model, for a conversation that is not yet established. A thread that sent an invoice
  //    can ask a real question an hour later, so an unconfirmed verdict describes THIS message
  //    and never mutes what comes next.
  try {
    const result = await classifyIntent({ message: inboundText ?? '', transcript });
    const returned = result?.intent;

    if (returned === AI_INTENTS.SALES_LEAD) {
      return answer('reply', AI_ELIGIBILITY_REASONS.SERVICE_ENQUIRY, AI_INTENTS.SALES_LEAD, true);
    }

    const decided = returned === AI_INTENTS.NON_LEAD || returned === AI_INTENTS.UNCLEAR;

    // `unclear` about someone we already know, or who is plainly addressing us, is a reason to
    // ask what they need - not a reason to ignore them. `non_lead` is always silence.
    if (returned === AI_INTENTS.UNCLEAR) {
      if (openEnquiry) {
        return answer('reply', AI_ELIGIBILITY_REASONS.OPEN_ENQUIRY, AI_INTENTS.SALES_LEAD);
      }

      if (isText && (history.answeringAi === true || opensWithGreeting(inboundText))) {
        return underReplyLimit
          ? answer('greeting', AI_ELIGIBILITY_REASONS.ENGAGED_CONTACT, AI_INTENTS.UNCLEAR, true)
          : {
              ...ignore(AI_ELIGIBILITY_REASONS.UNQUALIFIED_REPLY_LIMIT, AI_INTENTS.UNCLEAR),
              decided: true,
            };
      }
    }

    // non_lead, a stranger's unclear message, or anything the service invented. All silence.
    return {
      ...ignore(
        AI_ELIGIBILITY_REASONS.INTENT_NOT_SALES_LEAD,
        returned === AI_INTENTS.NON_LEAD ? AI_INTENTS.NON_LEAD : AI_INTENTS.UNCLEAR,
      ),
      // One forwarded invoice does not end an enquiry that is already open, so on such a thread
      // the verdict decides this message and is not written over the conversation.
      decided: decided && !openEnquiry,
    };
  } catch (error: unknown) {
    // A timeout or a 500 is not permission to speak. Not recorded on the conversation either -
    // a transient fault must not brand the thread, so the retry gets a clean attempt.
    logger?.error?.(
      { err: error },
      'Intent classifier unavailable; staying silent on this inbound message for now.',
    );

    return { ...ignore(AI_ELIGIBILITY_REASONS.CLASSIFIER_UNAVAILABLE, AI_INTENTS.UNCLEAR), error };
  }
};
