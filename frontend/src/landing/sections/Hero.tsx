/**
 * The hero: a working miniature of the product. Leads leave their sources, travel into the CRM,
 * get an AI reply, move a stage, get a reminder and convert. It plays by itself while visible;
 * clicking a source sends that source's sample lead through instead.
 */
import { type CSSProperties, useCallback, useEffect, useRef, useState } from 'react';

import { isCoarsePointer, prefersReducedMotion, scrollToSection, useInView, useReducedMotion, useScrollProgress } from '../motion';
import { PRICING_PAGE } from '../access';
import { Arrow, Button, Counter, Icon, LinkButton, Words } from '../ui';
import { cx } from '../util';

interface Source {
  id: string;
  label: string;
  short: string;
  icon: string;
  tint: string;
  lead: { name: string; detail: string; reply: string };
}

const SOURCES: Source[] = [
  { id: 'fb', label: 'Facebook Lead Ads', short: 'Lead Ads', icon: 'facebook', tint: 'oklch(0.6 0.18 258)', lead: { name: 'Priya Nair', detail: 'Reception · 300 guests', reply: 'Hi Priya! 14 March is open for 300 guests. Shall I hold it for you?' } },
  { id: 'wa', label: 'WhatsApp', short: 'WhatsApp', icon: 'whatsapp', tint: 'oklch(0.72 0.17 150)', lead: { name: 'Rahul Mehta', detail: '"Is 14 Feb free?"', reply: '14 Feb has an evening slot left. Would 7 PM suit you?' } },
  { id: 'ig', label: 'Instagram DMs', short: 'Instagram', icon: 'instagram', tint: 'oklch(0.66 0.21 340)', lead: { name: 'Ananya S.', detail: '"Price for a sangeet?"', reply: 'Sangeet packages start at ₹1,20,000 for 150 guests. What date?' } },
  { id: 'web', label: 'Website form', short: 'Website', icon: 'form', tint: 'oklch(0.7 0.14 220)', lead: { name: 'Kapoor Family', detail: 'Wedding · Dec 2027', reply: 'Thank you! A coordinator will call you within the hour.' } },
  { id: 'sheet', label: 'Google Sheets', short: 'Sheets', icon: 'sheet', tint: 'oklch(0.72 0.16 150)', lead: { name: 'Expo leads', detail: '24 imported from a sheet', reply: 'Imported and assigned to the sales team.' } },
];

const STEPS = ['arrive', 'reply', 'stage', 'remind', 'won'] as const;
type Step = (typeof STEPS)[number] | 'idle';

/* Geometry shared by the SVG and the absolutely positioned cards (viewBox 640 x 560). */
const NODE_Y = [70, 160, 250, 340, 430];
const CORE = { x: 214, y: 96, w: 282, h: 348 };
const OUTCOMES = [
  { key: 'reply', x: 470, y: 40 },
  { key: 'stage', x: 500, y: 182 },
  { key: 'remind', x: 486, y: 316 },
  { key: 'won', x: 360, y: 452 },
] as const;

const sourcePath = (index: number) => {
  const y = NODE_Y[index] + 22;
  const endY = CORE.y + 120 + index * 26;
  return `M 152 ${y} C 186 ${y}, 184 ${endY}, ${CORE.x} ${endY}`;
};
const outcomePath = (index: number) => {
  const target = OUTCOMES[index];
  const startY = CORE.y + 60 + index * 70;
  return `M ${CORE.x + CORE.w} ${startY} C ${CORE.x + CORE.w + 30} ${startY}, ${target.x - 10} ${target.y + 30}, ${target.x + 8} ${target.y + 30}`;
};

interface FeedItem { id: number; name: string; detail: string; source: string; }

