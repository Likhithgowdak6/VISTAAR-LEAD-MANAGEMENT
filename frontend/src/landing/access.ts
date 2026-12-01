/**
 * Where "Get started" goes. With self-serve sign-up open it is registration; with sign-up closed
 * (an invite-only launch) it is the enquiry form, as a request for access - never a dead end.
 *
 * The enquiry form lives on the full site at /pricing. On a page without it (the short homepage)
 * these actions open it there, in the right mode, through a section link the full site handles:
 * #request-access, #book-demo or #contact.
 */
import { scrollToSection } from './motion';
import type { PlanKey } from './pricing/plans';
import { landingStore, type InterestedPlan, type Signup } from './store';

export const PRICING_PAGE = '/pricing';

/** Unknown (still loading, or unreachable): registration, where /login explains if it is closed. */
export const signupOpen = (signup: Signup) => signup === null || signup.enabled;

export const registerHref = (plan?: InterestedPlan) =>
  plan && plan !== 'undecided' ? `/login?mode=register&plan=${plan}` : '/login?mode=register';

/**
 * True on the full site, which has the enquiry form. Decided by the page, not only by the form's
 * presence: on /pricing the form may not have rendered yet, and the mode must still be kept.
 */
const onFullSite = () => typeof document !== 'undefined'
  && (fullSite.mounted || window.location.pathname === PRICING_PAGE || Boolean(document.getElementById('contact')));

/**
 * Set by the full site while it is on screen. It can briefly be at another address - an old
 * "/#pricing" link renders it before the address becomes /pricing - and must still act in place.
 */
export const fullSite = { mounted: false };

/** Leaving for another page. An object, so tests can watch it (jsdom cannot navigate). */
export const navigation = { assign: (url: string) => window.location.assign(url) };

const openOnPricingPage = (section: string) => navigation.assign(`${PRICING_PAGE}#${section}`);

export function requestAccess(plan: InterestedPlan = 'undecided') {
  if (!onFullSite()) {
    openOnPricingPage('request-access');
    return;
  }
  landingStore.prefillContact({ kind: 'registration', plan, attachPlan: plan === 'custom' });
  scrollToSection('contact');
}

/** "Book a demo": the enquiry form in demo mode. */
export function bookDemo() {
  if (!onFullSite()) {
    openOnPricingPage('book-demo');
    return;
  }
  landingStore.prefillContact({ kind: 'demo', plan: 'undecided', attachPlan: false });
  scrollToSection('contact');
}

/** "Contact us for pricing" and "Talk to us": the enquiry form, about one plan or a custom one. */
export function askForPricing(plan: PlanKey | 'custom') {
  if (!onFullSite()) {
    openOnPricingPage('contact');
    return;
  }
  landingStore.prefillContact({ kind: plan === 'custom' ? 'custom_plan' : 'pricing', plan, attachPlan: plan === 'custom' });
  scrollToSection('contact');
}
