/**
 * The one way a stored WhatsApp thread becomes the `[{role, text}]` array ai-brain-service's
 * prompts interpolate.
 *
 * Extracted from ai-brain.service.ts so the outcome classifier, the proposal generator and the
 * conversation summariser all read a conversation the same way. They must: a summary that saw a
 * different transcript from the classifier that raised the card beside it would quietly
 * contradict it.
 */
import { MESSAGE_AUTHORS } from '../../constants/message-authors.js';
import { MESSAGE_DIRECTIONS } from '../../constants/message-directions.js';
import { MESSAGE_STATUSES } from '../../constants/message-statuses.js';

export interface TranscriptTurn {
  role: string;
  text: string;
}

interface TranscriptMessage {
  body?: string | null;
  direction?: string;
  status?: string;
  authoredBy?: string;
}

/**
 * Something we wrote that the customer never saw.
 *
 * A failed send, or an AI draft still waiting in the queue. The draft matters most: when somebody
 * adds a line while we are "typing", that draft is dropped and a new reply is written - and if the
 * old one were in the transcript, the AI would believe it had already answered them.
 *
 * A PERSON'S queued message stays in. It will be sent, and the AI should know what staff have said.
 */
const neverReachedCustomer = ({ direction, status, authoredBy }: TranscriptMessage): boolean =>
  direction === MESSAGE_DIRECTIONS.OUT &&
  (status === MESSAGE_STATUSES.FAILED ||
    status === MESSAGE_STATUSES.FAILED_PERMANENT ||
    (authoredBy === MESSAGE_AUTHORS.AI &&
      (status === MESSAGE_STATUSES.QUEUED || status === MESSAGE_STATUSES.CREATED)));

/** Oldest-first, blank-bodied and undelivered messages dropped, each turn labelled `lead` or `us`. */
export const buildTranscript = (recentMessages: readonly TranscriptMessage[]): TranscriptTurn[] =>
  [...recentMessages]
    .reverse()
    .filter((message) => (message.body ?? '').trim() !== '' && !neverReachedCustomer(message))
    .map((message) => ({
      role: message.direction === MESSAGE_DIRECTIONS.IN ? 'lead' : 'us',
      text: message.body ?? '',
    }));
