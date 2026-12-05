/**
 * The workspace's AI credit state, shared by every screen that shows a cost or a pause.
 *
 * DISPLAY ONLY. The balance, prices and pause reason come from GET /ai/credits; nothing here
 * decides whether an AI action may run. The server reserves credits (or refuses) on every
 * request, so a stale number on screen can at worst show a price a moment out of date - it can
 * never let an action through that the server would refuse.
 *
 * Outside the provider (a component rendered on its own in a test) the hook answers "unknown":
 * no cost line, no banner, and every AI button behaves exactly as it did before credits.
 */
import { createContext, useContext } from 'react';

import { AI_PAUSE_CODES, formatCredits, type AiCreditSummary, type AiOrder } from '../api/aiCredits';
import { ApiError } from '../api/client';

export type AiSettingsSection = 'credits' | 'key' | 'limit' | 'history';

export interface TopupReturn {
  orderId: string;
  /** null while the first check is in flight. */
  order: AiOrder | null;
  error: string | null;
  checking: boolean;
}

export interface AiCreditsValue {
  summary: AiCreditSummary | null;
  /** May this person change the mode, key and limit, and buy credits (settings.manage)? */
  canManage: boolean;
  reload: () => void;
  /** Applies a summary a write already returned, so the screen does not wait for a re-read. */
  apply: (summary: AiCreditSummary) => void;
  /** Opens Settings at the AI panel (managers only; a no-op otherwise). */
  openSettings: (section?: AiSettingsSection) => void;
  /** The person just came back from Razorpay. */
  topup: TopupReturn | null;
  clearTopup: () => void;
}

const UNKNOWN: AiCreditsValue = {
  summary: null,
  canManage: false,
  reload: () => undefined,
  apply: () => undefined,
  openSettings: () => undefined,
  topup: null,
  clearTopup: () => undefined,
};

export const AiCreditsContext = createContext<AiCreditsValue>(UNKNOWN);

export const useAiCredits = (): AiCreditsValue => useContext(AiCreditsContext);

/** The credit price of one action of `feature` for this workspace, or null when unknown or not charged. */
export const creditPrice = (summary: AiCreditSummary | null, feature: string): number | null => {
  if (!summary || !summary.metered || summary.mode !== 'managed') return null;
  const rate = summary.rates.find((entry) => entry.feature === feature);
  return rate ? rate.credits : null;
};

/**
 * What running one `feature` action costs this workspace, phrased for the screen. Null when there
 * is nothing to say: no summary yet, a workspace that predates credits (it must look exactly as it
 * did before), or a feature the rate card does not list.
 *
 * Every number comes from GET /ai/credits (the server's rate card and balance); nothing is priced
 * here. The one shared phrasing keeps "Draft a reply", the assistant, summaries, proposals and the
 * rest saying the same thing the same way.
 */
export interface AiCost {
  kind: 'credits' | 'free' | 'own-key';
  /** Credits one action costs; null on the workspace's own key. */
  price: number | null;
  /** Fits beside a button: "Costs 1 credit", "Free", "Uses your OpenAI key". */
  short: string;
  /** The full line, with what is left: "Costs 1 credit · 538 credits left". */
  line: string;
  /** Managed credits, and the balance is below the price: the server will refuse. */
  shortOfCredits: boolean;
  /** Own-key mode with no working key: the server will refuse. */
  keyProblem: boolean;
}

export const describeAiCost = (summary: AiCreditSummary | null, feature: string): AiCost | null => {
  if (!summary) return null;
  // Own-key mode applies whether or not the workspace is metered: a pre-credits workspace can
  // connect a key too, and then its AI runs on that key.
  if (summary.mode === 'byok') {
    const keyProblem = summary.paused === 'key_missing' || summary.paused === 'key_invalid';
    if (!summary.key || keyProblem) {
      return { kind: 'own-key', price: null, short: 'Needs a working API key', line: 'Needs a working API key. No credits are used.',
        shortOfCredits: false, keyProblem: true };
    }
    return { kind: 'own-key', price: null, short: `Uses your ${summary.key.providerLabel} key`,
      line: `Runs on your ${summary.key.providerLabel} key. No credits are used.`, shortOfCredits: false, keyProblem: false };
  }
  const price = creditPrice(summary, feature); // null when not metered
  if (price === null) return null;
  const left = `${formatCredits(summary.balance.total)} left`;
  if (price === 0) {
    return { kind: 'free', price, short: 'Free', line: `Free · ${left}`, shortOfCredits: false, keyProblem: false };
  }
  const shortOfCredits = summary.balance.total < price;
  return {
    kind: 'credits',
    price,
    short: `Costs ${formatCredits(price)}`,
    line: `${shortOfCredits ? 'Needs' : 'Costs'} ${formatCredits(price)} · ${left}`,
    shortOfCredits,
    keyProblem: false,
  };
};

/** The pause code an API refusal carries, or null when the failure is something else. */
export const aiPauseCode = (error: unknown): string | null =>
  error instanceof ApiError && AI_PAUSE_CODES.has(error.code) ? error.code : null;

export const AI_SETTINGS_ANCHORS: Record<AiSettingsSection, string> = {
  credits: 'settings-ai',
  key: 'settings-ai-key',
  limit: 'settings-ai-limit',
  history: 'settings-ai-history',
};

/** The `?topup=<order>` Razorpay sends the payer back with (crm-api AI_CREDITS_RETURN_URL). */
export const readTopupReturn = (): string | null => {
  if (typeof window === 'undefined') return null;
  try {
    const value = new URLSearchParams(window.location.search).get('topup');
    return value && /^[a-f0-9]{24}$/i.test(value) ? value : null;
  } catch {
    return null;
  }
};
