/**
 * AI credits, the workspace's own API key, and AI usage.
 *
 * Workspace endpoints live under /ai (crm-api routers/ai_credits.py); the platform admin's
 * "AI usage & credits" and credit calculator live under /platform/ai (routers/platform_ai.py).
 *
 * THE SERVER DECIDES. Prices, packs, the balance, whether AI is paused and which model runs are
 * all read from the server and never computed here; the browser only displays them. A key is
 * sent once, to PUT /ai/provider-key, and nothing ever returns it - responses carry the provider
 * and the last four characters, and the platform console not even those. Nothing in this module
 * stores a key in the browser.
 */
import { apiFetch } from './client';
import { type ApiSuccessResponse } from '../types';

type Res<T> = Promise<ApiSuccessResponse<T>>;

export type AiMode = 'managed' | 'byok';
export type AiMetering = 'credits' | 'legacy';
export type AiProvider = 'openai' | 'anthropic' | 'openrouter';
export type AiPauseReason = 'credits' | 'automation_limit' | 'key_missing' | 'key_invalid';
export type AiKeyStatus = 'active' | 'invalid' | 'testing' | string;
export type AiTrigger = 'automation' | 'interactive';

/** The codes that mean "AI is paused for this workspace", not "something broke". */
export const AI_PAUSE_CODES = new Set([
  'AI_CREDITS_EXHAUSTED',
  'AI_AUTOMATION_LIMIT_REACHED',
  'AI_KEY_MISSING',
  'AI_KEY_INVALID',
  'AI_MODE_CHANGED',
  'AI_KEY_UNREADABLE',
  'AI_BYOK_UNAVAILABLE',
]);

export interface AiRate {
  feature: string;
  label: string;
  description: string;
  unit: string;
  trigger: AiTrigger;
  /** How many model calls one action may make; it is still charged once. */
  calls: string;
  credits: number;
  defaultCredits: number;
}

export interface AiPack {
  id: string;
  label: string;
  credits: number;
  pricePaise: number;
  active: boolean;
}

export interface AiKey {
  provider: AiProvider;
  providerLabel: string;
  /** Absent in the platform console, which never shows any part of a key. */
  last4?: string | null;
  status: AiKeyStatus;
  /** Chosen by the server per provider. Shown, never chosen. */
  model: string;
  keySetAt: string | null;
  lastTestedAt: string | null;
  lastTestOk?: boolean | null;
  lastErrorCode: string | null;
  lastErrorMessage?: string | null;
  lastErrorAt?: string | null;
}

export interface AiCreditSummary {
  metering: AiMetering;
  mode: AiMode;
  /** False for a workspace that predates credits and has not been moved onto them. */
  metered: boolean;
  balance: { free: number; purchased: number; total: number };
  lowBalance: boolean;
  lowBalanceThreshold: number;
  welcomeCredits: number;
  automation: { limit: number | null; used: number; month: string };
  paused: AiPauseReason | null;
  key: AiKey | null;
  rates: AiRate[];
  /**
   * May this workspace buy credits? False for the free-credits pilot (crm-api
   * AI_CREDIT_PURCHASES_ENABLED): then there are no packs and nothing on screen offers to buy.
   * Absent from a server older than the switch, which is read as false.
   */
  purchasesEnabled?: boolean;
  packs: AiPack[];
  topupsAvailable: boolean;
  onboarding: { suggestedFeature: string; show: boolean };
}

export type AiOrderStatus = 'creating' | 'pending' | 'paid' | 'expired' | 'cancelled' | 'failed';

export interface AiOrder {
  id: string;
  packId: string;
  label: string;
  credits: number;
  pricePaise: number;
  currency: string;
  status: AiOrderStatus;
  /** Razorpay's hosted page while the order is waiting for payment; null otherwise. */
  paymentUrl: string | null;
  createdAt: string | null;
  paidAt: string | null;
  expiresAt: string | null;
  refundedPaise: number;
  creditsReversed: number;
  disputed: boolean;
}

export interface AiLedgerRow {
  id: string;
  type: string;
  label: string;
  feature: string | null;
  featureLabel: string | null;
  /** Signed: positive adds credits, negative takes them away. */
  credits: number;
  charged: number | null;
  balanceAfter: number | null;
  createdAt: string | null;
  note: string | null;
  orderId: string | null;
}

export interface TokenTotals {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  requests: number;
  /** Requests whose provider reported no token usage. Counted as requests, never as zero tokens. */
  usageMissing: number;
  failedRequests: number;
}

export interface UsageTotals extends TokenTotals {
  actions: number;
  credits: number;
}

export interface FeatureUsage extends UsageTotals {
  feature: string;
  label: string;
}

