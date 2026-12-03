/**
 * The look shared by the composer and thread dialogs (templates, starred, suggest reply, template
 * send, password, confirm). It matches the crm `Dialog` primitive exactly - scrim, raised panel,
 * hairline header and footer - but leaves each dialog's own behaviour in its own hands: which
 * element carries `role="dialog"`, whether the backdrop dismisses, whether Escape does, and
 * whether it is portalled. Those differ on purpose between the dialogs and are pinned by tests.
 *
 * PHONES. Below `lg` the root keeps `data-mobile-sheet-backdrop`, which anchors the panel to the
 * bottom edge and hides the tab bar while a sheet is up. The panel itself draws the sheet shape
 * with tokens (rounded top, full width, safe-area padding) instead of the classic sheet styling.
 */

/** The fixed root. Add a z-index (`z-[60]` dialogs, `z-[70]` confirmations over a dialog). */
export const OVERLAY_ROOT =
  'crm fixed inset-0 flex items-center justify-center bg-transparent p-4 focus-visible:outline-none';

/** The dimmed layer behind the panel. Decorative: give it `aria-hidden`. */
export const SCRIM = 'anim-fade absolute inset-0 bg-overlay';

/**
 * The panel. Add a desktop width on the spacing scale such as `lg:max-w-112` (448px), not the
 * container scale (`lg:max-w-md`), so the panel grows with the desktop "medium" type scale; on
 * phones it is a full-width sheet.
 */
export const PANEL =
  'anim-pop relative flex max-h-[min(90dvh,calc(var(--spacing)*190))] w-full flex-col overflow-hidden rounded-panel border border-line bg-surface-raised text-fg shadow-[var(--shadow-3)] max-lg:max-h-[calc(100dvh-2rem)] max-lg:rounded-b-none max-lg:rounded-t-sheet max-lg:border-x-0 max-lg:border-b-0';

export const PANEL_BODY = 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4';

export const PANEL_FOOTER =
  'flex flex-wrap items-center justify-end gap-2 border-t border-line bg-surface-sunken/50 px-5 py-3 max-lg:pb-[max(0.75rem,env(safe-area-inset-bottom))]';

/** Control height on phones: 40px touch targets without making desktop controls chunky. */
export const TOUCH = 'max-sm:h-10';
