/**
 * The Aiware Os component vocabulary. One shape, one control height, one focus ring, one set of
 * states (default, hover, focus, active, disabled, loading) for everything a person clicks.
 */
import {
  type ButtonHTMLAttributes, type CSSProperties, forwardRef, type InputHTMLAttributes, type ReactNode,
  type SelectHTMLAttributes, type TextareaHTMLAttributes, useEffect, useId, useLayoutEffect, useRef, useState,
} from 'react';
import { createPortal } from 'react-dom';

import { cx, hueFor, initials } from './cx';
import { Icon, type IconName } from './icons';

/**
 * A pixel length that keeps pace with the desktop "medium" scale (`--icon-scale`, tokens.css):
 * exactly `px` on phones and tablets, 6.25% more from 1024px and 12.5% more from 1440px - the
 * same steps as Tailwind's `--spacing`. Used for the numeric widths callers pass to overlays.
 */
const scaledPx = (px: number) => `calc(${px}px * var(--icon-scale, 1))`;

// ---------------------------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------------------------

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'quiet';
type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';

const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-brand-solid text-fg-on-solid hover:bg-brand-solid-hover shadow-[var(--shadow-1),inset_0_1px_0_oklch(1_0_0/0.14)]',
  secondary: 'bg-surface text-fg border border-line-strong hover:bg-surface-hover shadow-[var(--shadow-1)]',
  ghost: 'text-fg-muted hover:bg-surface-hover hover:text-fg',
  quiet: 'text-fg hover:bg-surface-hover',
  danger: 'bg-negative text-fg-on-solid hover:opacity-90 shadow-[var(--shadow-1)]',
};
const BUTTON_SIZE: Record<ButtonSize, string> = {
  xs: 'h-6 gap-1 px-2 text-meta',
  sm: 'h-7 gap-1.5 px-2.5 text-dense',
  md: 'h-8 gap-1.5 px-3 text-dense',
  lg: 'h-10 gap-2 px-4 text-body',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconName;
  iconRight?: IconName;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon, iconRight, loading = false, className, children, disabled, type = 'button', ...rest }, ref,
) {
  return (
    <button ref={ref} type={type} disabled={disabled || loading} aria-busy={loading || undefined}
      className={cx('pressable inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-ctl font-medium',
        'disabled:cursor-not-allowed disabled:opacity-50', BUTTON_VARIANT[variant], BUTTON_SIZE[size], className)}
      {...rest}>
      {loading ? <Spinner size={size === 'lg' ? 16 : 14} /> : icon ? <Icon name={icon} size={size === 'lg' ? 16 : 15} /> : null}
      {children}
      {iconRight ? <Icon name={iconRight} size={14} className="opacity-70" /> : null}
    </button>
  );
});

/** A square icon button. `label` is required: it is the accessible name and the tooltip. */
export const IconButton = forwardRef<HTMLButtonElement, Omit<ButtonProps, 'children' | 'icon'> & { icon: IconName; label: string; active?: boolean }>(
  function IconButton({ icon, label, size = 'md', variant = 'ghost', active = false, className, ...rest }, ref) {
    const box = { xs: 'h-6 w-6', sm: 'h-7 w-7', md: 'h-8 w-8', lg: 'h-10 w-10' }[size];
    return (
      <button ref={ref} type="button" aria-label={label} title={label} aria-pressed={active || undefined}
        className={cx('pressable inline-grid shrink-0 place-items-center rounded-ctl disabled:cursor-not-allowed disabled:opacity-50',
          BUTTON_VARIANT[variant], active && 'bg-surface-active text-fg', box, className)} {...rest}>
        <Icon name={icon} size={size === 'lg' ? 18 : 16} />
      </button>
    );
  },
);

