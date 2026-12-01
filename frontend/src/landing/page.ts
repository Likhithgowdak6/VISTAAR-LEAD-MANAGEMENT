/**
 * What every public page needs, shared by the homepage (/) and the full site (/pricing).
 */
import { useEffect, useState } from 'react';

import { getSignupOptions } from '../api/endpoints';
import { useReducedMotion } from './motion';
import { landingStore } from './store';

const BOT = /bot|crawl|spider|slurp|lighthouse|headless|prerender/i;

const setAttribute = (selector: string, attribute: string, value: string) => {
  const element = document.head.querySelector(selector);
  const previous = element?.getAttribute(attribute) ?? null;
  element?.setAttribute(attribute, value);
  return () => { if (element && previous !== null) element.setAttribute(attribute, previous); };
};

/**
 * Title, description, canonical URL and og:url for one page, put back when it unmounts. The domain
 * is the one in index.html's canonical link, so it is defined in one place.
 */
export function usePageMeta({ title, description, path }: { title: string; description: string; path: string }) {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = title;
    const canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    const origin = canonical?.href ? new URL(canonical.href).origin : window.location.origin;
    const url = new URL(path, origin).href;
    const restore = [
      setAttribute('link[rel="canonical"]', 'href', url),
      setAttribute('meta[property="og:url"]', 'content', url),
      setAttribute('meta[name="description"]', 'content', description),
    ];
    return () => {
      document.title = previousTitle;
      restore.forEach((undo) => undo());
    };
  }, [title, description, path]);
}

/**
 * The CRM's dark theme restyles generic utilities (bg-white and friends) globally. The public site
 * has its own art direction, so it steps out of that theme while it is on screen.
 */
export function useLightDocument() {
  useEffect(() => {
    const html = document.documentElement;
    const wasDark = html.classList.contains('dark');
    html.classList.remove('dark');
    return () => { if (wasDark) html.classList.add('dark'); };
  }, []);
}

/** Reveal motion is armed only for people: crawlers, audits and reduced motion see content at once. */
export function useMotionArmed() {
  const reduced = useReducedMotion();
  const [person] = useState(() => typeof navigator !== 'undefined' && !BOT.test(navigator.userAgent) && !navigator.webdriver);
  return person && !reduced;
}

/** Whether self-serve sign-up is open. Until it answers, "Get started" links to registration. */
export function useSignupStatus() {
  useEffect(() => {
    let active = true;
    getSignupOptions()
      .then((result) => { if (active) landingStore.setSignup({ enabled: Boolean(result.data?.enabled), inviteRequired: Boolean(result.data?.inviteRequired) }); })
      .catch(() => { /* unknown: "Get started" keeps linking to registration, which explains itself */ });
    return () => { active = false; };
  }, []);
}
