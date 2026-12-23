/**
 * Stops the AI talking for ever to somebody who is not there - almost always another chatbot.
 *
 * WHAT WENT WRONG ELSEWHERE, because it is the case to keep in mind. Two assistants on two business
 * numbers were left alone: one said "Welcome", the other "I'll be here whenever you're ready", and
 * they went on for fifty messages with every one of them paid for. The eligibility gate caps a
 * contact who has not said what they want, but an enquiry it has accepted had no limit at all, and
 * "Welcome" is let through on purpose there because it might be answering a question.
 *
 * RUNS BEFORE ANY MODEL. Pure arithmetic over the thread, so a loop costs nothing to notice.
 *
 * TWO STRENGTHS OF ANSWER. `quiet` says nothing to this one message and changes nothing, so a real
 * question a minute later is answered as usual. `pause` hands the chat to a person, and is kept for
 * patterns no customer produces - plus a plain ceiling on replies, which needs no pattern at all
 * and is what catches a well-written bot that never repeats itself.
 *
 * ONLY EVER ABOUT ANSWERS TO US. With no AI message in the thread there is no loop, and whether to
 * speak first is the eligibility gate's decision.
 *
 * NODE ONLY. crm-api never answers an inbound message, so it has no copy of this to keep in step;
 * it only has the sentences staff see (ai_status.py).
 */
import { MESSAGE_AUTHORS } from '../../constants/message-authors.js';
import { MESSAGE_DIRECTIONS } from '../../constants/message-directions.js';
import { isStaffReply, REACHED_CUSTOMER, type HistoryMessage } from './inbound-history.js';

const SECOND_MS = 1000;
const HOUR_MS = 60 * 60 * SECOND_MS;
const DAY_MS = 24 * HOUR_MS;

/** A keen customer gets nowhere near these. Past them a person should be looking anyway. */
export const MAX_AI_REPLIES_PER_HOUR = 15;
export const MAX_AI_REPLIES_PER_DAY = 40;

/** The same words this many times over, each one after we replied. */
const REPEATS = 3;
/** "Yes" and "ok" answer a lot of different questions, so short ones need more. */
const SHORT_REPEATS = 5;
const SHORT_TEXT_LENGTH = 12;

/** Nobody reads a message and types this much this quickly, four times in a row. */
const INSTANT_REPLY_MS = 10 * SECOND_MS;
const INSTANT_REPLY_LENGTH = 40;
const INSTANT_REPLIES = 4;

/** Enough thread to see a full day at the ceiling, with a few messages to every reply. */
export const LOOP_GUARD_MESSAGE_LIMIT = 150;

export type LoopSignal =
  | 'automated_replies'
  | 'repeating'
  | 'instant_replies'
  | 'hourly_limit'
  | 'daily_limit';

export type LoopGuardVerdict =
  | { action: 'answer' }
  | { action: 'quiet'; reason: 'conversation_closing' | 'automated_reply' }
  | { action: 'pause'; signal: LoopSignal };

/**
 * Opens every reason this guard writes, so the turn service can tell its own pause from the
 * owner's and spend nothing more on the chat until somebody turns the AI back on.
 */
export const LOOP_GUARD_PAUSED_PREFIX = 'Stopped to avoid an endless chat: ';

const PAUSED_REASONS: Record<LoopSignal, string> = {
  automated_replies: 'the replies look like automatic messages, not a person.',
  repeating: 'the same messages keep repeating, so this may be another chatbot.',
  instant_replies: 'long replies keep arriving within seconds, so this may be another chatbot.',
  hourly_limit: `the AI has already replied ${MAX_AI_REPLIES_PER_HOUR} times in an hour.`,
  daily_limit: `the AI has already replied ${MAX_AI_REPLIES_PER_DAY} times in a day.`,
};

/** Shown to staff and sent to the owner. Never shown to the customer. */
export const loopPausedReason = (signal: LoopSignal): string =>
  `${LOOP_GUARD_PAUSED_PREFIX}${PAUSED_REASONS[signal]}`;

