/**
 * Plans and the comparison: Basic, Mid and Max, exactly as the platform admin defines them
 * (pricing/plans.ts). Nothing here names a feature, a limit or a price of its own.
 */
import { type CSSProperties, Fragment, useMemo, useState } from 'react';

import { askForPricing, registerHref, requestAccess, signupOpen } from '../access';
import { scrollToSection } from '../motion';
import { addedOver, bestYearlySaving, includes, offersYearly, planPrice, PRICING_FINE_PRINT, rupees } from '../pricing/engine';
import type { LimitKey, PlanKey, PublicPlan } from '../pricing/plans';
import { landingStore, useLanding } from '../store';
import { Arrow, Counter, Icon, Segmented, Words } from '../ui';
import { cx } from '../util';

const paperSeg = { '--seg-bg': 'oklch(0.2 0.03 268 / 0.07)', '--seg-on': 'var(--paper-ink)', '--seg-on-ink': 'white', '--seg-ink': 'oklch(0.38 0.03 268)' } as CSSProperties;

export function BillingToggle() {
  const billing = useLanding((s) => s.billing);
  const catalog = useLanding((s) => s.catalog);
  if (!offersYearly(catalog)) return null;
  const saving = bestYearlySaving(catalog);
  return (
    <div className="inline-flex items-center gap-3" style={paperSeg}>
      <Segmented label="Billing period" value={billing} onChange={(value) => landingStore.setBilling(value)}
        options={[{ value: 'monthly', label: 'Monthly' }, { value: 'yearly', label: 'Yearly' }]} />
      {saving > 0 ? <span className="vl-app-chip" style={{ background: 'oklch(0.93 0.07 160)', color: 'oklch(0.38 0.1 160)' }}>Save up to {saving}% yearly</span> : null}
    </div>
  );
}

const LIMIT_ROWS: { key: LimitKey; label: string; unit: (n: number) => string }[] = [
  { key: 'users', label: 'Team members', unit: (n) => `${n.toLocaleString('en-IN')} team member${n === 1 ? '' : 's'}` },
  { key: 'whatsappAccounts', label: 'WhatsApp numbers', unit: (n) => `${n.toLocaleString('en-IN')} WhatsApp number${n === 1 ? '' : 's'}` },
  { key: 'aiRequests', label: 'AI requests a month', unit: (n) => `${n.toLocaleString('en-IN')} AI requests a month` },
];

