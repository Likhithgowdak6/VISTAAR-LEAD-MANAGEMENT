/**
 * The command palette (Ctrl/Cmd+K): find a lead, jump to any screen the person can open, or run
 * an action, without leaving the keyboard.
 *
 * Leads come from the existing server search (`listConversations` with `search`), eight at a time
 * and debounced - the browser never loads the whole lead list. Pages and actions are filtered by
 * the destinations AppShell already limited to this person's permissions and plan.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { listConversations } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { TEXT_SIZES, useTextSize } from '../../lib/textSize';
import { cx } from '../ui/cx';
import { Icon, type IconName } from '../ui/icons';
import { Avatar, Kbd, Spinner } from '../ui/primitives';
import type { WorkspaceDestination, WorkspaceView } from './navigation';

type ThemePreference = 'light' | 'dark' | 'system';

interface Item {
  id: string;
  group: 'Recent' | 'Leads' | 'Go to' | 'Actions';
  label: string;
  detail?: string;
  icon?: IconName;
  avatar?: string;
  hint?: ReactNode;
  run: () => void;
}

const RECENT_KEY = 'vistaar-palette-recent';
type Recent = { kind: 'lead'; id: string; label: string } | { kind: 'page'; id: string; label: string };

function readRecent(): Recent[] {
  try { return (JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as Recent[]).slice(0, 5); } catch { return []; }
}
function remember(entry: Recent) {
  try {
    const next = [entry, ...readRecent().filter((r) => !(r.kind === entry.kind && r.id === entry.id))].slice(0, 5);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch { /* Storage is optional. */ }
}

