import type { AriaRole, ReactNode } from 'react';

import { cx } from '../ui/cx';
import { Icon, type IconName } from '../ui/icons';
import { IconButton } from '../ui/primitives';

/**
 * An inline message inside a page or panel: a tinted box, one icon, and the words.
 *
 * Local to Tasks and Calendar because the shared vocabulary has ErrorState (failures only) but
 * nothing for the calmer states these screens need to say out loud - "alarms are on", "this
 * connection needs reauthorising", "three events want a look". Status is never colour alone:
 * every tone carries an icon and a sentence.
 */
export type CalloutTone = 'neutral' | 'brand' | 'positive' | 'caution' | 'negative';

const TONE: Record<CalloutTone, { box: string; icon: string }> = {
  neutral: { box: 'bg-surface-sunken', icon: 'text-fg-muted' },
  brand: { box: 'bg-brand-soft', icon: 'text-brand' },
  positive: { box: 'bg-positive-soft', icon: 'text-positive' },
  caution: { box: 'bg-caution-soft', icon: 'text-caution' },
  negative: { box: 'bg-negative-soft', icon: 'text-negative' },
};

export function Callout({
  tone = 'neutral',
  icon,
  role,
  children,
  onDismiss,
  dismissLabel = 'Dismiss',
  className,
}: {
  tone?: CalloutTone;
  icon?: IconName;
  role?: AriaRole;
  children: ReactNode;
  onDismiss?: () => void;
  dismissLabel?: string;
  className?: string;
}) {
  return (
    <div
      role={role}
      className={cx(
        'flex items-start gap-3 rounded-card border border-line px-3.5 py-3 text-dense text-fg',
        TONE[tone].box,
        className,
      )}
    >
      {icon ? <Icon name={icon} size={16} className={cx('mt-0.5 shrink-0', TONE[tone].icon)} /> : null}
      <div className="min-w-0 flex-1">{children}</div>
      {onDismiss ? (
        <IconButton icon="x" label={dismissLabel} size="sm" onClick={onDismiss} className="-my-1 -mr-1.5 max-sm:-my-2 max-sm:h-10 max-sm:w-10" />
      ) : null}
    </div>
  );
}
