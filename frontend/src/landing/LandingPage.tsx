/**
 * The public VISTAAR CRM site. Loaded as its own chunk, only for signed-out web visitors at "/".
 *
 * Everything is scoped under `.vl`; nothing here touches the signed-in CRM's styles or state.
 */
import './landing.css';

import { lazy, Suspense, useDeferredValue, useEffect, useRef, useState } from 'react';

import { getSignupOptions } from '../api/endpoints';
import { requestAccess } from './access';
import { scrollToSection, useReducedMotion, useRevealAll } from './motion';
import { fetchCatalog } from './pricing/plans';
import { landingStore } from './store';
import { Trust, Faq, FinalCta, Footer } from './sections/Closing';
import Contact from './sections/Contact';
import Features from './sections/Features';
import Header from './sections/Header';
import Hero from './sections/Hero';
import Industries from './sections/Industries';
import Integrations from './sections/Integrations';
import Workflow from './sections/Workflow';

// The two heaviest interactive pieces load after the first paint, then immediately in idle time.
const loadDemo = () => import('./sections/Demo');
const loadPricing = () => import('./sections/PricingGroup');
const Demo = lazy(loadDemo);
const PricingGroup = lazy(loadPricing);

const BOT = /bot|crawl|spider|slurp|lighthouse|headless|prerender/i;

const Placeholder = ({ id, height }: { id: string; height: string }) => (
  <div id={id} data-tone={id === 'demo' ? 'dark' : 'light'} style={{ minHeight: height, background: id === 'demo' ? undefined : 'var(--paper)' }} aria-busy="true" />
);

export default function LandingPage() {
  const root = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  // Reveal motion is armed only for people: crawlers and audits see every section immediately.
  const [motion] = useState(() => !reduced && typeof navigator !== 'undefined' && !BOT.test(navigator.userAgent) && !navigator.webdriver);
  useRevealAll(root);
  // The header and hero paint first; React renders the rest of the page in an interruptible
  // background pass right after, so a slow phone shows the headline without waiting for it.
  const rest = useDeferredValue(true, false);

  // The CRM's dark theme restyles generic utilities (bg-white and friends) globally. The site has
  // its own art direction, so it steps out of that theme while it is on screen.
  useEffect(() => {
    const html = document.documentElement;
    const wasDark = html.classList.contains('dark');
    html.classList.remove('dark');
    return () => { if (wasDark) html.classList.add('dark'); };
  }, []);

  useEffect(() => {
    const previous = document.title;
    document.title = 'VISTAAR CRM — AI-powered WhatsApp CRM for leads, follow-ups and sales';
    const idle = (window as Window & { requestIdleCallback?: (fn: () => void) => number }).requestIdleCallback ?? ((fn: () => void) => window.setTimeout(fn, 1200));
    idle(() => { void loadDemo(); void loadPricing(); });
    // A shared link such as /#pricing lands on its section once the lazy parts exist.
    // The browser's own restoration would fight the jump below once the lazy parts change height.
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
    const hash = window.location.hash.slice(1);
    if (hash) {
      // "/#request-access" (from sign-in, when sign-up is closed) opens the form as an access request.
      Promise.all([loadDemo(), loadPricing()]).then(() => window.setTimeout(() => (hash === 'request-access' ? requestAccess() : scrollToSection(hash)), 350));
    }
    return () => { document.title = previous; };
  }, []);

  // The admin's plans and whether self-serve sign-up is open. Until they answer, the page shows
  // the catalog plans without prices and "Get started" links to registration.
  useEffect(() => {
    let active = true;
    void fetchCatalog().then((catalog) => { if (active) landingStore.setCatalog(catalog); });
    getSignupOptions()
      .then((result) => { if (active) landingStore.setSignup({ enabled: Boolean(result.data?.enabled), inviteRequired: Boolean(result.data?.inviteRequired) }); })
      .catch(() => { /* unknown: "Get started" keeps linking to registration, which explains itself */ });
    return () => { active = false; };
  }, []);

  return (
    <div ref={root} className="vl" data-motion={motion && !reduced ? 'on' : 'off'}>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[70] focus:rounded-full focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-black">Skip to content</a>
      <Header />
      <main id="main">
        <Hero />
        {rest ? (
          <>
            <Suspense fallback={<Placeholder id="demo" height="56rem" />}><Demo /></Suspense>
            <Features />
            <Workflow />
            <Integrations />
            <Industries />
            <Suspense fallback={<Placeholder id="pricing" height="120rem" />}><PricingGroup /></Suspense>
            <Trust />
            <div className="overflow-clip rounded-[2.5rem] sm:rounded-[3.5rem]"><Faq /></div>
            <Contact />
            <FinalCta />
          </>
        ) : null}
      </main>
      {rest ? <Footer /> : null}
    </div>
  );
}
