/**
 * The small shapes the analytics screen is built from.
 *
 * Everything reads from the CRM design tokens rather than raw Tailwind colours, so every shape
 * here means the same thing in the light and the dark theme.
 *
 * The zero-versus-absence rule these render is defined in AnalyticsFormat; what matters here is
 * that an absent value is also styled differently (`text-fg-subtle`, `data-unknown="true"`), so
 * the distinction survives being scanned rather than read.
 */
import { useId, useState } from 'react';

import { Icon } from '../../crm/ui/icons';
import { cx } from '../../crm/ui/cx';
import { DASH, formatCount } from './AnalyticsFormat';

/** A quiet label for a region or a figure. Sentence case, never shouted. */
export const MicroLabel = ({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}) => <span className={cx('text-meta font-medium text-fg-muted', className)}>{children}</span>;

/** A plain panel, for the rare block that has no header of its own. */
export const Card = ({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}) => (
  <div className={cx('rounded-panel border border-line bg-surface p-4 shadow-[var(--shadow-1)]', className)}>
    {children}
  </div>
);

/**
 * The "?" that makes a number mean something.
 *
 * `title` carries the definition for a mouse, and the toggle reveals it as real text for a
 * finger - a tooltip that only exists on hover is a tooltip a phone can never read. The button
 * is a sibling of the card's own click target rather than a child of it, because nesting a
 * button inside a button is invalid markup and the inner one stops being reachable.
 */
export const DefinitionTip = ({ text, label }: { text: string; label: string }) => {
  const [open, setOpen] = useState(false);
  const panelId = useId();

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((previous) => !previous)}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`What "${label}" counts`}
        title={text}
        // The visible mark stays small; the ::after extends the hit area to a finger's width.
        className={cx(
          'relative grid h-6 w-6 shrink-0 place-items-center rounded-full transition-colors duration-150',
          "after:absolute after:-inset-2 after:content-['']",
          open ? 'bg-brand-soft text-brand-fg' : 'text-fg-subtle hover:bg-surface-hover hover:text-fg',
        )}
      >
        <Icon name="help" size={14} />
      </button>
      {open ? (
        <p
          id={panelId}
          className="anim-fade col-span-full mt-2 rounded-card bg-surface-sunken px-2.5 py-2 text-meta leading-relaxed text-fg-muted"
        >
          {text}
        </p>
      ) : null}
    </>
  );
};

/**
 * A headline number, with the dash drawn differently.
 */
export const StatValue = ({ text, className = '' }: { text: string; className?: string }) => (
  <span
    title={text}
    className={cx(
      'tnum block min-w-0 max-w-full truncate text-title tracking-[-0.01em]',
      text === DASH ? 'font-normal text-fg-subtle' : 'font-semibold text-fg',
      className,
    )}
    data-unknown={text === DASH ? 'true' : 'false'}
  >
    {text}
  </span>
);

/** A labelled count in a list - one bucket of a partition, a door into the inbox when clickable. */
export const CountChip = ({
  label,
  bucketId,
  definition,
  value,
  onClick,
  tone = 'neutral',
}: {
  label: string;
  /**
   * A stable `group:value` identifier, e.g. `ai-status:needs_review`. Not the label: three
   * different buckets across the two partitions are all called "Needs review", so labels do
   * not identify a chip uniquely in the DOM.
   */
  bucketId: string;
  definition: string;
  value: number | null;
  onClick?: () => void;
  tone?: 'neutral' | 'key';
}) => {
  const text = formatCount(value);
  // A key bucket (waiting, failed) is coloured only when something is actually in it: a caution
  // colour on a zero would ask for attention nobody owes.
  const flagged = tone === 'key' && typeof value === 'number' && value > 0;
  const body = (
    <>
      <span className="min-w-0 flex-1 truncate text-dense text-fg-muted">{label}</span>
      <span
        className={cx(
          'tnum text-dense',
          text === DASH ? 'text-fg-subtle' : flagged ? 'font-semibold text-caution' : 'font-semibold text-fg',
        )}
        data-unknown={text === DASH ? 'true' : 'false'}
      >
        {text}
      </span>
    </>
  );

  const shared = 'flex min-h-10 w-full items-center gap-3 px-4 py-2 text-left';

  return onClick ? (
    <button
      type="button"
      data-bucket={bucketId}
      onClick={onClick}
      title={definition}
      className={cx(shared, 'focus-inset group transition-colors duration-100 hover:bg-surface-hover')}
    >
      {body}
      <Icon name="chevronRight" size={14} className="-mr-1 shrink-0 text-fg-subtle transition-colors group-hover:text-fg-muted" />
    </button>
  ) : (
    <div data-bucket={bucketId} className={shared} title={definition}>
      {body}
    </div>
  );
};

/**
 * The quiet note that says a number is deliberately absent.
 *
 * Styled as information rather than as an error, because "this schema cannot answer that" is a
 * finding the owner should trust, not a failure the screen should apologise for.
 */
export const NotShown = ({ children }: { children: React.ReactNode }) => (
  <p className="text-meta leading-relaxed text-fg-subtle">{children}</p>
);
