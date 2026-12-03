import type { ReactNode } from 'react';

import { IconButton } from '../ui/primitives';

/**
 * A dialog's title row, drawn like the crm `Dialog` header. The close control keeps the
 * accessible name "Close" that the text buttons it replaces had.
 */
export function DialogHeader({ title, description, onClose, closeDisabled }: {
  title: ReactNode;
  description?: ReactNode;
  onClose?: () => void;
  closeDisabled?: boolean;
}) {
  return (
    <header className="flex shrink-0 items-start gap-3 border-b border-line px-5 py-4">
      <div className="min-w-0 flex-1">
        <h2 className="text-heading font-semibold text-fg">{title}</h2>
        {description ? <p className="mt-0.5 text-dense text-fg-muted">{description}</p> : null}
      </div>
      {onClose ? (
        <IconButton icon="x" label="Close" size="sm" onClick={onClose} disabled={closeDisabled}
          className="-mr-1.5 max-sm:h-10 max-sm:w-10" />
      ) : null}
    </header>
  );
}

/**
 * A label above a control, with helper text and an inline validation line. Unlike the shared
 * `Field`, the validation line is NOT a live alert: these forms announce only the server's
 * answer as an alert, and two alerts at once would be ambiguous to a screen reader.
 */
export function FormField({ label, htmlFor, hint, invalid, children }: {
  label: ReactNode;
  htmlFor: string;
  hint?: ReactNode;
  invalid?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={htmlFor} className="text-meta font-medium text-fg-muted">{label}</label>
      {children}
      {hint ? <p className="text-meta text-fg-subtle">{hint}</p> : null}
      {invalid ? <p className="text-meta text-negative">{invalid}</p> : null}
    </div>
  );
}
