/**
 * The homepage at "/": what Aiware Os does, the three things that change for a team, how it works,
 * and two next steps - View pricing (/pricing) and See demo (/demo). Prices, plan comparisons, the
 * interactive demo and the feature tour are on those pages, which load only when they are needed.
 *
 * No prices, customer names, logos or results here: the preview and the lead card are sample data
 * and say so.
 */
import { type CSSProperties, useEffect, useRef, useState } from 'react';

import { DEMO_PAGE, PRICING_PAGE } from '../access';
import { REMINDERS, SEED_LEADS, type DemoLead } from '../demoData';
import GetStarted from '../GetStarted';
import { useInView, useReducedMotion } from '../motion';
import { Arrow, Icon, LinkButton, Logo, Words } from '../ui';
import { cx } from '../util';
import LeadStory from './LeadStory';

/** Starts downloading a page when a visitor shows they are heading there. */
const preload = (load: () => Promise<unknown>) => {
  const start = () => { void load(); };
  return { onPointerEnter: start, onFocus: start, onTouchStart: start };
};
const toPricing = preload(() => import('../PricingPage'));
const toDemo = preload(() => import('../LandingPage'));

// --------------------------------------------------------------------------------------------
// Header: the logo, Pricing, Demo, Sign in and the one primary action. Shared by "/" and /pricing.
// --------------------------------------------------------------------------------------------

export function HomeHeader({ current }: { current?: 'pricing' } = {}) {
  const [scrolled, setScrolled] = useState(false);
  const [onLight, setOnLight] = useState(false);

  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      setScrolled(window.scrollY > 24);
      // Keep the header legible over whichever section is under it.
      const under = typeof document.elementsFromPoint === 'function'
        ? document.elementsFromPoint(window.innerWidth / 2, 36).find((element) => element instanceof HTMLElement && element.dataset.tone)
        : undefined;
      setOnLight((under as HTMLElement | undefined)?.dataset.tone === 'light');
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);

  const ink = onLight ? 'oklch(0.2 0.03 268)' : 'var(--text)';
  const inkSoft = onLight ? 'oklch(0.38 0.03 268)' : 'var(--text-2)';
  const link = 'inline-flex min-h-11 items-center whitespace-nowrap rounded-full px-2.5 text-sm font-medium transition-colors sm:px-3';

  return (
    <header className="fixed inset-x-0 top-3 px-3 sm:top-4" style={{ zIndex: 40 }}>
      <nav aria-label="Main"
        className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 rounded-full pl-3 pr-2 transition-[background-color,box-shadow,border-color] duration-500 sm:pl-4"
        style={{
          color: ink,
          border: `1px solid ${onLight ? 'oklch(0.2 0.03 268 / 0.1)' : scrolled ? 'var(--line-strong)' : 'transparent'}`,
          background: scrolled ? (onLight ? 'oklch(1 0 0 / 0.82)' : 'oklch(0.16 0.025 268 / 0.72)') : 'transparent',
          backdropFilter: scrolled ? 'blur(16px) saturate(1.4)' : 'none',
          boxShadow: scrolled ? '0 10px 40px -20px oklch(0 0 0 / 0.6)' : 'none',
        }}>
        {/* On phones the mark alone, so the actions fit beside it. */}
        <a href="/" aria-label="Aiware Os home" className="rounded-full" style={{ '--text-3': inkSoft } as CSSProperties}>
          <Logo className="[&>span]:hidden sm:[&>span]:inline" />
        </a>
        <div className="flex items-center gap-0.5 sm:gap-1">
          <a href={PRICING_PAGE} {...toPricing} aria-current={current === 'pricing' ? 'page' : undefined} className={link} style={{ color: current === 'pricing' ? ink : inkSoft }}>Pricing</a>
          <a href={DEMO_PAGE} {...toDemo} className={cx(link, 'hidden min-[420px]:inline-flex')} style={{ color: inkSoft }}>Demo</a>
          <a href="/login" className={link} style={{ color: inkSoft }}>Sign in</a>
          <GetStarted size="sm" className={onLight ? '!bg-[var(--paper-signal)]' : ''} />
        </div>
      </nav>
    </header>
  );
}

// --------------------------------------------------------------------------------------------
// 1. Hero
// --------------------------------------------------------------------------------------------

