/**
 * Billing's local scaffolding: the dialog frame its own modals share, the tab bar, skeleton rows
 * and the inline messages. Presentation only - every billing screen keeps its own data, its own
 * `useBillingModalFocus` keyboard handling and its own `role="dialog"` root.
 *
 * WHY BILLING DOES NOT USE THE crm `Dialog` PRIMITIVE. Billing dialogs nest - an invoice opens
 * its edit form, its payment ledger opens a reversal confirmation - and `useBillingModalFocus`
 * owns that stack: Escape closes only the topmost dialog, and never one with money in flight.
 * The primitive installs its own Escape handler, which would close the whole stack at once. So
 * the frame below matches the primitive's look (scrim, raised panel, hairline header and footer)
 * and leaves the behaviour where it was.
 *
 * PHONES. The root keeps `data-mobile-sheet-backdrop`, which anchors the panel to the bottom edge
 * and hides the tab bar while a sheet is up; the panel draws the sheet shape with tokens.
 */
import { type KeyboardEvent, type ReactNode } from 'react';

import { cx } from '../ui/cx';
import { Icon, type IconName } from '../ui/icons';
import { IconButton, Skeleton } from '../ui/primitives';

/** The fixed root. Add a z-index: `z-50` invoice, `z-[60]` forms opened over it. */
export const OVERLAY_ROOT =
  'crm fixed inset-0 flex items-center justify-center bg-transparent p-4 focus-visible:outline-none sm:p-6';

/** The dimmed layer behind the panel. Decorative: give it `aria-hidden`. */
export const SCRIM = 'anim-fade absolute inset-0 bg-overlay';

/**
 * The panel. Add a desktop width in spacing units such as `lg:max-w-168` (672px on the base
 * scale), so it grows with the desktop scale in tokens.css; below `lg` it is a full-width sheet.
 */
export const PANEL =
  'anim-pop relative flex max-h-[calc(100dvh-3rem)] w-full flex-col overflow-hidden rounded-panel border border-line bg-surface-raised text-fg shadow-[var(--shadow-3)] max-lg:max-h-[calc(100dvh-2rem)] max-lg:rounded-b-none max-lg:rounded-t-sheet max-lg:border-x-0 max-lg:border-b-0';

export const PANEL_BODY = 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5';

export const PANEL_FOOTER =
  'flex flex-wrap items-center justify-end gap-2 border-t border-line bg-surface-sunken/50 px-4 py-3 sm:px-5 max-lg:pb-[max(0.75rem,env(safe-area-inset-bottom))]';

/** Control height on phones: 40px touch targets without making desktop controls chunky. */
export const TOUCH = 'max-sm:h-10';

/** The same, for an `Input` with an icon and a `Select`, whose class lands on a wrapper. */
export const INPUT_TOUCH = 'max-sm:[&_input]:h-10';
export const SELECT_TOUCH = 'max-sm:[&_select]:h-10';

/** Native radios and checkboxes in the brand colour. */
export const NATIVE_CHECK = 'h-4 w-4 shrink-0 accent-brand-solid';

/** The header of a billing dialog: a title, anything that qualifies it, and the close control. */
export function DialogHeader({ title, titleClassName, children, onClose, closeDisabled }: {
  title: ReactNode;
  titleClassName?: string;
  children?: ReactNode;
  onClose: () => void;
  closeDisabled?: boolean;
}) {
  return (
    <header className="flex shrink-0 items-start gap-3 border-b border-line px-4 py-3.5 sm:px-5">
      <div className="min-w-0 flex-1">
        <h3 className={cx('truncate text-heading font-semibold text-fg', titleClassName)}>{title}</h3>
        {children}
      </div>
      <IconButton icon="x" label="Close" size="sm" onClick={onClose} disabled={closeDisabled}
        className="-mr-1 max-sm:h-10 max-sm:w-10" />
    </header>
  );
}

