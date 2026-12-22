/**
 * Where "Get started" goes. With self-serve sign-up open it is registration; with sign-up closed
 * (an invite-only launch) it is the enquiry form, as a request for access - never a dead end.
 *
 * The enquiry form is on /pricing and on /demo. On a page without it (the short homepage) these
 * actions open it on the page the question belongs to, in the right mode, through a section link
 * that page handles: /pricing#request-access, /pricing#contact or /demo#book-demo.
 */
import { scrollToSection } from './motion';
import type { PlanKey } from './pricing/plans';
import { DEMO_PATH, PRICING_PATH } from './routes';
import { landingStore, type InterestedPlan, type Signup } from './store';

export const PRICING_PAGE = PRICING_PATH;
export const DEMO_PAGE = DEMO_PATH;

/** Unknown (still loading, or unreachable): registration, where /login explains if it is closed. */
export const signupOpen = (signup: Signup) => signup === null || signup.enabled;

export const registerHref = (plan?: InterestedPlan) =>
  plan && plan !== 'undecided' ? `/login?mode=register&plan=${plan}` : '/login?mode=register';

/**
 * True on a page with the enquiry form (/pricing or /demo). Decided by the page, not only by the
 * form's presence: the form may not have rendered yet, and the mode must still be kept.
 */
const onFullSite = () => typeof document !== 'undefined'
  && (fullSite.mounted || window.location.pathname === PRICING_PAGE || window.location.pathname === DEMO_PAGE
    || Boolean(document.getElementById('contact')));

/**
 * Set by /pricing and /demo while on screen. Either can briefly be at another address - an old
 * "/#pricing" link renders it before the address moves - and must still act in place.
 */
export const fullSite = { mounted: false };

/** Leaving for another page. An object, so tests can watch it (jsdom cannot navigate). */
export const navigation = { assign: (url: string) => window.location.assign(url) };

const openOn = (page: string, section: string) => navigation.assign(`${page}#${section}`);

export function requestAccess(plan: InterestedPlan = 'undecided') {
  if (!onFullSite()) {
    openOn(PRICING_PAGE, 'request-access');
    return;
  }
  landingStore.prefillContact({ kind: 'registration', plan, attachPlan: plan === 'custom' });
  scrollToSection('contact');
}

/** "Book a demo": the enquiry form in demo mode. */
export function bookDemo() {
  if (!onFullSite()) {
    openOn(DEMO_PAGE, 'book-demo');
    return;
  }
  landingStore.prefillContact({ kind: 'demo', plan: 'undecided', attachPlan: false });
  scrollToSection('contact');
}

/** "Contact us for pricing" and "Talk to us": the enquiry form, about one plan or a custom one. */
export function askForPricing(plan: PlanKey | 'custom') {
  if (!onFullSite()) {
    openOn(PRICING_PAGE, 'contact');
    return;
  }
  landingStore.prefillContact({ kind: plan === 'custom' ? 'custom_plan' : 'pricing', plan, attachPlan: plan === 'custom' });
  scrollToSection('contact');
}
