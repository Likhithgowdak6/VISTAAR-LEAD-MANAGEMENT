/**
 * Small presentation pieces shared by the lead-sources screen, its rows and the Facebook connect
 * wizard. Presentation only: no data, no requests, no state beyond what is passed in.
 */
import { type CSSProperties, type ReactNode, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

import { cx } from '../ui/cx';
import { Icon, type IconName } from '../ui/icons';
import { Skeleton, Spinner } from '../ui/primitives';

/** Buttons grow to a 40px touch target on phones and keep their compact size from `sm` up. */
export const TOUCH = 'max-sm:h-10 max-sm:px-3.5';

/** Meta's own blue. A brand mark keeps its official colour in both themes. */
const META_BLUE = '#0866FF';

/**
 * A tile's edge, scaled with `--icon-scale` (tokens.css) like `Avatar`, so the tile keeps pace
 * with the icon inside it and the text beside it on the desktop scale. Exactly `size` px on phones.
 */
const tileEdge = (size: number) => `calc(${size}px * var(--icon-scale, 1))`;

/** The Facebook mark on its brand tile, for anything that is a Meta connection. */
export function MetaMark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cx('grid shrink-0 place-items-center rounded-[8px]', className)}
      style={{ width: tileEdge(size), height: tileEdge(size), background: META_BLUE, color: '#fff' }}
    >
      <Icon name="facebook" size={Math.round(size * 0.55)} strokeWidth={2} />
    </span>
  );
}

/** A neutral tile for a source that is not a Meta connection (a Google Sheet). */
export function SourceTile({ icon, size = 32 }: { icon: IconName; size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="grid shrink-0 place-items-center rounded-[8px] bg-surface-sunken text-fg-muted ring-1 ring-inset ring-line"
      style={{ width: tileEdge(size), height: tileEdge(size) }}
    >
      <Icon name={icon} size={Math.round(size * 0.5)} />
    </span>
  );
}

/** One line of progress text with a spinner. Keeps `role="status"` so it is announced. */
export function LoadingLine({ label, className }: { label: string; className?: string }) {
  return (
    <div role="status" className={cx('flex items-center gap-2 text-dense text-fg-muted', className)}>
      <Spinner size={14} />
      {label}
    </div>
  );
}

/** Placeholder rows shaped like a list of pickable items, announced by a hidden label. */
export function SkeletonRows({ label, count = 3, avatar = false }: { label: string; count?: number; avatar?: boolean }) {
  return (
    <div role="status" className="grid gap-2">
      <span className="sr-only">{label}</span>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="flex items-center gap-3 rounded-card border border-line px-3 py-2.5">
          {avatar ? <Skeleton className="h-8 w-8 rounded-full" /> : null}
          <div className="grid flex-1 gap-1.5">
            <Skeleton className="h-3.5 w-2/5 rounded" />
            <Skeleton className="h-3 w-1/4 rounded" />
          </div>
        </div>
      ))}
    </div>
  );
}

type NoticeTone = 'neutral' | 'positive' | 'caution' | 'negative';

const NOTICE_SURFACE: Record<NoticeTone, string> = {
  neutral: 'bg-surface-sunken ring-1 ring-inset ring-line',
  positive: 'bg-positive-soft',
  caution: 'bg-caution-soft',
  negative: 'bg-negative-soft',
};

const NOTICE_ICON: Record<NoticeTone, { name: IconName; className: string }> = {
  neutral: { name: 'info', className: 'text-fg-subtle' },
  positive: { name: 'checkCircle', className: 'text-positive' },
  caution: { name: 'alert', className: 'text-caution' },
  negative: { name: 'alertCircle', className: 'text-negative' },
};

/**
 * An inline message with a tone. The text stays in the body colour so it reads at full contrast;
 * the tone is carried by the tinted fill and the icon.
 */
