import { Capacitor } from '@capacitor/core';
import { lazy, Suspense, useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { hasSessionHint } from './auth/sessionHint';
import LoginPage from './pages/LoginPage';
import Spinner from './components/Spinner';
import { RealtimeProvider } from './realtime/RealtimeProvider';
import { ThemeProvider } from './context/ThemeContext';

const PlatformPage = lazy(() => import('./pages/PlatformPage'));
// Lazy so the public site does not download the CRM, and the CRM does not download the site.
const AppShell = lazy(() => import('./pages/AppShell'));
const LandingPage = lazy(() => import('./landing/LandingPage'));

/**
 * The public site shows at "/" for web visitors only, and only on a plain "/": any query string is
 * an app link (a WhatsApp deep link, a Meta or Google return) and keeps going to sign-in exactly as
 * before. The Android app never shows it. "/product" shows it to anyone, signed in or not.
 */
const isProductPath = () => window.location.pathname === '/product';
const isLandingPath = () =>
  !Capacitor.isNativePlatform() && window.location.pathname === '/' && !window.location.search;
const CustomerQuotePage = lazy(() => import('./pages/VenuePublicPage').then((pages) => ({ default: pages.CustomerQuotePage })));
const PublicEnquiryPage = lazy(() => import('./pages/VenuePublicPage').then((pages) => ({ default: pages.PublicEnquiryPage })));

const AuthenticatedApp = () => {
  const { isAuthenticated, bootstrapping } = useAuth();
  // Somebody who signs out of the CRM goes to sign-in, not to the marketing site.
  const [seenSession, setSeenSession] = useState(false);
  if (isAuthenticated && !seenSession) setSeenSession(true);
  const landing = isLandingPath() && !seenSession;

  // Signing in from /login lands on the CRM at "/". The CRM keeps its own tab title; the page's
  // default title describes the public site for search engines.
  useEffect(() => {
    if (isAuthenticated && window.location.pathname === '/login') window.history.replaceState(null, '', '/');
    if (isAuthenticated && !isProductPath()) document.title = 'Vistaar · Lead Console';
    else if (!isAuthenticated && !landing && !isProductPath() && !bootstrapping) document.title = 'Sign in · VISTAAR CRM';
  }, [isAuthenticated, landing, bootstrapping]);

  if (isProductPath()) return <LandingPage />;

  if (bootstrapping) {
    // No hint of a session: show the public site at once instead of a spinner.
    if (landing && !hasSessionHint()) return <LandingPage />;
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-100">
        <Spinner label="Loading…" />
      </main>
    );
  }

  if (/^\/(?:admin|platform)(?:\/|$)/.test(window.location.pathname)) return <PlatformPage />;
  if (!isAuthenticated) return landing ? <LandingPage /> : <LoginPage />;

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
