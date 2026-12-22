/**
 * The first thing on /pricing: the Basic plan and its monthly price, from the admin's catalog
 * (GET /public/plans). Nothing here is a price, limit or feature of its own: rename Basic, change
 * its price or what it includes in Admin -> Plans and this follows.
 *
 * While the catalog loads the price is a placeholder; if Basic has no approved monthly price the
 * offer becomes "Contact us for pricing", exactly like the plan cards below it.
 */
import type { CSSProperties } from 'react';

import { askForPricing, DEMO_PAGE, registerHref, requestAccess, signupOpen } from '../access';
import { scrollToSection } from '../motion';
import { PRICING_FINE_PRINT, rupees } from '../pricing/engine';
import { LIMIT_ROWS } from '../pricing/limits';
import { useLanding } from '../store';
import { Arrow, Button, Icon, LinkButton } from '../ui';

export default function BasicOffer() {
  const catalog = useLanding((s) => s.catalog);
  const signup = useLanding((s) => s.signup);
  const plan = catalog.plans.find((p) => p.key === 'basic') ?? catalog.plans[0];
  const loading = catalog.status === 'loading';
  const monthly = loading ? null : plan?.prices.monthlyPaise ?? null;
  const included = catalog.features.filter((feature) => plan?.features.includes(feature.key));
  const name = plan?.name ?? 'Basic';
  const open = signupOpen(signup);

  const cta = !loading && monthly === null
    ? <Button magnetic onClick={() => askForPricing('basic')}>Contact us for pricing <Arrow /></Button>
    : open
      ? <LinkButton href={registerHref('basic')} magnetic>Get started with {name} <Arrow /></LinkButton>
      : <Button magnetic onClick={() => requestAccess('basic')}>Request access <Arrow /></Button>;

  return (
    <section id="offer" data-tone="dark" className="vl-hero vl-grain relative overflow-hidden !min-h-0 !pb-16 sm:!pb-24" aria-labelledby="offer-title">
      <div className="vl-aurora" aria-hidden="true" />
      <div className="vl-wrap grid grid-cols-1 items-start gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.95fr)] lg:gap-10">
        <div className="relative z-10 max-w-2xl">
          <h1 id="offer-title" className="vl-display vl-h1 vl-intro">
            {monthly !== null ? <>{name} CRM for {rupees(monthly)} a month.</> : <>Start with {name} CRM.</>}
          </h1>
          {plan?.tagline ? <p className="vl-lede vl-intro mt-6" style={{ '--d': '120ms' } as CSSProperties}>{plan.tagline}</p> : null}

          <div className="vl-intro mt-8" style={{ '--d': '180ms' } as CSSProperties} aria-live="polite" aria-busy={loading}>
            {loading ? (
              <>
                <span className="block h-16 w-48 animate-pulse rounded-2xl" style={{ background: 'oklch(1 0 0 / 0.08)' }} />
                <span className="sr-only">Loading the price</span>
              </>
            ) : monthly !== null ? (
              <p className="flex items-baseline gap-2">
                <span className="vl-num text-6xl font-semibold tracking-tight" style={{ fontFamily: 'var(--font-display)' }}>{rupees(monthly)}</span>
                <span className="text-lg" style={{ color: 'var(--text-2)' }}>/month</span>
              </p>
            ) : (
              <p className="text-3xl font-semibold" style={{ fontFamily: 'var(--font-display)' }}>Contact us for pricing</p>
            )}
            <p className="vl-meta mt-3">{monthly !== null ? 'Billed monthly. ' : ''}{PRICING_FINE_PRINT}</p>
            {monthly !== null && plan?.implementationPaise ? (
              <p className="vl-meta mt-1">{rupees(plan.implementationPaise)} one-time implementation.</p>
            ) : null}
          </div>

          <div className="vl-intro mt-8 flex flex-wrap items-center gap-3" style={{ '--d': '240ms' } as CSSProperties}>
            {cta}
            <LinkButton href={DEMO_PAGE} variant="ghost">See demo</LinkButton>
          </div>
          <button type="button" className="vl-intro mt-6 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold" style={{ '--d': '300ms', color: 'oklch(0.82 0.1 255)' } as CSSProperties}
            onClick={() => scrollToSection('pricing')}>
            Compare every plan <Arrow />
          </button>
        </div>

        <div className="vl-panel vl-intro relative z-10 p-6 sm:p-8" style={{ '--d': '200ms' } as CSSProperties}>
          <h2 className="text-xl font-semibold" style={{ fontFamily: 'var(--font-display)' }}>What {name} includes</h2>
          <ul className="mt-5 grid grid-cols-1 gap-2.5 text-[0.95rem]">
            {LIMIT_ROWS.map((row) => {
              const value = plan?.limits[row.key] ?? null;
              return (
                <li key={row.key} className="flex gap-2.5">
                  <Icon name="check" size={18} className="mt-0.5 shrink-0 text-[oklch(0.82_0.12_255)]" />
                  {value === null ? `${row.label}: no set limit` : row.unit(value)}
                </li>
              );
            })}
          </ul>
          <ul className="mt-6 grid grid-cols-1 gap-2 border-t pt-6 text-[0.95rem] sm:grid-cols-2" style={{ borderColor: 'var(--line)' }} aria-label={`Features in ${name}`}>
            {included.map((feature) => (
              <li key={feature.key} className="flex gap-2.5" style={{ color: 'var(--text-2)' }}>
                <Icon name="check" size={16} className="mt-1 shrink-0 text-[var(--mint)]" />
                {feature.label}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