export function Spinner({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cx('shrink-0', className)}
      style={{ width: scaledPx(size), height: scaledPx(size), animation: 'crm-spin 0.8s linear infinite' }}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

// ---------------------------------------------------------------------------------------------
// Form controls - labels are always real labels, never placeholders.
// ---------------------------------------------------------------------------------------------

const CONTROL = 'w-full rounded-ctl border border-line-strong bg-surface text-dense text-fg shadow-[var(--shadow-1)] transition-[border-color,box-shadow] duration-150 hover:border-[color-mix(in_oklch,var(--line-strong),var(--fg)_15%)] focus:border-brand focus:shadow-[0_0_0_3px_var(--brand-soft)] disabled:cursor-not-allowed disabled:opacity-60 aria-[invalid=true]:border-negative';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { icon?: IconName }>(function Input(
  { icon, className, ...rest }, ref,
) {
  if (!icon) return <input ref={ref} className={cx(CONTROL, 'h-8 px-2.5', className)} {...rest} />;
  return (
    <span className={cx('relative block', className)}>
      <Icon name={icon} size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-subtle" />
      <input ref={ref} className={cx(CONTROL, 'h-8 pl-8 pr-2.5')} {...rest} />
    </span>
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={cx(CONTROL, 'min-h-20 px-2.5 py-2 leading-relaxed', className)} {...rest} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...rest }, ref) {
  return (
    <span className={cx('relative block', className)}>
      <select ref={ref} className={cx(CONTROL, 'h-8 appearance-none pl-2.5 pr-8')} {...rest}>{children}</select>
      <Icon name="chevronsUpDown" size={14} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-fg-subtle" />
    </span>
  );
});

export function Field({ label, hint, error, children, htmlFor, optional }: {
  label: string; hint?: ReactNode; error?: string | null; children: ReactNode; htmlFor?: string; optional?: boolean;
}) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={htmlFor} className="text-meta font-medium text-fg-muted">
        {label}{optional ? <span className="font-normal text-fg-subtle"> (optional)</span> : null}
      </label>
      {children}
      {error ? <p role="alert" className="flex items-center gap-1 text-meta text-negative"><Icon name="alertCircle" size={13} />{error}</p>
        : hint ? <p className="text-meta text-fg-subtle">{hint}</p> : null}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled, size = 'md' }: {
  checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean; size?: 'sm' | 'md';
}) {
  const w = size === 'sm' ? 'h-4 w-7' : 'h-5 w-9';
  const knob = size === 'sm' ? 'h-3 w-3' : 'h-4 w-4';
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
      className={cx('relative inline-flex shrink-0 items-center rounded-full p-0.5 transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-50',
        w, checked ? 'bg-brand-solid' : 'bg-line-strong')}>
      <span className={cx('rounded-full bg-white shadow-[0_1px_2px_oklch(0_0_0/0.25)] transition-transform duration-200 ease-crm', knob)}
        style={{ transform: checked ? `translateX(calc(var(--spacing) * ${size === 'sm' ? 3 : 4}))` : 'none' }} />
    </button>
  );
}

export function Checkbox({ checked, indeterminate = false, onChange, label }: {
  checked: boolean; indeterminate?: boolean; onChange: (next: boolean) => void; label: string;
}) {
  return (
    <button type="button" role="checkbox" aria-checked={indeterminate ? 'mixed' : checked} aria-label={label}
      onClick={(event) => { event.stopPropagation(); onChange(!checked); }}
      className={cx('grid h-4 w-4 shrink-0 place-items-center rounded-[4px] border transition-colors duration-150',
        checked || indeterminate ? 'border-brand-solid bg-brand-solid text-fg-on-solid' : 'border-line-strong bg-surface hover:border-fg-subtle')}>
      {indeterminate ? <Icon name="minus" size={11} strokeWidth={3} /> : checked ? <Icon name="check" size={11} strokeWidth={3} /> : null}
    </button>
  );
}

// ---------------------------------------------------------------------------------------------
// Status vocabulary
// ---------------------------------------------------------------------------------------------

export type Tone = 'neutral' | 'brand' | 'positive' | 'caution' | 'negative' | 'notice' | 'ai' | 'wa' | 'ig';
const TONE: Record<Tone, string> = {
  neutral: 'bg-surface-sunken text-fg-muted ring-1 ring-inset ring-line',
  brand: 'bg-brand-soft text-brand-fg',
  positive: 'bg-positive-soft text-positive',
  caution: 'bg-caution-soft text-caution',
  negative: 'bg-negative-soft text-negative',
  notice: 'bg-notice-soft text-notice',
  ai: 'bg-ai-soft text-ai',
  wa: 'bg-wa-soft text-wa',
  ig: 'bg-ig-soft text-ig',
};

