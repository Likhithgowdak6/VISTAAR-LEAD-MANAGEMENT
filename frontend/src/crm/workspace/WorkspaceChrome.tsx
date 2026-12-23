import BrandLogo from '../../components/BrandLogo';
/**
 * The signed-in workspace frame on desktop and tablet: a quiet navigation rail, a slim top bar
 * and the command palette. Phones keep their own native-feeling frame (bottom bar and app bar,
 * owned by AppShell), so on a phone this renders only the page.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { useTheme } from '../../context/ThemeContext';
import { TEXT_SIZES, useTextSize } from '../../lib/textSize';
import { cx, modKey } from '../ui/cx';
import { Icon } from '../ui/icons';
import { Avatar, IconButton, Kbd, Menu, Tooltip } from '../ui/primitives';
import { CommandPalette } from './CommandPalette';
import { canonicalWorkspaceView, NAV_GROUPS, type WorkspaceDestination, type WorkspaceView } from './navigation';

const COMPACT_KEY = 'vistaar-workspace-compact';

interface Props {
  view: WorkspaceView;
  mobile: boolean;
  children: ReactNode;
  destinations: WorkspaceDestination[];
  workspaceName?: string;
  userName?: string;
  canReadConversations: boolean;
  onNavigate: (view: WorkspaceView) => void;
  onOpenLead: (id: string) => void;
  onCreateLead?: () => void;
  onChangePassword: () => void;
  onSignOut: () => void;
}

export function WorkspaceChrome({
  view, mobile, children, destinations, workspaceName, userName, canReadConversations,
  onNavigate, onOpenLead, onCreateLead, onChangePassword, onSignOut,
}: Props) {
  const [compact, setCompact] = useState(() => {
    try { return localStorage.getItem(COMPACT_KEY) === 'true'; } catch { return false; }
  });
  const [searchOpen, setSearchOpen] = useState(false);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const { preference, setPreference } = useTheme();
  const [textSize, setTextSize] = useTextSize();
  const active = canonicalWorkspaceView(view);
  const current = destinations.find((item) => item.view === active);

  // Ctrl/Cmd+K anywhere (but not over another dialog) opens the command palette.
  useEffect(() => {
    if (mobile) return undefined;
    function onKey(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== 'k' || (!event.metaKey && !event.ctrlKey) || event.altKey || event.repeat) return;
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      setSearchOpen(true);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobile]);

  const toggleCompact = () => {
    const next = !compact;
    setCompact(next);
    try { localStorage.setItem(COMPACT_KEY, String(next)); } catch { /* Storage is optional. */ }
  };
  const dismissSearch = () => { setSearchOpen(false); searchTrigger.current?.focus(); };

  if (mobile) return <main className="crm-workspace-body">{children}</main>;

  const themeItems = (['light', 'dark', 'system'] as const).map((value) => ({
    label: value === 'system' ? 'Match system' : value === 'dark' ? 'Dark' : 'Light',
    icon: value === 'system' ? 'monitor' as const : value === 'dark' ? 'moon' as const : 'sun' as const,
    checked: preference === value,
    onSelect: () => setPreference(value),
  }));
  const textSizeItems = TEXT_SIZES.map(({ value, label }) => ({
    label, icon: 'type' as const, checked: textSize === value, onSelect: () => setTextSize(value),
  }));

  return (
    <div className="crm crm-shell" data-compact={compact}>
      {/* The first Tab stop: past the whole rail, straight to the page. */}
      <a href="#workspace-main" className="crm-skip-link"
        onClick={(event) => { event.preventDefault(); mainRef.current?.focus(); }}>Skip to content</a>
      <aside className="crm-rail" aria-label="Workspace navigation">
        <div className="flex h-12 items-center gap-2.5 px-2">
          <BrandLogo size={28} />
          <span className={compact ? 'sr-only' : 'truncate text-dense font-semibold text-fg'}>Aiware Os</span>
        </div>

        <div className="px-1.5 pb-2 pt-1">
          {compact ? (
            <Tooltip label={`Search  ${modKey()} K`} side="right">
              <button ref={searchTrigger} type="button" onClick={() => setSearchOpen(true)} aria-label="Search and commands"
                className="pressable grid h-8 w-full place-items-center rounded-ctl text-fg-muted hover:bg-surface-hover hover:text-fg">
                <Icon name="search" size={16} />
              </button>
            </Tooltip>
          ) : (
            <button ref={searchTrigger} type="button" onClick={() => setSearchOpen(true)} aria-haspopup="dialog"
              className="pressable flex h-8 w-full items-center gap-2 rounded-ctl border border-line bg-surface px-2 text-dense text-fg-subtle shadow-[var(--shadow-1)] hover:border-line-strong hover:text-fg-muted">
              <Icon name="search" size={15} />
              <span className="flex-1 text-left">Search…</span>
              <span className="flex gap-0.5"><Kbd>{modKey()}</Kbd><Kbd>K</Kbd></span>
            </button>
          )}
        </div>

        <nav className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3" aria-label="Sections">
          {NAV_GROUPS.map((group) => {
            const items = destinations.filter((item) => item.group === group.id);
            if (!items.length) return null;
            return (
              <div key={group.id} className="mt-3 first:mt-1">
                {group.label && !compact ? <p className="px-2 pb-1 text-caption font-medium text-fg-subtle">{group.label}</p> : null}
                {group.label && compact ? <div className="mx-2 mb-2 border-t border-line" /> : null}
                <ul className="grid gap-px">
                  {items.map((item) => {
                    const isActive = active === item.view;
                    const button = (
                      <button type="button" onClick={() => onNavigate(item.view)} aria-current={isActive ? 'page' : undefined}
                        aria-label={compact ? item.label : undefined}
                        className={cx('crm-nav-item pressable group flex h-8 w-full items-center gap-2.5 rounded-ctl px-2 text-dense',
                          isActive ? 'bg-surface font-medium text-fg shadow-[var(--shadow-1),0_0_0_1px_var(--line)]' : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
                          compact && 'justify-center px-0')}>
                        <Icon name={item.icon} size={16} className={cx('shrink-0', isActive ? 'text-brand' : 'text-fg-subtle group-hover:text-fg-muted')} />
                        {!compact ? <span className="truncate">{item.label}</span> : null}
                      </button>
                    );
                    return <li key={item.view}>{compact ? <Tooltip label={item.label} side="right">{button}</Tooltip> : button}</li>;
                  })}
                </ul>
              </div>
            );
          })}
        </nav>

        <div className="flex items-center gap-1 border-t border-line p-1.5">
          <Menu label="Account" width={232} align="start"
            sections={[
              { title: workspaceName || userName || 'Signed in', items: [{ label: 'Change password', icon: 'key', onSelect: onChangePassword }] },
              { title: 'Appearance', items: themeItems },
              { title: 'Text size', items: textSizeItems },
              { items: [{ label: 'Sign out', icon: 'logOut', onSelect: onSignOut, danger: true }] },
            ]}
            trigger={({ toggle, ref, ...aria }) => (
              <button ref={ref} type="button" onClick={toggle} {...aria} aria-label="Account and appearance"
                className={cx('pressable flex h-9 min-w-0 flex-1 items-center gap-2 rounded-ctl px-1.5 text-left hover:bg-surface-hover', compact && 'justify-center')}>
                <Avatar name={userName} size={22} />
                {!compact ? <span className="min-w-0 flex-1 truncate text-dense font-medium text-fg">{userName || 'Account'}</span> : null}
                {!compact ? <Icon name="chevronsUpDown" size={14} className="text-fg-subtle" /> : null}
              </button>
            )} />
          {!compact ? <IconButton icon="panelLeft" label="Collapse sidebar" size="sm" onClick={toggleCompact} /> : null}
        </div>
        {compact ? (
          <div className="px-1.5 pb-1.5"><Tooltip label="Expand sidebar" side="right"><IconButton icon="panelLeft" label="Expand sidebar" size="sm" className="w-full" onClick={toggleCompact} /></Tooltip></div>
        ) : null}
      </aside>

      <div className="crm-workspace-body">
        <header className="crm-topbar">
          <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-dense">
            {current ? <Icon name={current.icon} size={15} className="shrink-0 text-fg-subtle" /> : null}
            <span className="truncate font-medium text-fg">{current?.label ?? 'Inbox'}</span>
          </nav>
          <div className="ml-auto flex items-center gap-1">
            {onCreateLead && active !== 'leads' ? (
              <button type="button" onClick={onCreateLead}
                className="pressable inline-flex h-7 items-center gap-1.5 rounded-ctl px-2 text-dense font-medium text-fg-muted hover:bg-surface-hover hover:text-fg">
                <Icon name="plus" size={15} /> New lead
              </button>
            ) : null}
            <IconButton icon="command" label={`Commands (${modKey()}+K)`} size="sm" onClick={() => setSearchOpen(true)} />
          </div>
        </header>
        <main ref={mainRef} id="workspace-main" tabIndex={-1} className="crm-page focus:outline-none">{children}</main>
      </div>

      {searchOpen ? (
        <CommandPalette destinations={destinations} canReadConversations={canReadConversations}
          onDismiss={dismissSearch} onNavigate={onNavigate} onOpenLead={onOpenLead} onCreateLead={onCreateLead}
          onTheme={setPreference} theme={preference} onSignOut={onSignOut} />
      ) : null}
    </div>
  );
}
