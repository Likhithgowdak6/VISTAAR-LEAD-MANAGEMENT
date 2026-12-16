import { Capacitor } from '@capacitor/core';

/**
 * Connect WhatsApp leaves the CRM: the browser (or, in the APK, the phone's own browser) goes to
 * Meta, and Meta returns it to a fixed server callback. Only an attempt id ever comes back - the
 * code is consumed on the server - so the dashboard learns the outcome by asking the API.
 *
 * Two ways back, both handled:
 * - Web: the callback redirects to `/?whatsappSignup=<attempt>&whatsappAccount=<account>`.
 * - Android: the WebView never navigates, so the attempt is remembered here before leaving and
 *   re-checked when the app returns to the foreground (or starts again after being killed).
 *
 * An attempt id grants nothing by itself: the status API also requires the same signed-in
 * workspace, admin and account that started it.
 */

export interface PendingSignup { attemptId: string; accountId: string }
const KEY = 'vistaar.whatsappSignup';
// The server forgets an attempt after 15 minutes; remembering it longer would only show "expired".
const MAX_AGE_MS = 15 * 60_000;
const ATTEMPT = /^[A-Za-z0-9_-]{22}$/;
const ACCOUNT = /^[a-f\d]{24}$/i;
const valid = (value: Partial<PendingSignup> | null | undefined): value is PendingSignup =>
  Boolean(value && ATTEMPT.test(value.attemptId ?? '') && ACCOUNT.test(value.accountId ?? ''));

export const signupPlatform = (): 'web' | 'android' =>
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android' ? 'android' : 'web';

export const savePendingSignup = (pending: PendingSignup, now = Date.now()): void => {
  try { window.localStorage.setItem(KEY, JSON.stringify({ ...pending, at: now })); } catch { /* storage disabled */ }
};

export const readPendingSignup = (now = Date.now()): PendingSignup | null => {
  try {
    const raw = JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as (PendingSignup & { at?: number }) | null;
    if (!valid(raw) || typeof raw.at !== 'number' || now - raw.at > MAX_AGE_MS || raw.at > now) return null;
    return { attemptId: raw.attemptId, accountId: raw.accountId };
  } catch {
    return null;
  }
};

export const clearPendingSignup = (): void => {
  try { window.localStorage.removeItem(KEY); } catch { /* storage disabled */ }
};

/** The web return trip. `'expired'` when the callback found no live attempt. */
export const readSignupReturn = (
  search: string = typeof window === 'undefined' ? '' : window.location.search,
): PendingSignup | 'expired' | null => {
  const params = new URLSearchParams(search);
  const attemptId = params.get('whatsappSignup');
  if (!attemptId) return null;
  const candidate = { attemptId, accountId: params.get('whatsappAccount') ?? '' };
  return valid(candidate) ? candidate : 'expired';
};

export const clearSignupReturn = (): void => {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has('whatsappSignup') && !url.searchParams.has('whatsappAccount')) return;
  url.searchParams.delete('whatsappSignup');
  url.searchParams.delete('whatsappAccount');
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
};

/** Whatever signup the dashboard should resume on load: the web return first, then a remembered one. */
export const signupToResume = (): PendingSignup | 'expired' | null => readSignupReturn() ?? readPendingSignup();
