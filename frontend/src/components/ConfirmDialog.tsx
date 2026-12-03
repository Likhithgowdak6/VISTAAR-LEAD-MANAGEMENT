import { createPortal } from 'react-dom';
import { useMobileBackLayer } from '../hooks/useMobileBackLayer';
import { useBillingModalFocus } from '../hooks/useBillingModalFocus';
import { OVERLAY_ROOT, PANEL, PANEL_FOOTER, SCRIM, TOUCH } from '../crm/dialogs-extras/styles';
import { cx } from '../crm/ui/cx';
import { Icon } from '../crm/ui/icons';
import { Button } from '../crm/ui/primitives';

interface Props {
  title: string;
  /** What will actually happen, and whether it can be undone. */
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * A yes/no on something that cannot be taken back.
 *
 * ADDED FOR BILLING, where four separate actions are irreversible in a way a client can see -
 * cancelling an invoice, voiding a payment, cancelling a payment link, pausing a schedule. The
 * existing dialogs in this app each build their own confirmation inline, which is fine for one
 * and becomes four slightly different wordings of "are you sure" if each billing action does
 * the same.
 *
 * The message says what happens and whether it is reversible, rather than asking "are you
 * sure?" - which is a question nobody can answer usefully.
 */
const ConfirmDialog = ({
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Go back',
  tone = 'default',
  busy = false,
  onConfirm,
  onCancel,
}: Props) => {
  useMobileBackLayer({ active: true, onBack: onCancel });
  const modalRef = useBillingModalFocus(onCancel, busy);

  return createPortal(
    <div
      ref={modalRef}
      role="dialog"
      aria-label={title}
      aria-modal="true"
      data-mobile-sheet-backdrop
      className={cx(OVERLAY_ROOT, 'z-[70]')}
    >
      <div className={SCRIM} aria-hidden="true" />
      <div className={cx(PANEL, 'lg:max-w-96')}>
        <div className="flex items-start gap-3 px-5 pb-4 pt-5">
          {tone === 'danger' ? (
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-negative-soft text-negative">
              <Icon name="alert" size={16} />
            </span>
          ) : null}
          <div className="min-w-0 flex-1">
            <h3 className="text-heading font-semibold text-fg">{title}</h3>
            <p className="mt-1 text-dense text-fg-muted">{message}</p>
          </div>
        </div>

        <div className={cx(PANEL_FOOTER, 'max-sm:[&>button]:flex-1')}>
          <Button variant="secondary" onClick={onCancel} disabled={busy} className={TOUCH}>
            {cancelLabel}
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            onClick={onConfirm}
            disabled={busy}
            className={TOUCH}
          >
            {busy ? 'Working…' : confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default ConfirmDialog;
