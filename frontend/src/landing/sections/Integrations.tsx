/**
 * The CRM at the centre of what it connects to. Choosing a node explains what it does, why it
 * matters, how it is priced and whether it is available today. Planned integrations sit on the
 * outer ring, dimmed and labelled.
 */
import { type CSSProperties, useRef, useState } from 'react';

import { INTEGRATIONS } from '../content';
import { useInView, useReducedMotion } from '../motion';
import { useLanding } from '../store';
import { Words } from '../ui';

const live = INTEGRATIONS.filter((i) => i.status === 'available');
const planned = INTEGRATIONS.filter((i) => i.status === 'upcoming');

const position = (index: number, count: number, rx: number, ry: number, offset = -90) => {
  const angle = ((offset + (360 / count) * index) * Math.PI) / 180;
  return { x: 50 + rx * Math.cos(angle), y: 50 + ry * Math.sin(angle) };
};

export default function Integrations() {
  const [selected, setSelected] = useState(INTEGRATIONS[0].id);
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref);
  const reduced = useReducedMotion();
  const current = INTEGRATIONS.find((i) => i.id === selected)!;
  const catalog = useLanding((s) => s.catalog);
  const nodes = [
    ...live.map((item, index) => ({ item, ...position(index, live.length, 34, 34) })),
    ...planned.map((item, index) => ({ item, ...position(index, planned.length, 47, 47, 45) })),
  ];

  return (
    <section id="integrations" data-tone="dark" className="vl-section vl-grain relative overflow-hidden" aria-labelledby="integrations-title">
      <div className="vl-wrap grid grid-cols-1 items-center gap-12 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
        <div ref={ref} data-play={inView ? 'on' : 'off'} className="relative mx-auto aspect-square w-full max-w-[34rem]" data-reveal>
          <svg viewBox="0 0 100 100" className="absolute inset-0 h-full w-full" aria-hidden="true">
            <circle cx="50" cy="50" r="34" fill="none" stroke="var(--line)" strokeWidth="0.3" />
            <circle cx="50" cy="50" r="47" fill="none" stroke="var(--line)" strokeWidth="0.25" strokeDasharray="0.6 1.4" />
            {nodes.map(({ item, x, y }) => (
              <line key={item.id} x1="50" y1="50" x2={x} y2={y}
                stroke={item.id === selected ? item.color : 'oklch(0.68 0.185 255)'} strokeWidth={item.id === selected ? 0.5 : 0.2}
                opacity={item.status === 'upcoming' ? 0.25 : item.id === selected ? 1 : 0.45}
                strokeDasharray={item.status === 'upcoming' ? '0.8 1.2' : undefined}
                className={item.id === selected && !reduced ? 'vl-dash' : undefined} style={{ transition: 'stroke 0.4s, opacity 0.4s' }} />
            ))}
          </svg>
          {/* The core */}
          <div className="absolute left-1/2 top-1/2 grid h-[24%] w-[24%] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-[28%]"
            style={{ background: 'linear-gradient(135deg, oklch(0.62 0.19 258), oklch(0.55 0.22 292))', boxShadow: '0 0 0 10px oklch(0.68 0.185 255 / 0.08), 0 30px 80px -20px oklch(0.6 0.2 270 / 0.8)' }}>
            <span className="text-center text-[0.7rem] font-bold leading-tight tracking-wide sm:text-sm" style={{ fontFamily: 'var(--font-display)' }}>VISTAAR<br />CRM</span>
          </div>
          <ul aria-label="Integrations">
            {nodes.map(({ item, x, y }) => (
              <li key={item.id} className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${x}%`, top: `${y}%` }}>
                <button type="button" onClick={() => setSelected(item.id)} aria-pressed={selected === item.id}
                  aria-label={`${item.name}${item.status === 'upcoming' ? ' (planned)' : ''}`}
                  className="grid h-12 w-12 place-items-center rounded-2xl text-[0.62rem] font-bold transition-[transform,box-shadow,background-color] duration-300 hover:scale-110 sm:h-14 sm:w-14 sm:text-[0.7rem]"
                  style={{
                    background: selected === item.id ? item.color : 'oklch(0.21 0.03 268)',
                    color: selected === item.id ? 'oklch(0.15 0.02 268)' : item.status === 'upcoming' ? 'var(--text-3)' : 'var(--text)',
                    border: `1px ${item.status === 'upcoming' ? 'dashed' : 'solid'} ${selected === item.id ? 'transparent' : 'var(--line-strong)'}`,
                    boxShadow: selected === item.id ? `0 0 0 6px color-mix(in oklch, ${item.color} 25%, transparent), 0 14px 30px -10px ${item.color}` : 'none',
                    animation: reduced ? undefined : `vl-float ${5 + (item.name.length % 4)}s ease-in-out ${item.name.length * 0.13}s infinite`,
                  } as CSSProperties}>
                  {item.short}
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <Words as="h2" id="integrations-title" text="Plugged into where your customers already are." className="vl-display vl-h2" />
          <p className="vl-lede mt-5" data-reveal>Choose any node. Solid ones work today; dashed ones are planned and not available yet.</p>
          <div key={current.id} className="vl-panel vl-pop mt-8 p-6" aria-live="polite">
            <div className="flex flex-wrap items-center gap-3">
              <span className="grid h-11 w-11 place-items-center rounded-xl text-[0.7rem] font-bold" style={{ background: current.color, color: 'oklch(0.15 0.02 268)' }}>{current.short}</span>
              <h3 className="vl-display vl-h3">{current.name}</h3>
              <span className="vl-app-chip" style={{ background: current.status === 'available' ? 'oklch(0.84 0.15 165 / 0.15)' : 'oklch(1 0 0 / 0.08)', color: current.status === 'available' ? 'var(--mint)' : 'var(--text-2)' }}>
                {current.status === 'available' ? 'Available now' : 'Planned'}
              </span>
            </div>
            <dl className="mt-5 grid grid-cols-1 gap-4">
              <div><dt className="vl-meta font-semibold">What it does</dt><dd className="mt-1" style={{ color: 'var(--text)' }}>{current.what}</dd></div>
              <div><dt className="vl-meta font-semibold">Why it matters</dt><dd className="mt-1" style={{ color: 'var(--text-2)' }}>{current.benefit}</dd></div>
              <div><dt className="vl-meta font-semibold">Plans</dt><dd className="mt-1" style={{ color: 'var(--text-2)' }}>{current.status !== 'available' ? 'Not available yet'
                : current.feature === null ? 'Every plan'
                  : catalog.plans.filter((p) => p.features.includes(current.feature!)).map((p) => p.name).join(', ') || 'On request'}</dd></div>
            </dl>
          </div>
        </div>
      </div>
    </section>
  );
}