/** Letters, digits and vowel signs of every script; case, punctuation and emoji dropped. */
const plain = (text: unknown): string =>
  typeof text === 'string'
    ? text
        .normalize('NFKC')
        .toLowerCase()
        .replace(/['’‘]/g, '')
        .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
        .trim()
    : '';

/** Said to end a conversation. Whole messages only. */
const CLOSINGS: ReadonlySet<string> = new Set([
  'thanks', 'thank you', 'thank u', 'thankyou', 'thanx', 'thx', 'tq', 'ty', 'many thanks',
  'thanks a lot', 'thank you so much', 'thank you very much', 'ok thanks', 'ok thank you',
  'okay thanks', 'okay thank you', 'welcome', 'youre welcome', 'you are welcome', 'most welcome',
  'youre most welcome', 'my pleasure', 'no problem', 'bye', 'bye bye', 'goodbye', 'take care',
  'have a nice day', 'have a great day', 'have a good day', 'good night', 'gn', 'dhanyavad',
  'dhanyavaad', 'shukriya', 'धन्यवाद', 'शुक्रिया', 'ಧನ್ಯವಾದ', 'ಧನ್ಯವಾದಗಳು', 'நன்றி', 'ధన్యవాదాలు',
  'നന്ദി',
]);

/**
 * How a machine introduces itself. Statements only, and only ones a customer has no reason to
 * type: "we will get back to you" is what a couple says after seeing a quote, so it is not here.
 */
const AUTOMATED_PHRASES: readonly string[] = [
  'this is an automated', 'this is an automatic', 'this is an auto generated',
  'this is a system generated', 'i am an automated', 'im an automated', 'automated response from',
  'i am a bot', 'im a bot', 'i am a chatbot', 'im a chatbot', 'i am an ai assistant',
  'im an ai assistant', 'i am a virtual assistant', 'im a virtual assistant',
  'your virtual assistant', 'your ai assistant', 'your digital assistant',
  'do not reply to this message', 'for contacting us', 'for reaching out to us',
  'for messaging us', 'let us know how we can help', 'how can i help you today',
  'how may i help you today', 'how can i assist you today', 'how may i assist you today',
  'our team will get back to you', 'our team will contact you', 'our executive will contact you',
  'we are currently closed', 'we are currently unavailable', 'were currently unavailable',
  'we are unavailable right now', 'were unavailable right now', 'please choose an option',
  'please select an option', 'choose from the options below', 'reply with the number',
  'return to main menu', 'back to main menu',
];

/** "Is this an automated message?" is a person asking, and deserves an answer. */
const ASKS_IF_AUTOMATED = /^(is|are|r|so|am i|do|does|why|if)\b/;

const isAutomatedText = (text: string): boolean =>
  !ASKS_IF_AUTOMATED.test(text) && AUTOMATED_PHRASES.some((phrase) => text.includes(phrase));

interface CustomerTurn {
  /** Each message, normalised. Empty for a photo or a lone emoji. */
  texts: string[];
  length: number;
  /** From our last reply to their first message; null when we had not said anything yet. */
  gapMs: number | null;
}

const isClosing = (turn: CustomerTurn): boolean =>
  turn.texts.some(Boolean) && turn.texts.every((text) => text === '' || CLOSINGS.has(text));

const isAutomated = (turn: CustomerTurn): boolean =>
  turn.texts.some(isAutomatedText) &&
  turn.texts.every((text) => text === '' || isAutomatedText(text));

const count = <T>(items: readonly T[], matches: (item: T) => boolean): number =>
  items.filter(matches).length;

export const checkForEndlessChat = (
  /** Newest first, as the repository returns them. */
  messages: readonly HistoryMessage[],
  {
    messageId,
    pausedAt,
    now = new Date(),
  }: {
    /** The last message of the turn being answered. */
    messageId: { toString: () => string };
    /** When this guard last stopped the chat. Whoever turned it back on has seen what came before. */
    pausedAt?: Date | null;
    now?: Date;
  },
): LoopGuardVerdict => {
  const start = messages.findIndex((message) => message._id?.toString() === messageId.toString());
  const since = Math.max(now.getTime() - DAY_MS, pausedAt?.getTime() ?? 0);
  const turns: CustomerTurn[] = [];
  const replies: { text: string; at: number }[] = [];
  let theirTurn = false;

  for (const message of messages.slice(Math.max(0, start)).reverse()) {
    const at = message.sentAt?.getTime() ?? 0;

    if (at <= since) {
      continue;
    }

    if (message.direction === MESSAGE_DIRECTIONS.IN) {
      const text = plain(message.body);

      if (!theirTurn) {
        const lastReply = replies.at(-1);
        turns.push({ texts: [], length: 0, gapMs: lastReply ? at - lastReply.at : null });
        theirTurn = true;
      }

      const turn = turns.at(-1)!;
      turn.texts.push(text);
      turn.length += text.length;
    } else if (isStaffReply(message)) {
      // A person is in the chat, so nothing before this can be two machines left alone.
      turns.length = 0;
      replies.length = 0;
      theirTurn = false;
    } else if (
      message.direction === MESSAGE_DIRECTIONS.OUT &&
      message.authoredBy === MESSAGE_AUTHORS.AI &&
      REACHED_CUSTOMER.has(message.status ?? '')
    ) {
      replies.push({ text: plain(message.body), at });
      theirTurn = false;
    }
  }

  const current = turns.at(-1);

  if (!current || replies.length === 0) {
    return { action: 'answer' };
  }

  // One goodbye gets one answer. Before everything else, because an ending chat needs no person.
  const previous = turns.at(-2);

  if (isClosing(current) && previous && isClosing(previous)) {
    return { action: 'quiet', reason: 'conversation_closing' };
  }

  if (isAutomated(current)) {
    return count(turns, isAutomated) > 1
      ? { action: 'pause', signal: 'automated_replies' }
      : { action: 'quiet', reason: 'automated_reply' };
  }

  const said = current.texts.join(' ').trim();
  const allowed = said.length <= SHORT_TEXT_LENGTH ? SHORT_REPEATS : REPEATS;
  const theyRepeat =
    said !== '' && count(turns, (turn) => turn.texts.join(' ').trim() === said) >= allowed;
  const lastReplies = replies.slice(-REPEATS);
  const weRepeat =
    lastReplies.length === REPEATS &&
    lastReplies.every(({ text }) => text !== '' && text === lastReplies[0]!.text);

  if (theyRepeat || weRepeat) {
    return { action: 'pause', signal: 'repeating' };
  }

  const recent = turns.slice(-INSTANT_REPLIES);

  if (
    recent.length === INSTANT_REPLIES &&
    recent.every(
      ({ gapMs, length }) =>
        gapMs !== null && gapMs <= INSTANT_REPLY_MS && length >= INSTANT_REPLY_LENGTH,
    )
  ) {
    return { action: 'pause', signal: 'instant_replies' };
  }

  if (count(replies, ({ at }) => now.getTime() - at <= HOUR_MS) >= MAX_AI_REPLIES_PER_HOUR) {
    return { action: 'pause', signal: 'hourly_limit' };
  }

  if (replies.length >= MAX_AI_REPLIES_PER_DAY) {
    return { action: 'pause', signal: 'daily_limit' };
  }

  return { action: 'answer' };
};
