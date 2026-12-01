/**
 * Trust, FAQ, the final call to action and the footer.
 *
 * No testimonials, logos or customer numbers appear on this page: none have been verified for
 * publication yet, so the trust section states only how the product protects data.
 */
import { type CSSProperties } from 'react';

import { FAQS } from '../content';
import { scrollToSection } from '../motion';
import { landingStore } from '../store';
import GetStarted from '../GetStarted';
import { Arrow, Button, Icon, Logo, Words } from '../ui';

const SAFEGUARDS = [
  { icon: 'lock', title: 'Encrypted where it matters', text: 'Customer phone numbers, enquiry details and the access tokens of connected accounts are encrypted before they are stored.' },
  { icon: 'users', title: 'Roles and per-number access', text: 'Owner, admin, manager and staff roles, with staff limited to the WhatsApp numbers and leads they are given.' },
  { icon: 'shield', title: 'Your workspace stays yours', text: 'Every record belongs to one workspace, and every request is checked against it on the server.' },
  { icon: 'key', title: 'You decide what the AI may say', text: 'The AI answers only from the knowledge you give it, and anything can wait for your approval first.' },
  { icon: 'clock', title: 'A record of what happened', text: 'Assignments, stage changes and replies stay in each lead\'s history; account and plan changes are audited.' },
  { icon: 'phone', title: 'Consent and opt-out respected', text: 'Customers who opt out are never messaged automatically again.' },
];

