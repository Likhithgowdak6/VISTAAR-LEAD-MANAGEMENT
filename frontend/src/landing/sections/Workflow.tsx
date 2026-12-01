/**
 * How a lead moves through the CRM, told by scrolling: the section pins, and one lead card in the
 * middle becomes each stage in turn. Six stages, genuinely in order, so they are numbered.
 * Phones get the same six stages as a plain sequence.
 */
import { type CSSProperties, useRef } from 'react';

import { WORKFLOW } from '../content';
import { useScrollProgress } from '../motion';
import { Icon, Words } from '../ui';
import { cx } from '../util';

const ICONS = ['globe', 'leads', 'whatsapp', 'bell', 'kanban', 'chart'];

function StageVisual({ index }: { index: number }) {
  // Each stage adds to the same card, so the lead visibly accumulates its history.
  const on = (stage: number) => index >= stage;
  return (
    <div className="relative mx-auto w-full max-w-md">
      <div className="absolute -inset-16 -z-10 rounded-full opacity-70 blur-3xl transition-[background] duration-1000"
        style={{ background: `radial-gradient(closest-side, ${['oklch(0.6 0.18 258 / 0.5)', 'oklch(0.6 0.15 230 / 0.45)', 'oklch(0.6 0.2 292 / 0.5)', 'oklch(0.75 0.14 80 / 0.4)', 'oklch(0.7 0.14 165 / 0.45)', 'oklch(0.6 0.2 280 / 0.5)'][index]}, transparent)` }} aria-hidden="true" />
      <div className="rounded-[1.6rem] p-5 transition-transform duration-700" style={{ background: 'linear-gradient(180deg, oklch(0.24 0.032 268), oklch(0.18 0.026 268))', border: '1px solid var(--line-strong)', boxShadow: '0 40px 90px -40px oklch(0 0 0 / 0.9)', transform: `rotate(${[-2, 0, 1.5, -1, 0, 1][index]}deg)`, transitionTimingFunction: 'var(--ease-out)' }}>
        <div className="flex items-center gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-full text-sm font-bold" style={{ background: 'var(--signal)', color: 'white' }}>PN</span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold">Priya Nair</p>
            <p className="text-xs" style={{ color: 'var(--text-3)' }}>via Facebook Lead Ads · 2 min ago</p>
          </div>
          <span className="vl-app-chip transition-colors duration-500" style={{ background: on(4) ? 'oklch(0.84 0.15 165 / 0.2)' : 'var(--signal-soft)', color: on(4) ? 'var(--mint)' : 'oklch(0.85 0.1 255)' }}>
            {on(4) ? 'Converted' : on(2) ? 'Interested' : 'New lead'}
          </span>
        </div>

        <dl className={cx('mt-4 grid grid-cols-3 gap-2 text-xs transition-[opacity,filter] duration-700', !on(1) && 'opacity-25 blur-[2px]')}>
          {[['Event', 'Reception'], ['Guests', '300'], ['Owner', 'Meera']].map(([k, v]) => (
            <div key={k} className="rounded-xl px-2.5 py-2" style={{ background: 'oklch(1 0 0 / 0.05)' }}><dt style={{ color: 'var(--text-3)' }}>{k}</dt><dd className="font-semibold">{v}</dd></div>
          ))}
        </dl>

        <div className={cx('mt-3 grid gap-1.5 text-[0.8rem] transition-[opacity,transform] duration-700', on(2) ? 'opacity-100' : 'translate-y-2 opacity-0')}>
          <p className="max-w-[80%] rounded-2xl px-3 py-2" style={{ background: 'oklch(1 0 0 / 0.07)' }}>Is 14 March open?</p>
          <p className="ml-auto max-w-[85%] rounded-2xl px-3 py-2" style={{ background: 'var(--violet-soft)', color: 'oklch(0.9 0.06 292)' }}>It is! Shall I hold it for you for 48 hours?</p>
        </div>

        <div className={cx('mt-3 flex items-center gap-2 rounded-xl px-3 py-2 text-[0.8rem] transition-[opacity,transform] duration-700', on(3) ? 'opacity-100' : 'translate-y-2 opacity-0')}
          style={{ background: 'oklch(0.85 0.15 80 / 0.12)', color: 'var(--amber)' }}>
          <Icon name="bell" size={15} /> Reminder · call Priya today, 5 PM
        </div>

        <div className={cx('mt-3 flex items-center justify-between rounded-xl px-3 py-2 text-[0.8rem] transition-[opacity,transform] duration-700', on(4) ? 'opacity-100' : 'translate-y-2 opacity-0')}
          style={{ background: 'oklch(0.84 0.15 165 / 0.12)' }}>
          <span className="flex items-center gap-2" style={{ color: 'var(--mint)' }}><Icon name="check" size={15} /> Deposit received</span>
          <span className="font-semibold">₹50,000</span>
        </div>

        <div className={cx('mt-3 transition-[opacity,transform] duration-700', on(5) ? 'opacity-100' : 'translate-y-2 opacity-0')}>
          <p className="mb-1 text-[0.7rem]" style={{ color: 'var(--text-3)' }}>Lead Ads → booking this month</p>
          <div className="flex h-12 items-end gap-1">
            {[30, 42, 38, 55, 61, 72, 80].map((value, i) => <span key={i} className="flex-1 rounded-t" style={{ height: `${value}%`, background: i === 6 ? 'var(--violet)' : 'oklch(0.66 0.21 292 / 0.35)' }} />)}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function Workflow() {
  const ref = useRef<HTMLElement>(null);
  const progress = useScrollProgress(ref, true);
  const index = Math.min(WORKFLOW.length - 1, Math.floor(progress * WORKFLOW.length));

  return (
    <section ref={ref} id="workflow" data-tone="dark" aria-labelledby="workflow-title" className="relative lg:h-[420vh]">
      <div className="vl-wrap lg:sticky lg:top-0 lg:flex lg:h-screen lg:items-center">
        <div className="vl-section grid grid-cols-1 w-full gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-center lg:!py-0">
          <div>
            <Words as="h2" id="workflow-title" text="From first message to booking, in six moves." className="vl-display vl-h2" />
            {/* Desktop: the list tracks the scroll; the active stage is read out once as it changes. */}
            <ol className="mt-10 hidden gap-1 lg:grid">
              {WORKFLOW.map((stage, i) => (
                <li key={stage.id} aria-current={i === index ? 'step' : undefined}
                  className="grid grid-cols-[2.75rem_1fr] gap-3 rounded-2xl px-3 py-3 transition-[background-color,opacity] duration-500"
                  style={{ background: i === index ? 'oklch(1 0 0 / 0.05)' : 'transparent', opacity: i === index ? 1 : 0.5 }}>
                  <span className="vl-num grid h-10 w-10 place-items-center rounded-full text-sm font-semibold transition-colors duration-500"
                    style={{ background: i <= index ? 'var(--signal)' : 'oklch(1 0 0 / 0.06)', color: i <= index ? 'white' : 'var(--text-2)' }}>{i + 1}</span>
                  <span>
                    <span className="flex items-center gap-2 text-lg font-semibold" style={{ fontFamily: 'var(--font-display)' }}>{stage.title}</span>
                    <span className="grid grid-cols-1 transition-[grid-template-rows] duration-500" style={{ gridTemplateRows: i === index ? '1fr' : '0fr' }}>
                      <span className="overflow-hidden text-[0.95rem] leading-relaxed" style={{ color: 'var(--text-2)' }}>{stage.text}</span>
                    </span>
                  </span>
                </li>
              ))}
            </ol>
            <p className="sr-only" aria-live="polite">Stage {index + 1} of 6: {WORKFLOW[index].title}</p>

            {/* Phones and tablets: a plain ordered list. */}
            <ol className="mt-10 grid grid-cols-1 gap-6 lg:hidden">
              {WORKFLOW.map((stage, i) => (
                <li key={stage.id} data-reveal className="grid grid-cols-[2.75rem_1fr] gap-3" style={{ '--d': `${i * 60}ms` } as CSSProperties}>
                  <span className="vl-num grid h-10 w-10 place-items-center rounded-full text-sm font-semibold" style={{ background: 'var(--signal-soft)', color: 'oklch(0.85 0.1 255)' }}>{i + 1}</span>
                  <span>
                    <span className="flex items-center gap-2 text-lg font-semibold" style={{ fontFamily: 'var(--font-display)' }}><Icon name={ICONS[i]} size={18} /> {stage.title}</span>
                    <span className="mt-1 block leading-relaxed" style={{ color: 'var(--text-2)' }}>{stage.text}</span>
                  </span>
                </li>
              ))}
            </ol>
          </div>
          <div className="hidden lg:block" aria-hidden="true">
            <StageVisual index={index} />
            <div className="mx-auto mt-10 h-1 max-w-md overflow-hidden rounded-full" style={{ background: 'oklch(1 0 0 / 0.08)' }}>
              <div className="h-full rounded-full" style={{ width: `${progress * 100}%`, background: 'linear-gradient(90deg, var(--signal), var(--violet))' }} />
            </div>
          </div>
          <div className="lg:hidden" aria-hidden="true"><StageVisual index={5} /></div>
        </div>
      </div>
    </section>
  );
}
