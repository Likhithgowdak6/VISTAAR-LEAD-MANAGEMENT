/**
 * State shared between sections: the public plans, whether self-serve sign-up is open, the billing
 * toggle, the plan builder's requirements (saved locally so a refresh does not lose them), and what
 * the contact form should be prefilled with.
 */
import { useSyncExternalStore } from 'react';

import { DEFAULT_REQUIREMENTS, normalizeRequirements, type Billing, type Requirements } from './pricing/engine';
import { DEFAULT_CATALOG, type PlanCatalog, type PlanKey } from './pricing/plans';

export type InquiryKind = 'demo' | 'custom_plan' | 'general' | 'pricing' | 'registration';
export type InterestedPlan = PlanKey | 'custom' | 'undecided';

export interface BuilderState {
  businessType: string;
  requirements: Requirements;
}

/** null: not known yet. */
export type Signup = { enabled: boolean; inviteRequired: boolean } | null;

interface LandingState {
  catalog: PlanCatalog;
  signup: Signup;
  billing: Billing;
  builder: BuilderState;
  contact: { kind: InquiryKind; plan: InterestedPlan; attachPlan: boolean; nonce: number };
}

const STORAGE_KEY = 'vistaar-site:plan-builder';

const defaultBuilder = (): BuilderState => ({ businessType: 'events', requirements: { ...DEFAULT_REQUIREMENTS, features: [...DEFAULT_REQUIREMENTS.features] } });

function loadBuilder(): BuilderState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultBuilder();
    const parsed = JSON.parse(raw) as { businessType?: unknown; requirements?: Partial<Requirements> };
    // Whatever was saved is re-validated against the plans, never trusted.
    return {
      businessType: typeof parsed.businessType === 'string' ? parsed.businessType : 'events',
      requirements: normalizeRequirements(parsed.requirements, DEFAULT_CATALOG.features).requirements,
    };
  } catch {
    return defaultBuilder();
  }
}

let state: LandingState = {
  catalog: DEFAULT_CATALOG,
  signup: null,
  billing: 'monthly',
  builder: typeof window === 'undefined' ? defaultBuilder() : loadBuilder(),
  contact: { kind: 'demo', plan: 'undecided', attachPlan: false, nonce: 0 },
};

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

function persist() {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state.builder));
  } catch {
    // Private browsing: the plan simply is not remembered.
  }
}

export const landingStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  get: () => state,
  setCatalog(catalog: PlanCatalog) {
    const requirements = normalizeRequirements(state.builder.requirements, catalog.features).requirements;
    // Yearly only makes sense when there are yearly prices.
    const billing = catalog.plans.some((p) => p.prices.yearlyPaise !== null) ? state.billing : 'monthly';
    state = { ...state, catalog, billing, builder: { ...state.builder, requirements } };
    emit();
  },
  setSignup(signup: Signup) {
    state = { ...state, signup };
    emit();
  },
  setBilling(billing: Billing) {
    state = { ...state, billing };
    emit();
  },
  setBuilder(builder: BuilderState) {
    state = { ...state, builder: { ...builder, requirements: normalizeRequirements(builder.requirements, state.catalog.features).requirements } };
    persist();
    emit();
  },
  resetBuilder() {
    state = { ...state, builder: defaultBuilder() };
    try { window.localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
    emit();
  },
  prefillContact(contact: Omit<LandingState['contact'], 'nonce'>) {
    state = { ...state, contact: { ...contact, nonce: state.contact.nonce + 1 } };
    emit();
  },
};

export function useLanding<T>(select: (value: LandingState) => T): T {
  return useSyncExternalStore(landingStore.subscribe, () => select(state), () => select(state));
}
