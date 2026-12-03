/**
 * Small layout pieces shared by the lead sections (components/lead/*). The same sections render
 * in the inbox's details panel and in the lead record's tabs, so each one owns its own heading
 * and spacing is left to the host: a section never pads itself.
 */
import { type ReactNode } from 'react';

import { cx } from '../ui/cx';
import { Icon, type IconName } from '../ui/icons';
import { Skeleton } from '../ui/primitives';

/** A section's heading row: a quiet title and, at the right, the one control it owns. */
export function SectionHeader({ title, meta, actions, className }: {
  title: ReactNode; meta?: ReactNode; actions?: ReactNode; className?: string;
}) {
  return (
    <div className={cx('mb-2 flex min-h-7 items-center gap-2', className)}>
      <h3 className="min-w-0 flex-1 truncate text-dense font-semibold text-fg">
        {title}
        {meta !== undefined && meta !== null ? <span className="tnum ml-1.5 font-normal text-fg-subtle">{meta}</span> : null}
      </h3>
      {actions}
    </div>
  );
}

/**
 * A property row: a label on the left and its value or control on the right, the same shape as
 * the facts list on the lead record. Hint and error sit under the control, aligned with it.
 */
export function PropRow({ label, htmlFor, children, hint, error }: {
  label: string; htmlFor?: string; children: ReactNode; hint?: ReactNode; error?: string | null;
}) {
  // Spacing units rather than px, so the label column grows with the desktop type scale.
  const labelClass = 'w-26 shrink-0 text-meta text-fg-subtle';
  return (
    <div className="py-1">
      <div className="flex min-h-9 items-center gap-3">
        {htmlFor ? <label htmlFor={htmlFor} className={labelClass}>{label}</label> : <span className={labelClass}>{label}</span>}
        <div className="min-w-0 flex-1 sm:max-w-80">{children}</div>
      </div>
      {hint || error ? (
        // The label's w-26 plus the row's gap-3, so hint and error start under the control.
        <div className="pl-29">
          {hint ? <p className="mt-1 text-meta text-fg-subtle">{hint}</p> : null}
          {error ? <InlineError>{error}</InlineError> : null}
        </div>
      ) : null}
    </div>
  );
}

/** An inline failure under the control that caused it. `alert` mirrors whether it was announced before. */
export function InlineError({ children, alert = true, className }: { children: ReactNode; alert?: boolean; className?: string }) {
  return (
    <p role={alert ? 'alert' : undefined} className={cx('mt-1.5 flex items-start gap-1 text-meta text-negative', className)}>
      <Icon name="alertCircle" size={13} className="mt-[2px] shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** Loading rows shaped like the list they stand in for. */
export function SkeletonRows({ label, rows = 2, className }: { label: string; rows?: number; className?: string }) {
  return (
    <div role="status" aria-label={label} className={cx('space-y-2.5', className)}>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="space-y-1.5">
          <Skeleton className="h-3 rounded" style={{ width: `${88 - index * 18}%` }} />
          <Skeleton className="h-2.5 w-24 rounded" />
        </div>
      ))}
    </div>
  );
}

/** A one-line empty state: what is missing and what to do about it, without a hero tile. */
export function QuietEmpty({ icon, children }: { icon?: IconName; children: ReactNode }) {
  return (
    <p className="flex items-center gap-1.5 text-meta text-fg-subtle">
      {icon ? <Icon name={icon} size={13} className="shrink-0" /> : null}
      <span>{children}</span>
    </p>
  );
}

/**
 * A native checkbox drawn as a switch. It stays a real `<input type="checkbox">` - role, label,
 * keyboard and change events are the browser's own - with the visible track beside it.
 */
export function SwitchCheckbox({ checked, disabled, onChange, label, ariaLabel }: {
  checked: boolean; disabled?: boolean; onChange: () => void; label: ReactNode; ariaLabel?: string;
}) {
  return (
    <label className="inline-flex cursor-pointer select-none items-center gap-2 text-meta font-medium text-fg-muted has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60 max-sm:min-h-10">
      <span className="relative inline-flex shrink-0">
        <input type="checkbox" checked={checked} disabled={disabled} onChange={onChange} aria-label={ariaLabel}
          className="peer absolute inset-0 m-0 h-full w-full cursor-[inherit] appearance-none opacity-0" />
        <span aria-hidden="true"
          className="pointer-events-none inline-flex h-5 w-9 items-center rounded-full bg-line-strong p-0.5 transition-colors duration-200 peer-checked:bg-brand-solid peer-focus-visible:shadow-[0_0_0_3px_var(--brand-soft)] peer-checked:[&>span]:translate-x-4">
          <span className="h-4 w-4 rounded-full bg-fg-on-solid shadow-[var(--shadow-1)] transition-transform duration-200 ease-crm" />
        </span>
      </span>
      {label}
    </label>
  );
}

/** One section inside the panel's stacked column. Empty sections (rendered nothing) collapse. */
export function Pane({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('px-4 py-3.5 empty:hidden', className)}>{children}</div>;
}

/**
 * A collapsed group of sections on a phone. `<details>`/`<summary>`, so the open state, the role
 * and the keyboard behaviour are the element's own and it is findable by in-page search.
 */
export function Disclosure({ title, hint, defaultOpen = false, children }: {
  title: string; hint?: ReactNode; defaultOpen?: boolean; children: ReactNode;
}) {
  return (
    <details open={defaultOpen} className="group overflow-hidden rounded-panel border border-line bg-surface">
      <summary className="focus-inset flex min-h-12 cursor-pointer list-none items-center gap-2 px-4 hover:bg-surface-hover [&::-webkit-details-marker]:hidden">
        <span className="flex-1 text-dense font-semibold text-fg">{title}</span>
        {hint ? <span className="tnum truncate text-meta text-fg-subtle">{hint}</span> : null}
        <Icon name="chevronDown" size={15} className="shrink-0 text-fg-subtle transition-transform duration-150 group-open:rotate-180" />
      </summary>
      <div className="divide-y divide-line border-t border-line">{children}</div>
    </details>
  );
}