function PlanCard({ plan, previous, index, featured }: { plan: PublicPlan; previous?: PublicPlan; index: number; featured: boolean }) {
  const billing = useLanding((s) => s.billing);
  const catalog = useLanding((s) => s.catalog);
  const signup = useLanding((s) => s.signup);
  const price = planPrice(plan, billing);
  const loading = catalog.status === 'loading';
  const inherited = previous?.features.every((key) => plan.features.includes(key)) ? previous : undefined;
  const added = addedOver(plan, inherited, catalog.features);
  const shown = added.slice(0, 6);
  const muted = featured ? 'text-white/70' : '';
  const mutedStyle = featured ? undefined : { color: 'var(--paper-ink-2)' };

  // Self-serve sign-up creates a Basic workspace. A bigger plan is set up by the team, so its
  // button is an enquiry for that plan - with the option to start on Basic straight away.
  const isEntry = plan.key === 'basic';
  const open = signupOpen(signup);
  const cta = price.kind === 'contact'
    ? { label: 'Contact us for pricing', run: () => askForPricing(plan.key) }
    : isEntry && open
      ? { label: 'Get started', run: () => window.location.assign(registerHref(plan.key)) }
      : isEntry
        ? { label: 'Request access', run: () => requestAccess(plan.key) }
        : { label: `Choose ${plan.name}`, run: () => requestAccess(plan.key) };

  return (
    <article data-reveal
      className={cx('relative flex flex-col rounded-[1.6rem] p-6 transition-transform duration-500 hover:-translate-y-1', featured ? 'text-white' : 'vl-panel')}
      aria-label={`${plan.name} plan`}
      style={featured
        ? { '--d': `${index * 80}ms`, background: 'linear-gradient(170deg, oklch(0.27 0.06 268), oklch(0.18 0.035 268))', boxShadow: '0 30px 80px -30px oklch(0.45 0.19 262 / 0.75), 0 0 0 1px oklch(0.6 0.18 258 / 0.5) inset', transitionTimingFunction: 'var(--ease-out)' } as CSSProperties
        : { '--d': `${index * 80}ms` } as CSSProperties}>
      <h3 className="text-xl font-semibold" style={{ fontFamily: 'var(--font-display)' }}>{plan.name}</h3>
      <p className={cx('mt-1 min-h-[3rem] text-sm', featured && 'text-white/75')} style={mutedStyle}>{plan.tagline}</p>
      <div className="mt-5 min-h-[5.5rem]" aria-live="polite" aria-busy={loading}>
        {loading ? (
          <>
            <span className="block h-10 w-36 animate-pulse rounded-xl" style={{ background: featured ? 'oklch(1 0 0 / 0.1)' : 'var(--paper-2)' }} />
            <span className="sr-only">Loading prices</span>
          </>
        ) : price.kind === 'priced' ? (
          <>
            <p className="flex items-baseline gap-1">
              <Counter value={price.perMonthPaise} format={(n) => rupees(Math.round(n / 100) * 100)} className="text-4xl font-semibold tracking-tight" />
              <span className={cx('text-sm', muted)} style={mutedStyle}>/month</span>
            </p>
            <p className={cx('mt-1 text-xs', muted)} style={mutedStyle}>
              {billing === 'yearly'
                ? `${rupees(price.totalPaise)} billed yearly${price.savingsPaise ? ` · you save ${rupees(price.savingsPaise)}` : ''}`
                : plan.prices.yearlyPaise !== null ? `or ${rupees(plan.prices.yearlyPaise)} a year` : 'Billed monthly'}
            </p>
            {plan.implementationPaise ? (
              <p className={cx('mt-1 text-xs', muted)} style={mutedStyle}>{rupees(plan.implementationPaise)} one-time implementation</p>
            ) : null}
          </>
        ) : (
          <>
            <p className="text-3xl font-semibold tracking-tight" style={{ fontFamily: 'var(--font-display)' }}>Contact us</p>
            <p className={cx('mt-1 text-xs', muted)} style={mutedStyle}>
              {billing === 'yearly' && plan.prices.monthlyPaise !== null ? 'Yearly price on request' : 'for pricing'}
            </p>
          </>
        )}
      </div>
      <ul className="mt-5 grid grid-cols-1 gap-2 text-sm">
        {LIMIT_ROWS.map((row) => {
          const value = plan.limits[row.key];
          return (
            <li key={row.key} className="flex gap-2">
              <Icon name="check" size={16} className={featured ? 'mt-0.5 shrink-0 text-[oklch(0.82_0.12_255)]' : 'mt-0.5 shrink-0 text-[var(--paper-signal)]'} />
              {value === null ? `${row.label}: no set limit` : row.unit(value)}
            </li>
          );
        })}
      </ul>
      <p className={cx('mt-5 text-xs font-semibold', muted)} style={mutedStyle}>{inherited && added.length ? `Features added beyond ${inherited.name}` : 'Included features'}</p>
      <ul className="mt-2 grid grid-cols-1 gap-1.5 text-sm">
        {shown.map((feature) => (
          <li key={feature.key} className="flex gap-2"><Icon name="check" size={16} className={featured ? 'mt-0.5 shrink-0 text-[oklch(0.82_0.12_255)]' : 'mt-0.5 shrink-0 text-[var(--paper-signal)]'} />{feature.label}</li>
        ))}
        {added.length > shown.length ? (
          <li><button type="button" className="text-sm font-semibold underline-offset-2 hover:underline" style={{ color: featured ? 'oklch(0.85 0.1 255)' : 'var(--paper-signal)' }} onClick={() => scrollToSection('compare')}>
            and {added.length - shown.length} more
          </button></li>
        ) : null}
      </ul>
      <button type="button" onClick={cta.run}
        className={cx('vl-btn mt-auto w-full', featured ? 'vl-btn-primary' : 'vl-btn-ghost')}
        style={{ marginTop: '1.5rem', ...(featured ? { background: 'white', color: 'var(--paper-ink)' } : {}) }}>
        {cta.label} <Arrow />
      </button>
      {!isEntry && open && price.kind === 'priced' ? (
        <a href={registerHref()} className={cx('mt-3 text-center text-xs underline-offset-2 hover:underline', muted)} style={mutedStyle}>
          or create a workspace now - it starts on {catalog.plans.find((tier) => tier.key === 'basic')?.name ?? 'Basic'}
        </a>
      ) : null}
    </article>
  );
}

