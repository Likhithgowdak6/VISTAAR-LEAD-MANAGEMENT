/**
 * The Vistaar platform admin, at /admin.
 *
 * WHO GETS IN: only a user on the deployment's operator allowlist (SAAS_OPERATOR_USER_IDS). A
 * workspace owner is an administrator of THEIR workspace and sees the "not available" page here -
 * and every API behind this screen refuses them independently, so this check is a courtesy, not
 * the boundary.
 */
import { useEffect, useState } from 'react';

import { operatorAccess } from '../api/platform';
import { useAuth } from '../auth/AuthContext';
import { ThemeToggle } from '../components/ThemeToggle';
import OverviewView from '../components/platform/OverviewView';
import EnquiriesView from '../components/platform/EnquiriesView';
import PlansView from '../components/platform/PlansView';
import { AuditView, RenewalsView } from '../components/platform/RenewalsView';
import {
  Link,
  PlatformRouter,
} from '../components/platform/router';
import {
  type Section,
  useRouter,
} from '../components/platform/routing';
import {
  btnSecondary,
  cx,
  focusRing,
  headingText,
} from '../components/platform/kit';
import { UserDetailView, UsersView } from '../components/platform/UsersView';
import WorkspaceDetailView from '../components/platform/WorkspaceDetailView';
import WorkspacesView from '../components/platform/WorkspacesView';
import AiUsageView from '../components/platform/AiUsageView';
import AiWorkspaceView from '../components/platform/AiWorkspaceView';
import AiPricingView from '../components/platform/AiPricingView';
import CreditCalculatorView from '../components/platform/CreditCalculatorView';
import Spinner from '../components/Spinner';
import AdminLoginPage from './AdminLoginPage';


const NAV: { to: string; label: string; sections: Section[] }[] = [
  { to: '/admin', label: 'Overview', sections: ['overview'] },
  { to: '/admin/workspaces', label: 'Workspaces', sections: ['workspaces', 'workspace'] },
  { to: '/admin/users', label: 'Users', sections: ['users', 'user'] },
  { to: '/admin/plans', label: 'Plans', sections: ['plans'] },
  { to: '/admin/ai', label: 'AI usage & credits', sections: ['ai', 'ai-workspace', 'ai-pricing', 'ai-calculator'] },
  { to: '/admin/renewals', label: 'Renewals', sections: ['renewals'] },
  { to: '/admin/enquiries', label: 'Enquiries', sections: ['enquiries'] },
  { to: '/admin/audit', label: 'Audit log', sections: ['audit'] },
];

const Content = () => {
  const { route } = useRouter();
  const view = (() => {
    switch (route.section) {
      case 'workspaces': return <WorkspacesView />;
      case 'workspace': return <WorkspaceDetailView id={route.id!} />;
      case 'users': return <UsersView />;
      case 'user': return <UserDetailView id={route.id!} />;
      case 'plans': return <PlansView />;
      case 'renewals': return <RenewalsView />;
      case 'enquiries': return <EnquiriesView />;
      case 'audit': return <AuditView />;
      case 'ai': return <AiUsageView />;
      case 'ai-workspace': return <AiWorkspaceView id={route.id!} />;
      case 'ai-pricing': return <AiPricingView />;
      case 'ai-calculator': return <CreditCalculatorView />;
      default: return <OverviewView />;
    }
  })();
  // Keyed by page so each navigation fades in; filter changes on the same page do not re-animate.
  return <div key={`${route.section}-${route.id ?? ''}`} className="animate-fade-in">{view}</div>;
};

const Shell = () => {
  const { route } = useRouter();
  const { user, logout } = useAuth();
  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900 dark:bg-black dark:text-slate-100">
      <a href="#platform-main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-lg focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:text-blue-700 focus:shadow">Skip to content</a>
      <header className="sticky top-0 z-40 border-b border-black/[0.06] bg-white/80 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/80">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <Link to="/admin" className="flex min-w-0 items-center gap-2 rounded-lg">
            <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-blue-700 text-sm font-bold text-white">V</span>
            <span className="min-w-0">
              <span className={cx('block truncate text-sm font-semibold leading-tight', headingText)}>Vistaar Platform</span>
              <span className="block truncate text-[11px] leading-tight text-slate-600 dark:text-slate-400">Operator · {user?.name ?? user?.email}</span>
            </span>
          </Link>
          <div className="flex items-center gap-2">
            <ThemeToggle />
            {/* Wrapped, not toggled on the link itself: the button classes set their own display. */}
            <span className="hidden sm:block"><a href="/" className={cx(btnSecondary, 'min-h-[2.25rem] whitespace-nowrap text-xs')}>Back to CRM</a></span>
            <button type="button" onClick={() => void logout()} className={cx(btnSecondary, 'min-h-[2.25rem] whitespace-nowrap px-3 text-xs')}>Sign out</button>
          </div>
        </div>
        <nav aria-label="Platform sections" className="mx-auto max-w-7xl overflow-x-auto px-2 [scrollbar-width:none] sm:px-4">
          <ul className="flex min-w-max gap-1 pb-2">
            {NAV.map((item) => {
              const current = item.sections.includes(route.section);
              return (
                <li key={item.to}>
                  <Link
                    to={item.to}
                    ariaCurrent={current ? 'page' : undefined}
                    className={cx(
                      'relative inline-flex min-h-[2.5rem] cursor-pointer items-center rounded-xl px-3 text-sm font-semibold transition-colors duration-150',
                      current ? 'bg-blue-50 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white',
                    )}
                  >
                    {item.label}
                  </Link>
                </li>
              );
            })}
            <li className="sm:hidden"><a href="/" className={cx('inline-flex min-h-[2.5rem] items-center rounded-xl px-3 text-sm font-semibold text-slate-600 dark:text-slate-400', focusRing)}>CRM</a></li>
          </ul>
        </nav>
      </header>
      <main id="platform-main" className="mx-auto max-w-7xl px-4 py-5 sm:px-6 sm:py-6">
        <Content />
      </main>
    </div>
  );
};

export default function PlatformPage() {
  const { authedRequest, user, isAuthenticated } = useAuth();
  const [access, setAccess] = useState<{ userId: string; allowed: boolean } | null>(null);
  const userId = user?.id;

  useEffect(() => {
    if (!userId || !isAuthenticated) return;
    let active = true;
    authedRequest((token) => operatorAccess(token))
      .then((result) => { if (active) setAccess({ userId, allowed: Boolean(result.data?.allowed) }); })
      .catch(() => { if (active) setAccess({ userId, allowed: false }); });
    return () => { active = false; };
  }, [authedRequest, isAuthenticated, userId]);

  useEffect(() => {
    document.title = 'Vistaar Admin';
    const { pathname, search, hash } = window.location;
    if (/^\/platform(?:\/|$)/.test(pathname)) {
      window.history.replaceState(window.history.state, '', '/admin' + pathname.slice('/platform'.length) + search + hash);
    }
  }, []);

  if (!isAuthenticated || !userId) return <AdminLoginPage />;

  if (access?.userId !== userId) {
    return <main className="flex min-h-dvh items-center justify-center bg-slate-50 dark:bg-black"><Spinner label="Checking access…" /></main>;
  }

  if (!access.allowed) return <AdminLoginPage denied />;

  return (
    <PlatformRouter>
      <Shell />
    </PlatformRouter>
  );
}
