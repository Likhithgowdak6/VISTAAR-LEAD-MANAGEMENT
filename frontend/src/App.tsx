import { lazy, Suspense } from 'react';
import { AuthProvider, useAuth } from './auth/AuthContext';
import AppShell from './pages/AppShell';
import LoginPage from './pages/LoginPage';
import Spinner from './components/Spinner';
import { RealtimeProvider } from './realtime/RealtimeProvider';
import { ThemeProvider } from './context/ThemeContext';

const PlatformPage = lazy(() => import('./pages/PlatformPage'));
const CustomerQuotePage = lazy(() => import('./pages/VenuePublicPage').then((pages) => ({ default: pages.CustomerQuotePage })));
const PublicEnquiryPage = lazy(() => import('./pages/VenuePublicPage').then((pages) => ({ default: pages.PublicEnquiryPage })));

const AuthenticatedApp = () => {
  const { isAuthenticated, bootstrapping } = useAuth();

  if (bootstrapping) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-100">
        <Spinner label="Loading…" />
      </main>
    );
  }

  if (!isAuthenticated) {
    return <LoginPage />;
  }

  // /platform and everything under it (workspaces, users, plans...) is the operator dashboard.
  if (window.location.pathname === '/platform' || window.location.pathname.startsWith('/platform/')) return <PlatformPage />;

  return (
    <RealtimeProvider>
      <AppShell />
    </RealtimeProvider>
  );
};

const App = () => (
  <ThemeProvider>
    <Suspense fallback={<main className="p-4"><Spinner label="Loading…" /></main>}>
      {window.location.pathname === '/enquire' ? <PublicEnquiryPage />
        : window.location.pathname === '/quote' ? <CustomerQuotePage />
          : <AuthProvider><AuthenticatedApp /></AuthProvider>}
    </Suspense>
  </ThemeProvider>
);

export default App;
