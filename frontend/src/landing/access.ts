/**
 * Where "Get started" goes. With self-serve sign-up open it is registration; with sign-up closed
 * (an invite-only launch) it is the enquiry form, as a request for access - never a dead end.
 */
import { scrollToSection } from './motion';
import type { PlanKey } from './pricing/plans';
import { landingStore, type InterestedPlan, type Signup } from './store';

/** Unknown (still loading, or unreachable): registration, where /login explains if it is closed. */
export const signupOpen = (signup: Signup) => signup === null || signup.enabled;

export const registerHref = (plan?: InterestedPlan) =>
  plan && plan !== 'undecided' ? `/login?mode=register&plan=${plan}` : '/login?mode=register';

export function requestAccess(plan: InterestedPlan = 'undecided') {
  landingStore.prefillContact({ kind: 'registration', plan, attachPlan: plan === 'custom' });
  scrollToSection('contact');
}

/** "Contact us for pricing" and "Talk to us": the enquiry form, about one plan or a custom one. */
export function askForPricing(plan: PlanKey | 'custom') {
  landingStore.prefillContact({ kind: plan === 'custom' ? 'custom_plan' : 'pricing', plan, attachPlan: plan === 'custom' });
  scrollToSection('contact');
}
