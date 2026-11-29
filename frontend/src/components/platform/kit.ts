/**
 * Non-component helpers for the platform admin: class strings, formatting and data loading.
 * Kept apart from ui.tsx so that file exports components only (fast refresh).
 */
import { useEffect, useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { errorMessage } from '../types';

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');

export const card = 'rounded-2xl border border-black/[0.06] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04)] dark:border-white/10 dark:bg-slate-900';
export const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-blue-400 dark:focus-visible:ring-offset-slate-900';
export const btnBase = cx('inline-flex min-h-[2.5rem] cursor-pointer items-center justify-center gap-1.5 rounded-xl px-3.5 text-sm font-semibold transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50', focusRing);
export const btnPrimary = cx(btnBase, 'bg-blue-700 text-white hover:bg-blue-800 dark:bg-blue-700 dark:hover:bg-blue-600');
export const btnSecondary = cx(btnBase, 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800');
export const btnGhost = cx(btnBase, 'text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-blue-900/30');
export const btnDanger = cx(btnBase, 'bg-red-700 text-white hover:bg-red-800');
export const inputBase = cx('min-h-[2.5rem] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100', focusRing);
export const labelText = 'text-xs font-semibold text-slate-700 dark:text-slate-300';
export const mutedText = 'text-sm text-slate-600 dark:text-slate-400';
export const headingText = 'text-slate-900 dark:text-slate-50';

export const planTone = (plan: string): 'basic' | 'mid' | 'max' | 'neutral' =>
  (plan === 'basic' || plan === 'mid' || plan === 'max' ? plan : 'neutral');

// --------------------------------------------------------------------------------------------
// Formatting
// --------------------------------------------------------------------------------------------

const RUPEES = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const RUPEES_EXACT = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });
const COUNT = new Intl.NumberFormat('en-IN');

export const formatPaise = (paise: number | null | undefined, exact = false) =>
  typeof paise === 'number' ? (exact ? RUPEES_EXACT : RUPEES).format(paise / 100) : '—';
export const formatCount = (value: number | null | undefined) => (typeof value === 'number' ? COUNT.format(value) : '—');

export const formatDate = (value: string | null | undefined) => {
  if (!value) return '—';
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium' }).format(date);
};

export const formatDateTime = (value: string | null | undefined) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
};

export const relativeTime = (value: string | null | undefined) => {
  if (!value) return 'Never';
  const diff = Date.now() - new Date(value).getTime();
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 60) return `${days}d ago`;
  return formatDate(value);
};

export const roleLabel = (role: string) =>
  ({ super_admin: 'Owner', admin: 'Admin', manager: 'Manager', staff: 'Staff' } as Record<string, string>)[role] ?? role;

// --------------------------------------------------------------------------------------------
// Data loading
// --------------------------------------------------------------------------------------------

/**
 * Loads through the auth context so a 401 refreshes once, and keeps the previous data on screen
 * while a reload is in flight - a table that blanks on every filter change is harder to scan.
 * `loading` is derived (the last answer is for different inputs), so no state is set in the
 * effect body itself.
 */
export function useLoad<T>(load: (token: string | null) => Promise<{ data?: T | null }>, deps: unknown[]) {
  const { authedRequest } = useAuth();
  const [version, setVersion] = useState(0);
  const key = JSON.stringify(deps) + ':' + version;
  const [state, setState] = useState<{ key: string | null; data: T | null; error: string | null }>({ key: null, data: null, error: null });

  useEffect(() => {
    let active = true;
    authedRequest((token) => load(token))
      .then((result) => {
        if (active) setState({ key, data: result.data ?? null, error: null });
      })
      .catch((err: unknown) => {
        if (active) setState((current) => ({ key, data: current.data, error: errorMessage(err, 'Could not load this page.') }));
      });
    return () => {
      active = false;
    };
    // `load` is recreated every render; `key` is what decides when to fetch again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authedRequest, key]);

  return {
    data: state.data,
    error: state.error,
    loading: state.key !== key,
    reload: () => setVersion((value) => value + 1),
  };
}
