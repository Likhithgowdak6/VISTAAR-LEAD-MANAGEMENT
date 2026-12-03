/**
 * Shared scaffolding for the workspace admin screens (stages & tags, team & accounts): the page
 * header, the underline tab bar, skeleton rows and the inline notice. Presentation only; every
 * screen keeps its own data and behaviour.
 */
import { type KeyboardEvent, type ReactNode } from 'react';

import { cx } from '../ui/cx';
import { Icon, type IconName } from '../ui/icons';
import { IconButton, Skeleton } from '../ui/primitives';

/** Page padding and reading width shared by the admin screens. */
export function AdminPage({ title, count, description, actions, tabs, children, width = 'narrow' }: {
  title: ReactNode;
  count?: number | null;
  description?: ReactNode;
  actions?: ReactNode;
  tabs?: ReactNode;
  children: ReactNode;
  /** `narrow` for short lists and forms, `wide` for tables. */
  width?: 'narrow' | 'wide';
}) {
  return (
    <div className={cx('mx-auto w-full px-4 py-5 sm:px-6 sm:py-6 lg:px-8', width === 'wide' ? 'max-w-5xl xl:max-w-6xl' : 'max-w-3xl xl:max-w-4xl')}>
      <header className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="flex min-w-0 items-baseline gap-2 text-title font-semibold tracking-[-0.01em] text-fg">
            {title}
            {typeof count === 'number' ? <span className="tnum text-dense font-normal text-fg-subtle">{count}</span> : null}
          </h1>
          {description ? <p className="mt-0.5 max-w-2xl text-dense text-fg-muted">{description}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </header>
      {tabs ? <div className="mt-4">{tabs}</div> : null}
      <div className="mt-5">{children}</div>
    </div>
  );
}

export interface AdminTab<T extends string> {
  value: T;
  label: string;
  icon: IconName;
}

const tabId = (id: string, value: string) => `${id}-tab-${value}`;
const panelId = (id: string, value: string) => `${id}-panel-${value}`;

/** An underline tab bar, the same idiom as the lead detail sections. Arrow keys move between tabs. */
export function AdminTabs<T extends string>({ id, label, value, tabs, onChange }: {
  id: string; label: string; value: T; tabs: AdminTab<T>[]; onChange: (next: T) => void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const index = tabs.findIndex((tab) => tab.value === value);
    const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
    onChange(next.value);
    requestAnimationFrame(() => document.getElementById(tabId(id, next.value))?.focus());
  };

  return (
    <div role="tablist" aria-label={label} onKeyDown={onKeyDown}
      className="no-scrollbar flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line">
      {tabs.map((tab) => {
        const selected = tab.value === value;
        return (
          <button key={tab.value} type="button" role="tab" id={tabId(id, tab.value)} aria-selected={selected}
            aria-controls={panelId(id, tab.value)} tabIndex={selected ? 0 : -1} onClick={() => onChange(tab.value)}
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

/**
 * The panel under the tab bar. `tabless` drops the tabpanel semantics when no tab strip is shown
 * (a caller who can open only one half), while keeping the same element in the tree, so the page
 * inside is not remounted when the strip appears once permissions load.
 */
export function AdminTabPanel({ id, value, children, tabless = false }: {
  id: string; value: string; children: ReactNode; tabless?: boolean;
}) {
  return (
    <div
      role={tabless ? undefined : 'tabpanel'}
      id={tabless ? undefined : panelId(id, value)}
      aria-labelledby={tabless ? undefined : tabId(id, value)}
      className="focus-visible:outline-none"
    >
      {children}
    </div>
  );
}

/** Placeholder rows shaped like the list that is loading: a swatch or avatar, a name, a meta line. */
export function ListSkeleton({ rows = 3, avatar = false, label }: { rows?: number; avatar?: boolean; label: string }) {
  return (
    <div aria-busy="true" className="divide-y divide-line">
      <span role="status" className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} aria-hidden="true" className="flex h-12 items-center gap-3 px-4">
          {avatar ? <Skeleton className="h-7 w-7 rounded-full" /> : <Skeleton className="h-2.5 w-2.5 rounded-[3px]" />}
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton className="h-3 rounded" style={{ width: `${38 - index * 6}%` }} />
            {avatar ? <Skeleton className="h-2.5 rounded" style={{ width: `${26 - index * 4}%` }} /> : null}
          </div>
          <Skeleton className="h-6 w-16 rounded-ctl" />
        </div>
      ))}
    </div>
  );
}

/** A quiet, dismissible line of feedback above the content. */
export function InlineNotice({ children, onDismiss, icon = 'info' }: { children: ReactNode; onDismiss?: () => void; icon?: IconName }) {
  return (
    <div className="anim-rise flex items-start gap-3 rounded-card border border-line bg-surface-sunken px-3 py-2.5">
      <Icon name={icon} size={16} className="mt-0.5 shrink-0 text-fg-muted" />
      <div className="min-w-0 flex-1">{children}</div>
      {onDismiss ? <IconButton icon="x" label="Dismiss" size="sm" onClick={onDismiss} className="-my-0.5 max-sm:h-10 max-sm:w-10" /> : null}
    </div>
  );
}

/** Row actions grow to a 40px touch target on phones without making desktop rows chunky. */
export const TOUCH = 'max-sm:h-10';
