import { type ButtonHTMLAttributes, type CSSProperties, Fragment, type ReactNode, useId } from 'react';

import { useAnimatedNumber, useMagnetic } from './motion';
import { cx } from './util';


export const Arrow = () => (
  <svg className="vl-arrow" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function Button({
  variant = 'primary', size, magnetic = false, className, children, ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost'; size?: 'sm'; magnetic?: boolean }) {
  const ref = useMagnetic<HTMLButtonElement>(magnetic ? 0.22 : 0);
  return (
    <button ref={magnetic ? ref : undefined} type="button" {...props}
      className={cx('vl-btn', variant === 'primary' ? 'vl-btn-primary' : 'vl-btn-ghost', size === 'sm' && 'vl-btn-sm', className)}>
      {children}
    </button>
  );
}

export function LinkButton({
  href, variant = 'primary', size, magnetic = false, className, children, onClick,
}: { href: string; variant?: 'primary' | 'ghost'; size?: 'sm'; magnetic?: boolean; className?: string; children: ReactNode; onClick?: (event: React.MouseEvent<HTMLAnchorElement>) => void }) {
  const ref = useMagnetic<HTMLAnchorElement>(magnetic ? 0.22 : 0);
  return (
    <a ref={magnetic ? ref : undefined} href={href} onClick={onClick}
      className={cx('vl-btn', variant === 'primary' ? 'vl-btn-primary' : 'vl-btn-ghost', size === 'sm' && 'vl-btn-sm', className)}>
      {children}
    </a>
  );
}

/** A heading whose words rise in one after another. Readable as plain text without JS. */
export function Words({ text, as: Tag = 'h2', className, delay = 0, id }: { text: string; as?: 'h1' | 'h2' | 'h3'; className?: string; delay?: number; id?: string }) {
  const words = text.split(' ');
  return (
    <Tag id={id} className={cx('vl-words', className)} style={{ '--d': `${delay}ms` } as CSSProperties} aria-label={text}>
      {words.map((word, index) => (
        <Fragment key={`${word}-${index}`}>
          <span aria-hidden="true" style={{ '--i': index } as CSSProperties}>{word}</span>
          {index < words.length - 1 ? ' ' : null}
        </Fragment>
      ))}
    </Tag>
  );
}

/** A number that counts towards its value. */
export function Counter({ value, format = (n: number) => Math.round(n).toLocaleString('en-IN'), duration = 800, className }: {
  value: number; format?: (n: number) => string; duration?: number; className?: string;
}) {
  const shown = useAnimatedNumber(value, duration);
  return <span className={cx('vl-num', className)}>{format(shown)}</span>;
}

export function Segmented<T extends string>({ label, value, options, onChange, size = 'md' }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void; size?: 'sm' | 'md';
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap gap-1 rounded-full p-1" style={{ background: 'var(--seg-bg, oklch(1 0 0 / 0.06))' }}>
      {options.map((option) => (
        <button key={option.value} type="button" role="radio" aria-checked={value === option.value}
          onClick={() => onChange(option.value)}
          className={cx('rounded-full font-semibold transition-colors duration-200', size === 'sm' ? 'min-h-8 px-3 text-xs' : 'min-h-10 px-4 text-sm')}
          style={value === option.value
            ? { background: 'var(--seg-on, var(--text))', color: 'var(--seg-on-ink, var(--ink-0))' }
            : { color: 'var(--seg-ink, var(--text-2))' }}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Stepper({ label, value, min, max, onChange, suffix }: {
  label: string; value: number; min: number; max: number; onChange: (value: number) => void; suffix?: string;
}) {
  const id = useId();
  return (
    <div>
      <span id={id} className="vl-label">{label}</span>
      <div className="flex items-center gap-2" role="group" aria-labelledby={id}>
        <button type="button" className="vl-btn vl-btn-ghost vl-btn-sm !min-h-10 !w-10 !px-0" aria-label={`Fewer ${label.toLowerCase()}`}
          disabled={value <= min} onClick={() => onChange(Math.max(min, value - 1))}>−</button>
        <output className="vl-num min-w-12 text-center text-lg font-semibold" aria-live="polite">{value}{suffix ? ` ${suffix}` : ''}</output>
        <button type="button" className="vl-btn vl-btn-ghost vl-btn-sm !min-h-10 !w-10 !px-0" aria-label={`More ${label.toLowerCase()}`}
          disabled={value >= max} onClick={() => onChange(Math.min(max, value + 1))}>+</button>
      </div>
    </div>
  );
}

/** A range input whose filled part tracks its value; the value is printed beside the label. */
export function Slider({ label, value, min, max, step = 1, onChange, format = (n: number) => n.toLocaleString('en-IN'), hint }: {
  label: string; value: number; min: number; max: number; step?: number; onChange: (value: number) => void;
  format?: (n: number) => string; hint?: string;
}) {
  const id = useId();
  const fill = ((value - min) / Math.max(1, max - min)) * 100;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="vl-label !mb-0">{label}</label>
        <span className="vl-num text-sm font-semibold">{format(value)}</span>
      </div>
      <input id={id} type="range" className="vl-range" min={min} max={max} step={step} value={value}
        aria-valuetext={format(value)} style={{ '--fill': `${fill}%` } as CSSProperties}
        onChange={(event) => onChange(Number(event.target.value))} />
      {hint ? <p className="vl-meta -mt-1">{hint}</p> : null}
    </div>
  );
}

/** Small line icons. Stroke only, 24px grid, inherit colour. */
const PATHS: Record<string, ReactNode> = {
  whatsapp: <path d="M4 20l1.3-3.9A8 8 0 1 1 8 19l-4 1zM9 9.5c0 3 2.5 5.5 5.5 5.5l1.3-1.3-2-1-1 .8a4 4 0 0 1-2.3-2.3l.8-1-1-2L9 9.5z" />,
  facebook: <path d="M14 8h2.5V4.5H14A3.5 3.5 0 0 0 10.5 8v2.5H8V14h2.5v6H14v-6h2.5l.5-3.5h-3V8.6c0-.3.3-.6.6-.6z" />,
  instagram: <><rect x="4" y="4" width="16" height="16" rx="4.5" /><circle cx="12" cy="12" r="3.6" /><circle cx="17" cy="7" r="0.6" /></>,
  form: <><rect x="5" y="3.5" width="14" height="17" rx="2.5" /><path d="M8.5 8h7M8.5 12h7M8.5 16h4" /></>,
  sheet: <><rect x="4" y="4" width="16" height="16" rx="2.5" /><path d="M4 9.5h16M4 14.5h16M10 4v16" /></>,
  sparkle: <path d="M12 3.5l1.8 5 5 1.8-5 1.8-1.8 5-1.8-5-5-1.8 5-1.8L12 3.5zM18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8z" />,
  bell: <path d="M6 16.5V11a6 6 0 1 1 12 0v5.5l1.5 2h-15l1.5-2zM10 20.5a2 2 0 0 0 4 0" />,
  kanban: <><rect x="3.5" y="4" width="5" height="16" rx="1.5" /><rect x="9.5" y="4" width="5" height="10" rx="1.5" /><rect x="15.5" y="4" width="5" height="13" rx="1.5" /></>,
  chart: <path d="M4 20V10M10 20V4M16 20v-7M21 20H3" />,
  users: <><circle cx="9" cy="8.5" r="3.5" /><path d="M2.5 20c.6-3.5 3.3-5.5 6.5-5.5s5.9 2 6.5 5.5M16 5.2a3.3 3.3 0 0 1 0 6.6M18.2 14.8c1.8.8 3 2.6 3.3 5.2" /></>,
  leads: <><circle cx="12" cy="8" r="4" /><path d="M4.5 20.5c1-4 4-6 7.5-6s6.5 2 7.5 6" /></>,
  dashboard: <><rect x="3.5" y="3.5" width="7.5" height="9" rx="1.5" /><rect x="13" y="3.5" width="7.5" height="5" rx="1.5" /><rect x="13" y="10.5" width="7.5" height="10" rx="1.5" /><rect x="3.5" y="14.5" width="7.5" height="6" rx="1.5" /></>,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  shield: <path d="M12 3.5l7 2.8v5.2c0 4.4-3 7.8-7 9-4-1.2-7-4.6-7-9V6.3l7-2.8z" />,
  lock: <><rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d="M8 10.5V8a4 4 0 1 1 8 0v2.5" /></>,
  key: <><circle cx="8" cy="15" r="4" /><path d="M11 12l8-8M16 7l2 2M14 9l2 2" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  rupee: <path d="M7 5h10M7 9h10M7 5c5 0 7 1.5 7 4s-2 4-6 4H7l7 7" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  copy: <><rect x="8.5" y="8.5" width="11" height="11" rx="2" /><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" /></>,
  download: <path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14" />,
  reset: <path d="M5 12a7 7 0 1 0 2.1-5M5 4.5V8h3.5" />,
  phone: <path d="M6.5 3.5h3l1.5 4-2 1.5a10 10 0 0 0 6 6l1.5-2 4 1.5v3a2 2 0 0 1-2 2A16 16 0 0 1 4.5 5.5a2 2 0 0 1 2-2z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></>,
  calendar: <><rect x="4" y="5.5" width="16" height="15" rx="2.5" /><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4" /></>,
  globe: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.5 2.5 3.5 5.5 3.5 8.5s-1 6-3.5 8.5c-2.5-2.5-3.5-5.5-3.5-8.5s1-6 3.5-8.5z" /></>,
  bolt: <path d="M13 3L5.5 13.5H12l-1 7.5 7.5-10.5H12L13 3z" />,
};

export function Icon({ name, size = 20, className, strokeWidth = 1.7 }: { name: keyof typeof PATHS | string; size?: number; className?: string; strokeWidth?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      {PATHS[name] ?? PATHS.sparkle}
    </svg>
  );
}

export const Logo = ({ className }: { className?: string }) => (
  <span className={cx('inline-flex items-center gap-2.5', className)}>
    <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="vl-logo" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="oklch(0.7 0.18 255)" />
          <stop offset="1" stopColor="oklch(0.6 0.22 292)" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill="url(#vl-logo)" />
      <path d="M9 10l7 13 7-13" fill="none" stroke="white" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="16" cy="9.5" r="1.8" fill="white" />
    </svg>
    <span className="whitespace-nowrap font-semibold tracking-tight" style={{ fontFamily: 'var(--font-display)', fontSize: '1.15rem', letterSpacing: '0.02em' }}>
      VISTAAR<span style={{ color: 'var(--text-3)', fontWeight: 500 }}> CRM</span>
    </span>
  </span>
);
