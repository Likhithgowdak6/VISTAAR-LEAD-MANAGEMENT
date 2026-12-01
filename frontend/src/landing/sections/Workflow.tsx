/**
 * How a lead moves through the CRM, told by scrolling: the section pins, and one lead card in the
 * middle becomes each stage in turn. Six stages, genuinely in order, so they are numbered.
 * Phones get the same six stages as a plain sequence.
 */
import { type CSSProperties, useRef } from 'react';

import LeadStory from './LeadStory';

import { WORKFLOW } from '../content';
import { useScrollProgress } from '../motion';
import { Icon, Words } from '../ui';

const ICONS = ['globe', 'leads', 'whatsapp', 'bell', 'kanban', 'chart'];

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
            <LeadStory index={index} />
            <div className="mx-auto mt-10 h-1 max-w-md overflow-hidden rounded-full" style={{ background: 'oklch(1 0 0 / 0.08)' }}>
              <div className="h-full rounded-full" style={{ width: `${progress * 100}%`, background: 'linear-gradient(90deg, var(--signal), var(--violet))' }} />
            </div>
          </div>
          <div className="lg:hidden" aria-hidden="true"><LeadStory index={5} /></div>
        </div>
      </div>
    </section>
  );
}
