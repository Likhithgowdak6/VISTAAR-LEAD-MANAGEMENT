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
// The short homepage and the full site are separate chunks too: "/" stays light.
const AppShell = lazy(() => import('./pages/AppShell'));
const HomePage = lazy(() => import('./landing/HomePage'));
const LandingPage = lazy(() => import('./landing/LandingPage'));

/**
 * THE PUBLIC SITE.
 *  - "/" shows the short homepage to signed-out web visitors, and only on a plain "/": any query
 *    string is an app link (a WhatsApp deep link, a Meta or Google return) and keeps going to
 *    sign-in exactly as before. The Android app never shows it. Signed in, "/" is the CRM.
 *  - "/pricing" is the full site (demo, plans, builder, FAQs, enquiry form), for anyone.
 *  - "/product", its first address, becomes "/pricing" with the same query and section.
 *  - A "/#section" link whose section moved to the full site, such as /#pricing, /#demo or
 *    /#request-access, opens it on "/pricing".
 */
const PRICING_PATH = '/pricing';
const LEGACY_PRICING_PATH = '/product';
const HOME_SECTIONS = new Set(['', 'top', 'main', 'benefits', 'closer-look', 'how-it-works', 'choose-plan', 'get-started']);
const isPricingPath = () => window.location.pathname === PRICING_PATH || window.location.pathname === LEGACY_PRICING_PATH;
const isLandingPath = () =>
  !Capacitor.isNativePlatform() && window.location.pathname === '/' && !window.location.search;
/** Rewrites the address to /pricing, keeping the query and the section. Safe to call twice. */
const moveToPricing = () =>
  window.history.replaceState(window.history.state, '', PRICING_PATH + window.location.search + window.location.hash);
const CustomerQuotePage = lazy(() => import('./pages/VenuePublicPage').then((pages) => ({ default: pages.CustomerQuotePage })));
const PublicEnquiryPage = lazy(() => import('./pages/VenuePublicPage').then((pages) => ({ default: pages.PublicEnquiryPage })));

const AuthenticatedApp = () => {
  const { isAuthenticated, bootstrapping } = useAuth();
  // Somebody who signs out of the CRM goes to sign-in, not to the marketing site.
  const [seenSession, setSeenSession] = useState(false);
  if (isAuthenticated && !seenSession) setSeenSession(true);
  const landing = isLandingPath() && !seenSession;

  // Signing in from /login lands on the CRM at "/". The CRM keeps its own tab title; the public
  // pages set their own titles and canonical links.
  useEffect(() => {
    if (isAuthenticated && window.location.pathname === '/login') window.history.replaceState(null, '', '/');
    if (isAuthenticated && !isPricingPath()) document.title = 'Vistaar · Lead Console';
    else if (!isAuthenticated && !landing && !isPricingPath() && !bootstrapping) document.title = 'Sign in · VISTAAR CRM';
  }, [isAuthenticated, landing, bootstrapping]);

  // The homepage, unless the link points at a section that lives on the full site. The address
  // only becomes /pricing once the visitor is known to be signed out: a signed-in user whose session
  // is still being restored must still fall through to the CRM at "/".
  const publicHome = (signedOut: boolean) => {
    if (!HOME_SECTIONS.has(window.location.hash.slice(1))) {
      if (signedOut) moveToPricing();
      return <LandingPage />;
    }
    return <HomePage />;
  };

  if (isPricingPath()) return <LandingPage />;

  if (bootstrapping) {
    // No hint of a session: show the public site at once instead of a spinner.
    if (landing && !hasSessionHint()) return publicHome(false);
    return (
      <main className="crm flex min-h-screen items-center justify-center bg-canvas">
        <Spinner label="Loading…" />
      </main>
    );
  }

  if (/^\/(?:admin|platform)(?:\/|$)/.test(window.location.pathname)) return <PlatformPage />;
  if (!isAuthenticated) return landing ? publicHome(true) : <LoginPage />;

  return (
    <RealtimeProvider>
      <AppShell />
    </RealtimeProvider>
  );
};

const App = () => {
  if (window.location.pathname === LEGACY_PRICING_PATH) moveToPricing();
  return (
    <ThemeProvider>
      <Suspense fallback={<main className="p-4"><Spinner label="Loading…" /></main>}>
        {window.location.pathname === '/enquire' ? <PublicEnquiryPage />
          : window.location.pathname === '/quote' ? <CustomerQuotePage />
            : <AuthProvider><AuthenticatedApp /></AuthProvider>}
      </Suspense>
    </ThemeProvider>
  );
};

export default App;
