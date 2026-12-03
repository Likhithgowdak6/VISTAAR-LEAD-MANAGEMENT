/**
 * The Settings vocabulary: a titled panel, a label-left/control-right row, an inline save state,
 * a tinted callout and a collapsible panel. Local to Settings (and the venue screens that share
 * its form idiom) because the shared primitives have `Section` and `ErrorState` but nothing for
 * the calmer "Saved." / "Meta reported a problem" lines these screens need to say out loud.
 *
 * Status is never colour alone: every tone carries an icon and a sentence.
 */
import { type AriaRole, type DetailsHTMLAttributes, type ReactNode, useId } from 'react';

import { cx } from '../ui/cx';
import { Icon, type IconName } from '../ui/icons';
import { Skeleton } from '../ui/primitives';

/** Control height on phones: 40px touch targets without making desktop controls chunky. */
export const TOUCH = 'max-sm:h-10';
/** The same for the crm `Select`, whose class lands on a wrapper around the native control. */
export const SELECT_TOUCH = 'max-sm:[&_select]:h-10';

/** Horizontal padding shared by every panel body, header and footer, so edges line up. */
export const PAD = 'px-4 sm:px-5';

/** A native checkbox in the brand colour (kept native where a form reads it through FormData). */
export const NATIVE_CHECK = 'h-4 w-4 shrink-0 cursor-pointer accent-brand-solid';

/** A link styled as a secondary button. */
export const LINK_BUTTON =
  'pressable inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-ctl border border-line-strong bg-surface px-3 ' +
  'text-dense font-medium text-fg shadow-[var(--shadow-1)] hover:bg-surface-hover max-sm:h-10';

