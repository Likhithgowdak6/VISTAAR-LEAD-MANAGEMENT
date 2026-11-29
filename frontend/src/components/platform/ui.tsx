/**
 * The platform admin's visual vocabulary, built on the app's own iOS-style tokens (system greys,
 * system blue, large radii) so the operator dashboard reads as the same product, in light and dark.
 *
 * Contrast: body text is slate-900 / slate-100, secondary text slate-600 / slate-400 (both clear
 * 4.5:1 on their panels). Filled buttons use blue-700, not the brighter system blue, because white
 * on #007aff is only 4:1. Status is never colour alone - every pill carries a word.
 */
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';

import {
  btnSecondary,
  card,
  cx,
  focusRing,
  formatCount,
  headingText,
  mutedText,
  planTone,
} from './kit';

const TONES = {
  good: 'bg-green-50 text-green-800 ring-green-600/20 dark:bg-green-900/40 dark:text-green-300 dark:ring-green-400/20',
  warn: 'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-900/40 dark:text-amber-300 dark:ring-amber-400/20',
  danger: 'bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-900/40 dark:text-red-300 dark:ring-red-400/20',
  info: 'bg-blue-50 text-blue-800 ring-blue-600/20 dark:bg-blue-900/40 dark:text-blue-300 dark:ring-blue-400/20',
  neutral: 'bg-slate-100 text-slate-700 ring-slate-500/20 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-400/20',
  basic: 'bg-teal-50 text-teal-800 ring-teal-600/20 dark:bg-teal-900/40 dark:text-teal-300 dark:ring-teal-400/20',
  mid: 'bg-indigo-50 text-indigo-700 ring-indigo-600/20 dark:bg-indigo-900/40 dark:text-indigo-300 dark:ring-indigo-400/20',
  max: 'bg-purple-50 text-purple-700 ring-purple-600/20 dark:bg-purple-900/40 dark:text-purple-300 dark:ring-purple-400/20',
} as const;

export type Tone = keyof typeof TONES;

export const Pill = ({ tone = 'neutral', children, title }: { tone?: Tone; children: ReactNode; title?: string }) => (
  <span title={title} className={cx('inline-flex max-w-full shrink-0 items-center gap-1 truncate whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', TONES[tone])}>
    {children}
  </span>
);

export const PlanBadge = ({ plan, name }: { plan: string; name?: string }) => (
  <Pill tone={planTone(plan)} title={plan === 'basic' || plan === 'mid' || plan === 'max' ? undefined : 'Legacy plan - keeps full access until migrated'}>
    {name ?? (plan.charAt(0).toUpperCase() + plan.slice(1))}
  </Pill>
);

export const SubscriptionBadge = ({ status, expiringSoon, daysLeft }: { status: string; expiringSoon?: boolean; daysLeft?: number | null }) => {
  if (status === 'expired') return <Pill tone="danger">Expired</Pill>;
  if (status === 'active' && expiringSoon) return <Pill tone="warn">{daysLeft === 0 ? 'Ends today' : `Ends in ${daysLeft}d`}</Pill>;
  if (status === 'active') return <Pill tone="good">Active</Pill>;
  return <Pill tone="neutral">No paid term</Pill>;
};

const ATTENTION: Record<string, { label: string; tone: Tone }> = {
  expired: { label: 'Expired', tone: 'danger' },
  expiring: { label: 'Renewal due', tone: 'warn' },
  channel: { label: 'Channel down', tone: 'danger' },
  request: { label: 'Plan request', tone: 'info' },
  ai_limit: { label: 'AI near limit', tone: 'warn' },
  over_seats: { label: 'Over seats', tone: 'warn' },
};

export const AttentionPills = ({ items }: { items: string[] }) => (
  <span className="flex flex-wrap gap-1">
    {items.map((item) => (
      <Pill key={item} tone={ATTENTION[item]?.tone ?? 'neutral'}>{ATTENTION[item]?.label ?? item}</Pill>
    ))}
  </span>
);

// --------------------------------------------------------------------------------------------
// Layout pieces
// --------------------------------------------------------------------------------------------

