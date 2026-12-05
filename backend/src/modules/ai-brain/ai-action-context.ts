/**
 * Which billable AI action a brain request belongs to.
 *
 * AI credits are charged per ACTION (one lead reply, one owner question), not per request: a
 * reply may screen the message, then draft, and the owner's assistant plans and then answers.
 * crm-api groups requests into one action by an idempotency key, which is also what stops a
 * redelivered WhatsApp webhook from being charged twice. This carries that key from the place
 * that knows it (the inbound handler, the owner-reply handler) down to ai-brain.client.ts,
 * without threading it through every function in between.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

import { type ObjectIdLike } from '../../types/common.js';

export type AiTrigger = 'automation' | 'interactive';

export interface AiActionContext {
  organizationId?: ObjectIdLike;
  /** Stable per piece of work, e.g. `inbound:<conversation>:<message>`. */
  actionKey?: string;
  trigger?: AiTrigger;
}

const storage = new AsyncLocalStorage<AiActionContext>();

export const runWithAiAction = <T>(context: AiActionContext, work: () => Promise<T>): Promise<T> =>
  storage.run({ ...storage.getStore(), ...context }, work);

export const currentAiAction = (): AiActionContext | undefined => storage.getStore();

/** The refusals that mean "AI is paused for this workspace", not "something broke". */
export const AI_PAUSE_CODES = new Set([
  'AI_CREDITS_EXHAUSTED',
  'AI_AUTOMATION_LIMIT_REACHED',
  'AI_KEY_MISSING',
  'AI_KEY_INVALID',
  'AI_MODE_CHANGED',
  'AI_KEY_UNREADABLE',
  'AI_BYOK_UNAVAILABLE',
  // The brain proxy refusing an action whose feature the workspace no longer has (a lock that
  // landed mid-turn). The owner's choice, not a fault.
  'FEATURE_LOCKED',
]);

export const aiPauseCode = (error: unknown): string | null => {
  const body = (error as { body?: unknown } | null)?.body;
  const code = (body as { error?: { code?: unknown } } | null)?.error?.code;
  return typeof code === 'string' && AI_PAUSE_CODES.has(code) ? code : null;
};
