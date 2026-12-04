/**
 * THE PUBLIC PLANS: Basic, Mid and Max, as the platform admin defines them.
 *
 * The site does not keep its own price list or feature matrix. It reads `GET /public/plans`, which
 * returns the admin dashboard's plan rows (public fields only), and every card, comparison row,
 * recommendation and enquiry is computed from that. Change a plan's features, limits or price in
 * the admin dashboard and the site follows within a few minutes.
 *
 * Until the request answers - or if it fails - the site shows the catalog defaults that ship with
 * the app (lib/featureCatalog.ts, kept identical to the server's copy by a test) with no prices, so
 * every plan reads "Contact us for pricing" until the API confirms the current price.
 */
import { apiFetch } from '../../api/client';
import { FEATURE_CATALOG } from '../../lib/featureCatalog';
import type { ApiSuccessResponse } from '../../types';

export type PlanKey = 'basic' | 'mid' | 'max';
export type LimitKey = 'users' | 'whatsappAccounts' | 'aiRequests';

export interface PublicFeature {
  key: string;
  label: string;
  group: string;
  description: string;
  core: boolean;
  requires: string[];
}

export interface PublicPlan {
  key: PlanKey;
  name: string;
  tagline: string;
  order: number;
  features: string[];
  /** null: no limit. */
  limits: Record<LimitKey, number | null>;
  /** Integer paise. null: no approved price - shown as "Contact us for pricing". */
  prices: { monthlyPaise: number | null; yearlyPaise: number | null };
  implementationPaise?: number | null;
}

export interface PlanCatalog {
  plans: PublicPlan[];
  features: PublicFeature[];
  /** loading: defaults on screen while the live plans load. fallback: they could not be loaded. */
  status: 'loading' | 'live' | 'fallback';
}

export const DEFAULT_CATALOG: PlanCatalog = {
  status: 'loading',
  features: FEATURE_CATALOG.features.map((feature) => ({
    key: feature.key, label: feature.label, group: feature.group, description: feature.description,
    core: feature.core, requires: [...feature.requires],
  })),
  plans: FEATURE_CATALOG.defaultPlans.map((plan) => ({
    key: plan.key as PlanKey,
    name: plan.name,
    tagline: plan.tagline,
    order: plan.order,
    features: [...plan.features],
    limits: { users: plan.limits.users, whatsappAccounts: plan.limits.whatsappAccounts, aiRequests: plan.limits.aiRequests },
    prices: { monthlyPaise: null, yearlyPaise: null },
  })),
};

const isPlanKey = (value: unknown): value is PlanKey => value === 'basic' || value === 'mid' || value === 'max';
const count = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null);
const paise = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null);

/** Accepts only well-formed rows: a malformed response never puts a wrong price on the page. */
export function parseCatalog(raw: unknown): PlanCatalog | null {
  const data = raw as { plans?: unknown; features?: unknown } | null;
  if (!data || !Array.isArray(data.plans) || !Array.isArray(data.features)) return null;
  const features: PublicFeature[] = data.features.flatMap((item) => {
    const f = item as Partial<PublicFeature>;
    return typeof f.key === 'string' && typeof f.label === 'string'
      ? [{ key: f.key, label: f.label, group: String(f.group ?? ''), description: String(f.description ?? ''),
           core: Boolean(f.core), requires: Array.isArray(f.requires) ? f.requires.filter((r): r is string => typeof r === 'string') : [] }]
      : [];
  });
  const known = new Set(features.map((f) => f.key));
  const plans: PublicPlan[] = data.plans.flatMap((item) => {
    const p = item as Partial<PublicPlan> & { limits?: Record<string, unknown>; prices?: Record<string, unknown> };
    if (!isPlanKey(p.key) || typeof p.name !== 'string') return [];
    return [{
      key: p.key, name: p.name, tagline: typeof p.tagline === 'string' ? p.tagline : '', order: Number(p.order) || 0,
      features: Array.isArray(p.features) ? p.features.filter((k): k is string => typeof k === 'string' && known.has(k)) : [],
      limits: { users: count(p.limits?.users), whatsappAccounts: count(p.limits?.whatsappAccounts), aiRequests: count(p.limits?.aiRequests) },
      prices: { monthlyPaise: paise(p.prices?.monthlyPaise), yearlyPaise: paise(p.prices?.yearlyPaise) },
      implementationPaise: paise(p.implementationPaise),
    }];
  });
  if (!plans.length || !features.length) return null;
  return { status: 'live', features, plans: plans.sort((a, b) => a.order - b.order) };
}

export async function fetchCatalog(): Promise<PlanCatalog> {
  try {
    const response = await apiFetch<ApiSuccessResponse<unknown>>('/public/plans', { credentials: 'omit' });
    return parseCatalog(response.data) ?? { ...DEFAULT_CATALOG, status: 'fallback' };
  } catch {
    return { ...DEFAULT_CATALOG, status: 'fallback' };
  }
}