export function Pill({ tone = 'neutral', icon, children, className, title }: {
  tone?: Tone; icon?: IconName; children: ReactNode; className?: string; title?: string;
}) {
  return (
    <span title={title} className={cx('inline-flex h-5 max-w-full shrink-0 items-center gap-1 whitespace-nowrap rounded-[5px] px-1.5 text-caption font-medium', TONE[tone], className)}>
      {icon ? <Icon name={icon} size={11} strokeWidth={2} /> : null}
      <span className="truncate">{children}</span>
    </span>
  );
}

/** A small coloured dot with a word beside it: status is never colour alone. */
export function StatusDot({ color, label, pulse = false }: { color: string; label?: ReactNode; pulse?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cx('h-1.5 w-1.5 shrink-0 rounded-full', pulse && 'live-dot')} style={{ background: color }} aria-hidden="true" />
      {label ? <span className="truncate">{label}</span> : null}
    </span>
  );
}

/**
 * A lead's stage, with where it sits in the pipeline: a short segmented bar under the name says
 * "third of six" at a glance, without opening the board.
 */
export function StageMark({ name, index, total, color }: { name: string; index: number; total: number; color: string }) {
  const segments = Math.max(1, Math.min(total, 8));
  const reached = total > 0 ? Math.round(((index + 1) / total) * segments) : 0;
  return (
    <span className="inline-flex min-w-0 flex-col gap-1" title={total ? `${name} · stage ${index + 1} of ${total}` : name}>
      <span className="inline-flex min-w-0 items-center gap-1.5 text-dense text-fg">
        <span className="h-2 w-2 shrink-0 rounded-[3px]" style={{ background: color }} aria-hidden="true" />
        <span className="truncate">{name}</span>
      </span>
      {total > 1 ? (
        <span className="flex gap-[2px]" aria-hidden="true">
          {Array.from({ length: segments }, (_, i) => (
            <span key={i} className="h-[3px] w-3 rounded-full" style={{ background: i < reached ? color : 'var(--line)' }} />
          ))}
        </span>
      ) : null}
    </span>
  );
}

export function Avatar({ name, size = 24, src, className, ring = false }: { name?: string | null; size?: number; src?: string | null; className?: string; ring?: boolean }) {
  const hue = hueFor(name ?? '?');
  const style: CSSProperties = {
    // Scaled with icons (`--icon-scale`, tokens.css) so avatars keep pace with the desktop type scale.
    width: `calc(${size}px * var(--icon-scale, 1))`, height: `calc(${size}px * var(--icon-scale, 1))`,
    fontSize: `calc(${Math.max(9, Math.round(size * 0.4))}px * var(--icon-scale, 1))`,
    background: `oklch(0.9 0.05 ${hue})`, color: `oklch(0.38 0.09 ${hue})`,
  };
  return (
    <span className={cx('inline-grid shrink-0 place-items-center overflow-hidden rounded-full font-semibold tracking-tight', ring && 'ring-2 ring-surface', className)}
      style={style} aria-hidden="true">
      {src ? <img src={src} alt="" className="h-full w-full object-cover" /> : initials(name) || <Icon name="user" size={Math.round(size * 0.55)} />}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="inline-grid h-4.5 min-w-4.5 place-items-center rounded-[4px] border border-line-strong bg-surface px-1 font-ui text-caption font-medium text-fg-subtle shadow-[0_1px_0_var(--line)] lg:text-caption">{children}</kbd>;
}

export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return <span className={cx('skeleton block', className)} style={style} aria-hidden="true" />;
}

// ---------------------------------------------------------------------------------------------
// Segmented control - a small set of mutually exclusive views
// ---------------------------------------------------------------------------------------------