export function Trust() {
  return (
    <section data-tone="dark" className="vl-section" aria-labelledby="trust-title">
      <div className="vl-wrap grid grid-cols-1 gap-12 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
        <div>
          <Words as="h2" id="trust-title" text="Careful with your customers' data." className="vl-display vl-h2" />
          <p className="vl-lede mt-5" data-reveal>Your leads are your business. These protections are part of the product today, on every plan.</p>
        </div>
        <ul className="grid grid-cols-1 gap-x-10 sm:grid-cols-2">
          {SAFEGUARDS.map((item, index) => (
            <li key={item.title} data-reveal style={{ '--d': `${index * 60}ms` } as CSSProperties} className="border-t py-6" >
              <span className="flex items-center gap-3">
                <span className="grid h-9 w-9 place-items-center rounded-xl" style={{ background: 'oklch(1 0 0 / 0.06)', color: 'var(--signal)' }}><Icon name={item.icon} size={18} /></span>
                <span className="font-semibold">{item.title}</span>
              </span>
              <p className="mt-2 text-[0.95rem] leading-relaxed" style={{ color: 'var(--text-2)' }}>{item.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function Faq() {
  return (
    <section id="faq" data-tone="light" className="vl-paper vl-section" aria-labelledby="faq-title">
      <div className="vl-wrap grid grid-cols-1 gap-12 lg:grid-cols-[minmax(0,0.75fr)_minmax(0,1.25fr)]">
        <div className="lg:sticky lg:top-28 lg:self-start">
          <Words as="h2" id="faq-title" text="Questions, answered." className="vl-display vl-h2" />
          <p className="vl-lede mt-5" data-reveal>Something else on your mind?</p>
          <button type="button" className="vl-btn vl-btn-ghost mt-6" onClick={() => { landingStore.prefillContact({ kind: 'general', plan: 'undecided', attachPlan: false }); scrollToSection('contact'); }}>Ask us directly <Arrow /></button>
        </div>
        <div className="divide-y" style={{ borderColor: 'var(--paper-line)' }}>
          {FAQS.map((item) => (
            <details key={item.q} className="vl-faq group border-t py-1 first:border-t-0" style={{ borderColor: 'var(--paper-line)' }}>
              <summary className="flex min-h-14 items-center justify-between gap-4 py-3 text-left text-lg font-semibold" style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.01em' }}>
                {item.q}
                <span className="vl-faq-plus grid h-9 w-9 shrink-0 place-items-center rounded-full" style={{ background: 'var(--paper-2)' }} aria-hidden="true"><Icon name="plus" size={16} /></span>
              </summary>
              <div className="vl-faq-body">
                <p className="overflow-hidden pb-5 pr-12 leading-relaxed" style={{ color: 'var(--paper-ink-2)' }}>{item.a}</p>
              </div>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

export function FinalCta() {
  return (
    <section data-tone="dark" className="vl-section vl-grain relative overflow-hidden text-center" aria-labelledby="final-title">
      {/* "Vistaar" means expansion: rings widening from a single point. */}
      <div aria-hidden="true" className="pointer-events-none absolute left-1/2 top-1/2 -z-0 h-[64rem] w-[64rem] -translate-x-1/2 -translate-y-1/2">
        {[0, 1, 2, 3].map((ring) => (
          <span key={ring} className="absolute inset-0 rounded-full" style={{ border: '1px solid oklch(0.68 0.185 255 / 0.35)', animation: `vl-pulse-ring 8s ${ring * 2}s var(--ease-out) infinite` }} />
        ))}
        <span className="absolute inset-[38%] rounded-full blur-3xl" style={{ background: 'radial-gradient(closest-side, oklch(0.6 0.2 270 / 0.55), transparent)' }} />
      </div>
      <div className="vl-wrap relative">
        <Words as="h2" id="final-title" text="Stop managing leads. Start building relationships." className="vl-display vl-h2 mx-auto max-w-4xl" />
        <p className="vl-lede mx-auto mt-6" data-reveal>Bring your customers, conversations, sales pipeline and automation together with VISTAAR CRM.</p>
        <div className="mt-10 flex flex-wrap justify-center gap-3" data-reveal>
          <GetStarted magnetic />
          <Button variant="ghost" onClick={() => scrollToSection('builder')}>Build your plan</Button>
          <Button variant="ghost" onClick={() => { landingStore.prefillContact({ kind: 'demo', plan: 'undecided', attachPlan: false }); scrollToSection('contact'); }}>Book a demo</Button>
        </div>
      </div>
    </section>
  );
}

type FooterLink = { label: string; to?: string; href?: string; soon?: boolean; external?: boolean };

const COLUMNS: { title: string; links: FooterLink[] }[] = [
  { title: 'Product', links: [{ label: 'Features', to: 'features' }, { label: 'Pricing', to: 'pricing' }, { label: 'Integrations', to: 'integrations' }, { label: 'Interactive demo', to: 'demo' }] },
  { title: 'Solutions', links: [{ label: 'Small businesses', to: 'solutions' }, { label: 'Sales teams', to: 'solutions' }, { label: 'Agencies', to: 'solutions' }, { label: 'Enterprises', to: 'contact' }] },
  { title: 'Resources', links: [{ label: 'Help centre', soon: true }, { label: 'Documentation', soon: true }, { label: 'FAQ', to: 'faq' }] },
  { title: 'Company', links: [{ label: 'About', soon: true }, { label: 'Contact', to: 'contact' }, { label: 'PulpLabs', href: 'https://pulplabs.ai', external: true }] },
  { title: 'Legal', links: [{ label: 'Privacy policy', soon: true }, { label: 'Terms of service', soon: true }, { label: 'Refund policy', soon: true }, { label: 'Cookie policy', soon: true }] },
];

export function Footer() {
  return (
    <footer data-tone="dark" className="relative overflow-hidden pb-10 pt-20" style={{ borderTop: '1px solid var(--line)' }}>
      <svg aria-hidden="true" viewBox="0 0 1200 120" preserveAspectRatio="none" className="absolute inset-x-0 top-0 h-24 w-full opacity-60">
        <path d="M0 60 C 200 10, 400 110, 600 60 S 1000 10, 1200 60" fill="none" stroke="var(--signal)" strokeWidth="1" className="vl-dash" />
      </svg>
      <div className="vl-wrap">
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,2fr)]">
          <div>
            <Logo />
            <p className="mt-4 max-w-xs text-[0.95rem]" style={{ color: 'var(--text-2)' }}>Every lead, every conversation and every follow-up, in one CRM built around WhatsApp.</p>
            <a href="/login" className="mt-6 inline-flex items-center gap-1.5 text-sm font-semibold" style={{ color: 'oklch(0.82 0.1 255)' }}>Login to your workspace <Arrow /></a>
          </div>
          <nav aria-label="Footer" className="grid grid-cols-2 gap-8 sm:grid-cols-3 lg:grid-cols-5">
            {COLUMNS.map((column) => (
              <div key={column.title}>
                <p className="text-sm font-semibold">{column.title}</p>
                <ul className="mt-4 grid grid-cols-1 gap-2.5 text-sm">
                  {column.links.map((link) => (
                    <li key={link.label}>
                      {link.soon ? (
                        <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--text-3)' }}>{link.label}<span className="rounded-full px-1.5 py-0.5 text-[0.62rem] font-semibold" style={{ background: 'oklch(1 0 0 / 0.06)' }}>Soon</span></span>
                      ) : link.href ? (
                        <a href={link.href} target={link.external ? '_blank' : undefined} rel={link.external ? 'noopener noreferrer' : undefined} className="transition-colors hover:text-[var(--text)]" style={{ color: 'var(--text-2)' }}>{link.label}</a>
                      ) : (
                        <a href={`#${link.to}`} onClick={(event) => { event.preventDefault(); scrollToSection(link.to!); }} className="transition-colors hover:text-[var(--text)]" style={{ color: 'var(--text-2)' }}>{link.label}</a>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <div className="mt-16 flex flex-wrap items-center justify-between gap-4 border-t pt-6 text-xs" style={{ borderColor: 'var(--line)', color: 'var(--text-3)' }}>
          <p>© {new Date().getFullYear()} VISTAAR CRM.</p>
          <p>Made for businesses that sell on WhatsApp.</p>
        </div>
      </div>
    </footer>
  );
}