/** Shows the matched part of a label in the foreground colour. */
function Highlight({ text, term }: { text: string; term: string }) {
  if (!term) return <>{text}</>;
  const at = text.toLowerCase().indexOf(term.toLowerCase());
  if (at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<mark className="bg-transparent font-semibold text-fg">{text.slice(at, at + term.length)}</mark>{text.slice(at + term.length)}</>;
}

export function CommandPalette({
  destinations, canReadConversations, onDismiss, onNavigate, onOpenLead, onCreateLead, onTheme, theme, onSignOut,
}: {
  destinations: WorkspaceDestination[];
  canReadConversations: boolean;
  onDismiss: () => void;
  onNavigate: (view: WorkspaceView) => void;
  onOpenLead: (id: string) => void;
  onCreateLead?: () => void;
  onTheme?: (preference: ThemePreference) => void;
  theme?: ThemePreference;
  onSignOut?: () => void;
}) {
  const { authedRequest } = useAuth();
  const [textSize, setTextSize] = useTextSize();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const [leads, setLeads] = useState<{ term: string; rows: { id: string; label: string; detail?: string }[]; failed?: boolean } | null>(null);
  const [recent] = useState(readRecent);
  const term = query.trim();
  const searching = canReadConversations && term.length >= 2 && leads?.term !== term;

  useEffect(() => { input.current?.focus(); }, []);

  useEffect(() => {
    if (!canReadConversations || term.length < 2) return undefined;
    let current = true;
    const timer = window.setTimeout(async () => {
      try {
        const response = await authedRequest((token) => listConversations({ token, kind: 'lead', search: term, limit: 8 }));
        if (!current) return;
        setLeads({
          term,
          rows: (response.data ?? []).filter((lead) => lead.kind !== 'owner_assistant').map((lead) => ({
            id: lead.id, label: lead.displayName || 'Unnamed lead',
            detail: lead.lastMessagePreview ?? undefined,
          })),
        });
      } catch {
        if (current) setLeads({ term, rows: [], failed: true });
      }
    }, 200);
    return () => { current = false; window.clearTimeout(timer); };
  }, [authedRequest, canReadConversations, term]);

  const close = (then?: () => void) => { onDismiss(); then?.(); };

  const items = useMemo<Item[]>(() => {
    const lower = term.toLowerCase();
    const matches = (text: string) => !lower || text.toLowerCase().includes(lower);
    const out: Item[] = [];

    if (!term) {
      for (const entry of recent) {
        if (entry.kind === 'lead') {
          out.push({ id: `recent-lead-${entry.id}`, group: 'Recent', label: entry.label, avatar: entry.label,
            run: () => close(() => onOpenLead(entry.id)) });
        } else {
          const destination = destinations.find((d) => d.view === entry.id);
          if (destination) out.push({ id: `recent-page-${entry.id}`, group: 'Recent', label: destination.label, icon: destination.icon,
            run: () => close(() => onNavigate(destination.view)) });
        }
      }
    }

    if (leads && leads.term === term) {
      for (const lead of leads.rows) {
        out.push({ id: `lead-${lead.id}`, group: 'Leads', label: lead.label, detail: lead.detail, avatar: lead.label,
          run: () => { remember({ kind: 'lead', id: lead.id, label: lead.label }); close(() => onOpenLead(lead.id)); } });
      }
    }

    for (const destination of destinations) {
      if (!matches(`${destination.label} ${destination.keywords ?? ''}`)) continue;
      out.push({ id: `page-${destination.view}`, group: 'Go to', label: destination.label, detail: destination.hint, icon: destination.icon,
        run: () => { remember({ kind: 'page', id: destination.view, label: destination.label }); close(() => onNavigate(destination.view)); } });
    }

    const actions: Item[] = [];
    if (onCreateLead) actions.push({ id: 'new-lead', group: 'Actions', label: 'Create a lead', icon: 'userPlus', run: () => close(onCreateLead) });
    for (const { value, label } of TEXT_SIZES) {
      if (value === textSize) continue;
      actions.push({ id: `text-size-${value}`, group: 'Actions', label: `Text size: ${label}`, icon: 'type', run: () => close(() => setTextSize(value)) });
    }
    if (onTheme) {
      for (const value of ['light', 'dark', 'system'] as const) {
        if (value === theme) continue;
        actions.push({ id: `theme-${value}`, group: 'Actions', label: value === 'system' ? 'Match system theme' : `Switch to ${value} theme`,
          icon: value === 'dark' ? 'moon' : value === 'light' ? 'sun' : 'monitor', run: () => close(() => onTheme(value)) });
      }
    }
    if (onSignOut) actions.push({ id: 'sign-out', group: 'Actions', label: 'Sign out', icon: 'logOut', run: () => close(onSignOut) });
    out.push(...actions.filter((action) => matches(action.label)));
    return out;
    // `close` is stable for this render's purposes; the palette unmounts when it runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term, leads, destinations, recent, onCreateLead, onTheme, theme, textSize, setTextSize, onSignOut, onNavigate, onOpenLead]);

  const active = Math.min(selected, Math.max(0, items.length - 1));

  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setSelected((active + 1) % Math.max(1, items.length)); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setSelected((active - 1 + items.length) % Math.max(1, items.length)); }
    else if (event.key === 'Enter') { event.preventDefault(); items[active]?.run(); }
    else if (event.key === 'Escape') { event.preventDefault(); onDismiss(); }
  };

  let lastGroup = '';
  return createPortal(
    <div className="crm fixed inset-0 z-[60] bg-transparent" role="presentation">
      <div className="anim-fade absolute inset-0 bg-overlay" onClick={() => onDismiss()} aria-hidden="true" />
      <div role="dialog" aria-modal="true" aria-label="Search and commands"
        className="anim-pop absolute left-1/2 top-[12vh] w-[min(calc(var(--spacing)*160),calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-panel border border-line bg-surface-raised shadow-[var(--shadow-3)]"
        style={{ '--origin': 'top center' } as React.CSSProperties}>
        <div className="flex items-center gap-2.5 border-b border-line px-4">
          {searching ? <Spinner size={16} className="text-fg-subtle" /> : <Icon name="search" size={17} className="text-fg-subtle" />}
          <input ref={input} value={query} onChange={(event) => { setQuery(event.target.value); setSelected(0); }} onKeyDown={onKeyDown}
            placeholder={canReadConversations ? 'Search leads, pages and actions…' : 'Search pages and actions…'}
            role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={items[active] ? `palette-${items[active].id}` : undefined}
            className="h-12 min-w-0 flex-1 bg-transparent text-body text-fg shadow-none outline-none placeholder:text-fg-subtle focus:shadow-none" />
          <Kbd>Esc</Kbd>
        </div>
        <div ref={list} id="palette-list" role="listbox" aria-label="Results" className="max-h-[min(60vh,calc(var(--spacing)*110))] overflow-y-auto p-1.5">
          {leads?.failed && leads.term === term ? (
            <p className="px-3 py-2 text-meta text-negative">Lead search is unavailable right now. Pages and actions still work.</p>
          ) : null}
          {items.length === 0 && !searching ? (
            <div className="px-3 py-10 text-center">
              <p className="text-dense font-medium text-fg">No matches for “{term}”</p>
              <p className="mt-1 text-meta text-fg-subtle">{canReadConversations ? 'Lead search matches lead names.' : 'Try a page name such as Inbox or Tasks.'}</p>
            </div>
          ) : null}
          {items.map((item, index) => {
            const heading = item.group !== lastGroup ? item.group : null;
            lastGroup = item.group;
            return (
              <div key={item.id}>
                {heading ? <p className="px-2.5 pb-1 pt-2.5 text-caption font-medium text-fg-subtle first:pt-1">{heading}</p> : null}
                <button type="button" id={`palette-${item.id}`} role="option" aria-selected={index === active} data-index={index}
                  onMouseMove={() => setSelected(index)} onClick={item.run}
                  className={cx('flex h-10 w-full items-center gap-3 rounded-card px-2.5 text-left transition-colors duration-75',
                    index === active ? 'bg-surface-hover' : '')}>
                  {item.avatar ? <Avatar name={item.avatar} size={22} /> : item.icon ? (
                    <span className="grid h-5.5 w-5.5 place-items-center rounded-[6px] text-fg-muted ring-1 ring-inset ring-line"><Icon name={item.icon} size={14} /></span>
                  ) : null}
                  <span className="min-w-0 flex-1 truncate text-dense text-fg-muted">
                    <span className="text-fg"><Highlight text={item.label} term={term} /></span>
                    {item.detail ? <span className="ml-2 text-meta text-fg-subtle">{item.detail}</span> : null}
                  </span>
                  {index === active ? <Icon name="arrowRight" size={14} className="text-fg-subtle" /> : null}
                </button>
              </div>
            );
          })}
        </div>
        <footer className="flex items-center gap-4 border-t border-line bg-surface-sunken/60 px-4 py-2 text-meta text-fg-subtle">
          <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> to move</span>
          <span className="flex items-center gap-1"><Kbd>↵</Kbd> to open</span>
          <span className="ml-auto">Results respect your permissions</span>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
