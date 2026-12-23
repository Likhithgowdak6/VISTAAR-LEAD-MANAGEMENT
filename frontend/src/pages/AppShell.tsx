import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import ChangePasswordDialog from '../components/ChangePasswordDialog';
import AddLeadDialog from '../components/AddLeadDialog';
import { useIsMobileViewport, useMobileBackLayer } from '../hooks/useMobileBackLayer';
import { useReminderAlarms } from '../hooks/useReminderAlarms';
import { usePushRegistration } from '../hooks/usePushRegistration';
import ChangePasswordGate from '../components/ChangePasswordGate';
import { type AiResponseStatus, type EnquiryClass } from '../types/analytics';
import ConversationList from '../components/ConversationList';
import ConversationView from '../components/ConversationView';
import ReminderDetailDialog from '../components/reminders/ReminderDetailDialog';
import MobileSectionMenu from '../components/MobileSectionMenu';
import ScreenErrorBoundary from '../components/ScreenErrorBoundary';
import MobileAppBar from '../components/mobile/MobileAppBar';
import MobileBottomNav from '../components/mobile/MobileBottomNav';
import { useAuth } from '../auth/AuthContext';
import { showSetupSteps } from '../lib/setupSteps';
import { onDeepLinkOpened } from '../lib/capacitor-deep-link';
import { clearDeepLinkTarget, readDeepLinkTarget } from '../lib/deep-link';
import { readMetaConnectReturn } from '../lib/meta-connect';
import { signupToResume } from '../lib/whatsapp-signup';
import { hasPermission, PERMISSIONS } from '../lib/permissions';
import { useFeatures } from '../lib/features';
import LeadsPage from './LeadsPage';
import LeadDetailPage from './LeadDetailPage';
import { WorkspaceChrome } from '../crm/workspace/WorkspaceChrome';
import { EmptyState, Sheet } from '../crm/ui/primitives';
import { useMediaQuery } from '../crm/ui/useMediaQuery';
import { canonicalWorkspaceView, pathForView, viewForPath, workspaceDestinations, type WorkspaceView as AppView } from '../crm/workspace/navigation';
import OfflineBanner from '../components/mobile/OfflineBanner';
import AiCreditsBanner from '../components/ai/AiCreditsBanner';
import AiCreditsProvider from '../components/ai/AiCreditsProvider';
import { readTopupReturn } from '../lib/ai-credits';
import BrandLoader from '../components/BrandLoader';

const Overview = lazy(() => import('../crm/workspace/Overview').then(({ Overview }) => ({ default: Overview })));
const AnalyticsPage = lazy(() => import('./AnalyticsPage'));
const AssistantPage = lazy(() => import('./AssistantPage'));
const AiKnowledgePage = lazy(() => import('./AiKnowledgePage'));
const CalendarPage = lazy(() => import('./CalendarPage'));
const LeadSourcesPage = lazy(() => import('./LeadSourcesPage'));
const BillingPage = lazy(() => import('./BillingPage'));
const SettingsPage = lazy(() => import('./SettingsPage'));
const StagesAndTagsPage = lazy(() => import('./StagesAndTagsPage'));
const TasksPage = lazy(() => import('./TasksPage'));
const TeamAndAccountsPage = lazy(() => import('./TeamAndAccountsPage'));

type AuthUser = {
  id: string;
  name: string;
  mustChangePassword?: boolean;
};

type AuthOrganization = {
  id: string;
  name: string;
  onboardingRequired?: boolean;
};

type AuthValue = {
  user: AuthUser | null;
  organization: AuthOrganization | null;
  logout: () => void | Promise<void>;
  permissions: string[];
  // Needed by the reminder-alarm sync, which is mounted here. Same two values the rest of the
  // app reads off the context; this local type just had not needed them before.
  authedRequest: <T>(makeRequest: (token: string | null) => Promise<T>) => Promise<T>;
  isAuthenticated: boolean;
};

/**
 * One section screen: its bar, its scroll area, and room for the bottom nav.
 *
 * Defined at module level rather than inside AppShell on purpose - a component declared during
 * render gets a new identity every render, and React would unmount and remount the whole page
 * inside it each time, throwing away its fetched state and scroll position.
 *
 * `isTab` marks the destinations the bottom bar owns. Those are roots: they get no back
 * control, because back from a root is how you leave the app on Android and a chevron that
 * pretends otherwise is a lie. Everything reached through More is a pushed screen and gets one.
 */
