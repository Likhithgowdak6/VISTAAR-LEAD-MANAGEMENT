/**
 * Seven capabilities, each shown doing its job rather than described in a card. Tiles differ in
 * size and in what moves inside them; each vignette runs only while it is on screen and plays on
 * hover or focus as well.
 */
import { type CSSProperties, type ReactNode, useRef } from 'react';

import { useInView } from '../motion';
import { Icon, Words } from '../ui';
import { cx } from '../util';

function Tile({ className, title, text, children, tone = 'signal' }: { className?: string; title: string; text: string; children: ReactNode; tone?: 'signal' | 'violet' | 'mint' | 'amber' }) {
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref);
  const tint = { signal: 'var(--signal)', violet: 'var(--violet)', mint: 'var(--mint)', amber: 'var(--amber)' }[tone];
  return (
    <article ref={ref} tabIndex={0} data-play={inView ? 'on' : 'off'} data-reveal
      className={cx('group vl-panel relative flex min-h-[19rem] flex-col overflow-hidden p-6 outline-none sm:p-7', className)}
      style={{ '--tile': tint } as CSSProperties}>
      <div className="relative z-10 max-w-sm">
        <h3 className="vl-display vl-h3">{title}</h3>
        <p className="vl-body mt-2 text-[0.95rem]">{text}</p>
      </div>
      <div className="relative mt-6 flex-1">{children}</div>
      <span aria-hidden="true" className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full opacity-0 blur-3xl transition-opacity duration-700 group-hover:opacity-100 group-focus-visible:opacity-100"
        style={{ background: `color-mix(in oklch, ${tint} 35%, transparent)` }} />
    </article>
  );
}

const leadRows = [
  { name: 'Priya Nair', src: 'Lead Ads', owner: 'Meera', tag: 'Hot' },
  { name: 'Rahul Mehta', src: 'WhatsApp', owner: 'Kabir', tag: 'Warm' },
  { name: 'Ananya S.', src: 'Instagram', owner: 'Sana', tag: 'Hot' },
  { name: 'Kapoor Family', src: 'Website', owner: 'Meera', tag: 'Hot' },
];