export function Segmented<T extends string>({ value, onChange, options, label, size = 'md' }: {
  value: T; onChange: (next: T) => void; label: string; size?: 'sm' | 'md';
  options: { value: T; label: string; icon?: IconName; count?: number }[];
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-[7px] bg-surface-sunken p-0.5 ring-1 ring-inset ring-line">
      {options.map((option) => {
        const on = option.value === value;
        return (
          <button key={option.value} type="button" role="radio" aria-checked={on} onClick={() => onChange(option.value)}
            title={option.icon && !option.label ? option.value : undefined}
            className={cx('inline-flex items-center gap-1.5 rounded-[5px] font-medium transition-[background-color,color,box-shadow] duration-150',
              size === 'sm' ? 'h-6 px-2 text-meta' : 'h-7 px-2.5 text-dense',
              on ? 'bg-surface text-fg shadow-[var(--shadow-1),0_0_0_1px_var(--line)]' : 'text-fg-muted hover:text-fg')}>
            {option.icon ? <Icon name={option.icon} size={14} /> : null}
            {option.label}
            {typeof option.count === 'number' ? <span className="tnum text-fg-subtle">{option.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Overlays: menu, dialog, side sheet, tooltip
// ---------------------------------------------------------------------------------------------

function useDismiss(open: boolean, onClose: () => void, refs: React.RefObject<HTMLElement | null>[]) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } };
    const onPointer = (event: PointerEvent) => {
      if (refs.every((ref) => !ref.current?.contains(event.target as Node))) onClose();
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer, true);
    return () => { document.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', onPointer, true); };
  }, [open, onClose, refs]);
}

export interface MenuItem {
  /** Tells apart items whose labels match. Defaults to the label. */
  id?: string;
  label: string;
  icon?: IconName;
  hint?: ReactNode;
  /** A second, quieter line explaining the option. */
  description?: string;
  /** A colour square in place of an icon (stages, tags). */
  swatch?: string;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  /** A number at the end of the row, shown whether or not the item is checked. */
  count?: number;
  /** Lets a long label run onto more lines instead of being cut off. */
  wrap?: boolean;
  /** Leaves the menu open after choosing, for actions such as a retry. */
  keepOpen?: boolean;
  onSelect: () => void;
}

/** A button that opens a list of actions. Arrow keys move, Enter selects, Escape closes. */
export function Menu({ trigger, items, align = 'start', label, width = 220, sections }: {
  trigger: (props: { open: boolean; toggle: () => void; ref: React.RefObject<HTMLButtonElement | null>; 'aria-expanded': boolean; 'aria-haspopup': 'menu' }) => ReactNode;
  items?: MenuItem[]; sections?: { title?: string; items: MenuItem[] }[]; align?: 'start' | 'end'; label: string; width?: number;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);
  useDismiss(open, close, [triggerRef, menuRef]);
  const groups = sections ?? [{ items: items ?? [] }];
  const itemCount = groups.reduce((total, group) => total + group.items.length, 0);

  // The menu lives in a top-level layer, placed from its trigger, so no `overflow: hidden` parent
  // (the side rail, a rounded card, a scrolling table) can clip it. It opens below the trigger, or
  // above when there is more room there (the account menu at the foot of the rail), and is kept
  // inside the window either way.
  useLayoutEffect(() => {
    if (!open) return undefined;
    const measure = () => {
      const trigger = triggerRef.current?.getBoundingClientRect();
      const menu = menuRef.current;
      if (!trigger || !menu) return;
      const gap = 6;
      const edge = 8;
      const { offsetWidth: w, offsetHeight: h } = menu;
      const below = window.innerHeight - trigger.bottom - gap - edge;
      const above = trigger.top - gap - edge;
      const up = h > below && above > below;
      const top = up ? Math.max(edge, trigger.top - gap - h) : Math.min(trigger.bottom + gap, Math.max(edge, window.innerHeight - edge - h));
      const preferred = align === 'end' ? trigger.right - w : trigger.left;
      const left = Math.min(Math.max(edge, preferred), Math.max(edge, window.innerWidth - edge - w));
      // Written straight to the element: position is presentation only, and this runs before paint.
      menu.style.top = `${top}px`;
      menu.style.left = `${left}px`;
      menu.style.setProperty('--origin', `${up ? 'bottom' : 'top'} ${align === 'end' ? 'right' : 'left'}`);
      menu.style.visibility = 'visible';
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); };
  }, [open, align, itemCount]);

  useEffect(() => {
    if (open) requestAnimationFrame(() => menuRef.current?.querySelector<HTMLButtonElement>('[role=menuitem]:not(:disabled), [role=menuitemcheckbox]:not(:disabled)')?.focus());
  }, [open]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    const buttons = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role^=menuitem]:not(:disabled)') ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown') { event.preventDefault(); buttons[(index + 1) % buttons.length]?.focus(); }
    if (event.key === 'ArrowUp') { event.preventDefault(); buttons[(index - 1 + buttons.length) % buttons.length]?.focus(); }
    if (event.key === 'Tab') close();
  };

  return (
    <span className="relative inline-flex">
      {trigger({ open, toggle: () => setOpen((v) => !v), ref: triggerRef, 'aria-expanded': open, 'aria-haspopup': 'menu' })}
      {open ? createPortal(
        <div ref={menuRef} role="menu" aria-label={label} onKeyDown={onKeyDown}
          className="crm anim-pop fixed z-[75] max-h-[min(calc(100dvh-16px),30rem)] overflow-x-hidden overflow-y-auto overscroll-contain rounded-card border border-line bg-surface-raised p-1 text-fg shadow-[var(--shadow-3)]"
          // Hidden until the layout effect above has placed it, so it never flashes at 0,0.
          style={{ width: scaledPx(width), maxWidth: 'calc(100vw - 16px)', top: 0, left: 0, visibility: 'hidden' } as CSSProperties}>
          {groups.map((group, g) => (
            <div key={g} className={cx(g > 0 && 'mt-1 border-t border-line pt-1')}>
              {group.title ? <p className="px-2 pb-1 pt-1.5 text-caption font-medium text-fg-subtle">{group.title}</p> : null}
              {group.items.map((item) => (
                <button key={item.id ?? item.label} type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                  aria-checked={item.checked} disabled={item.disabled}
                  onClick={() => { if (!item.keepOpen) close(); item.onSelect(); if (!item.keepOpen) triggerRef.current?.focus(); }}
                  className={cx('focus-inset flex w-full items-center gap-2 rounded-[5px] px-2 text-left text-dense transition-colors duration-100 disabled:opacity-50',
                    item.wrap ? 'min-h-8 py-1.5' : item.description ? 'py-1.5' : 'h-8',
                    item.danger ? 'text-negative hover:bg-negative-soft focus-visible:bg-negative-soft' : 'text-fg hover:bg-surface-hover focus-visible:bg-surface-hover')}>
                  {item.icon ? <Icon name={item.icon} size={15} className={item.danger ? '' : 'text-fg-subtle'} /> : null}
                  {item.swatch ? <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: item.swatch }} aria-hidden="true" /> : null}
                  <span className="min-w-0 flex-1">
                    <span className={cx('block', item.wrap ? 'whitespace-normal wrap-anywhere leading-snug' : 'truncate')}>{item.label}</span>
                    {item.description ? <span className="block text-meta leading-snug text-fg-subtle">{item.description}</span> : null}
                  </span>
                  {item.count === undefined ? null : <span className="tnum shrink-0 text-meta text-fg-subtle">{item.count}</span>}
                  {item.checked ? <Icon name="check" size={14} className="text-brand" /> : item.hint ? <span className="text-meta text-fg-subtle">{item.hint}</span> : null}
                </button>
              ))}
            </div>
          ))}
        </div>,
        document.body,
      ) : null}
    </span>
  );
}

