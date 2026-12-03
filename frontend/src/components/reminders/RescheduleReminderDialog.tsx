import { useId, useState } from 'react';

import { Button, Dialog, Field, Input } from '../../crm/ui/primitives';
import { useMobileBackLayer } from '../../hooks/useMobileBackLayer';

/**
 * Moves a reminder to a new time.
 *
 * Replaces a `window.prompt`, which could not be validated before it closed, could not show an
 * API error, and gave a screen reader nothing to work with. Same modal shape as the rest of
 * this app - the workspace Dialog, labelled `role="dialog"`, confirm on the right. Escape and
 * the backdrop dismiss it like Cancel does, and like Cancel they are ignored while a save is in
 * flight.
 *
 * TIMEZONE: the `datetime-local` value is read in the BROWSER's zone, which is the zone the
 * person choosing it is standing in, and converted to an absolute instant with `toISOString()`
 * before it leaves. The server stores that instant. No second conversion is attempted here -
 * the reminder's own stored timezone is for DISPLAY, and re-interpreting the input against it
 * would move the reminder to an hour the owner did not pick.
 */
interface Props {
  title: string;
  /** The current due time, ISO. Pre-fills the field so a small change is a small edit. */
  dueAt: string;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: (dueAtIso: string) => void;
}

/** ISO instant -> the `YYYY-MM-DDTHH:mm` a datetime-local input wants, in local time. */
// Exported beside the component because callers and tests import it from here.
// eslint-disable-next-line react-refresh/only-export-components
export const toLocalInputValue = (iso: string): string => {
  const date = new Date(iso);

  if (Number.isNaN(date.getTime())) {
    return '';
  }

  // Shift by the offset so `toISOString` yields local wall-clock rather than UTC.
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);

  return local.toISOString().slice(0, 16);
};

const RescheduleReminderDialog = ({ title, dueAt, busy, error, onCancel, onSave }: Props) => {
  // Mounted only while open, so `active: true` is the whole condition. On a phone the back
  // gesture dismisses this layer instead of leaving the app.
  useMobileBackLayer({ active: true, onBack: onCancel });
  const [value, setValue] = useState(() => toLocalInputValue(dueAt));
  const [localError, setLocalError] = useState<string | null>(null);
  const formId = useId();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();

    if (busy) {
      // Guards the double-tap: the button is disabled too, but a form can still be submitted
      // with the keyboard while a request is in flight.
      return;
    }

    const parsed = new Date(value);

    if (value === '' || Number.isNaN(parsed.getTime())) {
      setLocalError('Pick a date and time.');
      return;
    }

    if (parsed.getTime() <= Date.now()) {
      setLocalError('That time has already passed.');
      return;
    }

    setLocalError(null);
    onSave(parsed.toISOString());
  };

  return (
    <Dialog
      open
      onClose={() => {
        if (!busy) {
          onCancel();
        }
      }}
      title={`Reschedule ${title}`}
      width={420}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={busy} className="max-sm:h-10">
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            disabled={busy}
            loading={busy}
            className="max-sm:h-10"
          >
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit}>
        <Field label="New time" htmlFor={`${formId}-due`} error={localError ?? error}>
          <Input
            id={`${formId}-due`}
            type="datetime-local"
            aria-label="New reminder time"
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setLocalError(null);
            }}
            aria-invalid={Boolean(localError ?? error) || undefined}
            className="max-sm:h-10"
          />
        </Field>
      </form>
    </Dialog>
  );
};

export default RescheduleReminderDialog;
