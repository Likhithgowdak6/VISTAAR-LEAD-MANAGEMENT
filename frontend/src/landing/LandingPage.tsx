/**
 * The full public Aiware Os site, at /pricing: demo, features, integrations, industries, plans,
 * the plan builder and finder, the time-saved estimate, FAQs and the enquiry form. Loaded as its
 * own chunk, for anyone (signed in or not); the short homepage at "/" links here.
 *
 * Everything is scoped under `.vl`; nothing here touches the signed-in CRM's styles or state.
 */
import './landing.css';

import { lazy, Suspense, useDeferredValue, useEffect, useRef } from 'react';
import BrandLoader from '../components/BrandLoader';

import { bookDemo, fullSite, requestAccess } from './access';
import { scrollToSection, useRevealAll } from './motion';
import { useLightDocument, useMotionArmed, usePageMeta, useSignupStatus } from './page';
import PAGE_META from './pageMeta.json';
import { fetchCatalog } from './pricing/plans';
import { landingStore } from './store';
import { Trust, Faq, FinalCta } from './sections/Closing';
import Contact from './sections/Contact';
import Features from './sections/Features';
import Footer from './sections/Footer';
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

const Placeholder = ({ id, height }: { id: string; height: string }) => (
  <div id={id} data-tone={id === 'demo' ? 'dark' : 'light'} style={{ minHeight: height, background: id === 'demo' ? undefined : 'var(--paper)' }}>
    <BrandLoader label={id === 'demo' ? 'Loading demo…' : 'Loading pricing…'} />
  </div>
);

export default function LandingPage() {
  const root = useRef<HTMLDivElement>(null);
  const motion = useMotionArmed();
  useRevealAll(root);
  useLightDocument();
  useSignupStatus();
  usePageMeta(PAGE_META.pricing);
  // The header and hero paint first; React renders the rest of the page in an interruptible
  // background pass right after, so a slow phone shows the headline without waiting for it.
  const rest = useDeferredValue(true, false);

  // Declared before the section-link effect below, so it is set by the time that one runs.
  useEffect(() => {
    fullSite.mounted = true;
    return () => { fullSite.mounted = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    let timer = 0;
    const idle = (window as Window & { requestIdleCallback?: (fn: () => void) => number }).requestIdleCallback ?? ((fn: () => void) => window.setTimeout(fn, 1200));
    idle(() => { if (alive) { void loadDemo(); void loadPricing(); } });
    // A shared link such as /#pricing lands on its section once the lazy parts exist.
    // The browser's own restoration would fight the jump below once the lazy parts change height.
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
    const hash = window.location.hash.slice(1);
    if (hash) {
      // Two links open the enquiry form in a mode rather than at a place: #request-access (from
      // sign-in and the homepage, when sign-up is closed) and #book-demo (from the homepage).
      const open = () => (hash === 'request-access' ? requestAccess() : hash === 'book-demo' ? bookDemo() : scrollToSection(hash));
      Promise.all([loadDemo(), loadPricing()]).then(() => { if (alive) timer = window.setTimeout(open, 350); });
    }
    // Leaving before the jump happens cancels it, so it cannot act on another page.
    return () => { alive = false; window.clearTimeout(timer); };
  }, []);

  // The admin's plans. Until they answer, the page shows the catalog plans without prices.
  useEffect(() => {
    let active = true;
    void fetchCatalog().then((catalog) => { if (active) landingStore.setCatalog(catalog); });
    return () => { active = false; };
  }, []);

  return (
    <div ref={root} className="vl" data-motion={motion ? 'on' : 'off'}>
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
