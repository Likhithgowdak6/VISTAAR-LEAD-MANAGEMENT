import { cx } from '../crm/ui/cx';

type Props = {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Describes what is being switched, for screen readers and for the tooltip. */
  label: string;
  disabled?: boolean;
  /** `sm` is for list rows, where the toggle sits beside a name and must not shout. */
  size?: 'sm' | 'md';
  /**
   * The colour when on. `brand` by default; `ai` for a switch that turns the AI itself on or off,
   * since violet means AI and nothing else in this UI.
   */
  tone?: 'brand' | 'ai';
};

/**
 * A switch, not a checkbox.
 *
 * Used where the thing being controlled is a running behaviour rather than a saved preference:
 * turning the AI off for a lead stops it doing anything in that chat from that moment, and the
 * control should look like something that is currently on or off, not like a form field waiting
 * to be submitted.
 *
 * Deliberately a real `<button role="switch">` rather than a styled checkbox: it carries
 * `aria-checked`, it is reachable and operable from the keyboard for free, and the state is never
 * conveyed by colour alone - the knob's position says it too, which matters for the roughly one
 * in twelve men who cannot reliably separate the red from the green.
 */
const ToggleSwitch = ({ checked, onChange, label, disabled = false, size = 'md', tone = 'brand' }: Props) => {
  // A capsule track a little under twice as wide as it is tall. The knob's travel is on the same
  // spacing scale as the track (18px / 22px on phones), so it still lands flush when the desktop
  // scale grows the track.
  const track = size === 'sm' ? 'h-5 w-9' : 'h-6 w-11';
  const knob = size === 'sm' ? 'h-4 w-4' : 'h-5 w-5';
  const travel = size === 'sm' ? 'translate-x-4.5' : 'translate-x-5.5';
  const on = tone === 'ai' ? 'bg-ai' : 'bg-brand-solid';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={(event) => {
        // Rows are themselves buttons that open a thread; flipping the switch must not also
        // navigate.
        event.stopPropagation();
        onChange(!checked);
      }}
      // The ::after layer widens the hit area to a comfortable touch target without changing
      // the drawn size of the switch.
      className={cx(
        'relative inline-flex shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200 ease-crm',
        "after:absolute after:-inset-2 after:content-['']",
        'disabled:cursor-not-allowed disabled:opacity-50',
        track,
        checked ? on : 'bg-line-strong hover:bg-[color-mix(in_oklch,var(--line-strong),var(--fg)_12%)]',
      )}
    >
      <span
        aria-hidden="true"
        className={cx(
          'inline-block rounded-full bg-fg-on-solid shadow-[0_1px_2px_oklch(0_0_0/0.25),0_1px_1px_oklch(0_0_0/0.08)] transition-transform duration-200 ease-crm',
          knob,
          checked ? travel : 'translate-x-0.5',
        )}
      />
    </button>
  );
};

export default ToggleSwitch;