function useFocusTrap(open: boolean, ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement as HTMLElement | null;
    const node = ref.current;
    requestAnimationFrame(() => {
      const target = node?.querySelector<HTMLElement>('[data-autofocus]') ?? node?.querySelector<HTMLElement>('input, textarea, select, button:not([data-close])');
      target?.focus();
    });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !node) return;
      const focusable = [...node.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')];
      if (!focusable.length) return;
      const first = focusable[0]; const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); previous?.focus?.(); };
  }, [open, ref]);
}

/** A focused task over the page. Escape and the backdrop close it; focus is trapped and restored. */
export function Dialog({ open, onClose, title, description, children, footer, width = 520 }: {
  open: boolean; onClose: () => void; title: string; description?: ReactNode; children: ReactNode; footer?: ReactNode; width?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useFocusTrap(open, ref);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="crm fixed inset-0 z-[60] grid grid-rows-[minmax(0,1fr)] place-items-center bg-transparent p-4 pt-[max(1rem,var(--m-safe-top))] pb-[max(1rem,var(--m-safe-bottom))]" role="presentation">
      <div className="anim-fade absolute inset-0 bg-overlay" onClick={onClose} aria-hidden="true" />
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="anim-pop relative flex max-h-full w-full flex-col overflow-hidden rounded-panel border border-line bg-surface-raised shadow-[var(--shadow-3)]"
        style={{ maxWidth: scaledPx(width) }}>
        <header className="flex items-start gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-heading font-semibold text-fg">{title}</h2>
            {description ? <p className="mt-0.5 text-dense text-fg-muted">{description}</p> : null}
          </div>
          <IconButton icon="x" label="Close" size="sm" onClick={onClose} data-close />
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer ? <footer className="flex items-center justify-end gap-2 border-t border-line bg-surface-sunken/50 px-5 py-3">{footer}</footer> : null}
      </div>
    </div>,
    document.body,
  );
}

