/**
 * The plan builder: pick the capacity and features you need, and see which of the admin's plans
 * covers them - at its configured price, or "Contact us for pricing". State lives in the landing
 * store (saved in this browser); the answer comes from the engine over the live plans.
 */
import { type CSSProperties, useMemo, useRef, useState } from 'react';

import { askForPricing, registerHref, signupOpen } from '../access';
import { BUSINESS_TYPES } from '../content';
import { scrollToSection, useInView } from '../motion';
import {
  AI_OPTIONS, dependentsOf, LIMITS, needsLine, normalizeRequirements, planPrice, PRICING_FINE_PRINT, recommend,
  requirementsSummary, rupees, type Requirements,
} from '../pricing/engine';
import { landingStore, useLanding } from '../store';
import { Arrow, Counter, Icon, Segmented, Slider, Stepper, Words } from '../ui';
import { cx } from '../util';
import { BillingToggle } from './Pricing';

const paperSeg = { '--seg-bg': 'oklch(0.2 0.03 268 / 0.07)', '--seg-on': 'var(--paper-ink)', '--seg-on-ink': 'white', '--seg-ink': 'oklch(0.38 0.03 268)' } as CSSProperties;
const AI_FEATURES = ['ai_knowledge', 'ai_followups'];

export default function Builder() {
  const builder = useLanding((s) => s.builder);
  const billing = useLanding((s) => s.billing);
  const catalog = useLanding((s) => s.catalog);
  const signup = useLanding((s) => s.signup);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [sheet, setSheet] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  const inView = useInView(sectionRef, '0px');
  const needs = builder.requirements;
  const label = (key: string) => catalog.features.find((f) => f.key === key)?.label ?? key;

  const recommendation = useMemo(() => recommend(needs, catalog), [needs, catalog]);
  const plan = recommendation.plan;
  const price = plan ? planPrice(plan, billing) : null;
  const optional = catalog.features.filter((f) => !f.core);

  // Always merge into the store's latest state, so two quick changes cannot overwrite each other.
  const apply = (next: Partial<Requirements> | ((current: Requirements) => Partial<Requirements>), message?: string) => {
    const latest = landingStore.get().builder;
    const merged = { ...latest.requirements, ...(typeof next === 'function' ? next(latest.requirements) : next) };
    const { adjustments } = normalizeRequirements(merged, landingStore.get().catalog.features);
    setNotice(message ?? (adjustments.length ? adjustments.map((a) => a.message).join(' ') : null));
    landingStore.setBuilder({ ...latest, requirements: merged });
  };

  const toggle = (key: string) => {
    const current = landingStore.get().builder.requirements;
    if (!current.features.includes(key)) {
      apply({ features: [...current.features, key] });
      return;
    }
    // Switching a feature off also switches off what depends on it, and says so.
    const dependents = dependentsOf(key, current.features, catalog.features);
    const features = current.features.filter((k) => k !== key && !dependents.includes(k));
    const extra: Partial<Requirements> = { features };
    if (key === 'whatsapp') extra.whatsappAccounts = 0;
    if (!features.some((k) => AI_FEATURES.includes(k))) extra.aiRequests = 0;
    apply(extra, dependents.length
      ? `${dependents.map(label).join(', ')} switched off too - ${dependents.length === 1 ? 'it needs' : 'they need'} ${label(key)}.`
      : undefined);
  };

  const summaryText = () => requirementsSummary(needs, recommendation, catalog, billing);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(summaryText());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setNotice('Copying is blocked in this browser - use Download instead.');
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([summaryText()], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'vistaar-crm-plan.txt';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };
  const enquire = (kind: 'demo' | 'plan') => {
    setSheet(false);
    if (kind === 'demo') {
      landingStore.prefillContact({ kind: 'demo', plan: 'custom', attachPlan: true });
      scrollToSection('contact');
    } else {
      askForPricing('custom');
    }
  };

  const aiValue = AI_OPTIONS.find((option) => option >= needs.aiRequests) ?? AI_OPTIONS[AI_OPTIONS.length - 1];

  // Self-serve sign-up creates a workspace on the first plan; any other plan is set up by the team,
  // so choosing it sends an enquiry with these requirements attached.
  const primary = (() => {
    if (!plan) return { label: 'Talk to us about a custom plan', run: () => enquire('plan') };
    const ask = (kind: 'pricing' | 'registration') => () => { setSheet(false); landingStore.prefillContact({ kind, plan: plan.key, attachPlan: true }); scrollToSection('contact'); };
    if (price?.kind === 'contact') return { label: `Contact us for ${plan.name} pricing`, run: ask('pricing') };
    if (plan.key === 'basic' && signupOpen(signup)) return { label: `Get started with ${plan.name}`, href: registerHref(plan.key) };
    return { label: plan.key === 'basic' ? 'Request access' : `Choose ${plan.name}`, run: ask('registration') };
  })();

  // A render function, not a component: a component defined here would remount on every change.
  const renderSummary = (compact = false) => (
    <div className={cx('grid gap-4', compact && 'text-sm')} aria-live="polite">
      <div className="rounded-2xl p-5" style={{ background: plan ? 'oklch(0.95 0.03 258)' : 'oklch(0.965 0.005 268)' }}>
        <p className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--paper-signal)' }}><Icon name="sparkle" size={14} /> Your plan</p>
        <p className="mt-1 text-3xl font-semibold tracking-tight" style={{ fontFamily: 'var(--font-display)' }}>{plan ? plan.name : 'A custom plan'}</p>
        {catalog.status === 'loading' ? (
          <span className="mt-2 block h-6 w-28 animate-pulse rounded-lg" style={{ background: 'var(--paper-2)' }} />
        ) : price?.kind === 'priced' ? (
          <>
            <p className="mt-1 flex items-baseline gap-1">
              <Counter value={price.perMonthPaise} format={(n) => rupees(Math.round(n))} className="text-xl font-semibold" />
              <span className="text-sm" style={{ color: 'var(--paper-ink-2)' }}>/month{billing === 'yearly' ? ` · ${rupees(price.totalPaise)} a year` : ''}</span>
            </p>
            {plan?.implementationPaise ? <p className="text-sm">{rupees(plan.implementationPaise)} one-time implementation</p> : null}
          </>
        ) : (
          <p className="mt-1 text-sm font-semibold">Contact us for pricing</p>
        )}
        <p className="mt-2 text-sm">{recommendation.reason}</p>
      </div>
      <p className="text-sm" style={{ color: 'var(--paper-ink-2)' }}>You need: {needsLine(needs)}{needs.features.length ? `, with ${needs.features.map(label).join(', ')}` : ''}.</p>
      {catalog.plans.filter((p) => recommendation.gapsByPlan[p.key]?.length && (!plan || p.order < plan.order)).map((p) => (
        <p key={p.key} className="text-xs" style={{ color: 'var(--paper-ink-2)' }}>Why not {p.name}? {recommendation.gapsByPlan[p.key].slice(0, 3).join('; ')}.</p>
      ))}
      <div className="grid grid-cols-1 gap-2">
        {'href' in primary && primary.href
          ? <a href={primary.href} className="vl-btn vl-btn-primary w-full">{primary.label} <Arrow /></a>
          : <button type="button" className="vl-btn vl-btn-primary w-full" onClick={primary.run}>{primary.label} <Arrow /></button>}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className="vl-btn vl-btn-ghost vl-btn-sm" onClick={() => enquire('plan')}>Ask about this plan</button>
          <button type="button" className="vl-btn vl-btn-ghost vl-btn-sm" onClick={() => enquire('demo')}>Book a demo</button>
        </div>
        <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-sm font-medium" style={{ color: 'var(--paper-signal)' }}>
          <button type="button" className="inline-flex min-h-9 items-center gap-1" onClick={() => void copy()}><Icon name="copy" size={15} /> {copied ? 'Copied' : 'Copy summary'}</button>
          <button type="button" className="inline-flex min-h-9 items-center gap-1" onClick={download}><Icon name="download" size={15} /> Download</button>
          <button type="button" className="inline-flex min-h-9 items-center gap-1" onClick={() => { landingStore.resetBuilder(); setNotice('Configuration reset.'); }}><Icon name="reset" size={15} /> Reset</button>
        </div>
      </div>
      <p className="text-xs" style={{ color: 'var(--paper-ink-2)' }}>{PRICING_FINE_PRINT}</p>
    </div>
  );

  return (
    <section ref={sectionRef} id="builder" data-tone="light" className="vl-paper vl-section !pt-8" aria-labelledby="builder-title">
      <div className="vl-wrap">
        <div className="vl-panel overflow-clip !rounded-[2rem]" style={{ background: 'linear-gradient(180deg, white, oklch(0.985 0.004 268))' }}>
          <div className="border-b p-6 sm:p-10" style={{ borderColor: 'var(--paper-line)' }}>
            <div className="flex flex-wrap items-end justify-between gap-6">
              <div className="max-w-2xl">
                <Words as="h2" id="builder-title" text="Your business. Your features. Your plan." className="vl-display vl-h2" />
                <p className="vl-lede mt-4" data-reveal>Choose what you need and see which plan covers it. Needs more than our largest plan? We will build one with you.</p>
              </div>
              <BillingToggle />
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_24rem]">
            <div className="grid grid-cols-1 gap-12 p-6 sm:p-10">
              {/* Step 1 */}
              <fieldset className="grid grid-cols-1 gap-6">
                <legend className="mb-2 flex items-center gap-3 text-lg font-semibold" style={{ fontFamily: 'var(--font-display)' }}>
                  <span className="vl-num grid h-8 w-8 place-items-center rounded-full text-sm" style={{ background: 'var(--paper-ink)', color: 'white' }}>1</span>
                  Your business
                </legend>
                <div>
                  <span className="vl-label" id="business-type">Business type</span>
                  <div className="flex flex-wrap gap-2" role="radiogroup" aria-labelledby="business-type">
                    {BUSINESS_TYPES.map((type) => (
                      <button key={type.id} type="button" role="radio" aria-checked={builder.businessType === type.id} aria-pressed={builder.businessType === type.id}
                        className="vl-chip" onClick={() => landingStore.setBuilder({ ...landingStore.get().builder, businessType: type.id })}>{type.label}</button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                  <Slider label="Team members" value={needs.users} min={LIMITS.users.min} max={LIMITS.users.max} onChange={(users) => apply({ users })}
                    hint="Everyone who signs in to the CRM" />
                  <Stepper label="WhatsApp numbers" value={needs.whatsappAccounts} min={LIMITS.whatsappAccounts.min} max={LIMITS.whatsappAccounts.max}
                    onChange={(n) => (n === 0
                      ? apply((cur) => ({ whatsappAccounts: 0, features: cur.features.filter((k) => k !== 'whatsapp' && !dependentsOf('whatsapp', cur.features, catalog.features).includes(k)) }))
                      : apply({ whatsappAccounts: n }))} />
                </div>
                <div style={paperSeg}>
                  <span className="vl-label">AI requests a month</span>
                  <Segmented label="AI requests a month" value={String(aiValue)}
                    onChange={(value) => apply((cur) => (Number(value)
                      ? { aiRequests: Number(value) }
                      : { aiRequests: 0, features: cur.features.filter((k) => !AI_FEATURES.includes(k)) }))}
                    options={AI_OPTIONS.map((option) => ({ value: String(option), label: option === 0 ? 'None' : option.toLocaleString('en-IN') }))} />
                  <p className="vl-meta mt-2">Replies, summaries and follow-ups the AI writes from your own knowledge base.</p>
                </div>
              </fieldset>

              {/* Step 2 */}
              <fieldset>
                <legend className="mb-5 flex items-center gap-3 text-lg font-semibold" style={{ fontFamily: 'var(--font-display)' }}>
                  <span className="vl-num grid h-8 w-8 place-items-center rounded-full text-sm" style={{ background: 'var(--paper-ink)', color: 'white' }}>2</span>
                  Your features
                </legend>
                <p className="mb-4 text-sm" style={{ color: 'var(--paper-ink-2)' }}>
                  Every plan includes {catalog.features.filter((f) => f.core).map((f) => f.label.toLowerCase()).join(', ')}, Facebook Lead Ads, Google Sheets import and the Android app.
                </p>
                <ul className="grid grid-cols-1 gap-2 md:grid-cols-2">
                  {optional.map((feature) => {
                    const on = needs.features.includes(feature.key);
                    const plansWith = catalog.plans.filter((p) => p.features.includes(feature.key)).map((p) => p.name);
                    return (
                      <li key={feature.key}>
                        <button type="button" role="switch" aria-checked={on} onClick={() => toggle(feature.key)}
                          aria-label={feature.label} aria-describedby={`feat-${feature.key}-desc feat-${feature.key}-plans`}
                          className="flex h-full w-full items-start gap-3 rounded-2xl border p-4 text-left transition-[border-color,background-color,box-shadow] duration-300 hover:border-[oklch(0.5_0.19_258/0.4)]"
                          style={{ borderColor: on ? 'var(--paper-signal)' : 'var(--paper-line)', background: on ? 'oklch(0.97 0.02 258)' : 'white', boxShadow: on ? '0 0 0 3px oklch(0.5 0.19 258 / 0.1)' : 'none' }}>
                          <span className="vl-switch mt-0.5" aria-checked={on} aria-hidden="true" />
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-semibold">{feature.label}</span>
                            <span id={`feat-${feature.key}-desc`} className="mt-0.5 block text-xs leading-relaxed" style={{ color: 'var(--paper-ink-2)' }}>{feature.description}</span>
                            <span id={`feat-${feature.key}-plans`} className="mt-1 block text-xs font-semibold">
                              {plansWith.length ? `In ${plansWith.join(', ')}` : 'On request'}
                              {feature.requires.length ? ` · needs ${feature.requires.map(label).join(', ')}` : ''}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </fieldset>
              {notice ? <p role="status" className="vl-pop rounded-xl px-4 py-3 text-sm" style={{ background: 'oklch(0.95 0.03 258)', color: 'oklch(0.35 0.12 258)' }}>{notice}</p> : null}
            </div>

            {/* Step 3: the live answer */}
            <aside className="hidden border-l p-8 lg:block" style={{ borderColor: 'var(--paper-line)', background: 'oklch(0.98 0.004 268)' }} aria-label="Your plan">
              <div className="sticky top-24">
                <p className="mb-4 flex items-center gap-3 text-lg font-semibold" style={{ fontFamily: 'var(--font-display)' }}>
                  <span className="vl-num grid h-8 w-8 place-items-center rounded-full text-sm" style={{ background: 'var(--paper-ink)', color: 'white' }}>3</span>
                  Your plan
                </p>
                {renderSummary()}
              </div>
            </aside>
          </div>
        </div>
      </div>

      {/* Phones and tablets: the answer follows you, opening into the full detail. */}
      <div className={cx('fixed inset-x-3 bottom-3 z-30 transition-[transform,opacity] duration-500 lg:hidden', inView ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-6 opacity-0')}
        style={{ transitionTimingFunction: 'var(--ease-out)' }}>
        <div className="vl-paper flex items-center justify-between gap-3 rounded-2xl p-3 pl-4 shadow-[0_20px_50px_-15px_oklch(0.2_0.03_268/0.5)] ring-1 ring-black/10">
          <div className="min-w-0">
            <p className="text-xs" style={{ color: 'var(--paper-ink-2)' }}>Your plan</p>
            <p className="truncate text-lg font-semibold">
              {plan ? plan.name : 'Custom'}
              <span className="text-sm font-normal" style={{ color: 'var(--paper-ink-2)' }}> · {price?.kind === 'priced' ? `${rupees(price.perMonthPaise)}/mo` : 'Contact us'}</span>
            </p>
          </div>
          <button type="button" className="vl-btn vl-btn-primary vl-btn-sm shrink-0" aria-expanded={sheet} onClick={() => setSheet(true)}>See details</button>
        </div>
      </div>
      {sheet ? (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Your plan">
          <div className="absolute inset-0 bg-black/50" onClick={() => setSheet(false)} aria-hidden="true" />
          <div className="vl-paper vl-pop absolute inset-x-0 bottom-0 max-h-[88dvh] overflow-y-auto rounded-t-3xl p-5">
            <div className="mb-4 flex items-center justify-between">
              <p className="text-lg font-semibold" style={{ fontFamily: 'var(--font-display)' }}>Your plan</p>
              <button type="button" className="grid h-11 w-11 place-items-center rounded-full" aria-label="Close" onClick={() => setSheet(false)} autoFocus><Icon name="close" /></button>
            </div>
            {renderSummary(true)}
          </div>
        </div>
      ) : null}
    </section>
  );
}