type MessageTone = 'negative' | 'positive' | 'caution' | 'neutral';

const MESSAGE: Record<MessageTone, { box: string; icon: IconName; iconClass: string }> = {
  negative: { box: 'bg-negative-soft', icon: 'alertCircle', iconClass: 'text-negative' },
  positive: { box: 'bg-positive-soft', icon: 'checkCircle', iconClass: 'text-positive' },
  caution: { box: 'bg-caution-soft', icon: 'alert', iconClass: 'text-caution' },
  neutral: { box: 'bg-surface-sunken', icon: 'info', iconClass: 'text-fg-muted' },
};

/**
 * A short message in a tinted box. The caller sets `role` (`alert` for failures, `status` for
 * confirmations) exactly where the screen did before, because tests and screen readers rely on it.
 */
export function Message({ tone, role, children, className, compact = false }: {
  tone: MessageTone;
  role?: 'alert' | 'status';
  children: ReactNode;
  className?: string;
  compact?: boolean;
}) {
  const style = MESSAGE[tone];
  return (
    <div role={role}
      className={cx('flex items-start gap-2 rounded-card border border-line text-fg', compact ? 'px-2.5 py-2 text-meta' : 'px-3 py-2.5 text-dense', style.box, className)}>
      <Icon name={style.icon} size={compact ? 14 : 16} className={cx('mt-px shrink-0', style.iconClass)} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** Placeholder rows shaped like a billing list: a number, a name line, and an amount at the right. */
export function SkeletonRows({ rows = 4, label }: { rows?: number; label: string }) {
  return (
    <div aria-busy="true" className="divide-y divide-line">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} aria-hidden="true" className="flex h-12 items-center gap-4 px-4" style={{ opacity: 1 - index * 0.15 }}>
          <Skeleton className="h-3 w-24 rounded" />
          <Skeleton className="h-3 rounded" style={{ width: `${30 - index * 4}%` }} />
          <Skeleton className="ml-auto h-3 w-16 rounded" />
        </div>
      ))}
    </div>
  );
}

export interface BillingTabOption<T extends string> {
  value: T;
  label: string;
  icon: IconName;
}

/** An underline tab bar. Arrow keys move between tabs. */
export function BillingTabs<T extends string>({ label, value, tabs, onChange }: {
  label: string; value: T; tabs: BillingTabOption<T>[]; onChange: (next: T) => void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const index = tabs.findIndex((tab) => tab.value === value);
    const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
    onChange(next.value);
    requestAnimationFrame(() => document.getElementById(`billing-tab-${next.value}`)?.focus());
  };

  return (
    <div role="tablist" aria-label={label} onKeyDown={onKeyDown}
      className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line">
      {tabs.map((tab) => {
        const selected = tab.value === value;
        return (
          <button key={tab.value} type="button" role="tab" id={`billing-tab-${tab.value}`} aria-selected={selected}
            tabIndex={selected ? 0 : -1} onClick={() => onChange(tab.value)}
            className={cx('relative inline-flex h-10 shrink-0 items-center gap-1.5 px-2 text-dense transition-colors duration-100',
              selected ? 'font-medium text-fg' : 'text-fg-muted hover:text-fg')}>
            <Icon name={tab.icon} size={14} className={selected ? 'text-brand' : 'text-fg-subtle'} />
            {tab.label}
            {selected ? <span className="absolute inset-x-1.5 bottom-0 h-[2px] rounded-full bg-brand" aria-hidden="true" /> : null}
          </button>
        );
      })}
    </div>
  );
}

/** A titled block inside a dialog: a hairline above, a small heading, an optional action. */
export function DialogSection({ title, action, children, className }: {
  title: string; action?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <section className={cx('border-t border-line pt-4', className)}>
      <div className="mb-2 flex min-h-7 items-center justify-between gap-2">
        <h4 className="text-dense font-semibold text-fg">{title}</h4>
        {action}
      </div>
      {children}
    </section>
  );
}
