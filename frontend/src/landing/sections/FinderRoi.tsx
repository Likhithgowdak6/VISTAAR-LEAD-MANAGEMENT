/**
 * Two interactive tools in one band: the plan finder (seven questions, one honest answer) and the
 * time-saved estimate.
 */
import { type CSSProperties, useMemo, useState } from 'react';

import { askForPricing } from '../access';
import { scrollToSection } from '../motion';
import { normalizeRequirements, planPrice, priceLine, recommend, rupees } from '../pricing/engine';
import { answersToRequirements, explain, QUESTIONS, type Answers } from '../pricing/finder';
import type { PlanKey } from '../pricing/plans';
import { estimateRoi } from '../pricing/roi';
import { landingStore, useLanding } from '../store';
import { Arrow, Button, Counter, Icon, Slider, Words } from '../ui';
import { cx } from '../util';

export function Finder() {
  const [answers, setAnswers] = useState<Answers>({});
  const [step, setStep] = useState(0);
  const done = step >= QUESTIONS.length;
  const catalog = useLanding((s) => s.catalog);
  const billing = useLanding((s) => s.billing);
  const needs = useMemo(() => normalizeRequirements(answersToRequirements(answers), catalog.features).requirements, [answers, catalog.features]);
  const recommendation = useMemo(() => recommend(needs, catalog), [needs, catalog]);
  const question = QUESTIONS[Math.min(step, QUESTIONS.length - 1)];

  const answer = (value: number) => {
    setAnswers((current) => ({ ...current, [question.id]: value }));
    setStep((s) => s + 1);
  };
  const openBuilder = () => {
    landingStore.setBuilder({ ...landingStore.get().builder, requirements: needs });
    scrollToSection('builder');
  };

  return (
    <section id="finder" data-tone="light" className="vl-paper vl-section !pt-6" aria-labelledby="finder-title">
      <div className="vl-wrap grid grid-cols-1 gap-10 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:items-start">
        <div>
          <Words as="h2" id="finder-title" text="Find the right CRM for your business." className="vl-display vl-h2" />
          <p className="vl-lede mt-4" data-reveal>Seven quick questions. The answer comes from the same plans as the builder - no sales call needed to see it.</p>
        </div>
        <div className="vl-panel p-6 sm:p-8" data-reveal>
          <div className="mb-6 flex items-center gap-3">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full" style={{ background: 'var(--paper-2)' }} role="progressbar" aria-valuemin={0} aria-valuemax={QUESTIONS.length} aria-valuenow={Math.min(step, QUESTIONS.length)} aria-label="Questions answered">
              <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${(Math.min(step, QUESTIONS.length) / QUESTIONS.length) * 100}%`, background: 'var(--paper-signal)', transitionTimingFunction: 'var(--ease-out)' }} />
            </div>
            <span className="vl-num text-xs font-semibold" style={{ color: 'var(--paper-ink-2)' }}>{Math.min(step + 1, QUESTIONS.length)} / {QUESTIONS.length}</span>
          </div>

          {!done ? (
            <div key={question.id} className="vl-pop">
              <p className="text-xl font-semibold" style={{ fontFamily: 'var(--font-display)' }} id={`q-${question.id}`}>{question.text}</p>
              <div className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-labelledby={`q-${question.id}`}>
                {question.options.map((option) => (
                  <button key={option.label} type="button" role="radio" aria-checked={answers[question.id] === option.value} onClick={() => answer(option.value)}
                    className="flex min-h-12 items-center justify-between rounded-2xl border bg-white px-4 text-left font-medium transition-[border-color,background-color] duration-200 hover:border-[var(--paper-signal)] hover:bg-[oklch(0.97_0.02_258)]"
                    style={{ borderColor: answers[question.id] === option.value ? 'var(--paper-signal)' : 'var(--paper-line)' }}>
                    {option.label}<Arrow />
                  </button>
                ))}
              </div>
              {step > 0 ? <button type="button" className="mt-5 text-sm font-semibold" style={{ color: 'var(--paper-signal)' }} onClick={() => setStep((s) => s - 1)}>← Back</button> : null}
            </div>
          ) : (
            <div className="vl-pop" aria-live="polite">
              <p className="text-sm font-semibold" style={{ color: 'var(--paper-signal)' }}>Our recommendation</p>
              <p className="mt-1 text-3xl font-semibold" style={{ fontFamily: 'var(--font-display)' }}>
                {recommendation.plan ? `${recommendation.plan.name} plan` : 'A custom plan'}
              </p>
              <p className="mt-1 text-lg">{recommendation.plan ? priceLine(recommendation.plan, billing) : 'Contact us for pricing'}</p>
              <p className="mt-3 text-sm" style={{ color: 'var(--paper-ink-2)' }}>{recommendation.reason}</p>
              <ul className="mt-4 grid grid-cols-1 gap-1.5 text-sm">
                {explain(answers).map((reason) => <li key={reason} className="flex gap-2"><Icon name="check" size={16} className="mt-0.5 shrink-0 text-[var(--paper-signal)]" />{reason}</li>)}
              </ul>
              {catalog.plans.filter((p) => recommendation.gapsByPlan[p.key]?.length && (!recommendation.plan || p.order < recommendation.plan.order)).map((plan) => (
                <p key={plan.key} className="mt-3 text-xs" style={{ color: 'var(--paper-ink-2)' }}>
                  Why not {plan.name}? {recommendation.gapsByPlan[plan.key].slice(0, 2).join('; ')}.
                </p>
              ))}
              <div className="mt-6 flex flex-wrap gap-2">
                <Button onClick={openBuilder}>Open in the plan builder <Arrow /></Button>
                {!recommendation.plan ? <Button variant="ghost" onClick={() => { landingStore.setBuilder({ ...landingStore.get().builder, requirements: needs }); askForPricing('custom'); }}>Talk to us</Button> : null}
                <Button variant="ghost" onClick={() => { setAnswers({}); setStep(0); }}>Start again</Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

export function Roi() {
  const billing = useLanding((s) => s.billing);
  const [inputs, setInputs] = useState({ leads: 1_000, minutes: 6, team: 4, cost: 300, automation: 40 });
  const catalog = useLanding((s) => s.catalog);
  const [planKey, setPlanKey] = useState<PlanKey>('mid');
  const plan = catalog.plans.find((p) => p.key === planKey) ?? catalog.plans[0];
  const price = planPrice(plan, billing);
  const subscription = price.kind === 'priced' ? price.perMonthPaise : null;
  const result = estimateRoi({
    leadsPerMonth: inputs.leads, minutesPerLead: inputs.minutes, teamMembers: inputs.team,
    hourlyCostRupees: inputs.cost, automationPercent: inputs.automation, subscriptionMonthlyPaise: subscription,
  });
  const set = (key: keyof typeof inputs) => (value: number) => setInputs((current) => ({ ...current, [key]: value }));
  const maxBar = Math.max(result.monthlySavingsPaise, subscription ?? 0, 1);

  return (
    <section id="roi" data-tone="dark" className="vl-section vl-grain relative overflow-hidden" aria-labelledby="roi-title">
      <div className="vl-wrap grid grid-cols-1 gap-12 lg:grid-cols-2 lg:items-center">
        <div>
          <Words as="h2" id="roi-title" text="How much time could your business save?" className="vl-display vl-h2" />
          <p className="vl-lede mt-4" data-reveal>Change any assumption. The maths is on the page, and the result is an estimate - not a guarantee.</p>
          <div className="mt-8 grid grid-cols-1 gap-5" data-reveal>
            <Slider label="Leads a month" value={inputs.leads} min={100} max={20_000} step={100} onChange={set('leads')} />
            <Slider label="Manual follow-up time per lead" value={inputs.minutes} min={1} max={30} onChange={set('minutes')} format={(n) => `${n} min`} />
            <Slider label="People in your sales team" value={inputs.team} min={1} max={50} onChange={set('team')} />
            <Slider label="Hourly cost of a team member" value={inputs.cost} min={100} max={1_500} step={50} onChange={set('cost')} format={(n) => `₹${n.toLocaleString('en-IN')}`} />
            <Slider label="Share of that work that could be automated" value={inputs.automation} min={10} max={80} onChange={set('automation')} format={(n) => `${n}%`} />
          </div>
        </div>
        <div className="vl-panel p-6 sm:p-8" data-reveal aria-live="polite">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-semibold" style={{ color: 'var(--text-2)' }}>Compared with</p>
            <div className="flex gap-1.5" role="radiogroup" aria-label="Plan to compare with">
              {catalog.plans.map((p) => (
                <button key={p.key} type="button" role="radio" aria-checked={plan.key === p.key} aria-pressed={plan.key === p.key} className="vl-chip !min-h-9" onClick={() => setPlanKey(p.key)}>{p.name}</button>
              ))}
            </div>
          </div>
          <dl className="mt-6 grid grid-cols-2 gap-5">
            <div><dt className="vl-meta">Hours saved a month</dt><dd className="mt-1 text-4xl font-semibold tracking-tight"><Counter value={result.hoursSaved} format={(n) => Math.round(n).toLocaleString('en-IN')} /></dd></div>
            <div><dt className="vl-meta">Monthly saving</dt><dd className="mt-1 text-4xl font-semibold tracking-tight"><Counter value={result.monthlySavingsPaise} format={(n) => rupees(Math.round(n / 100) * 100)} /></dd></div>
            <div><dt className="vl-meta">Yearly saving</dt><dd className="mt-1 text-2xl font-semibold"><Counter value={result.annualSavingsPaise} format={(n) => rupees(Math.round(n / 100) * 100)} /></dd></div>
            <div><dt className="vl-meta">Return on the subscription</dt><dd className="mt-1 text-2xl font-semibold">{result.returnMultiple === null ? '—' : <Counter value={result.returnMultiple} format={(n) => `${n.toFixed(1)}×`} />}</dd></div>
          </dl>
          <div className="mt-7 grid grid-cols-1 gap-3" role="img" aria-label={subscription === null
            ? `Estimated monthly saving ${rupees(result.monthlySavingsPaise)}; the ${plan.name} price is on request`
            : `Estimated monthly saving ${rupees(result.monthlySavingsPaise)} against a subscription of ${rupees(subscription)}`}>
            {[
              { label: 'Estimated saving', value: result.monthlySavingsPaise, color: 'var(--mint)' },
              ...(subscription === null ? [] : [{ label: `${plan.name} subscription (${billing})`, value: subscription, color: 'var(--signal)' }]),
            ].map((bar) => (
              <div key={bar.label}>
                <div className="mb-1 flex justify-between text-xs"><span style={{ color: 'var(--text-2)' }}>{bar.label}</span><span className="vl-num">{rupees(Math.round(bar.value / 100) * 100)}</span></div>
                <div className="h-3 overflow-hidden rounded-full" style={{ background: 'oklch(1 0 0 / 0.06)' }}>
                  <div className="h-full rounded-full transition-[width] duration-700" style={{ width: `${(bar.value / maxBar) * 100}%`, background: bar.color, transitionTimingFunction: 'var(--ease-out)' } as CSSProperties} />
                </div>
              </div>
            ))}
          </div>
          {subscription === null ? (
            <p className="mt-4 text-sm" style={{ color: 'var(--text-2)' }}>
              The {plan.name} price is shared on request, so the return is not shown.{' '}
              <button type="button" className="font-semibold underline-offset-2 hover:underline" style={{ color: 'oklch(0.85 0.1 255)' }} onClick={() => askForPricing(plan.key)}>Ask for pricing</button>
            </p>
          ) : null}
          <p className={cx('mt-6 text-xs leading-relaxed')} style={{ color: 'var(--text-3)' }}>
            Hypothetical estimate: {inputs.leads.toLocaleString('en-IN')} leads × {inputs.minutes} min = {Math.round(result.manualHours).toLocaleString('en-IN')} hours of manual follow-up, {inputs.automation}% of which is assumed automatable{result.capped ? `, capped at your team's ${inputs.team * 160} working hours` : ''}. It does not include messaging fees, taxes or results from extra sales.
          </p>
        </div>
      </div>
    </section>
  );
}
