/**
 * How large the app's text is, chosen by the person using it and remembered on this device.
 *
 * The design system is sized in rem, so one attribute on `<html>` steps up type, spacing, rows
 * and controls together (tokens.css and index.css hold the percentages). It is a store rather
 * than a context because three unrelated places offer it - the desktop account menu, the phone's
 * More sheet and the command palette - and it must already be applied before React first paints.
 */
import { useSyncExternalStore } from 'react';

export const TEXT_SIZES = [
  { value: 'normal', label: 'Normal' },
  { value: 'large', label: 'Large' },
  { value: 'larger', label: 'Extra large' },
] as const;

export type TextSize = (typeof TEXT_SIZES)[number]['value'];

const STORAGE_KEY = 'aiware-text-size';
const listeners = new Set<() => void>();

const isTextSize = (value: unknown): value is TextSize => TEXT_SIZES.some((size) => size.value === value);

function read(): TextSize {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return isTextSize(saved) ? saved : 'normal';
  } catch {
    // Storage can be unavailable in private browsing; the size still works for this visit.
    return 'normal';
  }
}

let current: TextSize = read();

function apply() {
  if (current === 'normal') delete document.documentElement.dataset.textSize;
  else document.documentElement.dataset.textSize = current;
}

export function setTextSize(next: TextSize) {
  current = next;
  apply();
  try { localStorage.setItem(STORAGE_KEY, next); } catch { /* Storage is optional. */ }
  listeners.forEach((listener) => listener());
}

/** Reads the saved choice and applies it. Called once, before the app renders. */
export function initTextSize() {
  current = read();
  apply();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function useTextSize(): [TextSize, (next: TextSize) => void] {
  return [useSyncExternalStore(subscribe, () => current), setTextSize];
}
