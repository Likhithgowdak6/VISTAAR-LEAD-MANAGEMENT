/** Joins class names, skipping falsy values. */
export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');

/** A stable soft hue for a name, so the same person always gets the same avatar colour. */
export function hueFor(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(hash) % 360;
}

/** Up to two initials from the words that start with a letter; '' when there are none (a phone number). */
export function initials(name?: string | null): string {
  const parts = (name ?? '').trim().split(/\s+/).filter((part) => /^\p{L}/u.test(part));
  if (!parts.length) return '';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** "Ctrl" on Windows/Linux, "⌘" on Apple platforms. */
export const modKey = () =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl';
