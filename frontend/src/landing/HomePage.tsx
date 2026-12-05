/**
 * The public homepage at "/", for signed-out web visitors: six sections and the footer.
 * Loaded as its own small chunk. The full site - demo, plans and prices, FAQs and the enquiry
 * form - is LandingPage at /pricing, loaded only when a visitor goes there.
 *
 * Everything is scoped under `.vl`; nothing here touches the signed-in CRM's styles or state.
 */
import './landing.css';

import { useEffect, useRef } from 'react';

import { scrollToSection, useRevealAll } from './motion';
import { useLightDocument, useMotionArmed, usePageMeta, useSignupStatus } from './page';
import PAGE_META from './pageMeta.json';
import Footer from './sections/Footer';
import { Benefits, CloserLook, HomeCta, HomeHeader, HomeHero, HowItWorks, PlanGuide } from './sections/Home';

/** Homepage sections a link can point at. Any other "/#section" opens on /pricing (App.tsx). */
const HOME_LINKS = new Set(['benefits', 'closer-look', 'how-it-works', 'choose-plan', 'get-started']);

export default function HomePage() {
  const root = useRef<HTMLDivElement>(null);
  const motion = useMotionArmed();
  useRevealAll(root);
  useLightDocument();
  useSignupStatus();
  usePageMeta(PAGE_META.home);

  // A shared link to a homepage section (/#how-it-works) lands on it once the page has laid out.
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (!HOME_LINKS.has(hash)) return undefined;
    const frame = requestAnimationFrame(() => scrollToSection(hash));
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div ref={root} className="vl vl-home" data-motion={motion ? 'on' : 'off'}>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[70] focus:rounded-full focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-black">Skip to content</a>
      <HomeHeader />
      <main id="main">
        <HomeHero />
        <Benefits />
        <CloserLook />
        <HowItWorks />
        <PlanGuide />
        <HomeCta />
      </main>
      <Footer home />
    </div>
  );
}
