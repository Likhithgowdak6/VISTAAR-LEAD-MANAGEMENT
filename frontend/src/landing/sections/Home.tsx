/**
 * The homepage at "/": what VISTAAR CRM does, how a team would use it, and where to compare plans
 * or book a demo - in six sections. Everything detailed (the interactive demo, plans and prices,
 * the plan builder, FAQs, the enquiry form) is on the full site at /pricing, which these links
 * open and which loads only when it is needed.
 *
 * No prices, customer names, logos or results here: the preview and the lead card are sample data
 * and say so.
 */
import { type CSSProperties, useEffect, useRef, useState } from 'react';

import { PRICING_PAGE } from '../access';
import { CHATS, REMINDERS, SEED_LEADS, type DemoLead } from '../demoData';
import GetStarted from '../GetStarted';
import { useInView, useReducedMotion } from '../motion';
import { Arrow, Icon, LinkButton, Logo, Words } from '../ui';
import { cx } from '../util';
import LeadStory from './LeadStory';

/** Starts downloading the full site when a visitor shows they are heading there. */
const preloadPricingPage = () => { void import('../LandingPage'); };
const toPricing = { onPointerEnter: preloadPricingPage, onFocus: preloadPricingPage, onTouchStart: preloadPricingPage };

// --------------------------------------------------------------------------------------------
// Header: the logo, Pricing, Sign in and the one primary action.
// --------------------------------------------------------------------------------------------