const SectionScreen = ({
  mobile,
  title,
  isTab = false,
  onBack,
  children,
}: {
  mobile: boolean;
  title: string;
  isTab?: boolean;
  onBack: () => void;
  children: ReactNode;
}) => (
  <>
    {mobile ? (
      <MobileAppBar title={title} onBack={isTab ? undefined : onBack} backLabel="Back to inbox" />
    ) : null}
    {/* m-nav-clearance keeps the last row clear of the fixed bottom bar. Applied to the
        scroller rather than the page so the bar overlaps nothing. */}
    <div
      className={`min-h-0 flex-1 overflow-y-auto animate-fade-in ${mobile ? 'm-nav-clearance m-has-appbar' : ''}`}
    >
      {/* Keyed by section, so opening another one always starts clean. */}
      <ScreenErrorBoundary key={title} title={title}>
        <Suspense fallback={<BrandLoader label={`Loading ${title.toLowerCase()}…`} />}>{children}</Suspense>
      </ScreenErrorBoundary>
    </div>
  </>
);

const AppShell = () => {
  const { user, organization, logout, permissions, authedRequest, isAuthenticated } =
    useAuth() as AuthValue;
  const isMobileViewport = useIsMobileViewport();
  // Facebook's callback redirects the browser to `/`, which reloads the whole app at the inbox.
  // Landing there after signing in would strand the person two clicks from what they were doing,
  // so the return trip opens on Lead sources, where the wizard is waiting.
  /**
   * The lead a WhatsApp notification link asked for, read once on mount.
   *
   * Read HERE rather than in App, because this component only renders for a signed-in user -
   * App shows LoginPage otherwise. Signing in unmounts LoginPage and mounts this fresh, so the
   * initialisers below run with the parameter still in the URL, and the link lands on the right
   * thread after login without anything having to remember it across the sign-in.
   */
  const deepLink = useMemo(() => readDeepLinkTarget(), []);

  const [view, setView] = useState<AppView>(() => {
    try {
      if (typeof window !== 'undefined') {
        const path = window.location.pathname;
        const search = window.location.search;
        if (path.includes('/calendar') || search.includes('google_calendar_')) {
          return 'calendar';
        }
      }
    } catch {
      // Ignore URL parsing errors
    }

    // An explicit lead link wins over the Meta return AND over the default landing screen: it
    // names one record, which is a stronger instruction than either "you just came back from
    // Facebook" or "show me the usual first screen". A notification that opens a thread must
    // still open that thread, so this stays 'inbox'.
    if (deepLink) {
      return 'inbox';
    }

    if (organization?.onboardingRequired) return 'settings';

    // Back from paying for AI credits: Settings shows the balance the payment lands in.
    if (readTopupReturn()) return 'settings';

    if (readMetaConnectReturn()) return 'lead-sources';

    // Back from Connect WhatsApp, or reopened mid-signup: the connect dialog lives on Accounts.
    if (signupToResume()) return 'accounts';

    // The address names a screen (a reload, a bookmark, a shared link): open that one.
    const fromPath = typeof window === 'undefined' ? null : viewForPath(window.location.pathname);
    if (fromPath) return fromPath;

    // Leads is the landing screen. The inbox is one tap away and entirely unchanged.
    return 'leads';
  });

  /**
   * Keep the current screen in the URL for reloads. The first sync preserves query parameters
   * until their deep-link readers handle them. On mobile, the back layers own history entries.
   * Adding route entries there would make dismissing a layer undo the navigation that closed it.
   */
  const syncedPath = useRef<string | null>(null);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.history?.pushState) return;
    const path = pathForView(view);
    if (window.location.pathname === path) {
      syncedPath.current = path;
      return;
    }
    if (syncedPath.current === null) {
      window.history.replaceState(window.history.state, '', path + window.location.search + window.location.hash);
    } else if (isMobileViewport) {
      window.history.replaceState(window.history.state, '', path);
    } else {
      window.history.pushState(null, '', path);
    }
    syncedPath.current = path;
  }, [view, isMobileViewport]);

  // The tab, the browser history and a screen reader all say which section this is.
  useEffect(() => {
    const section = workspaceDestinations.find((item) => item.view === canonicalWorkspaceView(view));
    document.title = section ? `${section.label} · Aiware Os` : 'Aiware Os';
  }, [view]);

  useEffect(() => {
    const onPop = () => {
      const next = viewForPath(window.location.pathname);
      if (!next) return;
      if (isMobileViewport) {
        // Closing a layer can reveal an entry with an older route. Restore the current address
        // without adding an entry. A hardware Back can still update the view via its layer.
        const path = syncedPath.current;
        if (path && window.location.pathname !== path) {
          window.history.replaceState(window.history.state, '', path);
        }
        return;
      }
      syncedPath.current = window.location.pathname;
      setView(next);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [isMobileViewport]);

  /**
   * The lead whose profile is open, if any. Separate from `selectedId`, which is the open
   * THREAD - the two are different screens about the same record and can be open independently:
   * Message on a profile hands over to the thread without closing anything behind it.
   */
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  /** Bumped when the open lead changes something its row shows, so the list refetches. */
  const [leadsRefreshKey, setLeadsRefreshKey] = useState(0);
  const wideLeadDock = useMediaQuery('(min-width: 1180px)');
  const [selectedId, setSelectedId] = useState<string | null>(
    () => deepLink?.conversationId ?? null,
  );
  /**
   * The reminder a `View reminder:` link named, if it named one.
   *
   * Held as a pair rather than as a bare id because the lookup is scoped by the conversation -
   * see ReminderDetailDialog - and because the owner can navigate away while this is open,
   * at which point the dialog should close rather than hang over an unrelated thread.
   */
  const [openReminder, setOpenReminder] = useState<{
    reminderId: string;
    conversationId: string;
  } | null>(() =>
    deepLink?.reminderId
      ? { reminderId: deepLink.reminderId, conversationId: deepLink.conversationId }
      : null,
  );
  // Bumped to force the inbox list to remount and refetch after a delete removes a row from it.
  const [listRefreshKey, setListRefreshKey] = useState(0);
  /**
   * Bumped when a reminder changes OUTSIDE the lead panel - which today means from the dialog
   * above. Without it, completing a reminder from a notification leaves the panel behind it
   * still listing that reminder as open, which is a stale screen rather than a wrong one, but
   * is exactly the kind of staleness that gets reported as "it did not work".
   */
  const [remindersRefreshKey, setRemindersRefreshKey] = useState(0);
  const [changingPassword, setChangingPassword] = useState(false);
  const [creatingLead, setCreatingLead] = useState(false);
  const [inboxChannel, setInboxChannel] = useState<'whatsapp' | 'instagram'>('whatsapp');
  /** The More sheet. Owned here rather than inside the bar so the sheet outlives a tab change. */
  const [moreOpen, setMoreOpen] = useState(false);
  // Decides which chrome renders - the desktop masthead, or the phone's app bar plus bottom
  // navigation. Reports desktop wherever `matchMedia` is unavailable, so the server, a
  // snapshot and every existing test keep the layout they already had.
  /**
   * Which section a thread was opened FROM, when it was not the inbox.
   *
   * A reminder opens a lead, and the thread can only render inside the inbox branch - so `view`
   * has to become 'inbox' on the way. Without remembering where the tap came from, closing the
   * thread would strand the owner in the inbox rather than back in the reminders list they were
   * working through. A ref because nothing renders from it, and because `openConversation` has
   * to stay referentially stable: it is a dependency of the alarm sync, which would otherwise
   * tear down and re-register its listeners on every navigation.
   */
  const conversationOriginRef = useRef<AppView | null>(null);
  const viewRef = useRef(view);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  /**
   * Wipes the link parameters once they have been acted on.
   *
   * Without this a refresh would drag the owner back to the thread they had just navigated away
   * from, and the URL would keep carrying a lead id into anything it was pasted into. The state
   * above has already consumed the value, so clearing the address bar changes nothing on screen.
   */
  useEffect(() => {
    if (deepLink) {
      clearDeepLinkTarget();
    }
  }, [deepLink]);

  /**
   * A reminder dialog belongs to ONE thread. Leaving the lead closes it.
   *
   * Without this, dismissing the thread would leave the dialog's state set, and coming back to
   * the same lead later would resurrect a reminder popup the owner had already walked away
   * from - which reads as the app re-notifying them about something they dealt with.
   */
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpenReminder((current) =>
      current && current.conversationId === selectedId ? current : null,
    );
  }, [selectedId]);

  /**
   * Opens a lead. Used by the reminders list and by a tapped notification, so both land in the
   * same place as clicking the thread in the inbox - no second navigation concept.
   */
  const openConversation = useCallback((conversationId: string) => {
    conversationOriginRef.current = viewRef.current === 'inbox' ? null : viewRef.current;
    setView('inbox');
    setSelectedId(conversationId);
  }, []);

  /**
   * THE ANDROID HALF OF THE SAME LINK.
   *
   * In a browser the parameters are in the address bar and `deepLink` above already has them.
   * In the APK the WebView is never navigated to the link's URL - it is served from
   * `https://localhost` - so Android hands the URL over as an intent instead, and this is where
   * it lands. Same destination, same two ids, arriving through a different door.
   *
   * Subscribed HERE rather than in main.tsx because this component is the only thing that knows
   * how to open a lead, and it only exists once there is a signed-in user. A link that arrived
   * during the splash screen or before sign-in is buffered until this runs.
   */
  useEffect(
    () =>
      onDeepLinkOpened(({ conversationId, reminderId }) => {
        openConversation(conversationId);
        setOpenReminder(reminderId ? { reminderId, conversationId } : null);
      }),
    [openConversation],
  );

  /** Opening a thread from the inbox list itself has no origin to return to beyond the list. */
  const selectConversation = useCallback((conversationId: string) => {
    conversationOriginRef.current = null;
    setSelectedId(conversationId);
  }, []);

  /**
   * Returns to the INBOX ROOT - the list, not whatever thread happened to still be selected.
   *
   * Wired only to phone chrome (the bottom bar's Inbox tab and every pushed section's back
   * arrow), so this cannot change desktop, where the masthead still calls `setView('inbox')`
   * exactly as it always did.
   *
   * Clearing the selection is what makes the tab honest. Leaving it set landed you on an open
   * thread with the Inbox tab lit - and because the bar hides itself over a thread, the
   * navigation you had just used would vanish, which is a dead end rather than a destination.
   */
  const goToInbox = useCallback(() => {
    conversationOriginRef.current = null;
    setSelectedId(null);
    setView('inbox');
  }, []);

  /**
   * Returns to the LEADS ROOT - the list, not whatever profile was last open.
   *
   * The counterpart of `goToInbox`, and root-ness is the reason it clears the selection for the
   * same reason that one does: landing on an open profile with the Leads tab lit is a dead end,
   * because the screen it would return to is the one the tab claims to be showing.
   */
  const goToLeads = useCallback(() => {
    setSelectedLeadId(null);
    setView('leads');
  }, []);

  /**
   * Message, from a lead's profile. Hands straight to `openConversation`, which is the SAME
   * call the reminders list and a tapped notification make - so the thread opens with its deep
   * link, unread state and back behaviour identical to arriving any other way. Deliberately not
   * a second navigation concept.
   */
  const openLeadConversation = useCallback(
    (conversationId: string) => {
      openConversation(conversationId);
    },
    [openConversation],
  );

  /**
   * The open thread was deleted. Clears the selection WITHOUT the origin restore that
   * `closeConversation` performs.
   *
   * Deliberately not `closeConversation`: that was wired here briefly and changed desktop
   * behaviour, because a lead opened from Reminders carries an origin, and deleting it then
   * threw the owner back to the reminders list instead of leaving them in the inbox - on
   * desktop as well as on a phone. The thread no longer exists, so there is nothing to
   * navigate "back" to; the original behaviour was to drop the selection and stay put.
   */
  const dismissDeletedConversation = useCallback(() => {
    conversationOriginRef.current = null;
    setSelectedId(null);
  }, []);

  /** The one way a thread closes, so the in-app arrow and the back gesture cannot diverge. */
  const closeConversation = useCallback(() => {
    setSelectedId(null);

    if (conversationOriginRef.current) {
      setView(conversationOriginRef.current);
      conversationOriginRef.current = null;
    }
  }, []);

  /**
   * THE THREE MOBILE LAYERS, outermost first. Registration order is what the back gesture
   * walks, so they are declared in the order they stack on screen rather than grouped by
   * concern: a section opened over the inbox closes before the thread underneath it does.
   *
   * All three are no-ops on a desktop viewport - see useMobileBackLayer - so none of this
   * changes how the dashboard behaves on a laptop.
   */
  useMobileBackLayer({
    // Any section other than LEADS is a screen the person navigated INTO, so back returns to
    // Leads rather than leaving the app. Leads is now the root - it is the landing screen and
    // the first tab - so back from there exits, which is what Android expects. The inbox is an
    // ordinary section again by this rule: back out of it lands on Leads rather than quitting.
    active: view !== 'leads',
    onBack: useCallback(() => {
      setSelectedId(null);
      setView('leads');
    }, []),
  });

  useMobileBackLayer({
    // An open lead profile, which sits OVER the leads list. Registered before the thread layer
    // below so the stacking order matches the screen: the profile closes back to the list.
    active: view === 'leads' && selectedLeadId !== null,
    onBack: useCallback(() => setSelectedLeadId(null), []),
  });

  useMobileBackLayer({
    // An open thread. Back returns to the list, which has stayed mounted the whole time, so its
    // filters and scroll position are still where they were.
    active: selectedId !== null,
    onBack: closeConversation,
  });

  // No layer for the password dialog here: ChangePasswordDialog registers its own, the way
  // every other modal in the app now does. Two layers for one dialog would need two back
  // presses to dismiss it.

  /**
   * MOUNTED ONCE, HERE. AppShell renders only when authenticated and only once per session, so
   * this is the one place a device-wide concern belongs - putting it in the reminders page
   * would stop syncing the moment the owner navigated away, and putting it in a list row would
   * start a sync per row.
   *
   * `enabled` is tied to the auth state so a logout stops it and a different account starts
   * clean: the effects tear down their listeners and nothing syncs for the previous user.
   */
  const {
    status: alarmStatus,
    requestPermission: requestNotificationPermission,
    requestExactAlarm,
    requestClockAlarmBackground,
    syncNow: syncAlarms,
  } = useReminderAlarms({
    authedRequest,
    enabled: Boolean(isAuthenticated),
    onOpenReminder: useCallback(
      ({ conversationId }: { reminderId: string; conversationId: string | null }) => {
        // A lead reminder opens its conversation. A personal one - or a lead whose thread has
        // since been deleted - has nowhere specific to land now that reminders live inside a
        // lead's details, so it falls back to the inbox, which is always reachable. The
        // notification itself still fires and still carries its text; only the destination
        // changed.
        if (conversationId) {
          openConversation(conversationId);
          return;
        }

        goToInbox();
      },
      [openConversation, goToInbox],
    ),
  });

  /**
   * The OTHER half of making a reminder reach the owner.
   *
   * `useReminderAlarms` above arms a LOCAL notification, which this app schedules while it is
   * running - so a handset whose owner has not opened Vistaar since the reminder was created
   * never rings. That is what a local notification is. This registers the device with FCM so
   * the server can reach it through the operating system instead, with the app closed and the
   * phone locked. The two are complementary and neither reports the other's success.
   */
  const { register: registerPush, unregister: unregisterPush } = usePushRegistration({
    authedRequest,
    enabled: Boolean(isAuthenticated),
    onOpenReminder: useCallback(
      ({ conversationId }: { taskId: string; conversationId?: string }) => {
        // Same destination rule as a tapped local alarm: a lead reminder opens its thread, a
        // personal one falls back to the inbox.
        if (conversationId) {
          openConversation(conversationId);
          return;
        }

        goToInbox();
      },
      [openConversation, goToInbox],
    ),
  });

  // Asked for once the session exists, not on mount: a permission prompt before sign-in has
  // no reminder to justify it.
  useEffect(() => {
    if (isAuthenticated) {
      void registerPush();
    }
  }, [isAuthenticated, registerPush]);

  /**
   * Sign-out drops this handset first.
   *
   * Without it the device stays registered to the person who just left, and the next
   * reminder for them arrives on a phone somebody else is now holding. Awaited but never
   * allowed to block: a failed cleanup must not trap somebody in a session they asked to
   * leave, and the server retires the token anyway the first time FCM rejects it.
   */
  const handleSignOut = useCallback(async () => {
    await unregisterPush().catch(() => undefined);
    await logout();
  }, [unregisterPush, logout]);

  // ENTITLEMENT AND PERMISSION ARE SEPARATE CHECKS. Each flag below needs both: the workspace
  // (and this person) must have the feature, and the role must allow the action. A feature that
  // is locked disappears from the desktop nav, the phone's bottom bar and More menu, and its
  // deep links - the view switch falls through to the inbox because the flag is false.
  const can = useFeatures();
  const canReadAccounts = hasPermission(permissions, PERMISSIONS.ACCOUNTS_READ);
  const canCreateLead = hasPermission(permissions, PERMISSIONS.MESSAGES_SEND);
  const canReadUsers = hasPermission(permissions, PERMISSIONS.USERS_READ);
  const canManageStages = hasPermission(permissions, PERMISSIONS.CRM_STAGE_MANAGE);
  const canManageTags = hasPermission(permissions, PERMISSIONS.CRM_TAGS_MANAGE);
  const canManageAiKnowledge = can('ai_knowledge') && hasPermission(permissions, PERMISSIONS.AI_KNOWLEDGE_MANAGE);
  const canManageLeadSources = hasPermission(permissions, PERMISSIONS.LEAD_SOURCES_MANAGE);
  const canManageSettings = hasPermission(permissions, PERMISSIONS.SETTINGS_MANAGE);
  // Billing appears for anyone who may READ an invoice. The page itself filters its own
  // tabs further - raising invoices and connecting a provider are separate permissions.
  const canReadInvoices = can('billing') && hasPermission(permissions, PERMISSIONS.INVOICES_READ);
  // The same permission the lead panel's reminder section gates on, so Tasks appears for
  // exactly the people who can already see and act on reminders.
  const canManageTasks = can('reminders') && hasPermission(permissions, PERMISSIONS.CRM_TASKS_MANAGE);
  const canUseInstagram = can('instagram');

  /**
   * Opening a task from the Tasks screen.
   *
   * THE SAME PATH A TAPPED WHATSAPP LINK TAKES. `openConversation` plus `setOpenReminder` is
   * exactly what the deep-link handler above does, so a task opened here and a reminder opened
   * from a notification land on the same thread with the same dialog over it - one destination
   * concept, not two that drift apart.
   *
   * `conversationOriginRef` inside `openConversation` is what makes closing the thread return
   * to Tasks rather than stranding the owner in the inbox.
   */
  const openTaskTarget = useCallback(
    ({ conversationId, reminderId }: { conversationId: string | null; reminderId: string }) => {
      if (!conversationId) {
        // A personal reminder has no lead and no destination. The card does not offer this.
        return;
      }

      openConversation(conversationId);
      setOpenReminder({ reminderId, conversationId });
    },
    [openConversation],
  );

  /**
   * The same sections the masthead strip offers, as data, for the phone's menu sheet. Built
   * from the same permission flags rather than a second list, so a section can never appear in
   * one and not the other.
   */
  /**
   * Filters handed over by an analytics metric card. Bumping `seq` re-keys the inbox list so
   * the same card can be clicked twice and still re-seed - without it the second click would
   * leave whatever filters the owner had since set by hand.
   */
  const [drillDown, setDrillDown] = useState<{
    seq: number;
    filters: { enquiryClass?: string; aiStatus?: string; needsAttention?: boolean };
  } | null>(null);

  /**
   * The analytics page hands back plain strings, because it is describing a metric rather than
   * naming a filter. Narrowed here against the known values instead of cast: a card wired to a
   * bucket the inbox does not have should drop that filter, not smuggle an unmatchable string
   * into a query and quietly return nothing.
   */
  const asEnquiryClass = (value?: string): EnquiryClass | null =>
    value === 'enquiry' || value === 'not_enquiry' || value === 'needs_review' ? value : null;

  const asAiStatus = (value?: string): AiResponseStatus | null =>
    value === 'ai_replied' ||
    value === 'awaiting_ai_reply' ||
    value === 'ai_paused' ||
    value === 'ai_reply_failed' ||
    value === 'ai_not_needed' ||
    value === 'needs_review'
      ? value
      : null;

  const openInboxWithFilters = useCallback(
    (filters: { enquiryClass?: string; aiStatus?: string; needsAttention?: boolean }) => {
      setDrillDown((current) => ({ seq: (current?.seq ?? 0) + 1, filters }));
      setSelectedId(null);
      setView('inbox');
    },
    [],
  );

  const visibility: Partial<Record<AppView, boolean>> = {
    tasks: canManageTasks,
    'team-and-accounts': canReadUsers || canReadAccounts,
    'stages-and-tags': canManageStages || canManageTags,
    'lead-sources': canManageLeadSources,
    'ai-knowledge': canManageAiKnowledge,
    billing: canReadInvoices,
    settings: canManageSettings,
  };
  const navItems = workspaceDestinations.filter(({ view: destination }) => visibility[destination] !== false);
  const startLead = canCreateLead ? () => setCreatingLead(true) : undefined;
  // Asking for the steps brings them back, even after they were put away.
  const openSetup = canCreateLead && organization ? () => {
    showSetupSteps(organization.id);
    setView('overview');
  } : undefined;
  const closeLead = () => setSelectedLeadId(null);
  const leadDetails = selectedLeadId ? (
    <ScreenErrorBoundary key={selectedLeadId} title="This lead">
      <LeadDetailPage conversationId={selectedLeadId}
        onMessage={openLeadConversation} onBack={closeLead}
        onChanged={() => setLeadsRefreshKey((key) => key + 1)}
        onDeleted={() => { closeLead(); setLeadsRefreshKey((key) => key + 1); }} />
    </ScreenErrorBoundary>
  ) : null;

  // A temporary password must be replaced before anything else is reachable. The backend
  // enforces this too, so this is UX rather than the security boundary.
  if (user?.mustChangePassword) {
    return <ChangePasswordGate />;
  }

  return (
    <AiCreditsProvider onOpenSettings={canManageSettings ? () => setView('settings') : undefined}>
    <div className="crm app-shell flex h-dvh flex-col text-fg antialiased">
      <WorkspaceChrome
        view={view}
        mobile={isMobileViewport}
        destinations={navItems}
        workspaceName={organization?.name}
        userName={user?.name}
        canReadConversations={isAuthenticated}
        onNavigate={setView}
        onOpenLead={(id) => { setSelectedLeadId(id); setView('leads'); }}
        onCreateLead={startLead}
        onChangePassword={() => setChangingPassword(true)}
        onSignOut={handleSignOut}
      >
      <OfflineBanner />
      <AiCreditsBanner view={view} onOpenInbox={goToInbox} />

      {changingPassword ? (
        <ChangePasswordDialog onClose={() => setChangingPassword(false)} />
      ) : null}
      {creatingLead && canCreateLead ? (
        <AddLeadDialog onClose={() => setCreatingLead(false)} onCreated={(id) => {
          setCreatingLead(false);
          setSelectedLeadId(id);
          setView('leads');
        }} />
      ) : null}

      {view === 'overview' ? (
        <SectionScreen mobile={isMobileViewport} onBack={goToInbox} title="Home">
          <Overview name={user?.name} organizationId={organization?.id} showReminders={canManageTasks}
            canManageKnowledge={canManageAiKnowledge} onNavigate={setView} onOpenConversation={openConversation}
            onCreateLead={startLead} />
        </SectionScreen>
      ) : view === 'leads' ? (
        isMobileViewport && leadDetails ? leadDetails : (
          <>
            <SectionScreen mobile={isMobileViewport} onBack={goToInbox} title="Leads" isTab>
              {/* On a wide screen the lead docks beside the list, which stays usable; narrower
                  screens slide it over the list as a sheet. */}
              <div className="flex h-full min-h-0">
                <div className="flex min-w-0 flex-1 flex-col">
                  <LeadsPage onOpenLead={setSelectedLeadId} onCreateLead={startLead} onOpenSetup={openSetup}
                    activeLeadId={selectedLeadId} refreshKey={leadsRefreshKey} />
                </div>
                {leadDetails && wideLeadDock ? (
                  <aside aria-label="Lead details" className="crm anim-sheet-right flex w-[min(calc(var(--spacing)*110),37.5vw)] shrink-0 flex-col border-l border-line bg-surface">
                    {leadDetails}
                  </aside>
                ) : null}
              </div>
            </SectionScreen>
            {leadDetails && !wideLeadDock ? (
              <Sheet open onClose={closeLead} label="Lead details" width={480}>{leadDetails}</Sheet>
            ) : null}
          </>
        )
      ) : view === 'assistant' ? (
        <SectionScreen mobile={isMobileViewport} onBack={goToInbox} title="Assistant" isTab>
          <AssistantPage />
        </SectionScreen>
      ) : view === 'tasks' && canManageTasks ? (
        <SectionScreen mobile={isMobileViewport} onBack={goToInbox} title="Tasks" isTab>
          <TasksPage onOpenTask={openTaskTarget} onTaskDeleted={syncAlarms} />
        </SectionScreen>
      ) : (view === 'team-and-accounts' || view === 'team' || view === 'accounts') &&
        (canReadUsers || canReadAccounts) ? (
        // `team` and `accounts` are kept as entry points so existing links and anything that
        // still calls setView('accounts') land on the right tab instead of falling through to
        // the default view.
        <SectionScreen mobile={isMobileViewport} onBack={goToInbox} title="Team & accounts">
          <TeamAndAccountsPage defaultTab={view === 'accounts' ? 'accounts' : 'team'} />
        </SectionScreen>
      ) : view === 'calendar' ? (
        <SectionScreen mobile={isMobileViewport} onBack={goToInbox} title="Calendar">
          <CalendarPage />
        </SectionScreen>
      ) : (view === 'stages-and-tags' || view === 'stages' || view === 'tags') && (canManageStages || canManageTags) ? (
        <SectionScreen mobile={isMobileViewport} onBack={goToInbox} title="Stages & tags">
          <StagesAndTagsPage defaultTab={view === 'tags' ? 'tags' : 'stages'} />
        </SectionScreen>
      ) : view === 'ai-knowledge' && canManageAiKnowledge ? (
        <SectionScreen mobile={isMobileViewport} onBack={goToInbox} title="Knowledge">
          <AiKnowledgePage />
        </SectionScreen>
      ) : view === 'lead-sources' && canManageLeadSources ? (
        <SectionScreen mobile={isMobileViewport} onBack={goToInbox} title="Lead sources">
          <LeadSourcesPage />
        </SectionScreen>
      ) : view === 'analytics' ? (
        <SectionScreen mobile={isMobileViewport} onBack={goToInbox} title="Analytics" isTab>
          <AnalyticsPage onOpenConversation={openConversation} onDrillDown={openInboxWithFilters} />
        </SectionScreen>
      ) : view === 'billing' && canReadInvoices ? (
        <SectionScreen mobile={isMobileViewport} onBack={goToInbox} title="Billing">
          <BillingPage />
        </SectionScreen>
      ) : view === 'settings' && canManageSettings ? (
        <SectionScreen mobile={isMobileViewport} onBack={goToInbox} title="Settings">
          <SettingsPage onNavigate={setView} />
        </SectionScreen>
      ) : (
        <div className="crm-inbox-frame flex min-h-0 flex-1 overflow-hidden bg-transparent animate-fade-in">
          {/* Every other section names itself in its own heading; here the panes leave no room. */}
          <h1 className="sr-only">Inbox</h1>
          {/* The old folder column is gone: only "All" and "Needs attention" in it did anything,
              and both are the list's own filters. "Assigned to me", "Unassigned", "Starred",
              "Scheduled", "Collaborations" and the number picker set state nothing read. */}
          {/* Below lg the inbox is a drill-down, not three columns: list, then thread, then
              details. Side by side it gave the thread 18px at laptop widths. From lg the list
              becomes a fixed rail and both panes are visible at once again.

              `m-nav-clearance` only while the list is the visible screen: with a thread open
              the list is hidden and the thread owns the bottom of the screen, where the
              composer - not the nav bar - sits. */}
          <div
            className={`crm-inbox-list flex flex-col min-h-0 w-full lg:block lg:shrink-0 bg-surface lg:overflow-hidden ${
              selectedId ? 'hidden' : 'block'
            } ${isMobileViewport && !selectedId ? 'm-nav-clearance' : ''}`}
          >
            <div className="min-h-0 flex-1 overflow-hidden">
              <ConversationList
                key={`list-${canUseInstagram ? inboxChannel : 'whatsapp'}-${listRefreshKey}-${drillDown?.seq ?? 0}`}
                channel={canUseInstagram ? inboxChannel : 'whatsapp'}
                onChannelChange={canUseInstagram ? (channel) => {
                  if (channel === inboxChannel) return;
                  setInboxChannel(channel);
                  setSelectedId(null);
                } : undefined}
                selectedId={selectedId}
                onSelect={selectConversation}
                initialFilters={
                  drillDown
                    ? {
                        enquiryClass: asEnquiryClass(drillDown.filters.enquiryClass),
                        aiStatus: asAiStatus(drillDown.filters.aiStatus),
                        needsAttention: drillDown.filters.needsAttention === true,
                      }
                    : undefined
                }
              />
            </div>
          </div>
          {selectedId ? (
            <ScreenErrorBoundary key={selectedId} title="This conversation">
              <ConversationView
                conversationId={selectedId}
                onBack={closeConversation}
                // Reminders are managed inside the lead panel now, so the two things the old
                // Reminders page owned - re-arming device alarms after a change, and telling the
                // owner whether this phone will ring - are handed down to it here.
                onRemindersChanged={syncAlarms}
                remindersRefreshKey={remindersRefreshKey}
                reminderAlarms={
                  alarmStatus
                    ? {
                        permission: alarmStatus.permission,
                        exactAlarm: alarmStatus.exactAlarm,
                        onRequestExactAlarm: requestExactAlarm,
                        clockAlarmCount: alarmStatus.clockAlarmCount,
                        clockAlarmsPending: alarmStatus.clockAlarmsPending,
                        clockAlarmUnavailable: alarmStatus.clockAlarmUnavailable,
                        clockAlarmBackgroundGranted: alarmStatus.clockAlarmBackgroundGranted,
                        onRequestClockAlarmBackground: requestClockAlarmBackground,
                        lastSkip: alarmStatus.lastSkip,
                        lastSyncFailed: alarmStatus.lastSyncFailed,
                        armedCount: alarmStatus.armedCount,
                        onRequest: requestNotificationPermission,
                      }
                    : undefined
                }
                onDeleted={() => {
                  // Clear the selection first: the backend now 404s this id, so leaving it selected
                  // would swap the thread for an error message. Then force the list to refetch, or
                  // the deleted row sits there until the next poll.
                  dismissDeletedConversation();
                  setListRefreshKey((value) => value + 1);
                }}
              />
            </ScreenErrorBoundary>
          ) : (
            /* Hidden on small: with no thread open the list already fills the screen, and an
               empty "select a conversation" panel below it would just be dead space. */
            <div className="crm crm-inbox-placeholder hidden flex-1 flex-col items-center justify-center bg-canvas p-8 lg:flex">
              <EmptyState
                icon="message"
                title="Select a conversation"
                body="Pick a lead on the left to read the thread, reply, or hand it back to the AI."
              />
            </div>
          )}
        </div>
      )}

      {/* THE PHONE'S ONLY NAVIGATION. Hidden whenever a thread is open: that screen ends in
          the composer, and a nav bar under it would sit between the keyboard and the message
          being typed. Back returns to the list, which brings the bar back with it. */}
      {isMobileViewport && !(view === 'inbox' && selectedId) ? (
        <MobileBottomNav
          active={
            view === 'leads'
              ? 'leads'
              : view === 'inbox'
                ? 'inbox'
                : view === 'analytics'
                  ? 'analytics'
                  : view === 'tasks'
                    ? 'tasks'
                    : 'more'
          }
          onLeads={goToLeads}
          onInbox={goToInbox}
          onAnalytics={() => {
            setSelectedId(null);
            setView('analytics');
          }}
          onTasks={() => {
            setSelectedId(null);
            setView('tasks');
          }}
          onMore={() => setMoreOpen(true)}
          canManageTasks={canManageTasks}
        />
      ) : null}

      {/* The reminder a notification was about, over its lead.
          Rendered at the shell rather than inside the lead panel on purpose: on a phone that
          panel is a screen the owner has not opened yet, and its reminder list sits behind a
          collapsed disclosure inside it - so a dialog mounted there would not be on screen when
          the link lands. Gated on the selection so it can never hang over a different thread. */}
      {openReminder && selectedId === openReminder.conversationId ? (
        <ReminderDetailDialog
          reminderId={openReminder.reminderId}
          conversationId={openReminder.conversationId}
          onClose={() => setOpenReminder(null)}
          onChanged={() => {
            // Both halves of "something changed": re-arm the device alarms, and make the lead
            // panel behind this refetch so it is not still showing what was just completed.
            syncAlarms();
            setRemindersRefreshKey((value) => value + 1);
          }}
        />
      ) : null}

      {isMobileViewport && moreOpen ? (
        <MobileSectionMenu
          items={navItems}
          activeView={view}
          onSelect={setView}
          onClose={() => setMoreOpen(false)}
          userName={user?.name}
          organizationName={organization?.name}
          onChangePassword={() => setChangingPassword(true)}
          onSignOut={handleSignOut}
        />
      ) : null}
      </WorkspaceChrome>
    </div>
    </AiCreditsProvider>
  );
};

export default AppShell;
