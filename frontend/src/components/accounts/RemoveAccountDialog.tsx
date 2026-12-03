import { useState } from 'react';

import { Icon } from '../../crm/ui/icons';
import { Button } from '../../crm/ui/primitives';
import { TOUCH } from '../../crm/workspace-admin/layout';
import { AdminOverlay, OVERLAY_BODY, OVERLAY_FOOTER } from '../../crm/workspace-admin/overlay';
import { useMobileBackLayer } from '../../hooks/useMobileBackLayer';
import { type WhatsAppAccount } from '../types';

type Props = {
  account: WhatsAppAccount;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (purgeHistory: boolean) => void;
};

/**
 * Remove can delete a number for good, so it asks first.
 *
 * Same modal shape as the connect dialog: an overlay, a labelled `role="dialog"` card, and the
 * destructive action on the right. It spells out both outcomes, because which one an admin gets
 * is decided by the server from the number's history, not by this button.
 *
 * The checkbox is the exception - the one thing the admin, not the server, decides. It is
 * unchecked every time the dialog opens and is never remembered, because "delete 800 customer
 * messages" must be a decision taken on purpose for this number, today, and not a preference
 * that quietly persists into the next removal. The confirm button restates the choice rather
 * than staying generic, so the last thing read before clicking says which one it is.
 */
const RemoveAccountDialog = ({ account, busy, onCancel, onConfirm }: Props) => {
  const [purgeHistory, setPurgeHistory] = useState(false);

  // Mounted only while open, so `active: true` is the whole condition. On a phone the back
  // gesture dismisses this layer instead of leaving the app.
  useMobileBackLayer({ active: true, onBack: onCancel });

  return (
    <AdminOverlay label={`Remove ${account.name}`} width="lg:max-w-112">
      <div className="flex items-start gap-3 px-5 pb-1 pt-5">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-negative-soft text-negative" aria-hidden="true">
          <Icon name="trash" size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-heading font-semibold text-fg">Remove {account.name}?</h3>
        </div>
      </div>

      <div className={OVERLAY_BODY}>
        <p className="text-dense text-fg-muted">
          This disconnects the number now. If it has no conversations, messages or lead sources it
          is <strong className="font-semibold text-fg">deleted permanently</strong>, together with its stored WhatsApp login — that
          cannot be undone.
        </p>
        <p className="mt-2 text-dense text-fg-muted">
          If it still has history, it is hidden from this list instead and its threads stay in the
          inbox.
        </p>

        <label className="mt-4 flex cursor-pointer gap-2.5 rounded-card border border-[color-mix(in_oklch,var(--negative)_30%,transparent)] bg-negative-soft p-3">
          <input
            type="checkbox"
            checked={purgeHistory}
            disabled={busy}
            onChange={(event) => setPurgeHistory(event.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-negative"
          />
          <span className="text-dense text-fg">
            <strong className="font-semibold text-negative">Delete its history too.</strong> Every conversation,
            message, note, follow-up and lead source belonging to this number is erased, leaving no
            trace and freeing its brand key. There is no undo and no backup.
          </span>
        </label>
      </div>

      <div className={OVERLAY_FOOTER}>
        <Button variant="secondary" onClick={onCancel} disabled={busy} className={TOUCH}>
          Cancel
        </Button>
        <Button
          variant="danger"
          onClick={() => onConfirm(purgeHistory)}
          disabled={busy}
          className={TOUCH}
        >
          {busy
            ? purgeHistory
              ? 'Deleting…'
              : 'Removing…'
            : purgeHistory
              ? 'Delete everything'
              : 'Remove number'}
        </Button>
      </div>
    </AdminOverlay>
  );
};

export default RemoveAccountDialog;