export function Notice({ tone = 'neutral', role, children, className }: {
  tone?: NoticeTone; role?: 'alert' | 'status'; children: ReactNode; className?: string;
}) {
  const icon = NOTICE_ICON[tone];

  return (
    <div role={role} className={cx('flex items-start gap-2 rounded-card px-3 py-2 text-dense text-fg', NOTICE_SURFACE[tone], className)}>
      <Icon name={icon.name} size={15} className={cx('mt-0.5 shrink-0', icon.className)} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** A native checkbox with a label and a quieter second line. Native, so `checked` reads true. */
export function CheckOption({ checked, onChange, label, hint }: {
  checked: boolean; onChange: (next: boolean) => void; label: ReactNode; hint?: ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 text-dense text-fg">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded-[4px] accent-brand-solid"
      />
      <span className="min-w-0">
        {label}
        {hint ? <span className="mt-0.5 block text-meta text-fg-subtle">{hint}</span> : null}
      </span>
    </label>
  );
}

/** A two-column summary: label on the left, value on the right, hairline between rows. */
export function SummaryList({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={cx('divide-y divide-line rounded-card border border-line bg-surface', className)}>{children}</dl>;
}

export function SummaryRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 px-3 py-2 text-dense">
      <dt className="shrink-0 text-fg-muted">{label}</dt>
      <dd className="min-w-0 text-right font-medium text-fg">{children}</dd>
    </div>
  );
}

/**
 * The modal frame for the connect wizard and the connection details: a centred panel on a wide
 * screen, a bottom sheet on a phone (index.css styles `data-mobile-sheet` below `lg` and hides the
 * tab bar while one is up).
 *
 * Portalled to the body and scoped with `crm`, so it is never trapped in the stacking context of
 * an animated pane behind it and always resolves the CRM theme tokens. The backdrop does not close
 * it: both dialogs hold work (a half-reviewed mapping, a retry in flight) that a stray tap should
 * not throw away. Closing stays on the explicit buttons and the phone's back gesture.
 */
export function OverlayDialog({ label, width = 560, children }: { label: string; width?: number; children: ReactNode }) {
  const panelRef = useRef<HTMLDivElement>(null);

  // A modal takes focus when it opens and hands it back when it closes, and Tab stays inside it,
  // so a keyboard or screen-reader user is never left on a control the overlay now hides.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    panel?.focus({ preventScroll: true });

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !panel) return;
      const focusable = [
        ...panel.querySelectorAll<HTMLElement>(
          'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ),
      ];
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      data-mobile-sheet-backdrop
      // `bg-transparent` because `.crm` paints the canvas colour on its root; without it the
      // page behind would vanish instead of dimming under the overlay.
      className="crm fixed inset-0 z-[60] flex items-center justify-center bg-transparent p-4"
    >
      <div className="anim-fade absolute inset-0 bg-overlay" aria-hidden="true" />
      <div
        ref={panelRef}
        tabIndex={-1}
        data-mobile-sheet
        // The phone sheet rule pads the sheet itself; the header, body and footer pad their own
        // content, so that side padding is taken back here rather than doubled. The width is a
        // variable rather than an inline max-width so the same rule can still widen the sheet to
        // the full screen below `lg`. `width` is in phone pixels and is expressed in `--spacing`
        // units, so the panel grows with the desktop scale (tokens.css) along with its contents.
        className="anim-pop relative flex max-h-[min(92dvh,calc(var(--spacing)*205))] w-full max-w-(--overlay-width) flex-col overflow-hidden rounded-panel border border-line bg-surface-raised shadow-[var(--shadow-3)] outline-none max-lg:px-0!"
        style={{ '--overlay-width': `calc(var(--spacing, 0.25rem) * ${width / 4})` } as CSSProperties}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** A pickable row (a page, a form). Selection is a ring plus a check, so the name stays readable. */
export const choiceRowClass =
  'pressable flex w-full items-center gap-3 rounded-card border px-3 py-2.5 text-left disabled:opacity-50';

export const choiceRowSelectedClass = 'border-brand bg-brand-soft ring-1 ring-inset ring-brand';

export const choiceRowIdleClass = 'border-line bg-surface hover:border-line-strong hover:bg-surface-hover';