/** A panel that slides in from the right, keeping the page behind it in view. */
export function Sheet({ open, onClose, label, children, width = 560, modal = true }: {
  open: boolean; onClose: () => void; label: string; children: ReactNode; width?: number; modal?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(open && modal, ref);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !(event.target as HTMLElement)?.closest?.('[role=menu],[role=dialog][aria-modal=true]:not([data-sheet])')) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="crm fixed inset-0 z-[50] bg-transparent" role="presentation">
      {modal ? <div className="anim-fade absolute inset-0 bg-overlay" onClick={onClose} aria-hidden="true" /> : null}
      <div ref={ref} role="dialog" aria-modal={modal} aria-label={label} data-sheet
        className="anim-sheet-right absolute inset-y-0 right-0 flex w-full flex-col border-l border-line bg-surface shadow-[var(--shadow-3)]"
        style={{ maxWidth: scaledPx(width) }}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** A label on hover or keyboard focus, after a short delay. */
export function Tooltip({ label, children, side = 'top' }: { label: ReactNode; children: ReactNode; side?: 'top' | 'right' | 'bottom' }) {
  const [shown, setShown] = useState(false);
  const timer = useRef<number>(0);
  const show = () => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setShown(true), 350); };
  const hide = () => { window.clearTimeout(timer.current); setShown(false); };
  const position = { top: 'bottom-full left-1/2 mb-1.5 -translate-x-1/2', bottom: 'top-full left-1/2 mt-1.5 -translate-x-1/2', right: 'left-full top-1/2 ml-2 -translate-y-1/2' }[side];
  return (
    <span className="relative inline-flex" onPointerEnter={show} onPointerLeave={hide} onPointerDown={hide} onFocus={(event) => { if ((event.target as HTMLElement).matches?.(':focus-visible')) show(); }} onBlur={hide}>
      {children}
      {shown ? (
        <span role="tooltip" className={cx('anim-fade pointer-events-none absolute z-[80] whitespace-nowrap rounded-[5px] bg-fg px-2 py-1 text-meta font-medium text-surface shadow-[var(--shadow-2)]', position)}>
          {label}
        </span>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------------------------
// Empty, error and section scaffolding
// ---------------------------------------------------------------------------------------------

/** An empty state that says what to do next, not "no data". */
export function EmptyState({ icon = 'inbox', title, body, actions, compact = false }: {
  icon?: IconName; title: string; body?: ReactNode; actions?: ReactNode; compact?: boolean;
}) {
  return (
    <div className={cx('mx-auto flex max-w-96 flex-col items-center text-center', compact ? 'py-8' : 'py-16')}>
      <span className="relative mb-4 grid h-12 w-12 place-items-center rounded-[14px] bg-surface text-fg-muted shadow-[var(--shadow-2),inset_0_0_0_1px_var(--line)]">
        <Icon name={icon} size={20} />
      </span>
      <p className="text-body font-semibold text-fg">{title}</p>
      {body ? <p className="mt-1 text-dense text-fg-muted">{body}</p> : null}
      {actions ? <div className="mt-4 flex flex-wrap justify-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex items-start gap-3 rounded-card border border-line bg-negative-soft px-4 py-3 text-dense">
      <Icon name="alertCircle" size={16} className="mt-0.5 text-negative" />
      <p className="min-w-0 flex-1 text-fg">{message}</p>
      {onRetry ? <Button size="sm" variant="secondary" icon="refresh" onClick={onRetry}>Try again</Button> : null}
    </div>
  );
}

/** A titled region of a page. */
export function Section({ title, description, actions, children, className }: {
  title: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <section className={cx('rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]', className)}>
      <header className="flex min-h-11 items-center gap-3 border-b border-line px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <h2 className="text-dense font-semibold text-fg">{title}</h2>
          {description ? <p className="text-meta text-fg-subtle">{description}</p> : null}
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}