export interface ProviderUsage extends TokenTotals { provider: string }
export interface ModelUsage extends TokenTotals { provider: string; model: string }
export interface ModeUsage extends TokenTotals { billingMode: string }

export interface AiOutcomes {
  draftsGenerated: number;
  summaries: number;
  leadReplies: number;
  greetings: number;
  followUps: number;
  assistantAnswers: number;
  ownerAnswers: number;
  templatesGenerated: number;
  proposals: number;
}

export interface WorkspaceAiUsage {
  trackingStartedAt: string | null;
  lifetime: UsageTotals;
  thisMonth: UsageTotals & { from: string };
  range: {
    from: string;
    to: string;
    totals: UsageTotals;
    byFeature: FeatureUsage[];
    byProvider: ProviderUsage[];
    byModel: ModelUsage[];
    byMode: ModeUsage[];
    outcomes: AiOutcomes;
  };
}

export interface UsageQuery {
  preset?: string;
  fromDate?: string;
  toDate?: string;
}

const query = (params: Record<string, string | number | boolean | null | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
};

/** One id per ATTEMPT, so a double click or a retry is the same order or grant, not a second one. */
export const newRequestId = (prefix = 'req') => {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
};

// ---------------------------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------------------------

export const getAiCredits = (token: string | null): Res<AiCreditSummary> => apiFetch('/ai/credits', { token });

export const setAiMode = (token: string | null, mode: AiMode): Res<AiCreditSummary> =>
  apiFetch('/ai/credits/mode', { token, method: 'PUT', body: { mode } });

export const setAutomationLimit = (token: string | null, limit: number | null): Res<AiCreditSummary> =>
  apiFetch('/ai/credits/automation-limit', { token, method: 'PUT', body: { limit } });

export const dismissAiOnboarding = (token: string | null): Res<{ dismissed: boolean }> =>
  apiFetch('/ai/credits/onboarding/dismiss', { token, method: 'POST' });

export const getAiLedger = (token: string | null, before?: string | null): Res<{ rows: AiLedgerRow[]; next: string | null }> =>
  apiFetch(`/ai/credits/ledger${query({ before })}`, { token });

export const listAiOrders = (token: string | null): Res<AiOrder[]> => apiFetch('/ai/credits/orders', { token });

export const createAiOrder = (token: string | null, packId: string, requestId: string): Res<AiOrder> =>
  apiFetch('/ai/credits/orders', { token, method: 'POST', body: { packId, requestId } });

export const syncAiOrder = (token: string | null, orderId: string): Res<AiOrder> =>
  apiFetch(`/ai/credits/orders/${encodeURIComponent(orderId)}/sync`, { token, method: 'POST' });

export const saveProviderKey = (token: string | null, provider: AiProvider, apiKey: string): Res<AiKey> =>
  apiFetch('/ai/provider-key', { token, method: 'PUT', body: { provider, apiKey } });

export const testProviderKey = (token: string | null): Res<AiKey> =>
  apiFetch('/ai/provider-key/test', { token, method: 'POST' });

export const removeProviderKey = (token: string | null): Res<{ removed: boolean }> =>
  apiFetch('/ai/provider-key', { token, method: 'DELETE' });

export const getAiUsage = (token: string | null, range: UsageQuery): Res<WorkspaceAiUsage> =>
  apiFetch(`/ai/usage${query({ ...range })}`, { token });

// ---------------------------------------------------------------------------------------------
// Platform admin
// ---------------------------------------------------------------------------------------------

export interface MoneyAmount { currency: string; amount: number }

export interface ManagedCost {
  providerReported: MoneyAmount[];
  estimated: MoneyAmount[];
  unavailableRequests: number;
  unpricedModels: string[];
}

export interface PlatformFilters {
  workspaceId?: string;
  preset?: string;
  fromDate?: string;
  toDate?: string;
  feature?: string;
  provider?: string;
  model?: string;
  /** 'managed', 'byok', or empty for both; anything else is refused by the server. */
  mode?: string;
}

export interface WorkspaceUsageRow extends UsageTotals {
  organizationId: string;
  name: string;
  /** Requests on Vistaar Credits; only these cost Vistaar anything. */
  managed?: UsageTotals;
  /** Requests on the workspace's own key: counted in tokens, never in credits or Vistaar's cost. */
  customerKey?: UsageTotals;
  metering?: AiMetering | null;
  mode?: AiMode | null;
  /** Free credits ever granted: the welcome grant plus any operator grants. */
  freeGranted?: number;
  balance?: number;
  /** Vistaar's provider cost for this workspace's managed requests in the view. */
  managedCost?: ManagedCost;
}

