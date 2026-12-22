/**
 * THE PUBLIC PAGES AND WHERE A SECTION LINK BELONGS.
 *
 *   /         the short homepage
 *   /pricing  prices and plans only: the Basic offer, the plans, the builder, pricing FAQs and the
 *             enquiry form (for access and pricing questions)
 *   /demo     the full product tour: interactive demo, features, integrations, industries, FAQs
 *             and the enquiry form
 *   /product  the first address of the full site; always moves to /demo or /pricing
 *
 * Old links name a section with a hash (/#demo, /pricing#demo, /product#faq). Each one opens on
 * the page that now has that section; the query string and the hash travel with it.
 */
export const HOME_PATH = '/';
export const PRICING_PATH = '/pricing';
export const DEMO_PATH = '/demo';
export const LEGACY_PRODUCT_PATH = '/product';

export type PublicPath = typeof HOME_PATH | typeof PRICING_PATH | typeof DEMO_PATH;

/** Sections on the homepage. */
export const HOME_SECTIONS: ReadonlySet<string> = new Set(['', 'top', 'main', 'benefits', 'how-it-works', 'get-started']);

/** Sections that exist only on /pricing. `choose-plan` was the homepage's plan guide. */
export const PRICING_SECTIONS: ReadonlySet<string> = new Set(['offer', 'pricing', 'compare', 'builder', 'finder', 'roi', 'pricing-faq', 'choose-plan']);

/** What /pricing can open in place: its own sections, the top, and the enquiry form. */
const ON_PRICING: ReadonlySet<string> = new Set([...PRICING_SECTIONS, '', 'top', 'main', 'request-access', 'contact']);

const section = (hash: string) => hash.replace(/^#/, '');

/** The page a public address should show, or null for anything that is not a public page. */
export function publicPageFor(pathname: string, hash: string): PublicPath | null {
  const id = section(hash);
  switch (pathname) {
    case PRICING_PATH:
      return ON_PRICING.has(id) ? PRICING_PATH : DEMO_PATH;
    case DEMO_PATH:
    case LEGACY_PRODUCT_PATH:
      return PRICING_SECTIONS.has(id) ? PRICING_PATH : DEMO_PATH;
    case HOME_PATH:
      if (HOME_SECTIONS.has(id)) return HOME_PATH;
      // Asking for access is a pricing question: Basic and its sign-up are on /pricing.
      return PRICING_SECTIONS.has(id) || id === 'request-access' ? PRICING_PATH : DEMO_PATH;
    default:
      return null;
  }
}

/** Rewrites the address to another public page, keeping the query and the section. Safe to repeat. */
export function moveTo(path: PublicPath) {
  window.history.replaceState(window.history.state, '', path + window.location.search + window.location.hash);
}

/** /pricing and /demo (and /product before it moves): shown to anyone, signed in or not. */
export const isFullPagePath = (pathname: string) =>
  pathname === PRICING_PATH || pathname === DEMO_PATH || pathname === LEGACY_PRODUCT_PATH;
