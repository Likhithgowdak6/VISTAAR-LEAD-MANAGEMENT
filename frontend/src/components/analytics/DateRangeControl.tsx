/**
 * The window every number on the screen is computed over.
 *
 * The presets are sent as presets rather than resolved to dates here, deliberately: the day
 * boundary belongs to the ORGANISATION'S timezone, which only the server knows. A browser in a
 * different zone resolving "today" itself would quietly ask for the wrong 24 hours, and the
 * numbers would be subtly wrong in a way nobody would catch. The server echoes back the range
 * it actually used, and that - not what was clicked - is what the screen reports.
 */
import type { AnalyticsRange, DateRangePreset } from '../../types/analytics';

import { cx } from '../../crm/ui/cx';
import { Input } from '../../crm/ui/primitives';

const PRESETS: { key: Exclude<DateRangePreset, 'custom'>; label: string }[] = [
  { key: 'all_time', label: 'All time' },
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'this_week', label: 'This week' },
  { key: 'last_7_days', label: '7 days' },
  { key: 'last_30_days', label: '30 days' },
  { key: 'last_90_days', label: '90 days' },
];

type Props = {
  preset: DateRangePreset;
  fromDate: string;
  toDate: string;
  /** The range the SERVER resolved, echoed back. Null until the first response lands. */
  resolved: AnalyticsRange | null;
  onPresetChange: (preset: DateRangePreset) => void;
  onCustomChange: (from: string, to: string) => void;
};

/** "22 Dec 2026 – 28 Dec 2026", in the workspace's zone. `to` is exclusive, so the last day is just before it. */
const describeRange = ({ preset, from, to, timeZone }: AnalyticsRange): string => {
  const day = (at: number) =>
    new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone });
  const last = day(Date.parse(to) - 1);

  if (preset === 'all_time') return `Showing everything up to ${last}`;

  const first = day(Date.parse(from));

  return first === last ? `Showing ${last}` : `Showing ${first} – ${last}`;
};

/** One preset in the strip. `aria-pressed`, because each is a button that holds a state. */
const PresetButton = ({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) => (
  <button
    type="button"
    aria-pressed={pressed}
    onClick={onClick}
    className={cx(
      'h-10 whitespace-nowrap rounded-[5px] px-1 text-dense font-medium transition-[background-color,color,box-shadow] duration-150 sm:h-7 sm:px-2.5',
      pressed
        ? 'bg-surface text-fg shadow-[var(--shadow-1),0_0_0_1px_var(--line)]'
        : 'text-fg-muted hover:text-fg',
    )}
  >
    {children}
  </button>
);

const DateRangeControl = ({
  preset,
  fromDate,
  toDate,
  resolved,
  onPresetChange,
  onCustomChange,
}: Props) => (
  <div className="flex w-full min-w-0 shrink-0 flex-col gap-2 sm:items-start xl:w-auto xl:items-end">
    <div
      role="group"
      aria-label="Date range"
      className="grid w-full grid-cols-4 rounded-[7px] bg-surface-sunken p-0.5 ring-1 ring-inset ring-line sm:inline-flex sm:w-auto"
    >
      {PRESETS.map((entry) => (
        <PresetButton
          key={entry.key}
          pressed={preset === entry.key}
          onClick={() => onPresetChange(entry.key)}
        >
          {entry.label}
        </PresetButton>
      ))}

      <PresetButton pressed={preset === 'custom'} onClick={() => onPresetChange('custom')}>
        Custom
      </PresetButton>
    </div>

    {preset === 'custom' ? (
      <div className="anim-fade grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
        <label className="grid gap-1">
          <span className="text-meta font-medium text-fg-muted">From</span>
          <Input
            type="date"
            value={fromDate}
            max={toDate === '' ? undefined : toDate}
            onChange={(event) => onCustomChange(event.target.value, toDate)}
            className="tnum max-sm:h-10 sm:w-40"
          />
        </label>
        <label className="grid gap-1">
          <span className="text-meta font-medium text-fg-muted">To</span>
          <Input
            type="date"
            value={toDate}
            min={fromDate === '' ? undefined : fromDate}
            onChange={(event) => onCustomChange(fromDate, event.target.value)}
            className="tnum max-sm:h-10 sm:w-40"
          />
        </label>
      </div>
    ) : null}

    {/* What the SERVER used, not what was clicked. If the two ever disagree, this is the one
        that explains the numbers on screen. */}
    {resolved ? (
      <p className="tnum text-meta text-fg-subtle xl:text-right">
        {describeRange(resolved)} · day boundaries in {resolved.timeZone}
      </p>
    ) : null}
  </div>
);

export default DateRangeControl;