export const Section = ({
  title,
  description,
  actions,
  children,
  id,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  id?: string;
}) => (
  <section id={id} aria-labelledby={id ? `${id}-title` : undefined} className={cx(card, 'scroll-mt-24 p-4 sm:p-5')}>
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 id={id ? `${id}-title` : undefined} className={cx('text-base font-semibold', headingText)}>{title}</h2>
        {description ? <p className={cx('mt-1', mutedText)}>{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
    {children}
  </section>
);

export const Skeleton = ({ className = 'h-4 w-full' }: { className?: string }) => (
  <span aria-hidden="true" className={cx('block animate-pulse rounded-lg bg-slate-200/80 dark:bg-slate-800', className)} />
);

export const LoadingRows = ({ rows = 5 }: { rows?: number }) => (
  <div role="status" aria-label="Loading" className="space-y-3 py-2">
    {Array.from({ length: rows }, (_, index) => <Skeleton key={index} className="h-10 w-full" />)}
  </div>
);

export const ErrorState = ({ message, onRetry }: { message: string; onRetry?: () => void }) => (
  <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
    <span>{message}</span>
    {onRetry ? <button type="button" className={btnSecondary} onClick={onRetry}>Try again</button> : null}
  </div>
);

export const EmptyState = ({ title, body, action }: { title: string; body?: ReactNode; action?: ReactNode }) => (
  <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-slate-300 px-4 py-10 text-center dark:border-slate-700">
    <p className={cx('text-sm font-semibold', headingText)}>{title}</p>
    {body ? <p className={cx('max-w-md', mutedText)}>{body}</p> : null}
    {action}
  </div>
);

export const Notice = ({ tone = 'info', children }: { tone?: 'info' | 'good' | 'warn' | 'danger'; children: ReactNode }) => (
  <div
    role={tone === 'danger' ? 'alert' : 'status'}
    className={cx('rounded-xl p-3 text-sm ring-1 ring-inset', TONES[tone])}
  >
    {children}
  </div>
);

export const DefinitionHint = ({ children }: { children: ReactNode }) => {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-flex">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-label="What does this number mean?"
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
        className={cx('inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-xs font-bold text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800', focusRing)}
      >
        ?
      </button>
      {open ? (
        <span id={id} role="note" className="absolute left-0 top-7 z-30 w-64 rounded-xl bg-slate-900 p-3 text-xs font-normal leading-relaxed text-white shadow-lg dark:bg-slate-700">
          {children}
        </span>
      ) : null}
    </span>
  );
};

// --------------------------------------------------------------------------------------------
// Tri-state control: the access editor's core
// --------------------------------------------------------------------------------------------

export interface TriOption<T extends string> {
  value: T;
  label: string;
  tone: 'neutral' | 'good' | 'danger';
}

/**
 * Inherit / Unlock / Lock (or Inherit / Permit / Deny) as ONE radio group.
 *
 * A real radiogroup rather than three buttons: one Tab stop, arrow keys move and select, and a
 * screen reader announces "Unlock, 2 of 3, selected". `inheritedHint` is announced with the
 * group, so somebody choosing Inherit hears what Inherit currently means.
 */
export function TriState<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  inheritedHint,
  size = 'md',
}: {
  label: string;
  value: T;
  options: TriOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  inheritedHint?: string;
  size?: 'sm' | 'md';
}) {
  const hintId = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const index = Math.max(0, options.findIndex((option) => option.value === value));

  const move = (event: KeyboardEvent<HTMLButtonElement>, current: number) => {
    const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!delta) return;
    event.preventDefault();
    const next = (current + delta + options.length) % options.length;
    onChange(options[next].value);
    refs.current[next]?.focus();
  };

  const selectedTone = (tone: TriOption<T>['tone']) =>
    tone === 'good'
      ? 'bg-green-700 text-white shadow-sm dark:bg-green-600'
      : tone === 'danger'
        ? 'bg-red-700 text-white shadow-sm dark:bg-red-600'
        : 'bg-white text-slate-900 shadow-sm dark:bg-slate-600 dark:text-white';

  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-describedby={inheritedHint ? hintId : undefined}
      aria-disabled={disabled || undefined}
      className={cx('relative grid w-full grid-cols-3 rounded-xl bg-slate-100 p-0.5 sm:inline-grid sm:w-auto dark:bg-slate-800', disabled && 'opacity-60')}
    >
      {inheritedHint ? <span id={hintId} className="sr-only">{inheritedHint}</span> : null}
      {options.map((option, position) => {
        const selected = position === index;
        return (
          <button
            key={option.value}
            ref={(node) => {
              refs.current[position] = node;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => move(event, position)}
            className={cx(
              'cursor-pointer rounded-[0.6rem] font-semibold transition-[background-color,color,box-shadow] duration-150',
              // 44px on touch screens, a denser 36px where there is a pointer.
              size === 'sm' ? 'min-h-[2rem] px-2 text-xs' : 'min-h-[2.75rem] px-3 text-sm sm:min-h-[2.25rem]',
              selected ? selectedTone(option.tone) : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100',
              focusRing,
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

// --------------------------------------------------------------------------------------------
// Dialog
// --------------------------------------------------------------------------------------------

/**
 * A modal for "review before save". Focus moves in on open and back to the opener on close;
 * Escape closes; Tab is kept inside. On a phone it rises from the bottom as a sheet.
 */
export const Dialog = ({
  title,
  onClose,
  children,
  footer,
  wide = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) => {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const focusables = () => Array.from(panel?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ) ?? []);
    (focusables()[0] ?? panel)?.focus();
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      opener?.focus?.();
    };
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div aria-hidden="true" className="absolute inset-0 animate-fade-in bg-black/40 backdrop-blur-[2px]" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cx(
          card,
          'relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-b-none animate-slide-up sm:rounded-2xl',
          wide ? 'sm:max-w-3xl' : 'sm:max-w-lg',
        )}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <h2 id={titleId} className={cx('text-base font-semibold', headingText)}>{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className={cx('inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800', focusRing)}>
            <svg viewBox="0 0 24 24" aria-hidden="true" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
        {footer ? <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-slate-800">{footer}</div> : null}
      </div>
    </div>
  );
};

/** A meter for "used of allowed". The number is always printed beside it - the bar is decoration. */
export const UsageMeter = ({ used, limit, label }: { used: number; limit: number | null | undefined; label: string }) => {
  const pct = typeof limit === 'number' && limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : null;
  const tone = pct === null ? 'bg-slate-400' : pct >= 100 ? 'bg-red-600' : pct >= 80 ? 'bg-amber-500' : 'bg-blue-600';
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-semibold text-slate-700 dark:text-slate-300">{label}</span>
        <span className="tabular-nums text-slate-600 dark:text-slate-400">
          {formatCount(used)} / {typeof limit === 'number' ? formatCount(limit) : 'no limit'}
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800" aria-hidden="true">
        <div className={cx('h-full rounded-full transition-[width] duration-500', tone)} style={{ width: `${pct ?? 0}%` }} />
      </div>
    </div>
  );
};