export interface PlatformAiOverview {
  trackingStartedAt: string | null;
  totals: UsageTotals;
  creditsNote: string | null;
  byWorkspace: WorkspaceUsageRow[];
  byFeature: FeatureUsage[];
  byProvider: ProviderUsage[];
  byModel: ModelUsage[];
  byMode: ModeUsage[];
  managedCost: ManagedCost;
  filters: { features: { key: string; label: string }[]; providers: string[] };
  range: { from: string | null; to: string | null };
}

export interface PlatformAccount {
  metering: AiMetering;
  mode: AiMode;
  free: number;
  purchased: number;
  balance: number;
  automationLimit: number | null;
  automationUsed: number;
  welcomeGrant: unknown;
  createdAt: string | null;
  stored: boolean;
}

export interface PlatformWorkspaceAi {
  organizationId: string;
  name: string;
  account: PlatformAccount;
  key: AiKey | null;
  usage: UsageTotals;
  byMode: ModeUsage[];
  byFeature: FeatureUsage[];
  credits: {
    freeGranted: number;
    freeSpent: number;
    purchased: number;
    purchasedSpent: number;
    refundedOrDisputed: number;
    byType: Record<string, { credits: number; free: number; purchased: number; rows: number }>;
  };
  managedCost: ManagedCost;
  health: { missingUsageRequests: number; unresolvedReservations: number; openActions: number };
  ledger: AiLedgerRow[];
  topups: AiOrder[];
  range: { from: string | null; to: string | null };
}

export interface MigrationRow {
  organizationId: string;
  name: string;
  status: string | null;
  plan: string | null;
  createdAt: string | null;
  aiRequestsLast30Days: number;
}

export interface UnresolvedReport {
  staleReservations: {
    actionId: string;
    organizationId: string;
    workspaceName: string | null;
    feature: string | null;
    featureLabel: string | null;
    createdAt: string | null;
    expiresAt: string | null;
    calls: number | null;
    okCalls: number | null;
    reserved: { free?: number; purchased?: number } | null;
  }[];
  missingUsage: { organizationId: string; workspaceName: string | null; reason: string | null; requests: number }[];
}

export interface PricingConfig {
  rates: AiRate[];
  packs: AiPack[];
  revision: number;
  updatedAt: string | null;
  topupsConfigured?: boolean;
  /** Credit purchases switched on for this server. Off for the free pilot: packs are not managed. */
  purchasesEnabled?: boolean;
  welcomeCredits?: number;
}

export interface ProviderRate {
  id: string;
  provider: string;
  model: string;
  currency: 'USD' | 'INR';
  effectiveFrom: string;
  inputPerMTok: number | null;
  outputPerMTok: number | null;
  cachedInputPerMTok: number | null;
  cacheWritePerMTok: number | null;
  source: string;
  createdAt: string | null;
}

export interface ProviderRateInput {
  provider: string;
  model: string;
  currency: 'USD' | 'INR';
  effectiveFrom: string;
  inputPerMTok: number;
  outputPerMTok: number;
  cachedInputPerMTok?: number | null;
  cacheWritePerMTok?: number | null;
  source?: string;
}

export interface ProviderRatesResponse {
  rates: ProviderRate[];
  providers: string[];
  defaults: { provider: string; model: string }[];
  managed: { provider: string; model: string };
}

export interface CalculatorBaseline {
  actions: number;
  enough: boolean;
  minimumActions: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  requestsPerAction: number | null;
}

const ws = (id: string) => `/platform/ai/workspaces/${encodeURIComponent(id)}`;

export const getPlatformAiOverview = (token: string | null, filters: PlatformFilters): Res<PlatformAiOverview> =>
  apiFetch(`/platform/ai/overview${query({ ...filters })}`, { token });

export const getPlatformAiWorkspace = (token: string | null, id: string, range: UsageQuery): Res<PlatformWorkspaceAi> =>
  apiFetch(`${ws(id)}${query({ ...range })}`, { token });

export const grantAiCredits = (token: string | null, id: string, body: { credits: number; reason: string; idempotencyKey: string }):
Res<{ replayed: boolean; account: PlatformAccount }> => apiFetch(`${ws(id)}/grant`, { token, method: 'POST', body });

export const adjustAiCredits = (
  token: string | null, id: string,
  body: { credits: number; bucket: 'free' | 'purchased'; reason: string; idempotencyKey: string },
): Res<{ replayed: boolean; account: PlatformAccount }> => apiFetch(`${ws(id)}/adjust`, { token, method: 'POST', body });

