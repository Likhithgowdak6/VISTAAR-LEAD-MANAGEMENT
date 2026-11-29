/**
 * A small History-API router for /platform.
 *
 * FILTERS LIVE IN THE URL. A drill-down from the overview lands on `/platform/workspaces?status=expired`;
 * opening a workspace pushes its own URL; Back returns to the list with the same filters, scroll
 * restored by the browser. A refresh or a shared link reproduces the same view.
 */
import { type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import { cx, focusRing } from './kit';
import { parseRoute, RouterContext, useRouter } from './routing';

export const PlatformRouter = ({ children }: { children: ReactNode }) => {
  const [route, setRoute] = useState(() => parseRoute(window.location));

  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((to: string, { replace = false }: { replace?: boolean } = {}) => {
    const current = window.location.pathname + window.location.search + window.location.hash;
    if (to === current) return;
    const samePage = new URL(to, window.location.origin).pathname === window.location.pathname;
    if (replace) window.history.replaceState(null, '', to);
    else window.history.pushState(null, '', to);
    setRoute(parseRoute(window.location));
    if (!samePage) {
      window.scrollTo({ top: 0 });
      // Move focus to the new page's heading so a screen reader announces where it landed.
      requestAnimationFrame(() => document.getElementById('platform-main-heading')?.focus());
    }
  }, []);

  const setParams = useCallback(
    (updates: Record<string, string | null | undefined>, { replace = true }: { replace?: boolean } = {}) => {
      const params = new URLSearchParams(window.location.search);
      for (const [key, value] of Object.entries(updates)) {
        if (value === null || value === undefined || value === '') params.delete(key);
        else params.set(key, value);
      }
      const search = params.toString();
      navigate(window.location.pathname + (search ? `?${search}` : ''), { replace });
    },
    [navigate],
  );

  const value = useMemo(() => ({ route, navigate, setParams }), [route, navigate, setParams]);
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
};

/** A real anchor (middle-click and copy-link work) that navigates in place on a plain click. */
export const Link = ({
  to,
  children,
  className,
  ariaLabel,
  ariaCurrent,
}: {
  to: string;
  children: ReactNode;
  className?: string;
  ariaLabel?: string;
  ariaCurrent?: 'page' | undefined;
}) => {
  const { navigate } = useRouter();
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(to);
  };
  return (
    <a href={to} onClick={onClick} aria-label={ariaLabel} aria-current={ariaCurrent} className={cx(focusRing, className)}>
      {children}
    </a>
  );
};
