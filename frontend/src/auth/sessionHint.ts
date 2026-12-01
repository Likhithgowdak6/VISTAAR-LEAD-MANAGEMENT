/**
 * A non-secret hint that this browser was signed in last time.
 *
 * The refresh cookie is httpOnly, so the app cannot know before asking the server whether a
 * visitor has a session. The hint lets "/" show the spinner (and then the CRM) to people who were
 * signed in, and show the public site straight away to everyone else. It grants nothing: the
 * server still decides, and a wrong hint only costs a brief spinner or a brief glimpse of the site.
 */
const KEY = 'vistaar:signed-in';

export function hasSessionHint(): boolean {
  try {
    return window.localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function setSessionHint(signedIn: boolean) {
  try {
    if (signedIn) window.localStorage.setItem(KEY, '1');
    else window.localStorage.removeItem(KEY);
  } catch {
    // Storage blocked: the public site simply waits for the session check.
  }
}