export default function Features() {
  return (
    <section id="features" data-tone="dark" className="vl-section" aria-labelledby="features-title">
      <div className="vl-wrap">
        <div className="max-w-3xl">
          <Words as="h2" id="features-title" text="Everything a lead needs, from hello to paid." className="vl-display vl-h2" />
          <p className="vl-lede mt-5" data-reveal>Seven parts that already work together in the CRM today - not a roadmap.</p>
        </div>

        <div className="mt-14 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-6">
          <Tile className="md:col-span-2 lg:col-span-4" title="Intelligent lead management" tone="signal"
            text="Capture leads from every source, see who owns each one and what happens next, and never wonder whether somebody replied.">
            <ul className="grid grid-cols-1 gap-2">
              {leadRows.map((row, index) => (
                <li key={row.name} className="flex items-center gap-3 rounded-xl px-3 py-2.5 transition-transform duration-500 group-hover:translate-x-1"
                  style={{ background: 'oklch(1 0 0 / 0.04)', border: '1px solid var(--line)', transitionDelay: `${index * 50}ms`, transitionTimingFunction: 'var(--ease-out)' }}>
                  <span className="grid h-8 w-8 place-items-center rounded-full text-xs font-bold" style={{ background: 'var(--signal-soft)', color: 'oklch(0.85 0.1 255)' }}>{row.name[0]}</span>
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold">{row.name}</span>
                  <span className="hidden text-xs sm:inline" style={{ color: 'var(--text-3)' }}>{row.src}</span>
                  <span className="text-xs" style={{ color: 'var(--text-2)' }}>→ {row.owner}</span>
                  <span className="vl-app-chip" style={{ background: row.tag === 'Hot' ? 'oklch(0.72 0.17 15 / 0.18)' : 'oklch(0.85 0.15 80 / 0.16)', color: row.tag === 'Hot' ? 'oklch(0.82 0.12 20)' : 'var(--amber)' }}>{row.tag}</span>
                </li>
              ))}
            </ul>
          </Tile>

          <Tile className="lg:col-span-2" title="AI on WhatsApp" tone="violet"
            text="Replies drafted from your own prices and policies. Send automatically or approve first.">
            <div className="grid grid-cols-1 gap-2 text-[0.8rem]">
              <p className="max-w-[85%] rounded-2xl rounded-bl-md px-3 py-2" style={{ background: 'oklch(1 0 0 / 0.07)' }}>Is 14 Feb free for 180 guests?</p>
              <p className="ml-auto max-w-[88%] rounded-2xl rounded-br-md px-3 py-2" style={{ background: 'var(--violet-soft)', color: 'oklch(0.9 0.06 292)' }}>
                <span className="mb-0.5 flex items-center gap-1 text-[0.66rem] font-semibold"><Icon name="sparkle" size={12} /> AI · from your knowledge base</span>
                Yes - the evening slot is open. Shall I hold it for 48 hours?
              </p>
              <span className="vl-typing ml-auto inline-flex gap-1 rounded-full px-3 py-2" style={{ background: 'var(--violet-soft)', color: 'oklch(0.85 0.08 292)' }} aria-hidden="true"><span /><span /><span /></span>
            </div>
          </Tile>

          <Tile className="lg:col-span-2" title="Facebook Lead Ads" tone="signal"
            text="Lead forms arrive in seconds, mapped to your fields, with duplicates matched by phone.">
            <div className="relative h-36">
              <div className="absolute left-0 top-2 w-[58%] rounded-xl p-3 text-[0.72rem] transition-transform duration-700 group-hover:-translate-y-1" style={{ background: 'oklch(1 0 0 / 0.05)', border: '1px solid var(--line)', transitionTimingFunction: 'var(--ease-out)' }}>
                <p className="font-semibold" style={{ color: 'oklch(0.78 0.12 258)' }}>Lead form</p>
                <p style={{ color: 'var(--text-3)' }}>full_name · phone · date</p>
              </div>
              <svg viewBox="0 0 200 120" className="absolute inset-0 h-full w-full" aria-hidden="true">
                <path d="M110 40 C 150 40, 140 90, 170 90" fill="none" stroke="var(--signal)" strokeWidth="1.5" className="vl-dash" />
              </svg>
              <div className="absolute bottom-0 right-0 w-[56%] rounded-xl p-3 text-[0.72rem] transition-transform duration-700 group-hover:translate-y-[-4px]" style={{ background: 'var(--signal-soft)', border: '1px solid oklch(0.68 0.185 255 / 0.4)' }}>
                <p className="font-semibold">New lead · Kavya</p>
                <p style={{ color: 'var(--text-2)' }}>No duplicate · assigned</p>
              </div>
            </div>
          </Tile>

          <Tile className="lg:col-span-2" title="Automated follow-ups" tone="amber"
            text="Quiet leads get a gentle nudge. Your team gets a reminder that rings - on WhatsApp and as a phone alarm.">
            <div className="flex items-end gap-4">
              <div className="relative grid h-24 w-24 place-items-center rounded-full" style={{ border: '1px solid oklch(0.85 0.15 80 / 0.35)' }}>
                <span className="absolute inset-2 rounded-full" style={{ border: '2px solid var(--amber)', borderRightColor: 'transparent', borderBottomColor: 'transparent', animation: 'vl-spin 6s linear infinite' }} aria-hidden="true" />
                <Icon name="bell" size={26} className="text-[var(--amber)]" />
              </div>
              <ul className="grid grid-cols-1 gap-1.5 text-[0.75rem]">
                <li className="rounded-lg px-2.5 py-1.5" style={{ background: 'oklch(0.85 0.15 80 / 0.12)' }}>Day 1 · gentle nudge</li>
                <li className="rounded-lg px-2.5 py-1.5" style={{ background: 'oklch(1 0 0 / 0.05)' }}>Day 3 · offer a visit</li>
                <li className="rounded-lg px-2.5 py-1.5" style={{ background: 'oklch(1 0 0 / 0.05)' }}>Day 7 · last check-in</li>
              </ul>
            </div>
          </Tile>

          <Tile className="lg:col-span-2" title="Sales pipeline" tone="mint"
            text="Your own stages. Move a lead and everyone sees it, with value and conversion updated live.">
            <div className="relative grid h-28 grid-cols-3 gap-2">
              {['Interested', 'Negotiation', 'Converted'].map((stage) => (
                <div key={stage} className="rounded-xl p-2" style={{ background: 'oklch(1 0 0 / 0.035)' }}>
                  <p className="truncate text-[0.66rem] font-semibold" style={{ color: 'var(--text-3)' }}>{stage}</p>
                </div>
              ))}
              {/* One deal moves from Negotiation to Converted on hover or focus. */}
              <div className="absolute top-8 h-12 rounded-lg px-2 py-1.5 text-[0.7rem] font-semibold transition-[transform,background-color,border-color] duration-700 group-hover:translate-x-[calc(100%+0.5rem)] group-hover:border-[oklch(0.84_0.15_165/0.5)] group-hover:bg-[oklch(0.84_0.15_165/0.22)] group-focus-visible:translate-x-[calc(100%+0.5rem)]"
                style={{ left: 'calc((100% - 1rem) / 3 + 0.5rem + 0.5rem)', width: 'calc((100% - 1rem) / 3 - 1rem)', background: 'oklch(1 0 0 / 0.08)', border: '1px solid var(--line-strong)', transitionTimingFunction: 'var(--ease-out)' }}>
                Kapoor wedding
                <span className="block font-normal" style={{ color: 'var(--text-3)' }}>₹4.5L</span>
              </div>
            </div>
          </Tile>

          <Tile className="lg:col-span-3" title="Team collaboration" tone="signal"
            text="Assign leads, see every reply in the history, and decide who sees which WhatsApp number with owner, admin, manager and staff roles.">
            <div className="flex flex-wrap items-center gap-3">
              {[['M', 'Meera', 'Owner'], ['K', 'Kabir', 'Manager'], ['S', 'Sana', 'Staff']].map(([initial, name, role], index) => (
                <div key={name} className="flex items-center gap-2 rounded-full py-1.5 pl-1.5 pr-3.5 transition-transform duration-500 group-hover:-translate-y-0.5"
                  style={{ background: 'oklch(1 0 0 / 0.05)', border: '1px solid var(--line)', transitionDelay: `${index * 60}ms` }}>
                  <span className="grid h-7 w-7 place-items-center rounded-full text-xs font-bold" style={{ background: ['var(--signal)', 'var(--violet)', 'oklch(0.6 0.12 165)'][index], color: 'white' }}>{initial}</span>
                  <span className="text-sm font-semibold">{name}</span>
                  <span className="text-xs" style={{ color: 'var(--text-3)' }}>{role}</span>
                </div>
              ))}
              <p className="w-full text-xs" style={{ color: 'var(--text-3)' }}><Icon name="lock" size={13} className="mr-1 inline" />Staff see only the numbers and leads they are given.</p>
            </div>
          </Tile>

          <Tile className="lg:col-span-3" title="Analytics & reporting" tone="violet"
            text="Where leads come from, how fast you answer, what the AI handled and which sources become sales.">
            <div className="flex h-32 items-end gap-2" role="img" aria-label="Illustrative chart: enquiries rising week on week">
              {[32, 48, 40, 62, 55, 74, 68, 90].map((value, index) => (
                <div key={index} className="flex-1 origin-bottom scale-y-[0.65] rounded-t-md transition-transform duration-700 group-hover:scale-y-100"
                  style={{ height: `${value}%`, background: index > 5 ? 'var(--violet)' : 'oklch(0.66 0.21 292 / 0.35)', transitionDelay: `${index * 40}ms`, transitionTimingFunction: 'var(--ease-out)' }} />
              ))}
            </div>
          </Tile>
        </div>
      </div>
    </section>
  );
}
