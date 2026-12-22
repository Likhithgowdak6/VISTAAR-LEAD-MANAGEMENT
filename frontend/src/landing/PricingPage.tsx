/**
 * Prices and plans, at /pricing: the Basic offer first, then every plan and the comparison, the
 * plan builder and finder, the time-saved estimate, pricing questions and the enquiry form (for
 * access and pricing questions). Loaded as its own chunk, for anyone (signed in or not).
 *
 * Every price comes from the admin's catalog (GET /public/plans). The product tour - interactive
 * demo, features, integrations, industries - is LandingPage at /demo.
 *
 * Everything is scoped under `.vl`; nothing here touches the signed-in CRM's styles or state.
 */
import './landing.css';

import { useEffect, useRef } from 'react';

import { fullSite, requestAccess } from './access';
import { PRICING_FAQS } from './content';
import { scrollToSection, useRevealAll } from './motion';
import { useLightDocument, useMotionArmed, usePageMeta, useSignupStatus } from './page';
import PAGE_META from './pageMeta.json';
import { fetchCatalog } from './pricing/plans';
import BasicOffer from './sections/BasicOffer';
import { Faq } from './sections/Closing';
import Contact from './sections/Contact';
import Footer from './sections/Footer';
import { HomeHeader } from './sections/Home';
import PricingGroup from './sections/PricingGroup';
import { landingStore } from './store';

export default function PricingPage() {
  const root = useRef<HTMLDivElement>(null);
  const motion = useMotionArmed();
  useRevealAll(root);
  useLightDocument();
  useSignupStatus();
  usePageMeta(PAGE_META.pricing);

  // Declared before the section-link effect below, so it is set by the time that one runs.
  useEffect(() => {
    fullSite.mounted = true;
    return () => { fullSite.mounted = false; };
  }, []);

  // A shared link (/pricing#builder, /pricing#request-access) lands once the page has laid out.
  useEffect(() => {
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
    const hash = window.location.hash.slice(1);
    if (!hash) return undefined;
    const timer = window.setTimeout(() => (hash === 'request-access' ? requestAccess() : scrollToSection(hash)), 350);
    return () => window.clearTimeout(timer);
  }, []);

  // The admin's plans. Until they answer, prices show as placeholders.
  useEffect(() => {
    let active = true;
    void fetchCatalog().then((catalog) => { if (active) landingStore.setCatalog(catalog); });
    return () => { active = false; };
  }, []);

  return (
    <div ref={root} className="vl vl-pricing" data-motion={motion ? 'on' : 'off'}>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[70] focus:rounded-full focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-black">Skip to content</a>
      <HomeHeader current="pricing" />
      <main id="main">
        <BasicOffer />
        <PricingGroup />
        <div className="overflow-clip rounded-[2.5rem] sm:rounded-[3.5rem]"><Faq id="pricing-faq" items={PRICING_FAQS} title="Pricing questions." /></div>
        <Contact />
      </main>
      <Footer page="pricing" />
    </div>
  );
}