const SOURCE_ICON: Record<DemoLead['source'], string> = {
  'Facebook Lead Ads': 'facebook', WhatsApp: 'whatsapp', Instagram: 'instagram', Website: 'form', 'Google Sheets': 'sheet',
};
const SOURCE_SHORT: Record<DemoLead['source'], string> = {
  'Facebook Lead Ads': 'Lead Ads', WhatsApp: 'WhatsApp', Instagram: 'Instagram', Website: 'Website', 'Google Sheets': 'Sheets',
};
const SOURCE_TINT: Record<DemoLead['source'], string> = {
  'Facebook Lead Ads': 'oklch(0.6 0.18 258)', WhatsApp: 'oklch(0.72 0.17 150)', Instagram: 'oklch(0.66 0.21 340)',
  Website: 'oklch(0.7 0.14 220)', 'Google Sheets': 'oklch(0.72 0.16 150)',
};
const PREVIEW_LEADS = SEED_LEADS.filter((lead) => lead.stage !== 'Converted').slice(0, 6);
const PREVIEW_FOLLOWUPS = REMINDERS.filter((reminder) => reminder.state !== 'upcoming').slice(0, 2);

/** A compact "Today" view of the CRM: leads arriving with their source and stage, and who needs a call. */
function TodayPreview() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, '0px');
  const reduced = useReducedMotion();
  const [tick, setTick] = useState(0);

  // The most recently active lead comes to the top every few seconds, pushing the others down.
  useEffect(() => {
    if (!inView || reduced) return undefined;
    const interval = window.setInterval(() => setTick((t) => t + 1), 3400);
    return () => window.clearInterval(interval);
  }, [inView, reduced]);

  const count = PREVIEW_LEADS.length;
  const rows = Array.from({ length: 4 }, (_, i) => PREVIEW_LEADS[(((i - tick) % count) + count) % count]);

  return (
    <div ref={ref} className="relative mx-auto w-full max-w-xl" aria-hidden="true">
      <div className="absolute -inset-10 -z-10 rounded-full opacity-60 blur-3xl" style={{ background: 'radial-gradient(closest-side, oklch(0.6 0.19 262 / 0.55), transparent)' }} />
      <div className="overflow-hidden rounded-[1.6rem]" style={{ background: 'linear-gradient(180deg, oklch(0.23 0.032 268), oklch(0.17 0.026 268))', border: '1px solid var(--line-strong)', boxShadow: '0 40px 90px -40px oklch(0 0 0 / 0.9), 0 0 0 1px oklch(1 0 0 / 0.04) inset' }}>
        <div className="flex items-center gap-2 border-b px-4 py-3" style={{ borderColor: 'var(--line)' }}>
          <span className="flex gap-1.5">{['oklch(0.7 0.17 25)', 'oklch(0.82 0.14 85)', 'oklch(0.75 0.15 150)'].map((c) => <span key={c} className="h-2.5 w-2.5 rounded-full" style={{ background: c }} />)}</span>
          <span className="ml-2 text-xs font-semibold" style={{ color: 'var(--text-2)' }}>Leads · Today</span>
          <span className="vl-app-chip ml-auto" style={{ background: 'oklch(1 0 0 / 0.06)', color: 'var(--text-3)' }}>Sample data</span>
        </div>
        <div className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)] sm:p-4">
          <ul className="grid grid-cols-1 gap-1.5">
            {rows.map((lead, i) => (
              <li key={i === 0 ? `${lead.id}-${tick}` : lead.id}
                className={cx('flex items-center gap-2.5 rounded-xl px-2.5 py-2', i === 0 && tick > 0 && 'vl-pop')}
                style={{ background: i === 0 ? 'oklch(0.68 0.185 255 / 0.14)' : 'oklch(1 0 0 / 0.03)' }}>
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-xs font-bold" style={{ background: 'oklch(1 0 0 / 0.08)' }}>{lead.name.slice(0, 1)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[0.8rem] font-semibold">{lead.name}</span>
                  <span className="block truncate text-[0.7rem]" style={{ color: 'var(--text-3)' }}>
                    <span className="mr-1 inline-block align-[-2px]" style={{ color: SOURCE_TINT[lead.source] }}><Icon name={SOURCE_ICON[lead.source]} size={12} /></span>
                    {SOURCE_SHORT[lead.source]} · {lead.interest}
                  </span>
                </span>
                <span className="vl-app-chip shrink-0" style={{ background: i === 0 ? 'var(--signal-soft)' : 'oklch(1 0 0 / 0.06)', color: i === 0 ? 'oklch(0.85 0.1 255)' : 'var(--text-2)' }}>
                  {lead.stage}
                </span>
              </li>
            ))}
          </ul>
          <div className="grid content-start gap-2">
            <div className="rounded-xl p-3" style={{ background: 'oklch(1 0 0 / 0.03)' }}>
              <p className="flex items-center gap-1.5 text-[0.7rem] font-semibold" style={{ color: 'var(--text-2)' }}><Icon name="whatsapp" size={13} /> Shared inbox</p>
              <p className="mt-2 max-w-[90%] rounded-2xl rounded-bl-md px-3 py-1.5 text-[0.74rem]" style={{ background: 'oklch(1 0 0 / 0.07)' }}>Is 14 Feb free for 80 guests?</p>
              <p className="ml-auto mt-1.5 max-w-[90%] rounded-2xl rounded-br-md px-3 py-1.5 text-[0.74rem]" style={{ background: 'oklch(0.72 0.17 150 / 0.2)', color: 'oklch(0.9 0.08 150)' }}>It is - shall I hold it for you?</p>
            </div>
            <div className="rounded-xl p-3" style={{ background: 'oklch(0.85 0.15 80 / 0.08)' }}>
              <p className="flex items-center gap-1.5 text-[0.7rem] font-semibold" style={{ color: 'var(--amber)' }}><Icon name="bell" size={13} /> Needs a follow-up</p>
              <ul className="mt-2 grid gap-1.5">
                {PREVIEW_FOLLOWUPS.map((reminder) => (
                  <li key={reminder.id} className="text-[0.72rem] leading-snug">
                    <span className="block font-semibold">{reminder.lead}</span>
                    <span style={{ color: reminder.state === 'overdue' ? 'oklch(0.8 0.12 20)' : 'var(--text-3)' }}>{reminder.state === 'overdue' ? 'Overdue' : reminder.due}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function HomeHero() {
  return (
    <section id="top" data-tone="dark" className="vl-hero vl-grain relative overflow-hidden !min-h-0 !pb-16 sm:!pb-24" aria-labelledby="home-title">
      <div className="vl-aurora" aria-hidden="true" />
      <div className="vl-wrap grid grid-cols-1 items-center gap-14 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-10">
        <div className="relative z-10 max-w-2xl">
          <Words as="h1" id="home-title" text="Manage leads and follow-ups in one place." className="vl-display vl-h1" delay={60} />
          <p className="vl-lede vl-intro mt-6" style={{ '--d': '140ms' } as CSSProperties}>
            Bring new enquiries, WhatsApp conversations and follow-ups into one workspace, so your team
            can see who needs a reply.
          </p>
          <div className="vl-intro mt-8 flex flex-wrap items-center gap-3" style={{ '--d': '220ms' } as CSSProperties}>
            <span className="contents" {...toPricing}>
              <LinkButton href={PRICING_PAGE} magnetic>View pricing <Arrow /></LinkButton>
            </span>
            <span className="contents" {...toDemo}>
              <LinkButton href={DEMO_PAGE} variant="ghost">See demo</LinkButton>
            </span>
          </div>
        </div>
        <div data-reveal style={{ '--d': '200ms' } as CSSProperties}><TodayPreview /></div>
      </div>
    </section>
  );
}

// --------------------------------------------------------------------------------------------
// 2. Three benefits
// --------------------------------------------------------------------------------------------

const SOURCES = [
  { icon: 'facebook', tint: 'oklch(0.6 0.18 258)', label: 'Lead Ads' },
  { icon: 'whatsapp', tint: 'oklch(0.72 0.17 150)', label: 'WhatsApp' },
  { icon: 'instagram', tint: 'oklch(0.66 0.21 340)', label: 'Instagram' },
  { icon: 'form', tint: 'oklch(0.7 0.14 220)', label: 'Website' },
];

export function Benefits() {
  return (
    <section id="benefits" data-tone="dark" className="vl-section !pt-6" aria-labelledby="benefits-title">
      <div className="vl-wrap">
        <Words as="h2" id="benefits-title" text="What changes for your team." className="vl-display vl-h2 max-w-3xl" />
        <ul className="mt-12 grid grid-cols-1 gap-4 md:grid-cols-3">
          <li data-reveal className="vl-panel flex flex-col p-6" style={{ '--d': '0ms' } as CSSProperties}>
            <div className="flex flex-wrap gap-1.5" aria-hidden="true">
              {SOURCES.map((source) => (
                <span key={source.label} className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[0.72rem] font-medium" style={{ background: `color-mix(in oklch, ${source.tint} 16%, transparent)`, color: 'var(--text-2)' }}>
                  <span style={{ color: source.tint }}><Icon name={source.icon} size={13} /></span>{source.label}
                </span>
              ))}
            </div>
            <h3 className="mt-6 text-xl font-semibold" style={{ fontFamily: 'var(--font-display)' }}>Every new lead lands in one list</h3>
            <p className="mt-2 leading-relaxed" style={{ color: 'var(--text-2)' }}>A Facebook lead form, a WhatsApp or Instagram message or your website form becomes a lead, tagged with where it came from. The same person writing twice is matched by phone number.</p>
          </li>
          <li data-reveal className="vl-panel flex flex-col p-6" style={{ '--d': '80ms' } as CSSProperties}>
            <div className="grid gap-1.5 text-[0.78rem]" aria-hidden="true">
              <p className="max-w-[80%] rounded-2xl rounded-bl-md px-3 py-1.5" style={{ background: 'oklch(1 0 0 / 0.07)' }}>Can you share the menu?</p>
              <p className="ml-auto max-w-[85%] rounded-2xl rounded-br-md px-3 py-1.5" style={{ background: 'oklch(0.72 0.17 150 / 0.2)', color: 'oklch(0.9 0.08 150)' }}>Sending it now - Meera</p>
            </div>
            <h3 className="mt-6 text-xl font-semibold" style={{ fontFamily: 'var(--font-display)' }}>Staff reply from a shared inbox</h3>
            <p className="mt-2 leading-relaxed" style={{ color: 'var(--text-2)' }}>Your team answers from one WhatsApp inbox, with every chat attached to its lead instead of a personal phone. You choose which numbers each person can see.</p>
          </li>
          <li data-reveal className="vl-panel flex flex-col p-6" style={{ '--d': '160ms' } as CSSProperties}>
            <div className="flex flex-wrap items-center gap-1.5 text-[0.72rem] font-medium" aria-hidden="true">
              {['New', 'Contacted', 'Interested', 'Won'].map((stage, i) => (
                <span key={stage} className="rounded-full px-2.5 py-1" style={{ background: i === 2 ? 'var(--signal-soft)' : 'oklch(1 0 0 / 0.05)', color: i === 2 ? 'oklch(0.85 0.1 255)' : 'var(--text-3)' }}>{stage}</span>
              ))}
              <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-1" style={{ background: 'oklch(0.85 0.15 80 / 0.12)', color: 'var(--amber)' }}><Icon name="bell" size={12} /> Call today</span>
            </div>
            <h3 className="mt-6 text-xl font-semibold" style={{ fontFamily: 'var(--font-display)' }}>See which enquiries need attention</h3>
            <p className="mt-2 leading-relaxed" style={{ color: 'var(--text-2)' }}>Each lead has a stage and an owner, and reminders show who to call today. Overdue follow-ups stand out before a lead goes cold.</p>
          </li>
        </ul>
      </div>
    </section>
  );
}

// --------------------------------------------------------------------------------------------
// 3. How it works - three steps on one lead's card, each with an example
// --------------------------------------------------------------------------------------------

const STEPS = [
  { title: 'Capture a lead', text: 'A new enquiry arrives with its source, details and an owner.',
    example: 'Priya fills in your Facebook form about a reception for 300 guests. She appears as a new lead for Meera.' },
  { title: 'Reply from the inbox', text: 'Your team, or the AI from your own answers, replies on WhatsApp.',
    example: 'Priya asks if 14 March is open. The reply offers to hold the date for 48 hours.' },
  { title: 'Track the follow-up', text: 'A reminder makes sure someone calls back at the right time.',
    example: 'Meera sets a reminder to call Priya at 5 PM, before the hold runs out.' },
];

export function HowItWorks() {
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref, '-20% 0px');
  const reduced = useReducedMotion();
  const [step, setStep] = useState(0);
  const [driven, setDriven] = useState(false);

  // Plays the three steps while on screen, until the visitor picks one or moves focus into the list.
  useEffect(() => {
    if (!inView || reduced || driven) return undefined;
    const interval = window.setInterval(() => setStep((s) => (s + 1) % STEPS.length), 3200);
    return () => window.clearInterval(interval);
  }, [inView, reduced, driven]);

  const choose = (index: number) => { setDriven(true); setStep(index); };

  return (
    <section ref={ref} id="how-it-works" data-tone="light" className="vl-paper vl-section relative z-[1] overflow-clip rounded-[2.5rem] sm:rounded-[3.5rem]" aria-labelledby="how-title">
      <div className="vl-wrap grid grid-cols-1 items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-16">
        <div>
          <Words as="h2" id="how-title" text="How it works" className="vl-display vl-h2" />
          <p className="vl-lede mt-4" data-reveal>Every lead follows the same three steps. Here is a venue enquiry going through them.</p>
          <ol className="mt-8 grid grid-cols-1 gap-2" data-reveal onFocus={() => setDriven(true)}>
            {STEPS.map((item, i) => (
              <li key={item.title}>
                <button type="button" onClick={() => choose(i)} aria-current={step === i ? 'step' : undefined}
                  className="grid w-full grid-cols-[2.5rem_1fr] gap-3 rounded-2xl px-3 py-3 text-left transition-[background-color,box-shadow] duration-300"
                  style={{ background: step === i ? 'white' : 'transparent', boxShadow: step === i ? '0 0 0 1px var(--paper-line), 0 12px 30px -18px oklch(0.2 0.03 268 / 0.35)' : 'none' }}>
                  <span className="vl-num grid h-10 w-10 place-items-center rounded-full text-sm font-semibold transition-colors duration-300"
                    style={{ background: step >= i ? 'var(--paper-signal)' : 'var(--paper-2)', color: step >= i ? 'white' : 'var(--paper-ink-2)' }}>{i + 1}</span>
                  <span>
                    <span className="block text-lg font-semibold" style={{ fontFamily: 'var(--font-display)' }}>{item.title}</span>
                    <span className="mt-0.5 block leading-relaxed" style={{ color: 'var(--paper-ink-2)' }}>{item.text}</span>
                    <span className="mt-1.5 block text-[0.9rem] leading-relaxed" style={{ color: 'oklch(0.42 0.12 258)' }}>
                      <span className="font-semibold">For example: </span>{item.example}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
          {/* Only steps the visitor chooses are announced; the autoplay stays quiet. */}
          <p className="sr-only" aria-live="polite">{driven ? `Step ${step + 1} of 3: ${STEPS[step].title}` : ''}</p>
        </div>
        <div data-reveal style={{ '--d': '120ms' } as CSSProperties}>
          <div aria-hidden="true"><LeadStory index={step + 1} upTo={3} grow /></div>
          <p className="vl-meta mt-6 text-center">Sample lead, for illustration.</p>
        </div>
      </div>
    </section>
  );
}

// --------------------------------------------------------------------------------------------
// 4. Closing action
// --------------------------------------------------------------------------------------------

export function HomeCta() {
  return (
    <section id="get-started" data-tone="dark" className="vl-section vl-grain relative overflow-hidden text-center" aria-labelledby="cta-title">
      <div aria-hidden="true" className="pointer-events-none absolute left-1/2 top-1/2 h-[48rem] w-[48rem] -translate-x-1/2 -translate-y-1/2">
        {[0, 1, 2].map((ring) => (
          <span key={ring} className="absolute inset-0 rounded-full" style={{ border: '1px solid oklch(0.68 0.185 255 / 0.3)', animation: `vl-pulse-ring 8s ${ring * 2.6}s var(--ease-out) infinite` }} />
        ))}
        <span className="absolute inset-[38%] rounded-full blur-3xl" style={{ background: 'radial-gradient(closest-side, oklch(0.6 0.2 270 / 0.5), transparent)' }} />
      </div>
      <div className="vl-wrap relative">
        <Words as="h2" id="cta-title" text="Bring every lead into one place." className="vl-display vl-h2 mx-auto max-w-3xl" />
        <p className="vl-lede mx-auto mt-5" data-reveal>See what each plan costs and includes, or take the full product tour first.</p>
        <div className="mt-9 flex flex-wrap justify-center gap-3" data-reveal>
          <span className="contents" {...toPricing}>
            <LinkButton href={PRICING_PAGE} magnetic>View pricing <Arrow /></LinkButton>
          </span>
          <span className="contents" {...toDemo}>
            <LinkButton href={DEMO_PAGE} variant="ghost">See demo</LinkButton>
          </span>
        </div>
      </div>
    </section>
  );
}
