/**
 * The full product tour, at /demo: the interactive demo, features, how it works, integrations,
 * industries, trust, FAQs and the enquiry form. Loaded as its own chunk, for anyone (signed in or
 * not). No prices: plan and pricing links go to /pricing.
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

// The heaviest interactive piece loads after the first paint, then immediately in idle time.
const loadDemo = () => import('./sections/Demo');
const Demo = lazy(loadDemo);

const Placeholder = () => (
  <div id="demo" data-tone="dark" style={{ minHeight: '56rem' }}>
    <BrandLoader label="Loading demo…" />
  </div>
);

export default function LandingPage() {
  const root = useRef<HTMLDivElement>(null);
  const motion = useMotionArmed();
  useRevealAll(root);
  useLightDocument();
  useSignupStatus();
  usePageMeta(PAGE_META.demo);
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
    idle(() => { if (alive) void loadDemo(); });
    // A shared link such as /demo#features lands on its section once the lazy part exists.
    // The browser's own restoration would fight the jump below once the lazy parts change height.
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
    const hash = window.location.hash.slice(1);
    if (hash) {
      // Two links open the enquiry form in a mode rather than at a place: #request-access and
      // #book-demo (from the homepage and older links).
      const open = () => (hash === 'request-access' ? requestAccess() : hash === 'book-demo' ? bookDemo() : scrollToSection(hash));
      loadDemo().then(() => { if (alive) timer = window.setTimeout(open, 350); });
    }
    // Leaving before the jump happens cancels it, so it cannot act on another page.
    return () => { alive = false; window.clearTimeout(timer); };
  }, []);

  // The admin's plans: integrations and industries name the plans that include a feature.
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
            <Suspense fallback={<Placeholder />}><Demo /></Suspense>
            <Features />
            <Workflow />
            <Integrations />
            <Industries />
            <Trust />
            <div className="overflow-clip rounded-[2.5rem] sm:rounded-[3.5rem]"><Faq /></div>
            <Contact />
            <FinalCta />
          </>
        ) : null}
      </main>
      {rest ? <Footer page="demo" /> : null}
    </div>
  );
}
