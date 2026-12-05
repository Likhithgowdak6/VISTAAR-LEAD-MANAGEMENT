/**
 * Loads the workspace's AI credit state once for the whole app shell and keeps it fresh: after
 * an AI action finishes, when the tab comes back into view, and after a top-up.
 *
 * Only people who can use AI or manage settings ask for it - the endpoint refuses everyone else,
 * and a refusal here would only be noise.
 *
 * THE RAZORPAY RETURN. Razorpay sends the payer back to `?topup=<order>`. The redirect proves
 * nothing (anyone can type that address), so this asks crm-api to check the payment with
 * Razorpay itself, and only shows "credits added" once crm-api says the order is paid. While the
 * payment is still settling it checks again a few times, then leaves the reconciler to finish.
 */
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { type AiCreditSummary, getAiCredits, syncAiOrder } from '../../api/aiCredits';
import { useAuth } from '../../auth/AuthContext';
import {
  AI_SETTINGS_ANCHORS,
  AiCreditsContext,
  type AiCreditsValue,
  type AiSettingsSection,
  readTopupReturn,
  type TopupReturn,
} from '../../lib/ai-credits';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import { errorMessage } from '../types';

const STALE_MS = 60_000;
const TOPUP_CHECKS = [0, 3_000, 6_000, 12_000, 24_000];

/** Waits for the settings panel to render after the view switch, then brings it into view. */
const scrollToAnchor = (id: string) => {
  let tries = 0;
  const tick = () => {
    const element = document.getElementById(id);
    if (element) {
      element.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      return;
    }
    tries += 1;
    if (tries < 40) window.setTimeout(tick, 50);
  };
  window.setTimeout(tick, 0);
};

const stripTopupParam = () => {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('topup');
    // Razorpay appends its own callback fields (link id, status, signature). Nothing here reads
    // them - the server asks Razorpay directly - so they are dropped from the address bar too.
    for (const key of [...url.searchParams.keys()]) {
      if (key.startsWith('razorpay_')) url.searchParams.delete(key);
    }
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  } catch {
    // An address that cannot be rewritten just keeps its parameter; nothing reads it twice.
  }
};

export default function AiCreditsProvider({ children, onOpenSettings }: {
  children: ReactNode;
  /** Switches the shell to Settings. Absent where there is no Settings screen to open. */
  onOpenSettings?: () => void;
}) {
  const { authedRequest, permissions, isAuthenticated } = useAuth();
  const canRead = hasPermission(permissions, PERMISSIONS.AI_GENERATE) || hasPermission(permissions, PERMISSIONS.SETTINGS_MANAGE);
  const canManage = hasPermission(permissions, PERMISSIONS.SETTINGS_MANAGE);
  const [summary, setSummary] = useState<AiCreditSummary | null>(null);
  const [version, setVersion] = useState(0);
  const [topup, setTopup] = useState<TopupReturn | null>(() => {
    const orderId = readTopupReturn();
    return orderId ? { orderId, order: null, error: null, checking: true } : null;
  });
  const loadedAt = useRef(0);

  useEffect(() => {
    if (!isAuthenticated || !canRead) return undefined;
    let active = true;
    authedRequest((token) => getAiCredits(token))
      .then((result) => {
        if (!active) return;
        loadedAt.current = Date.now();
        setSummary(result.data ?? null);
      })
      // A failed read leaves the last known state (or none): costs simply are not shown.
      .catch(() => undefined);
    return () => { active = false; };
  }, [authedRequest, canRead, isAuthenticated, version]);

  const reload = useCallback(() => setVersion((value) => value + 1), []);

  // Back in the tab after a while: an automation may have spent credits meanwhile.
  useEffect(() => {
    if (!canRead) return undefined;
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - loadedAt.current > STALE_MS) reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [canRead, reload]);

  const orderId = topup?.orderId ?? null;
  useEffect(() => {
    if (!orderId || !isAuthenticated || !canManage) return undefined;
    stripTopupParam();
    let active = true;
    const timers: number[] = [];
    const check = (index: number) => {
      authedRequest((token) => syncAiOrder(token, orderId))
        .then((result) => {
          if (!active) return;
          const order = result.data ?? null;
          const settled = !order || order.status !== 'pending';
          const last = index >= TOPUP_CHECKS.length - 1;
          setTopup({ orderId, order, error: null, checking: !settled && !last });
          if (order?.status === 'paid') reload();
          if (!settled && !last) {
            timers.push(window.setTimeout(() => check(index + 1), TOPUP_CHECKS[index + 1] - TOPUP_CHECKS[index]));
          }
        })
        .catch((failure: unknown) => {
          if (active) setTopup({ orderId, order: null, error: errorMessage(failure, 'Could not check the payment.'), checking: false });
        });
    };
    check(0);
    return () => {
      active = false;
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [authedRequest, canManage, isAuthenticated, orderId, reload]);

  const openSettings = useCallback((section: AiSettingsSection = 'credits') => {
    if (!canManage || !onOpenSettings) return;
    onOpenSettings();
    scrollToAnchor(AI_SETTINGS_ANCHORS[section]);
  }, [canManage, onOpenSettings]);

  const value = useMemo<AiCreditsValue>(() => ({
    summary: canRead ? summary : null,
    canManage,
    reload,
    apply: (next) => { loadedAt.current = Date.now(); setSummary(next); },
    openSettings,
    topup,
    clearTopup: () => setTopup(null),
  }), [canManage, canRead, openSettings, reload, summary, topup]);

  return <AiCreditsContext.Provider value={value}>{children}</AiCreditsContext.Provider>;
}
