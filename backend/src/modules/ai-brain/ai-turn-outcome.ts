/**
 * What became of one inbound message, as a code.
 *
 * The AI handler used to return nothing, so "answered", "chose to say nothing" and "the model was
 * down" were indistinguishable to whoever called it - which is why a failed turn was never tried
 * again and nobody could say why a customer was still waiting. Every way out of the handler now
 * names itself. crm-api/app/ai_status.py turns these codes into sentences for staff, and
 * contract-fixtures/ai-turn-reasons.json is the list both sides are tested against.
 *
 * NEVER CUSTOMER TEXT. These are stored on the conversation and logged.
 */
import {
  AI_ELIGIBILITY_REASONS,
  type AiEligibilityReason,
} from './ai-eligibility.js';

export const AI_TURN_REASONS = Object.freeze({
  // replied
  REPLIED: 'replied',
  GREETED: 'greeted',
  // waiting - a person has something to do
  AWAITING_APPROVAL: 'awaiting_approval',
  ESCALATED: 'escalated',
  AI_PAUSED_FOR_WORKSPACE: 'ai_paused_for_workspace',
  AUTOMATION_OFF: 'automation_off',
  /** Paused by loop-guard.ts: going round in circles, usually with another chatbot. */
  ENDLESS_CHAT: 'endless_chat',
  // skipped - nothing was owed
  AI_MODE_OFF: 'ai_mode_off',
  BRAIN_DISABLED: 'brain_disabled',
  WHATSAPP_LOCKED: 'whatsapp_locked',
  UNSUPPORTED_CHANNEL: 'unsupported_channel',
  OPTED_OUT: 'opted_out',
  CONVERSATION_DELETED: 'conversation_deleted',
  OVERTAKEN: 'overtaken',
  ANSWERED_BY_STAFF: 'answered_by_staff',
  NO_REPLY_NEEDED: 'no_reply_needed',
  CONVERSATION_CLOSING: 'conversation_closing',
  AUTOMATED_REPLY: 'automated_reply',
  // retry, and failed once the retries run out
  /** Reached us late: waits for the rest of the backlog, which may hold a colleague's answer. */
  CATCHING_UP: 'catching_up',
  AI_UNAVAILABLE: 'ai_unavailable',
  AI_REFUSED: 'ai_refused',
} as const);

export type AiTurnReason =
  | (typeof AI_TURN_REASONS)[keyof typeof AI_TURN_REASONS]
  | AiEligibilityReason;

export interface AiTurnOutcome {
  status: 'replied' | 'waiting' | 'skipped' | 'retry' | 'failed';
  reason: AiTurnReason;
}

export const turnOutcome = (
  status: AiTurnOutcome['status'],
  reason: AiTurnReason,
): AiTurnOutcome => ({ status, reason });

/** Every code that can reach the database, for the contract test. */
export const ALL_AI_TURN_REASONS: readonly string[] = Object.freeze([
  ...Object.values(AI_TURN_REASONS),
  ...Object.values(AI_ELIGIBILITY_REASONS),
]);

/**
 * Whether the same request might work in a minute.
 *
 * A 4xx is the service saying the request itself is wrong, and asking again gets the same answer.
 * The exceptions are the ones that mean "not now": a timeout, a rate limit, and a 404, which is
 * what an AI service one release behind this one answers while a deployment is under way.
 */
export const isRetryableAiError = (error: unknown): boolean => {
  const { statusCode, name } = (error ?? {}) as { statusCode?: unknown; name?: unknown };

  if (name === 'AiBrainNotConfiguredError') {
    return false;
  }

  if (typeof statusCode !== 'number') {
    return true;
  }

  return statusCode >= 500 || [404, 408, 429].includes(statusCode);
};
