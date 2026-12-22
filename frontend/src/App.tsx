import { Capacitor } from '@capacitor/core';
import { lazy, Suspense, useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { hasSessionHint } from './auth/sessionHint';
import LoginPage from './pages/LoginPage';
import BrandLoader from './components/BrandLoader';
import { RealtimeProvider } from './realtime/RealtimeProvider';
import { ThemeProvider } from './context/ThemeContext';
import { HOME_PATH, isFullPagePath, moveTo, PRICING_PATH, publicPageFor } from './landing/routes';

const PlatformPage = lazy(() => import('./pages/PlatformPage'));
// Lazy so the public site does not download the CRM, and the CRM does not download the site.
// Each public page is its own chunk: "/" stays light and /pricing does not carry the demo.
const AppShell = lazy(() => import('./pages/AppShell'));
const HomePage = lazy(() => import('./landing/HomePage'));
const PricingPage = lazy(() => import('./landing/PricingPage'));
const LandingPage = lazy(() => import('./landing/LandingPage'));

/**
 * THE PUBLIC SITE (routes in landing/routes.ts).
 *  - "/" shows the short homepage to signed-out web visitors, and only on a plain "/": any query
 *    string is an app link (a WhatsApp deep link, a Meta or Google return) and keeps going to
 *    sign-in exactly as before. The Android app never shows it. Signed in, "/" is the CRM.
 *  - "/pricing" is prices and plans; "/demo" is the full product tour. Both are for anyone.
 *  - "/product", the first address of the full site, becomes "/demo" with the same query and section.
 *  - A section link opens on the page that has the section: /#demo and /pricing#demo go to
 *    /demo#demo, /#pricing and /demo#builder go to /pricing.
 */
const isLandingPath = () =>
  !Capacitor.isNativePlatform() && window.location.pathname === HOME_PATH && !window.location.search;
const fullPage = (path: string) => (path === PRICING_PATH ? <PricingPage /> : <LandingPage />);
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
    const publicPage = isFullPagePath(window.location.pathname);
    if (isAuthenticated && !publicPage) document.title = 'Aiware Os · Lead Console';
    else if (!isAuthenticated && !landing && !publicPage && !bootstrapping) document.title = 'Sign in · Aiware Os';
  }, [isAuthenticated, landing, bootstrapping]);

  // The homepage, unless the link points at a section that lives on /pricing or /demo. The address
  // only moves once the visitor is known to be signed out: a signed-in user whose session is still
  // being restored must still fall through to the CRM at "/".
  const publicHome = (signedOut: boolean) => {
    const target = publicPageFor(HOME_PATH, window.location.hash) ?? HOME_PATH;
    if (target === HOME_PATH) return <HomePage />;
    if (signedOut) moveTo(target);
    return fullPage(target);
  };

  if (isFullPagePath(window.location.pathname)) return fullPage(window.location.pathname);

  if (bootstrapping) {
    // No hint of a session: show the public site at once instead of a spinner.
    if (landing && !hasSessionHint()) return publicHome(false);
    return (
      <main>
        <BrandLoader fullScreen />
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
  // /product, and a section link that belongs on the other page, move before anything renders.
  if (isFullPagePath(window.location.pathname)) {
    const target = publicPageFor(window.location.pathname, window.location.hash);
    if (target && target !== window.location.pathname) moveTo(target);
  }
  return (
    <ThemeProvider>
      <Suspense fallback={<main><BrandLoader fullScreen /></main>}>
        {window.location.pathname === '/enquire' ? <PublicEnquiryPage />
          : window.location.pathname === '/quote' ? <CustomerQuotePage />
            : <AuthProvider><AuthenticatedApp /></AuthProvider>}
      </Suspense>
    </ThemeProvider>
  );
};

export default App;
