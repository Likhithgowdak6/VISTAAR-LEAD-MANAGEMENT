/**
 * The pricing engine. Pure functions over the public plans (pricing/plans.ts); no prices or
 * entitlements are written here.
 *
 * MONEY IS INTEGER PAISE. Rupees appear only when formatting. A yearly price is the owner's own
 * yearly figure, not a computed discount; "per month" for a yearly price is yearly / 12, rounded
 * half up to the paisa.
 *
 * A RECOMMENDATION NEVER HIDES A GAP. A plan is suggested only when it includes every feature and
 * every limit asked for. If none does, the answer is "talk to us", never a plan that falls short.
 */
import type { LimitKey, PlanCatalog, PlanKey, PublicFeature, PublicPlan } from './plans';

export type Billing = 'monthly' | 'yearly';

export interface Requirements {
  users: number;
  whatsappAccounts: number;
  aiRequests: number;
  /** Catalog feature keys, never core ones (those are in every plan). */
  features: string[];
}

export const LIMITS = {
  users: { min: 1, max: 100 },
  whatsappAccounts: { min: 0, max: 10 },
  aiRequests: { min: 0, max: 100_000 },
} as const;

export const AI_OPTIONS = [0, 1_000, 5_000, 20_000, 50_000];

/** The AI features: asking for AI capacity means one of these, and either needs capacity. */
const AI_FEATURES = ['ai_knowledge', 'ai_followups'];

export const DEFAULT_REQUIREMENTS: Requirements = { users: 2, whatsappAccounts: 1, aiRequests: 0, features: ['whatsapp'] };

export interface Adjustment {
  code: 'clamped' | 'dependency' | 'linked' | 'unknown_removed';
  message: string;
}

const clampInt = (value: unknown, min: number, max: number) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
};

const byKey = (features: PublicFeature[]) => new Map(features.map((f) => [f.key, f]));

/**
 * Makes any input - a stored configuration, a click, a finder answer - a valid set of needs:
 * numbers within bounds, only real optional features, every feature's prerequisites included,
 * and quantities consistent with features (a WhatsApp number means the WhatsApp inbox).
 */
export function normalizeRequirements(raw: Partial<Requirements> | null | undefined, features: PublicFeature[]):
  { requirements: Requirements; adjustments: Adjustment[] } {
  const adjustments: Adjustment[] = [];
  const catalog = byKey(features);
  const input = raw ?? {};

  const users = clampInt(input.users ?? DEFAULT_REQUIREMENTS.users, LIMITS.users.min, LIMITS.users.max);
  let whatsappAccounts = clampInt(input.whatsappAccounts ?? DEFAULT_REQUIREMENTS.whatsappAccounts, LIMITS.whatsappAccounts.min, LIMITS.whatsappAccounts.max);
  let aiRequests = clampInt(input.aiRequests ?? 0, LIMITS.aiRequests.min, LIMITS.aiRequests.max);
  if ((input.users !== undefined && users !== Number(input.users)) || (input.whatsappAccounts !== undefined && whatsappAccounts !== Number(input.whatsappAccounts))) {
    adjustments.push({ code: 'clamped', message: 'A number was outside what the builder covers and was adjusted.' });
  }

  const requested = Array.isArray(input.features) ? input.features : DEFAULT_REQUIREMENTS.features;
  const selected = new Set<string>();
  for (const key of requested) {
    const feature = catalog.get(key);
    if (!feature) {
      adjustments.push({ code: 'unknown_removed', message: 'A feature that is no longer offered was removed.' });
    } else if (!feature.core) {
      selected.add(key);
    }
  }

  // Quantities and features describe the same need; keep them consistent.
  if (whatsappAccounts > 0 && !selected.has('whatsapp') && catalog.has('whatsapp')) {
    selected.add('whatsapp');
    adjustments.push({ code: 'linked', message: 'WhatsApp inbox added for your WhatsApp numbers.' });
  }
  if (aiRequests > 0 && !AI_FEATURES.some((key) => selected.has(key)) && catalog.has('ai_knowledge')) {
    selected.add('ai_knowledge');
    adjustments.push({ code: 'linked', message: `${catalog.get('ai_knowledge')!.label} added for your AI replies.` });
  }

  // Prerequisites, to a fixed point: quotes needs bookings and billing, follow-ups need WhatsApp.
  let changed = true;
  while (changed) {
    changed = false;
    for (const key of [...selected]) {
      for (const parent of catalog.get(key)?.requires ?? []) {
        if (!selected.has(parent) && catalog.has(parent) && !catalog.get(parent)!.core) {
          selected.add(parent);
          changed = true;
          adjustments.push({ code: 'dependency', message: `${catalog.get(key)!.label} needs ${catalog.get(parent)!.label}, so it was added.` });
        }
      }
    }
  }

  if (selected.has('whatsapp') && whatsappAccounts === 0) {
    whatsappAccounts = 1;
    adjustments.push({ code: 'linked', message: 'One WhatsApp number set for the WhatsApp inbox.' });
  }
  if (AI_FEATURES.some((key) => selected.has(key)) && aiRequests === 0) {
    aiRequests = AI_OPTIONS[1];
    adjustments.push({ code: 'linked', message: `AI replies set to ${AI_OPTIONS[1].toLocaleString('en-IN')} a month for the AI features.` });
  }

  const order = features.map((f) => f.key);
  return {
    requirements: { users, whatsappAccounts, aiRequests, features: order.filter((key) => selected.has(key)) },
    adjustments,
  };
}