export function HomeHeader() {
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
        {/* On phones the mark alone, so all three actions fit beside it. */}
        <a href="/" aria-label="VISTAAR CRM home" className="rounded-full" style={{ '--text-3': inkSoft } as CSSProperties}>
          <Logo className="[&>span]:hidden sm:[&>span]:inline" />
        </a>
        <div className="flex items-center gap-0.5 sm:gap-1">
          <a href={PRICING_PAGE} {...toPricing} className={link} style={{ color: inkSoft }}>Pricing</a>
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
            <GetStarted magnetic />
            <span className="contents" {...toPricing}>
              <LinkButton href={`${PRICING_PAGE}#pricing`} variant="ghost">See plans</LinkButton>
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
// 3. A closer look - one enquiry in the CRM, with three callouts
// --------------------------------------------------------------------------------------------

const TOUR_LEAD = SEED_LEADS.find((lead) => lead.id === 'l2')!; // Rahul Mehta, via WhatsApp
const TOUR_CHAT = CHATS.find((chat) => chat.name === TOUR_LEAD.name)!.messages.slice(0, 3);
const TOUR_REMINDER = REMINDERS.find((reminder) => reminder.lead === TOUR_LEAD.name)!;
const TOUR_LIST = [TOUR_LEAD, ...SEED_LEADS.filter((lead) => ['l1', 'l4'].includes(lead.id))];

const CALLOUTS = [
  { title: 'A new lead appears', text: `${TOUR_LEAD.name} messages your WhatsApp number. He shows up at the top of Leads, tagged WhatsApp and assigned to ${TOUR_LEAD.owner}.` },
  { title: 'The chat sits beside his details', text: 'The conversation, what he asked about, his stage and his owner are on one screen - nobody has to ask a colleague.' },
  { title: 'The next action is tracked', text: `${TOUR_LEAD.owner} sets a reminder for ${TOUR_REMINDER.due.replace(/^Today, /, '')} today. It stays on the lead until someone calls back.` },
];

/** A numbered marker on the window, matching a callout. */
function Marker({ n, on }: { n: number; on: boolean }) {
  return (
    <span aria-hidden="true" className="vl-num absolute -right-2 -top-2 z-10 grid h-7 w-7 place-items-center rounded-full text-xs font-bold transition-transform duration-300"
      style={{ background: 'var(--paper-signal)', color: 'white', boxShadow: '0 0 0 3px white', transform: on ? 'scale(1.15)' : 'none' }}>{n}</span>
  );
}

const pane = (on: boolean) => cx('relative rounded-2xl transition-[box-shadow,background-color] duration-300', on && 'shadow-[0_0_0_3px_oklch(0.5_0.19_258/0.45)]');

/** One CRM screen: the leads list, the conversation with its context, and the next action. */
function TourWindow({ active }: { active: number | null }) {
  const ink2 = { color: 'oklch(0.45 0.03 268)' };
  return (
    <div className="vl-window overflow-visible" aria-hidden="true">
      <div className="flex items-center gap-2 border-b px-4 py-3" style={{ borderColor: 'var(--paper-line)' }}>
        <span className="flex gap-1.5">{['#ff5f57', '#febc2e', '#28c840'].map((c) => <span key={c} className="h-2.5 w-2.5 rounded-full" style={{ background: c }} />)}</span>
        <span className="ml-2 text-xs font-semibold" style={ink2}>Inbox</span>
        <span className="vl-app-chip ml-auto" style={{ background: 'oklch(0.94 0.05 80)', color: 'oklch(0.4 0.1 70)' }}>Sample data</span>
      </div>
      <div className="grid grid-cols-1 gap-3 p-3 sm:p-4 md:grid-cols-[minmax(0,0.85fr)_minmax(0,1.3fr)_minmax(0,1fr)]">
        {/* 1. Leads */}
        <div className={pane(active === 0)} style={{ background: 'oklch(0.97 0.005 268)' }}>
          <Marker n={1} on={active === 0} />
          <p className="px-3 pt-3 text-[0.7rem] font-semibold uppercase tracking-wide" style={ink2}>Leads</p>
          <ul className="grid gap-1 p-2">
            {TOUR_LIST.map((lead, i) => (
              <li key={lead.id} className="rounded-xl px-2.5 py-2" style={{ background: i === 0 ? 'oklch(0.93 0.04 258)' : 'transparent' }}>
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate text-[0.8rem] font-semibold">{lead.name}</span>
                  {i === 0 ? <span className="vl-app-chip" style={{ background: 'var(--paper-signal)', color: 'white' }}>New</span> : null}
                </span>
                <span className="block truncate text-[0.7rem]" style={ink2}>
                  <span className="mr-1 inline-block align-[-2px]" style={{ color: SOURCE_TINT[lead.source] }}><Icon name={SOURCE_ICON[lead.source]} size={12} /></span>
                  {SOURCE_SHORT[lead.source]} · {i === 0 ? 'just now' : lead.lastActivity}
                </span>
              </li>
            ))}
          </ul>
        </div>
        {/* 2. Conversation */}
        <div className={pane(active === 1)} style={{ background: 'white', boxShadow: active === 1 ? undefined : '0 0 0 1px var(--paper-line)' }}>
          <Marker n={2} on={active === 1} />
          <div className="flex items-center gap-2 border-b px-3 py-2.5" style={{ borderColor: 'var(--paper-line)' }}>
            <span className="grid h-7 w-7 place-items-center rounded-full text-[0.7rem] font-bold" style={{ background: 'oklch(0.72 0.17 150 / 0.18)', color: 'oklch(0.42 0.12 150)' }}>{TOUR_LEAD.name.slice(0, 1)}</span>
            <span className="min-w-0">
              <span className="block truncate text-[0.8rem] font-semibold">{TOUR_LEAD.name}</span>
              <span className="block text-[0.68rem]" style={ink2}>WhatsApp · {TOUR_LEAD.phone}</span>
            </span>
          </div>
          <div className="grid gap-1.5 p-3 text-[0.76rem]">
            {TOUR_CHAT.map((message) => (
              <p key={message.id} className={cx('max-w-[88%] rounded-2xl px-3 py-1.5', message.from === 'customer' ? 'rounded-bl-md' : 'ml-auto rounded-br-md')}
                style={message.from === 'customer' ? { background: 'oklch(0.95 0.006 268)' } : { background: 'oklch(0.93 0.05 292)', color: 'oklch(0.3 0.1 292)' }}>
                {message.from === 'ai' ? <span className="mb-0.5 block text-[0.62rem] font-semibold uppercase tracking-wide" style={{ color: 'oklch(0.5 0.15 292)' }}>AI reply</span> : null}
                {message.text}
              </p>
            ))}
          </div>
        </div>
        {/* 3. Context and the next action */}
        <div className={cx(pane(active === 2), 'grid content-start gap-2 p-3')} style={{ background: 'oklch(0.97 0.005 268)' }}>
          <Marker n={3} on={active === 2} />
          <p className="text-[0.7rem] font-semibold uppercase tracking-wide" style={ink2}>Lead details</p>
          <dl className="grid grid-cols-2 gap-1.5 text-[0.72rem]">
            {[['Interest', TOUR_LEAD.interest], ['Guests', '180'], ['Owner', TOUR_LEAD.owner], ['Stage', TOUR_LEAD.stage]].map(([label, value]) => (
              <div key={label} className="rounded-lg bg-white px-2 py-1.5" style={{ boxShadow: '0 0 0 1px var(--paper-line)' }}>
                <dt style={ink2}>{label}</dt><dd className="font-semibold">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-1 text-[0.7rem] font-semibold uppercase tracking-wide" style={ink2}>Next action</p>
          <div className="rounded-xl px-3 py-2 text-[0.76rem]" style={{ background: 'oklch(0.95 0.06 85)', color: 'oklch(0.38 0.09 70)' }}>
            <span className="flex items-center gap-1.5 font-semibold"><Icon name="bell" size={13} /> {TOUR_REMINDER.title}</span>
            <span className="mt-0.5 block">{TOUR_REMINDER.due}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function CloserLook() {
  const [active, setActive] = useState<number | null>(null);
  return (
    <section id="closer-look" data-tone="dark" className="vl-section !pt-4" aria-labelledby="closer-title">
      <div className="vl-wrap">
        <Words as="h2" id="closer-title" text="One enquiry, start to finish." className="vl-display vl-h2 max-w-3xl" />
        <p className="vl-lede mt-4" data-reveal>Here is what your team sees when a new enquiry comes in.</p>
      </div>
      <div className="vl-wrap mt-10 grid grid-cols-1 items-center gap-10 lg:grid-cols-[minmax(0,0.62fr)_minmax(0,1.38fr)] lg:gap-10">
        <div>
          <ol className="grid grid-cols-1 gap-2" data-reveal onMouseLeave={() => setActive(null)}>
            {CALLOUTS.map((callout, i) => (
              <li key={callout.title}>
                <button type="button" aria-pressed={active === i} onClick={() => setActive(active === i ? null : i)}
                  onMouseEnter={() => setActive(i)} onFocus={() => setActive(i)}
                  className="grid w-full grid-cols-[2.25rem_1fr] gap-3 rounded-2xl px-3 py-3 text-left transition-colors duration-300"
                  style={{ background: active === i ? 'oklch(1 0 0 / 0.06)' : 'transparent' }}>
                  <span className="vl-num grid h-8 w-8 place-items-center rounded-full text-sm font-semibold" style={{ background: 'var(--signal)', color: 'white' }}>{i + 1}</span>
                  <span>
                    <span className="block font-semibold" style={{ fontFamily: 'var(--font-display)', fontSize: '1.05rem' }}>{callout.title}</span>
                    <span className="mt-0.5 block text-[0.95rem] leading-relaxed" style={{ color: 'var(--text-2)' }}>{callout.text}</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
          <a href={`${PRICING_PAGE}#demo`} {...toPricing} className="mt-6 inline-flex min-h-11 items-center gap-1.5 font-semibold" style={{ color: 'oklch(0.82 0.1 255)' }} data-reveal>
            Explore the interactive demo <Arrow />
          </a>
        </div>
        <div data-reveal style={{ '--d': '120ms' } as CSSProperties}>
          <TourWindow active={active} />
          <p className="vl-meta mt-3 text-center">Sample enquiry, for illustration.</p>
        </div>
      </div>
    </section>
  );
}

// --------------------------------------------------------------------------------------------
// 4. How it works - three steps on one lead's card, each with an example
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
// 5. Choosing a plan - how to decide; prices and what each plan includes stay on /pricing
// --------------------------------------------------------------------------------------------

const PLAN_QUESTIONS = [
  { icon: 'users', title: 'How big is your team?', text: 'Count the people who will sign in and the WhatsApp numbers you sell from. Each plan has its own limits.' },
  { icon: 'kanban', title: 'Which tools do you need?', text: 'Instagram DMs, venue bookings and quotes, invoices, AI follow-ups or full reporting - plans include different sets.' },
  { icon: 'check', title: 'Pick the smallest plan that fits', text: 'The comparison and the plan builder show which plan covers your team and tools, and what it costs.' },
];

export function PlanGuide() {
  return (
    <section id="choose-plan" data-tone="dark" className="vl-section" aria-labelledby="plan-guide-title">
      <div className="vl-wrap">
        <div className="vl-panel grid grid-cols-1 gap-10 p-6 sm:p-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:items-center">
          <div>
            <Words as="h2" id="plan-guide-title" text="Choosing a plan." className="vl-display vl-h3 !text-[clamp(1.8rem,1.2rem+2vw,2.6rem)]" />
            <p className="vl-body mt-3">Three plans, sized by team and tools. Start with what you need today and move up as you grow.</p>
            <span className="mt-6 inline-flex" {...toPricing}>
              <LinkButton href={`${PRICING_PAGE}#pricing`}>Compare plans <Arrow /></LinkButton>
            </span>
          </div>
          <ol className="grid grid-cols-1 gap-4 sm:grid-cols-3" data-reveal>
            {PLAN_QUESTIONS.map((item) => (
              <li key={item.title}>
                <span className="grid h-10 w-10 place-items-center rounded-xl" style={{ background: 'var(--signal-soft)', color: 'oklch(0.85 0.1 255)' }}><Icon name={item.icon} size={18} /></span>
                <p className="mt-4 font-semibold" style={{ fontFamily: 'var(--font-display)', fontSize: '1.05rem' }}>{item.title}</p>
                <p className="mt-1 text-[0.95rem] leading-relaxed" style={{ color: 'var(--text-2)' }}>{item.text}</p>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}

// --------------------------------------------------------------------------------------------
// 6. Closing action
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
        <p className="vl-lede mx-auto mt-5" data-reveal>Set up your workspace now, or book a demo and we will walk through it with your own enquiries.</p>
        <div className="mt-9 flex flex-wrap justify-center gap-3" data-reveal>
          <GetStarted magnetic />
          <span className="contents" {...toPricing}>
            <LinkButton href={`${PRICING_PAGE}#book-demo`} variant="ghost">Book a demo</LinkButton>
          </span>
        </div>
      </div>
    </section>
  );
}
