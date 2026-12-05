/**
 * The modal shell for the WhatsApp number dialogs (connect by QR, connect to the Cloud API,
 * remove). It draws the same scrim and raised panel as the crm `Dialog` primitive, but leaves
 * each dialog's own behaviour where it was: the root carries `role="dialog"` and the accessible
 * name the tests and screen readers use, the backdrop does not dismiss, and the close controls
 * are the dialog's own buttons.
 *
 * PORTALLED with the `crm` class, so the tokens resolve and a transformed (animated) page
 * ancestor cannot trap the fixed overlay inside its own box.
 *
 * PHONES. The root keeps `data-mobile-sheet-backdrop`, which anchors the panel to the bottom edge
 * and hides the tab bar while a sheet is up. The panel draws the sheet shape with tokens.
 */
import { type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { cx } from '../ui/cx';
import { IconButton } from '../ui/primitives';

export function AdminOverlay({ label, children, width = 'max-w-112', hidden = false }: {
  /** The dialog's accessible name. */
  label: string;
  children: ReactNode;
  /**
   * Desktop width; on phones the panel is a full-width sheet. Use a spacing width (`max-w-112`,
   * not `max-w-md`) so the panel grows with the desktop type scale instead of squeezing it.
   */
  width?: string;
  hidden?: boolean;
}) {
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={label} hidden={hidden}
      data-mobile-sheet-backdrop={hidden ? undefined : true}
      className={cx('crm fixed inset-0 z-[60] items-center justify-center bg-transparent p-4', hidden ? 'hidden' : 'flex')}>
      <div className="anim-fade absolute inset-0 bg-overlay" aria-hidden="true" />
      <div className={cx(
        'anim-pop relative flex max-h-[min(90dvh,calc(var(--spacing)*190))] w-full flex-col overflow-hidden rounded-panel border border-line bg-surface-raised text-fg shadow-[var(--shadow-3)]',
        'max-lg:max-h-[calc(100dvh-2rem)] max-lg:max-w-none max-lg:rounded-b-none max-lg:border-x-0 max-lg:border-b-0',
        width,
      )}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function OverlayHeader({ title, description, onClose, closeLabel = 'Close' }: {
  title: ReactNode; description?: ReactNode; onClose?: () => void; closeLabel?: string;
}) {
  return (
    <header className="flex items-start gap-3 border-b border-line px-5 py-4">
      <div className="min-w-0 flex-1">
        <h3 className="text-heading font-semibold text-fg">{title}</h3>
        {description ? <p className="mt-0.5 text-dense text-fg-muted">{description}</p> : null}
      </div>
      {onClose ? <IconButton icon="x" label={closeLabel} size="sm" onClick={onClose} className="max-sm:h-10 max-sm:w-10" /> : null}
    </header>
  );
}

export const OVERLAY_BODY = 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4';

export const OVERLAY_FOOTER =
  'flex flex-wrap items-center justify-end gap-2 border-t border-line bg-surface-sunken/50 px-5 py-3 max-lg:pb-[max(0.75rem,env(safe-area-inset-bottom))] max-sm:[&>button]:flex-1';