/** Features that would be switched off with `key`, because they need it. */
export function dependentsOf(key: string, selected: string[], features: PublicFeature[]): string[] {
  const catalog = byKey(features);
  const out = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const candidate of selected) {
      if (out.has(candidate) || candidate === key) continue;
      const needs = catalog.get(candidate)?.requires ?? [];
      if (needs.includes(key) || needs.some((parent) => out.has(parent))) {
        out.add(candidate);
        changed = true;
      }
    }
  }
  return selected.filter((k) => out.has(k));
}

const LIMIT_LABELS: Record<LimitKey, string> = { users: 'Team members', whatsappAccounts: 'WhatsApp numbers', aiRequests: 'AI requests a month' };

/** Why a plan does not cover these needs, in plain words. Empty: it covers everything. */
export function planGaps(plan: PublicPlan, needs: Requirements, features: PublicFeature[]): string[] {
  const catalog = byKey(features);
  const gaps: string[] = [];
  for (const key of ['users', 'whatsappAccounts', 'aiRequests'] as LimitKey[]) {
    const limit = plan.limits[key];
    if (limit !== null && needs[key] > limit) {
      gaps.push(`${LIMIT_LABELS[key]}: needs ${needs[key].toLocaleString('en-IN')}, includes ${limit.toLocaleString('en-IN')}`);
    }
  }
  for (const key of needs.features) {
    if (!plan.features.includes(key) && !catalog.get(key)?.core) gaps.push(`${catalog.get(key)?.label ?? key}: not included`);
  }
  return gaps;
}

export interface Recommendation {
  verdict: 'plan' | 'custom';
  plan: PublicPlan | null;
  gapsByPlan: Record<string, string[]>;
  reason: string;
}

export function recommend(needs: Requirements, catalog: PlanCatalog): Recommendation {
  const plans = [...catalog.plans].sort((a, b) => a.order - b.order);
  const gapsByPlan = Object.fromEntries(plans.map((plan) => [plan.key, planGaps(plan, needs, catalog.features)]));
  const fit = plans.find((plan) => gapsByPlan[plan.key].length === 0) ?? null;
  if (fit) {
    const smaller = plans.filter((plan) => plan.order < fit.order);
    return {
      verdict: 'plan', plan: fit, gapsByPlan,
      reason: smaller.length
        ? `${fit.name} is the smallest plan that includes everything you picked.`
        : `${fit.name} includes everything you picked.`,
    };
  }
  const largest = plans[plans.length - 1];
  return {
    verdict: 'custom', plan: null, gapsByPlan,
    reason: `Your needs go beyond ${largest?.name ?? 'our largest plan'}. Tell us what you need and we will put together a plan for you.`,
  };
}

export type PriceView =
  | { kind: 'contact' }
  | { kind: 'priced'; billing: Billing; perMonthPaise: number; totalPaise: number; savingsPaise: number; savingsPercent: number };

/** Half-up integer division for non-negative paise. */
const divide = (amount: number, by: number) => Math.floor((amount * 2 + by) / (by * 2));