export default function Hero() {
  const root = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const inView = useInView(root, '0px');
  const reduced = useReducedMotion();
  const progress = useScrollProgress(root);
  const [active, setActive] = useState<number | null>(null);
  const [step, setStep] = useState<Step>('idle');
  const [feed, setFeed] = useState<FeedItem[]>([
    { id: 1, name: 'Meera Iyer', detail: 'Site visit Saturday', source: 'WhatsApp' },
    { id: 2, name: 'Arjun P.', detail: 'Quote sent · ₹2.4L', source: 'Facebook Lead Ads' },
    { id: 3, name: 'Sana Q.', detail: 'Deposit paid', source: 'Instagram DMs' },
  ]);
  const [stats, setStats] = useState({ leads: 128, replied: 117, followups: 14, won: 23 });
  const timers = useRef<number[]>([]);
  // Autoplay ticks to skip after the visitor picks a source themselves.
  const skipTicks = useRef(0);
  const nextId = useRef(4);

  const clearTimers = () => { timers.current.forEach((t) => window.clearTimeout(t)); timers.current = []; };

  const run = useCallback((index: number) => {
    clearTimers();
    const source = SOURCES[index];
    setActive(index);
    setStep('arrive');
    const fast = prefersReducedMotion();
    const at = (ms: number, fn: () => void) => timers.current.push(window.setTimeout(fn, fast ? ms / 4 : ms));
    at(700, () => {
      const id = nextId.current++;
      setFeed((items) => [{ id, name: source.lead.name, detail: source.lead.detail, source: source.label }, ...items].slice(0, 3));
      setStats((s) => ({ ...s, leads: s.leads + (source.id === 'sheet' ? 24 : 1) }));
      setStep('reply');
    });
    at(1700, () => { setStats((s) => ({ ...s, replied: s.replied + 1 })); setStep('stage'); });
    at(2600, () => { setStats((s) => ({ ...s, followups: s.followups + 1 })); setStep('remind'); });
    at(3500, () => { setStats((s) => ({ ...s, won: s.won + 1 })); setStep('won'); });
  }, []);

  // Autoplay through the sources while the hero is on screen and the visitor is not driving it.
  useEffect(() => {
    if (!inView || reduced) return undefined;
    let index = 0;
    const tick = () => {
      if (skipTicks.current > 0) { skipTicks.current -= 1; return; }
      run(index % SOURCES.length);
      index += 1;
    };
    const first = window.setTimeout(tick, 900);
    const interval = window.setInterval(tick, 5200);
    return () => { window.clearTimeout(first); window.clearInterval(interval); clearTimers(); };
  }, [inView, reduced, run]);

  // Pointer parallax: CSS variables only, written at most once a frame.
  useEffect(() => {
    const element = root.current;
    if (!element || reduced || isCoarsePointer()) return undefined;
    let frame = 0;
    let x = 0; let y = 0;
    const apply = () => {
      frame = 0;
      element.style.setProperty('--px', x.toFixed(3));
      element.style.setProperty('--py', y.toFixed(3));
      stage.current?.style.setProperty('--tilt-x', (-y * 6).toFixed(2));
      stage.current?.style.setProperty('--tilt-y', (x * 8).toFixed(2));
    };
    const move = (event: PointerEvent) => {
      x = event.clientX / window.innerWidth - 0.5;
      y = event.clientY / window.innerHeight - 0.5;
      if (!frame) frame = requestAnimationFrame(apply);
    };
    element.addEventListener('pointermove', move);
    return () => { element.removeEventListener('pointermove', move); cancelAnimationFrame(frame); };
  }, [reduced]);

  // As the hero scrolls away the scene flattens and recedes.
  const scrollTilt = `${Math.max(0, 10 - progress * 22)}deg`;
  const scrollScale = (1 - Math.max(0, progress - 0.45) * 0.18).toFixed(3);
  const reached = (target: Step) => step !== 'idle' && STEPS.indexOf(step as (typeof STEPS)[number]) >= STEPS.indexOf(target as (typeof STEPS)[number]);
  const lead = active !== null ? SOURCES[active].lead : SOURCES[0].lead;

  const choose = (index: number) => {
    skipTicks.current = 2;
    run(index);
  };

  return (
    <section ref={root} id="top" data-tone="dark" className="vl-hero vl-grain relative overflow-hidden" data-play={inView ? 'on' : 'off'}>
      <div className="vl-aurora" aria-hidden="true" />
      <div className="vl-grid-floor" aria-hidden="true" />

      <div className="vl-wrap grid grid-cols-1 items-center gap-12 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.08fr)] xl:gap-6">
        <div className="relative z-10 max-w-2xl">
          <p className="mb-6 inline-flex items-center gap-2 rounded-full py-1.5 pl-2 pr-3.5 text-[0.8125rem] font-medium"
            style={{ background: 'oklch(1 0 0 / 0.05)', border: '1px solid var(--line)', color: 'var(--text-2)' }} aria-live="polite">
            <span className="relative grid h-5 w-5 place-items-center">
              <span className="absolute inset-0 rounded-full" style={{ background: 'var(--mint)', opacity: 0.25 }} />
              <span className="h-2 w-2 rounded-full" style={{ background: 'var(--mint)' }} />
            </span>
            {active === null ? 'Leads, chats and follow-ups in one place' : `New lead · ${SOURCES[active].label}`}
          </p>
          <Words as="h1" text="Every lead. Every conversation. Every opportunity." className="vl-display vl-h1" delay={80} />
          <p className="vl-lede vl-intro mt-7" style={{ '--d': '160ms' } as CSSProperties}>
            One CRM that catches every enquiry from WhatsApp, Instagram and Facebook Lead Ads,
            answers it with AI that knows your business, and reminds your team until it becomes a sale.
          </p>
          <div className="vl-intro mt-9 flex flex-wrap items-center gap-3" style={{ '--d': '260ms' } as CSSProperties}>
            <Button magnetic onClick={() => scrollToSection('demo')}>Explore Aiware Os <Arrow /></Button>
            <LinkButton href={PRICING_PAGE} variant="ghost">View pricing</LinkButton>
          </div>
          <p className="vl-meta vl-intro mt-6" style={{ '--d': '360ms' } as CSSProperties}>
            Works with WhatsApp (QR or Cloud API), Instagram, Facebook Lead Ads, Google Sheets and your website.
          </p>
        </div>

        {/* The scene. Decorative motion; every fact in it is also stated in text elsewhere. */}
        <div className="vl-stage relative" data-reveal style={{ '--d': '300ms' } as CSSProperties}>
          <div ref={stage} className="vl-stage-inner relative mx-auto hidden aspect-[640/560] w-full max-w-[640px] xl:block"
            style={{ '--scroll-tilt': scrollTilt, '--scroll-scale': scrollScale } as CSSProperties}>
            <svg viewBox="0 0 640 560" className="vl-layer absolute inset-0 h-full w-full" aria-hidden="true" style={{ '--z': '0px' } as CSSProperties}>
              <defs>
                <linearGradient id="vl-wire" x1="0" x2="1">
                  <stop offset="0" stopColor="oklch(0.68 0.185 255)" stopOpacity="0.1" />
                  <stop offset="1" stopColor="oklch(0.68 0.185 255)" stopOpacity="0.7" />
                </linearGradient>
                {SOURCES.map((_, index) => <path key={index} id={`vl-src-${index}`} d={sourcePath(index)} />)}
                {OUTCOMES.map((_, index) => <path key={index} id={`vl-out-${index}`} d={outcomePath(index)} />)}
              </defs>
              {SOURCES.map((source, index) => (
                <g key={source.id}>
                  <use href={`#vl-src-${index}`} fill="none" stroke="url(#vl-wire)" strokeWidth={active === index ? 2 : 1} opacity={active === index ? 1 : 0.55} />
                  <use href={`#vl-src-${index}`} fill="none" stroke={source.tint} strokeWidth="2" className="vl-dash" opacity={active === index ? 0.9 : 0} />
                  {!reduced ? (
                    <circle r={active === index ? 4.5 : 2.5} fill={active === index ? source.tint : 'oklch(0.8 0.1 255)'}>
                      <animateMotion dur={`${2.6 + index * 0.35}s`} repeatCount="indefinite" begin={`${index * 0.5}s`}>
                        <mpath href={`#vl-src-${index}`} />
                      </animateMotion>
                    </circle>
                  ) : null}
                </g>
              ))}
              {OUTCOMES.map((outcome, index) => (
                <g key={outcome.key}>
                  <use href={`#vl-out-${index}`} fill="none" stroke="oklch(0.66 0.21 292)" strokeWidth="1" opacity={reached(outcome.key) ? 0.9 : 0.25}
                    style={{ transition: 'opacity 0.5s' }} />
                  {!reduced && reached(outcome.key) ? (
                    <circle r="3" fill="oklch(0.75 0.17 292)">
                      <animateMotion dur="1.4s" repeatCount="indefinite">
                        <mpath href={`#vl-out-${index}`} />
                      </animateMotion>
                    </circle>
                  ) : null}
                </g>
              ))}
            </svg>

            {/* Sources */}
            <ul className="absolute inset-0" aria-label="Lead sources - choose one to send a sample lead">
              {SOURCES.map((source, index) => (
                <li key={source.id} className="vl-layer absolute left-0 w-[23.5%]" style={{ top: `${(NODE_Y[index] / 560) * 100}%`, '--z': '30px' } as CSSProperties}>
                  <button type="button" className="vl-node w-full" data-active={active === index} onClick={() => choose(index)}
                    aria-label={`Send a sample lead from ${source.label}`}>
                    <span className="vl-node-icon" style={{ background: `color-mix(in oklch, ${source.tint} 22%, transparent)`, color: source.tint }}>
                      <Icon name={source.icon} size={17} />
                    </span>
                    <span className="truncate text-left">{source.short}</span>
                  </button>
                </li>
              ))}
            </ul>

            {/* The CRM core */}
            <div className="vl-layer absolute" style={{ left: `${(CORE.x / 640) * 100}%`, top: `${(CORE.y / 560) * 100}%`, width: `${(CORE.w / 640) * 100}%`, height: `${(CORE.h / 560) * 100}%`, '--z': '60px' } as CSSProperties}>
              <div className="absolute -inset-10 -z-10" aria-hidden="true">
                <span className="vl-core-ring" /><span className="vl-core-ring" /><span className="vl-core-ring" />
              </div>
              <div className="flex h-full flex-col overflow-hidden rounded-[1.35rem] p-4" style={{ background: 'linear-gradient(180deg, oklch(0.23 0.032 268), oklch(0.17 0.026 268))', border: '1px solid var(--line-strong)', boxShadow: '0 30px 80px -30px oklch(0 0 0 / 0.9), 0 0 0 1px oklch(1 0 0 / 0.04) inset' }}>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold" style={{ color: 'var(--text-2)' }}>Today</span>
                  <span className="vl-app-chip" style={{ background: 'var(--signal-soft)', color: 'oklch(0.82 0.1 255)' }}>Live</span>
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-2">
                  {([['Leads', stats.leads], ['AI replied', stats.replied], ['Follow-ups', stats.followups], ['Won', stats.won]] as const).map(([label, value]) => (
                    <div key={label} className="rounded-xl px-3 py-2" style={{ background: 'oklch(1 0 0 / 0.04)' }}>
                      <dt className="text-[0.68rem]" style={{ color: 'var(--text-3)' }}>{label}</dt>
                      <dd className="text-lg font-semibold"><Counter value={value} /></dd>
                    </div>
                  ))}
                </dl>
                <p className="mb-1.5 mt-3 text-[0.68rem] font-semibold" style={{ color: 'var(--text-3)' }}>Latest</p>
                <ul className="grid grid-cols-1 gap-1.5">
                  {feed.map((item, index) => (
                    <li key={item.id} className={cx('flex items-center gap-2 rounded-lg px-2 py-1.5', index === 0 && step !== 'idle' && 'vl-pop')}
                      style={{ background: index === 0 && step !== 'idle' ? 'oklch(0.68 0.185 255 / 0.14)' : 'transparent' }}>
                      <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-[0.62rem] font-bold" style={{ background: 'oklch(1 0 0 / 0.08)' }}>{item.name.slice(0, 1)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[0.74rem] font-semibold">{item.name}</span>
                        <span className="block truncate text-[0.66rem]" style={{ color: 'var(--text-3)' }}>{item.detail}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {/* Outcomes */}
            <div className="vl-layer absolute w-[30%]" style={{ left: `${(OUTCOMES[0].x / 640) * 100}%`, top: `${(OUTCOMES[0].y / 560) * 100}%`, '--z': '110px' } as CSSProperties}>
              <Outcome on={reached('reply')} icon="sparkle" tint="var(--violet)" title="AI replied in 6s">{lead.reply}</Outcome>
            </div>
            <div className="vl-layer absolute w-[22%]" style={{ left: `${(OUTCOMES[1].x / 640) * 100}%`, top: `${(OUTCOMES[1].y / 560) * 100}%`, '--z': '90px' } as CSSProperties}>
              <Outcome on={reached('stage')} icon="kanban" tint="var(--signal)" title="Stage">New → Interested</Outcome>
            </div>
            <div className="vl-layer absolute w-[24%]" style={{ left: `${(OUTCOMES[2].x / 640) * 100}%`, top: `${(OUTCOMES[2].y / 560) * 100}%`, '--z': '100px' } as CSSProperties}>
              <Outcome on={reached('remind')} icon="bell" tint="var(--amber)" title="Reminder">Call back today, 5 PM</Outcome>
            </div>
            <div className="vl-layer absolute w-[30%]" style={{ left: `${(OUTCOMES[3].x / 640) * 100}%`, top: `${(OUTCOMES[3].y / 560) * 100}%`, '--z': '120px' } as CSSProperties}>
              <Outcome on={reached('won')} icon="check" tint="var(--mint)" title="Converted">Deposit received</Outcome>
            </div>
          </div>

          {/* Phones and tablets: the same story, flat and stacked. */}
          <div className="mx-auto max-w-2xl xl:hidden">
            <div className="-mx-5 flex gap-2 overflow-x-auto px-5 pb-2 [scrollbar-width:none]" role="list" aria-label="Lead sources - choose one to send a sample lead">
              {SOURCES.map((source, index) => (
                <button key={source.id} type="button" role="listitem" className="vl-node shrink-0" data-active={active === index} onClick={() => choose(index)}>
                  <span className="vl-node-icon" style={{ background: `color-mix(in oklch, ${source.tint} 22%, transparent)`, color: source.tint }}><Icon name={source.icon} size={16} /></span>
                  {source.label}
                </button>
              ))}
            </div>
            <div className="mt-4 rounded-3xl p-4" style={{ background: 'var(--ink-1)', border: '1px solid var(--line-strong)' }}>
              <div className="grid grid-cols-4 gap-2 text-center">
                {([['Leads', stats.leads], ['Replied', stats.replied], ['Follow-ups', stats.followups], ['Won', stats.won]] as const).map(([label, value]) => (
                  <div key={label}><p className="text-lg font-semibold"><Counter value={value} /></p><p className="text-[0.68rem]" style={{ color: 'var(--text-3)' }}>{label}</p></div>
                ))}
              </div>
              <div className="mt-4 grid grid-cols-1 gap-2">
                <Outcome on={reached('arrive')} icon="leads" tint="var(--signal)" title={`New lead · ${active !== null ? SOURCES[active].label : 'Facebook Lead Ads'}`}>{lead.name} · {active !== null ? SOURCES[active].lead.detail : SOURCES[0].lead.detail}</Outcome>
                <Outcome on={reached('reply')} icon="sparkle" tint="var(--violet)" title="AI replied">{lead.reply}</Outcome>
                <Outcome on={reached('won')} icon="check" tint="var(--mint)" title="Converted">Deposit received</Outcome>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function Outcome({ on, icon, tint, title, children }: { on: boolean; icon: string; tint: string; title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl p-3 transition-[opacity,transform,filter] duration-700"
      style={{
        background: 'oklch(0.21 0.03 268 / 0.92)', border: `1px solid ${on ? `color-mix(in oklch, ${tint} 55%, transparent)` : 'var(--line)'}`,
        backdropFilter: 'blur(12px)', opacity: on ? 1 : 0.42, transform: on ? 'none' : 'translateY(6px)', filter: on ? 'none' : 'saturate(0.3)',
        boxShadow: on ? `0 18px 40px -20px ${tint}` : 'none', transitionTimingFunction: 'var(--ease-out)',
      }}>
      <p className="flex items-center gap-1.5 text-[0.7rem] font-semibold" style={{ color: tint }}>
        <Icon name={icon} size={14} /> {title}
      </p>
      <p className="mt-1 text-[0.78rem] leading-snug" style={{ color: 'var(--text)' }}>{children}</p>
    </div>
  );
}
