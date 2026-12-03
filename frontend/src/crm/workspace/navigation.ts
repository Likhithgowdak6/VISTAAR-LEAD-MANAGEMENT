import type { IconName } from '../ui/icons';

export type WorkspaceView =
  | 'overview' | 'leads' | 'inbox' | 'assistant' | 'calendar' | 'tasks' | 'analytics'
  | 'team-and-accounts' | 'accounts' | 'team' | 'stages-and-tags' | 'stages' | 'tags'
  | 'ai-knowledge' | 'lead-sources' | 'billing' | 'settings';

export type CanonicalView = Exclude<WorkspaceView, 'accounts' | 'team' | 'stages' | 'tags'>;

/** Daily work first and ungrouped; intelligence next; workspace administration last. */
export type NavGroup = 'work' | 'intelligence' | 'admin';
export const NAV_GROUPS: { id: NavGroup; label: string | null }[] = [
  { id: 'work', label: null },
  { id: 'intelligence', label: 'Intelligence' },
  { id: 'admin', label: 'Workspace' },
];

export interface WorkspaceDestination {
  view: CanonicalView;
  label: string;
  icon: IconName;
  group: NavGroup;
  /** The address of the screen (see AppShell's URL sync). */
  path: string;
  keywords?: string;
  /** One line shown in the command palette. */
  hint?: string;
}

export const workspaceDestinations: readonly WorkspaceDestination[] = [
  { view: 'overview', label: 'Home', icon: 'home', group: 'work', path: '/home', keywords: 'overview today dashboard attention', hint: 'What needs you today' },
  { view: 'inbox', label: 'Inbox', icon: 'inbox', group: 'work', path: '/inbox', keywords: 'whatsapp instagram messages conversations chats', hint: 'WhatsApp and Instagram conversations' },
  { view: 'leads', label: 'Leads', icon: 'users', group: 'work', path: '/leads', keywords: 'customers contacts pipeline board kanban', hint: 'Every lead, as a list or a pipeline' },
  { view: 'tasks', label: 'Tasks', icon: 'tasks', group: 'work', path: '/tasks', keywords: 'reminders follow ups to do', hint: 'Follow-ups and reminders' },
  { view: 'calendar', label: 'Calendar', icon: 'calendar', group: 'work', path: '/calendar', keywords: 'events appointments bookings venue', hint: 'Bookings, visits and reminders by date' },
  { view: 'assistant', label: 'Assistant', icon: 'sparkles', group: 'intelligence', path: '/assistant', keywords: 'ai automation ask', hint: 'Ask about your leads and business' },
  { view: 'analytics', label: 'Analytics', icon: 'chart', group: 'intelligence', path: '/analytics', keywords: 'reporting performance reports dashboard', hint: 'Enquiries, replies and conversion' },
  { view: 'ai-knowledge', label: 'Knowledge', icon: 'book', group: 'intelligence', path: '/knowledge', keywords: 'ai instructions knowledge base prices policies', hint: 'What the AI is allowed to say' },
  { view: 'lead-sources', label: 'Lead sources', icon: 'plug', group: 'admin', path: '/lead-sources', keywords: 'meta facebook lead ads google sheets website form integrations', hint: 'Facebook Lead Ads, Sheets and website form' },
  { view: 'stages-and-tags', label: 'Stages & tags', icon: 'tag', group: 'admin', path: '/stages', keywords: 'pipeline labels customization', hint: 'Your pipeline stages and labels' },
  { view: 'team-and-accounts', label: 'Team & accounts', icon: 'userPlus', group: 'admin', path: '/team', keywords: 'members users roles whatsapp numbers accounts', hint: 'People, roles and WhatsApp numbers' },
  { view: 'billing', label: 'Billing', icon: 'receipt', group: 'admin', path: '/billing', keywords: 'payments invoices quotes razorpay', hint: 'Invoices and payments' },
  { view: 'settings', label: 'Settings', icon: 'settings', group: 'admin', path: '/settings', keywords: 'preferences workspace plan', hint: 'Workspace preferences and plan' },
];

export function canonicalWorkspaceView(view: WorkspaceView): CanonicalView {
  if (view === 'accounts' || view === 'team') return 'team-and-accounts';
  if (view === 'stages' || view === 'tags') return 'stages-and-tags';
  return view;
}

/** The view an address names, if any. "/" is not a view: it keeps the signed-in default. */
export function viewForPath(pathname: string): CanonicalView | null {
  const first = '/' + (pathname.split('/')[1] ?? '');
  return workspaceDestinations.find((destination) => destination.path === first)?.view ?? null;
}

export function pathForView(view: WorkspaceView): string {
  const canonical = canonicalWorkspaceView(view);
  return workspaceDestinations.find((destination) => destination.view === canonical)?.path ?? '/';
}