/** What one plan costs for a billing period - or that its price is on request. */
export function planPrice(plan: PublicPlan, billing: Billing): PriceView {
  const { monthlyPaise, yearlyPaise } = plan.prices;
  if (billing === 'monthly') {
    return monthlyPaise === null ? { kind: 'contact' }
      : { kind: 'priced', billing, perMonthPaise: monthlyPaise, totalPaise: monthlyPaise, savingsPaise: 0, savingsPercent: 0 };
  }
  if (yearlyPaise === null) return { kind: 'contact' };
  const savingsPaise = monthlyPaise !== null ? Math.max(0, monthlyPaise * 12 - yearlyPaise) : 0;
  return {
    kind: 'priced', billing, perMonthPaise: divide(yearlyPaise, 12), totalPaise: yearlyPaise, savingsPaise,
    savingsPercent: savingsPaise && monthlyPaise ? Math.floor((savingsPaise * 100) / (monthlyPaise * 12)) : 0,
  };
}

/** The yearly toggle is shown only when at least one plan has a yearly price. */
export const offersYearly = (catalog: PlanCatalog) => catalog.plans.some((plan) => plan.prices.yearlyPaise !== null);

/** The largest yearly saving, for the toggle's label. 0 when yearly is not cheaper. */
export const bestYearlySaving = (catalog: PlanCatalog) =>
  catalog.plans.reduce((best, plan) => {
    const price = planPrice(plan, 'yearly');
    return price.kind === 'priced' ? Math.max(best, price.savingsPercent) : best;
  }, 0);

/** ₹2,499 - or ₹2,499.50 when there are paise to show. */
export function rupees(paise: number): string {
  const whole = paise % 100 === 0;
  return '₹' + (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
}

export function priceLine(plan: PublicPlan, billing: Billing): string {
  const price = planPrice(plan, billing);
  if (price.kind === 'contact') return 'Contact us for pricing';
  return billing === 'yearly'
    ? `${rupees(price.totalPaise)} a year (${rupees(price.perMonthPaise)}/month)`
    : `${rupees(price.perMonthPaise)} a month`;
}

/** Whether a plan includes a feature; core features are in every plan. */
export const includes = (plan: PublicPlan, key: string, features: PublicFeature[]) =>
  plan.features.includes(key) || Boolean(features.find((f) => f.key === key)?.core);

/** What a plan adds over the plan before it (for "Everything in Basic, plus"). */
export function addedOver(plan: PublicPlan, previous: PublicPlan | undefined, features: PublicFeature[]): PublicFeature[] {
  return features.filter((f) => !f.core && plan.features.includes(f.key) && !(previous?.features.includes(f.key)));
}

export function needsLine(needs: Requirements): string {
  const parts = [
    `${needs.users} team member${needs.users === 1 ? '' : 's'}`,
    `${needs.whatsappAccounts} WhatsApp number${needs.whatsappAccounts === 1 ? '' : 's'}`,
    needs.aiRequests ? `${needs.aiRequests.toLocaleString('en-IN')} AI requests a month` : 'no AI',
  ];
  return parts.join(' · ');
}

/** A plain-text summary to copy, download or attach to an enquiry. */
export function requirementsSummary(needs: Requirements, recommendation: Recommendation, catalog: PlanCatalog, billing: Billing): string {
  const labels = byKey(catalog.features);
  const lines = [
    'VISTAAR CRM - plan builder',
    '',
    `Needs: ${needsLine(needs)}`,
    `Features: ${needs.features.map((key) => labels.get(key)?.label ?? key).join(', ') || 'the core CRM'}`,
    '',
    recommendation.plan
      ? `Suggested plan: ${recommendation.plan.name} - ${priceLine(recommendation.plan, billing)}`
      : 'Suggested plan: a custom plan - contact us',
    recommendation.reason,
  ];
  for (const plan of catalog.plans) {
    const gaps = recommendation.gapsByPlan[plan.key] ?? [];
    if (gaps.length && (!recommendation.plan || plan.order < recommendation.plan.order)) lines.push(`Why not ${plan.name}: ${gaps.join('; ')}`);
  }
  lines.push('', 'Prices are set by VISTAAR CRM and confirmed when your workspace is set up. Messaging fees charged by Meta are separate.');
  return lines.join('\n');
}

export const PRICING_FINE_PRINT =
  'Prices are confirmed when your workspace is set up. Fees Meta charges for the official WhatsApp Cloud API are separate.';

export type { PlanKey };