export const setAiMetering = (token: string | null, id: string, metering: AiMetering): Res<PlatformAccount> =>
  apiFetch(`${ws(id)}/metering`, { token, method: 'PUT', body: { metering } });

export const getAiMigration = (token: string | null): Res<{ workspaces: MigrationRow[]; count: number }> =>
  apiFetch('/platform/ai/migration', { token });

export const getAiUnresolved = (token: string | null): Res<UnresolvedReport> => apiFetch('/platform/ai/unresolved', { token });

export const getPricingConfig = (token: string | null): Res<PricingConfig> => apiFetch('/platform/ai/config', { token });

export const savePricingConfig = (
  token: string | null,
  body: { expectedRevision: number; rates?: Record<string, number>; packs?: Omit<AiPack, 'active'>[] | AiPack[] },
): Res<PricingConfig> => apiFetch('/platform/ai/config', { token, method: 'PUT', body });

export const getProviderRates = (token: string | null): Res<ProviderRatesResponse> =>
  apiFetch('/platform/ai/provider-rates', { token });

export const addProviderRate = (token: string | null, body: ProviderRateInput): Res<ProviderRate> =>
  apiFetch('/platform/ai/provider-rates', { token, method: 'POST', body });

export const getCalculatorBaseline = (token: string | null, provider: string, model: string, feature?: string):
Res<CalculatorBaseline> => apiFetch(`/platform/ai/calculator/baseline${query({ provider, model, feature })}`, { token });

// ---------------------------------------------------------------------------------------------
// Formatting shared by the workspace and platform screens
// ---------------------------------------------------------------------------------------------

const COUNT = new Intl.NumberFormat('en-IN');
const COMPACT = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });

export const formatCredits = (value: number | null | undefined) =>
  typeof value === 'number' ? `${COUNT.format(value)} ${Math.abs(value) === 1 ? 'credit' : 'credits'}` : '—';

export const formatTokens = (value: number | null | undefined, compact = false) =>
  typeof value === 'number' ? (compact && Math.abs(value) >= 10_000 ? COMPACT.format(value) : COUNT.format(value)) : '—';

export const formatRupees = (paise: number | null | undefined) =>
  typeof paise === 'number'
    ? new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: paise % 100 ? 2 : 0 }).format(paise / 100)
    : '—';

export const formatMoney = (amount: number, currency: string) =>
  new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: amount !== 0 && Math.abs(amount) < 1 ? 4 : 2,
  }).format(amount);

export const PROVIDER_LABELS: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  openrouter: 'OpenRouter',
  groq: 'Groq',
  grok: 'xAI Grok',
  unknown: 'Unknown',
};

export const MODE_LABELS: Record<string, string> = {
  managed: 'Vistaar Credits',
  byok: 'My API Key',
  legacy: 'Before credits',
  unknown: 'Unknown',
};

export const PAUSE_COPY: Record<AiPauseReason, { title: string; body: string }> = {
  credits: {
    title: 'AI is paused: this workspace has used its AI credits',
    body: 'Replies, follow-ups and drafts that use AI wait until you connect your own API key. You can still write and send messages yourself.',
  },
  automation_limit: {
    title: 'AI automations are paused for the rest of the month',
    body: 'The monthly credit limit for automations has been reached. Automatic replies and follow-ups wait; drafting a reply by hand still works.',
  },
  key_missing: {
    title: 'AI is paused: no API key is connected',
    body: 'This workspace is set to use its own API key, but none is connected. Connect one, or switch back to Vistaar Credits.',
  },
  key_invalid: {
    title: 'AI is paused: your API key was rejected',
    body: 'Your provider refused the connected key. Vistaar does not fall back to its own key. Replace the key, or switch back to Vistaar Credits.',
  },
};

/** The out-of-credits wording when buying credits is switched on (not in the free pilot). */
const CREDITS_PAUSE_WITH_PURCHASES = {
  title: 'AI is paused: this workspace is out of credits',
  body: 'Replies, follow-ups and drafts that use AI wait until you buy credits or connect your own API key. You can still write and send messages yourself.',
};

/** The pause wording for this workspace: it never mentions buying while purchases are off. */
export const pauseCopy = (reason: AiPauseReason, summary: Pick<AiCreditSummary, 'purchasesEnabled'> | null) =>
  reason === 'credits' && summary?.purchasesEnabled ? CREDITS_PAUSE_WITH_PURCHASES : PAUSE_COPY[reason];

/** Whether "Buy credits" may appear anywhere for this workspace. */
export const canBuyCredits = (summary: Pick<AiCreditSummary, 'purchasesEnabled' | 'metered'> | null): boolean =>
  Boolean(summary?.metered && summary.purchasesEnabled);