function Comparison() {
  const catalog = useLanding((s) => s.catalog);
  const allPlans = catalog.plans;
  const groups = useMemo(() => [...new Set(catalog.features.map((f) => f.group))], [catalog.features]);
  const [group, setGroup] = useState<string>('all');
  const [onlyDiff, setOnlyDiff] = useState(false);
  const [mode, setMode] = useState<'all' | 'pair'>('all');
  const [pair, setPair] = useState<[PlanKey, PlanKey]>(['basic', 'mid']);
  const [expanded, setExpanded] = useState<string | null>(null);
  const plans = mode === 'all' ? allPlans : allPlans.filter((p) => pair.includes(p.key));

  const limitRows = LIMIT_ROWS.filter((row) => (group === 'all' || group === 'Limits')
    && (!onlyDiff || new Set(plans.map((p) => String(p.limits[row.key]))).size > 1));
  const featureRows = catalog.features.filter((f) => (group === 'all' || f.group === group)
    && (!onlyDiff || new Set(plans.map((p) => includes(p, f.key, catalog.features))).size > 1));

  const cellLine = 'border-t px-4 py-3';
  return (
    <div className="mt-20" id="compare">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h3 className="vl-display vl-h3">Compare every detail</h3>
          <p className="vl-body mt-1">Filter by area, show only what differs, or put two plans side by side.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2" style={paperSeg}>
          <Segmented size="sm" label="Plans to compare" value={mode} onChange={setMode} options={[{ value: 'all', label: 'All plans' }, { value: 'pair', label: 'Two plans' }]} />
          {mode === 'pair' ? [0, 1].map((slot) => (
            <label key={slot}><span className="sr-only">{slot === 0 ? 'First plan' : 'Second plan'}</span>
              <select className="vl-input !min-h-9 !w-auto !rounded-full !py-0 text-sm" value={pair[slot]}
                onChange={(e) => setPair((current) => (slot === 0 ? [e.target.value as PlanKey, current[1]] : [current[0], e.target.value as PlanKey]))}>
                {allPlans.filter((p) => p.key !== pair[1 - slot]).map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
              </select>
            </label>
          )) : null}
          <label className="flex min-h-9 cursor-pointer items-center gap-2 rounded-full px-3 text-sm font-medium" style={{ background: 'white', boxShadow: '0 0 0 1px var(--paper-line)' }}>
            <input type="checkbox" className="h-4 w-4 accent-[var(--paper-signal)]" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} />
            Only differences
          </label>
        </div>
      </div>

      <div className="mt-5 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none]" role="tablist" aria-label="Feature areas">
        {['all', 'Limits', ...groups].map((g) => (
          <button key={g} type="button" role="tab" aria-selected={group === g} className="vl-chip shrink-0" onClick={() => setGroup(g)}>{g === 'all' ? 'All' : g}</button>
        ))}
      </div>

      <div className="vl-panel mt-4 overflow-x-auto">
        <table className="w-full min-w-[32rem] border-separate border-spacing-0 text-sm">
          <caption className="sr-only">Plan comparison</caption>
          <thead>
            <tr>
              <th scope="col" className="sticky left-0 z-10 bg-white px-4 py-4 text-left font-semibold">Feature</th>
              {plans.map((p) => <th key={p.key} scope="col" className="px-4 py-4 text-left font-semibold">{p.name}</th>)}
            </tr>
          </thead>
          <tbody>
            {limitRows.map((row) => (
              <tr key={row.key}>
                <th scope="row" className={cx('sticky left-0 z-10 bg-white text-left font-medium', cellLine)} style={{ borderColor: 'var(--paper-line)' }}>{row.label}</th>
                {plans.map((p) => (
                  <td key={p.key} className={cx('vl-num', cellLine)} style={{ borderColor: 'var(--paper-line)' }}>
                    {p.limits[row.key] === null ? 'No set limit' : p.limits[row.key]!.toLocaleString('en-IN')}
                  </td>
                ))}
              </tr>
            ))}
            {featureRows.map((feature) => (
              <Fragment key={feature.key}>
                <tr>
                  <th scope="row" className={cx('sticky left-0 z-10 bg-white text-left font-medium', cellLine)} style={{ borderColor: 'var(--paper-line)' }}>
                    <button type="button" className="flex items-center gap-1.5 text-left" aria-expanded={expanded === feature.key} onClick={() => setExpanded(expanded === feature.key ? null : feature.key)}>
                      {feature.label}
                      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className="shrink-0 transition-transform duration-300" style={{ transform: expanded === feature.key ? 'rotate(180deg)' : 'none' }}><path d="M3 4.5l3 3 3-3" stroke="currentColor" fill="none" strokeWidth="1.5" strokeLinecap="round" /></svg>
                    </button>
                  </th>
                  {plans.map((p) => {
                    const on = includes(p, feature.key, catalog.features);
                    return (
                      <td key={p.key} className={cellLine} style={{ borderColor: 'var(--paper-line)' }} aria-label={on ? 'Included' : 'Not included'}>
                        {on ? <span style={{ color: 'oklch(0.45 0.13 160)' }}><Icon name="check" size={16} strokeWidth={2.2} /></span> : <span style={{ color: 'oklch(0.6 0.02 268)' }}>—</span>}
                      </td>
                    );
                  })}
                </tr>
                {expanded === feature.key ? (
                  <tr><td colSpan={plans.length + 1} className="px-4 pb-4 text-sm" style={{ color: 'var(--paper-ink-2)' }}>
                    {feature.description}{feature.requires.length ? ` Needs ${feature.requires.map((key) => catalog.features.find((f) => f.key === key)?.label ?? key).join(' and ')}.` : ''}
                  </td></tr>
                ) : null}
              </Fragment>
            ))}
            {limitRows.length === 0 && featureRows.length === 0 ? (
              <tr><td colSpan={plans.length + 1} className="px-4 py-8 text-center" style={{ color: 'var(--paper-ink-2)' }}>These plans are identical in this area.</td></tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <p className="vl-meta mt-3">Facebook Lead Ads, Google Sheets import, Google Calendar and the Android app work on every plan.</p>
    </div>
  );
}

export default function Pricing() {
  const catalog = useLanding((s) => s.catalog);
  const plans = catalog.plans;
  const anyPriced = plans.some((p) => p.prices.monthlyPaise !== null || p.prices.yearlyPaise !== null);
  return (
    <section id="pricing" data-tone="light" className="vl-paper vl-section" aria-labelledby="pricing-title">
      <div className="vl-wrap">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <div className="max-w-2xl">
            <Words as="h2" id="pricing-title" text="Three plans. Pick what fits." className="vl-display vl-h2" />
            <p className="vl-lede mt-4" data-reveal>Basic, Mid and Max - each with its own features and limits. Start where you are and move up when you grow.</p>
          </div>
          <BillingToggle />
        </div>
        {catalog.status !== 'loading' && !anyPriced ? (
          <p className="mt-6 inline-flex items-center gap-2 rounded-xl px-3 py-2 text-sm" style={{ background: 'oklch(0.95 0.03 258)', color: 'oklch(0.35 0.12 258)' }}>
            <Icon name="rupee" size={16} /> Prices are shared on request - tell us about your business and we will send them.
          </p>
        ) : null}
        <div className="mt-10 grid grid-cols-1 gap-5 md:grid-cols-3">
          {plans.map((plan, index) => <PlanCard key={plan.key} plan={plan} previous={plans[index - 1]} index={index} featured={index === 1} />)}
        </div>
        <div className="mt-5 flex flex-col items-start justify-between gap-4 rounded-[1.6rem] p-6 sm:flex-row sm:items-center" style={{ background: 'white', boxShadow: '0 0 0 1px var(--paper-line)' }}>
          <div>
            <p className="font-semibold">Need more than {plans[plans.length - 1]?.name ?? 'Max'}?</p>
            <p className="text-sm" style={{ color: 'var(--paper-ink-2)' }}>More team members, WhatsApp numbers or AI requests - tell us what you need and we will put a plan together.</p>
          </div>
          <button type="button" className="vl-btn vl-btn-ghost shrink-0" onClick={() => askForPricing('custom')}>Talk to us <Arrow /></button>
        </div>
        <p className="vl-meta mt-5">{PRICING_FINE_PRINT}</p>
        <Comparison />
      </div>
    </section>
  );
}
