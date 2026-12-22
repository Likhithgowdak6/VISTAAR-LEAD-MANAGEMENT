/**
 * How the same CRM fits different businesses. Illustrative journeys and numbers - this section
 * does not claim customers in any of these industries.
 */
import { useState } from 'react';

import { INDUSTRIES } from '../content';
import { navigation, PRICING_PAGE } from '../access';
import { normalizeRequirements, recommend } from '../pricing/engine';
import { landingStore, useLanding } from '../store';
import { Arrow, Icon, Words } from '../ui';

export default function Industries() {
  const [id, setId] = useState(INDUSTRIES[0].id);
  const catalog = useLanding((s) => s.catalog);
  const industry = INDUSTRIES.find((i) => i.id === id)!;
  // The smallest plan with every feature this kind of business relies on.
  const needs = normalizeRequirements({ users: 2, whatsappAccounts: 0, aiRequests: 0, features: industry.needs }, catalog.features).requirements;
  const plan = recommend(needs, catalog).plan;
  // The builder is on /pricing; it opens there with this business's needs already picked (the
  // builder state is saved in the browser).
  const tailor = () => {
    landingStore.setBuilder({ ...landingStore.get().builder, requirements: needs });
    navigation.assign(`${PRICING_PAGE}#builder`);
  };

  return (
    <section id="solutions" data-tone="dark" className="vl-section" aria-labelledby="solutions-title">
      <div className="vl-wrap">
        <div className="max-w-3xl">
          <Words as="h2" id="solutions-title" text="Built for businesses that sell in conversations." className="vl-display vl-h2" />
          <p className="vl-lede mt-4" data-reveal>Pick an industry to see how a lead would travel through the CRM. Journeys and numbers are illustrative.</p>
        </div>

        <div className="mt-10 grid grid-cols-1 gap-6 lg:grid-cols-[17rem_minmax(0,1fr)]">
          <div role="tablist" aria-label="Industries" aria-orientation="vertical" className="-mx-5 flex gap-2 overflow-x-auto px-5 pb-1 [scrollbar-width:none] lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0">
            {INDUSTRIES.map((item) => (
              <button key={item.id} type="button" role="tab" id={`ind-${item.id}`} aria-controls="industry-panel" aria-selected={item.id === id}
                onClick={() => setId(item.id)}
                className="shrink-0 rounded-2xl px-4 py-3 text-left text-sm font-semibold transition-[background-color,color] duration-300"
                style={{ background: item.id === id ? 'oklch(1 0 0 / 0.08)' : 'transparent', color: item.id === id ? 'var(--text)' : 'var(--text-3)' }}>
                {item.name}
              </button>
            ))}
          </div>

          <div id="industry-panel" role="tabpanel" aria-labelledby={`ind-${industry.id}`} key={industry.id} className="vl-panel vl-pop grid grid-cols-1 gap-8 p-6 sm:p-8 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
            <div className="grid grid-cols-1 gap-7">
              <div>
                <h3 className="vl-display vl-h3">{industry.name}</h3>
                <ul className="mt-4 grid grid-cols-1 gap-2">
                  {industry.pains.map((pain) => (
                    <li key={pain} className="flex gap-2.5 text-[0.95rem]" style={{ color: 'var(--text-2)' }}>
                      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: 'var(--rose)' }} aria-hidden="true" />{pain}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="vl-meta mb-3 font-semibold">A lead's journey</p>
                <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-2">
                  {industry.journey.map((step, index) => (
                    <li key={step} className="flex items-center gap-1.5">
                      <span className="rounded-full px-3 py-1.5 text-xs font-medium" style={{ background: index === industry.journey.length - 1 ? 'oklch(0.84 0.15 165 / 0.16)' : 'oklch(1 0 0 / 0.06)', color: index === industry.journey.length - 1 ? 'var(--mint)' : 'var(--text)' }}>{step}</span>
                      {index < industry.journey.length - 1 ? <span aria-hidden="true" style={{ color: 'var(--text-3)' }}>→</span> : null}
                    </li>
                  ))}
                </ol>
              </div>
              <div className="rounded-2xl p-4" style={{ background: 'var(--violet-soft)' }}>
                <p className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'oklch(0.85 0.1 292)' }}><Icon name="bolt" size={14} /> Suggested automation</p>
                <p className="mt-1 text-[0.95rem]">{industry.automation}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 content-start gap-5">
              <div className="rounded-2xl p-4" style={{ background: 'oklch(0.13 0.02 268)', border: '1px solid var(--line)' }} aria-label="Illustrative dashboard preview">
                <p className="text-xs font-semibold" style={{ color: 'var(--text-3)' }}>Illustrative dashboard</p>
                <dl className="mt-3 grid grid-cols-3 gap-2">
                  {industry.preview.map((tile) => (
                    <div key={tile.label} className="rounded-xl px-3 py-2.5" style={{ background: 'oklch(1 0 0 / 0.05)' }}>
                      <dt className="text-[0.66rem] leading-tight" style={{ color: 'var(--text-3)' }}>{tile.label}</dt>
                      <dd className="vl-num mt-1 text-lg font-semibold">{tile.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
              <div>
                <p className="vl-meta mb-2 font-semibold">Most useful features</p>
                <ul className="flex flex-wrap gap-1.5">
                  {industry.features.map((feature) => <li key={feature} className="rounded-full px-3 py-1.5 text-xs" style={{ border: '1px solid var(--line-strong)', color: 'var(--text-2)' }}>{feature}</li>)}
                </ul>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4" style={{ background: 'var(--signal-soft)' }}>
                <div>
                  <p className="text-xs font-semibold" style={{ color: 'oklch(0.85 0.1 255)' }}>Suggested plan</p>
                  <p className="font-semibold">{plan ? plan.name : 'A custom plan'}<a href={PRICING_PAGE} className="font-normal underline-offset-2 hover:underline" style={{ color: 'var(--text-2)' }}> · see pricing</a></p>
                </div>
                <button type="button" className="vl-btn vl-btn-ghost vl-btn-sm" onClick={tailor}>Tailor it on pricing <Arrow /></button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