/** A titled settings panel. Its heading names the region, so it is reachable by landmark. */
export function SettingsPanel({ id, title, description, actions, children, className }: {
  id?: string; title: ReactNode; description?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string;
}) {
  const headingId = useId();
  return (
    <section id={id} aria-labelledby={headingId}
      className={cx('scroll-mt-6 overflow-hidden rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]', className)}>
      <header className={cx('flex flex-wrap items-start gap-x-3 gap-y-2 py-3.5', PAD, children ? 'border-b border-line' : null)}>
        <div className="min-w-0 flex-1 basis-60">
          <h2 id={headingId} className="text-body font-semibold text-fg">{title}</h2>
          {description ? <p className="mt-0.5 text-dense text-fg-muted">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-1.5">{actions}</div> : null}
      </header>
      {children}
    </section>
  );
}

/**
 * A panel that opens on demand: a native <details>, so components that load only once opened
 * keep their `onToggle` behaviour exactly.
 */
export function DisclosurePanel({ id, title, description, icon, onToggle, children }: {
  id?: string; title: ReactNode; description?: ReactNode; icon?: IconName;
  onToggle?: DetailsHTMLAttributes<HTMLDetailsElement>['onToggle']; children: ReactNode;
}) {
  return (
    <details id={id} onToggle={onToggle}
      className="group scroll-mt-6 overflow-hidden rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]">
      <summary className={cx('flex min-h-14 cursor-pointer list-none items-center gap-3 py-3 transition-colors duration-150 hover:bg-surface-hover',
        '[&::-webkit-details-marker]:hidden', PAD)}>
        {icon ? (
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-ctl bg-surface-sunken text-fg-muted ring-1 ring-inset ring-line">
            <Icon name={icon} size={15} />
          </span>
        ) : null}
        <span className="min-w-0 flex-1">
          <span className="block text-body font-semibold text-fg">{title}</span>
          {description ? <span className="mt-0.5 block text-dense text-fg-muted">{description}</span> : null}
        </span>
        <Icon name="chevronDown" size={16} className="shrink-0 text-fg-subtle transition-transform duration-200 group-open:rotate-180" />
      </summary>
      <div className="border-t border-line">{children}</div>
    </details>
  );
}

/** Label and helper on the left, the control on the right; stacked on phones. */
export function SettingRow({ label, htmlFor, labelId, hint, children, className }: {
  label: ReactNode; htmlFor?: string; labelId?: string; hint?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <div className={cx('grid gap-x-8 gap-y-2.5 py-4 md:grid-cols-[minmax(0,calc(var(--spacing)*56))_minmax(0,1fr)]', PAD, className)}>
      <div className="min-w-0">
        {htmlFor
          ? <label htmlFor={htmlFor} id={labelId} className="text-dense font-medium text-fg">{label}</label>
          : <p id={labelId} className="text-dense font-medium text-fg">{label}</p>}
        {hint ? <div className="mt-1 text-meta text-fg-muted">{hint}</div> : null}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** The action bar at the foot of a panel: save state on the left, buttons on the right. */
export function PanelFooter({ status, children }: { status?: ReactNode; children?: ReactNode }) {
  return (
    <footer className={cx('flex flex-wrap items-center justify-end gap-x-3 gap-y-2 border-t border-line bg-surface-sunken/50 py-3', PAD)}>
      {status ? <div className="mr-auto min-w-0 basis-full sm:basis-auto">{status}</div> : null}
      {children ? <div className="flex flex-wrap items-center justify-end gap-2">{children}</div> : null}
    </footer>
  );
}

type LineTone = 'positive' | 'negative' | 'neutral' | 'caution';
const LINE_TONE: Record<LineTone, { text: string; icon: IconName }> = {
  positive: { text: 'text-positive', icon: 'checkCircle' },
  negative: { text: 'text-negative', icon: 'alertCircle' },
  caution: { text: 'text-caution', icon: 'alert' },
  neutral: { text: 'text-fg-muted', icon: 'info' },
};

/** One line of save state: "Saved.", a refusal, a call status. */
export function StatusLine({ tone, role, children, className }: {
  tone: LineTone; role?: AriaRole; children: ReactNode; className?: string;
}) {
  const style = LINE_TONE[tone];
  return (
    <p role={role} className={cx('flex items-start gap-1.5 text-dense', style.text, className)}>
      <Icon name={style.icon} size={15} className="mt-0.5 shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

type CalloutTone = 'caution' | 'negative' | 'notice' | 'neutral';
const CALLOUT_TONE: Record<CalloutTone, { box: string; icon: string; glyph: IconName }> = {
  caution: { box: 'bg-caution-soft', icon: 'text-caution', glyph: 'alert' },
  negative: { box: 'bg-negative-soft', icon: 'text-negative', glyph: 'alertCircle' },
  notice: { box: 'bg-notice-soft', icon: 'text-notice', glyph: 'info' },
  neutral: { box: 'bg-surface-sunken ring-1 ring-inset ring-line', icon: 'text-fg-muted', glyph: 'info' },
};

/** A tinted box inside a panel, for a problem or a standing condition worth reading. */
export function Callout({ tone, title, children, actions, role, icon }: {
  tone: CalloutTone; title?: ReactNode; children?: ReactNode; actions?: ReactNode; role?: AriaRole; icon?: IconName;
}) {
  const style = CALLOUT_TONE[tone];
  return (
    <div role={role} className={cx('flex gap-3 rounded-card px-3.5 py-3', style.box)}>
      <Icon name={icon ?? style.glyph} size={16} className={cx('mt-0.5 shrink-0', style.icon)} />
      <div className="min-w-0 flex-1 text-dense">
        {title ? <p className="font-medium text-fg">{title}</p> : null}
        {children ? <div className={cx('space-y-1 text-fg-muted', title ? 'mt-0.5' : null)}>{children}</div> : null}
        {actions ? <div className="mt-2.5 flex flex-wrap gap-2">{actions}</div> : null}
      </div>
    </div>
  );
}

/** Skeleton rows shaped like settings rows, with the loading words for screen readers. */
export function SettingsSkeleton({ label, rows = 2 }: { label: string; rows?: number }) {
  return (
    <div role="status" className="divide-y divide-line">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className={cx('grid gap-3 py-4 md:grid-cols-[calc(var(--spacing)*56)_1fr]', PAD)} style={{ opacity: 1 - index * 0.15 }}>
          <div className="space-y-1.5">
            <Skeleton className="h-3 w-28 rounded" />
            <Skeleton className="h-2.5 w-40 rounded" />
          </div>
          <Skeleton className="h-8 w-full rounded-ctl" />
        </div>
      ))}
    </div>
  );
}
