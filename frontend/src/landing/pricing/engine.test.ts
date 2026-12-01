import { describe, expect, it } from 'vitest';
import { bestYearlySaving, DEFAULT_REQUIREMENTS, dependentsOf, normalizeRequirements, planPrice, priceLine, recommend, rupees } from './engine';
import { DEFAULT_CATALOG, parseCatalog } from './plans';

const catalog = DEFAULT_CATALOG;
const normalize = (change: Partial<typeof DEFAULT_REQUIREMENTS>) =>
  normalizeRequirements({ ...DEFAULT_REQUIREMENTS, ...change }, catalog.features).requirements;

describe('public plan matching', () => {
  it('selects the smallest plan that covers all requested features and limits', () => {
    expect(recommend(normalize({}), catalog).plan?.key).toBe('basic');
    const instagram = recommend(normalize({ features: ['instagram'] }), catalog);
    expect(instagram.plan?.key).toBe('mid');
    expect(instagram.gapsByPlan.basic).toContain('Instagram DMs and automation: not included');
    expect(recommend(normalize({ features: ['conversions_api'] }), catalog).plan?.key).toBe('max');
    expect(recommend(normalize({ users: 100 }), catalog)).toMatchObject({ verdict: 'custom', plan: null });
  });

  it('adds prerequisites and removes unsupported input', () => {
    const needs = normalize({ features: ['quotes', 'ai_followups', 'unknown'], whatsappAccounts: 0, aiRequests: 0 });
    expect(needs.features).toEqual(expect.arrayContaining(['venue_bookings', 'billing', 'whatsapp', 'quotes']));
    expect(needs.features).not.toContain('unknown');
    expect(needs.whatsappAccounts).toBe(1);
    expect(needs.aiRequests).toBe(1000);
    expect(dependentsOf('billing', needs.features, catalog.features)).toEqual(['quotes']);
  });

  it('checks plan limits and prices from the returned catalog', () => {
    const plans = catalog.plans.map((plan) => plan.key === 'basic'
      ? { ...plan, limits: { ...plan.limits, users: 10 }, prices: { monthlyPaise: 100_000, yearlyPaise: 1_000_001 } }
      : plan);
    const live = parseCatalog({ plans, features: catalog.features })!;
    expect(recommend(normalize({ users: 8 }), live).plan?.key).toBe('basic');
    expect(planPrice(live.plans[0], 'yearly')).toMatchObject({
      kind: 'priced', totalPaise: 1_000_001, perMonthPaise: 83_333, savingsPercent: 16,
    });
    expect(bestYearlySaving(live)).toBe(16);
    expect(rupees(12_345_650)).toBe('₹1,23,456.50');
    expect(priceLine(live.plans[1], 'monthly')).toBe('Contact us for pricing');
  });

  it('ignores zero and malformed prices', () => {
    const plan = { ...catalog.plans[0], prices: { monthlyPaise: -1, yearlyPaise: 0 } };
    const live = parseCatalog({ plans: [plan, ...catalog.plans.slice(1)], features: catalog.features })!;
    expect(planPrice(live.plans[0], 'monthly')).toEqual({ kind: 'contact' });
    expect(planPrice(live.plans[0], 'yearly')).toEqual({ kind: 'contact' });
    expect(parseCatalog({ plans: [], features: [] })).toBeNull();
  });
});
