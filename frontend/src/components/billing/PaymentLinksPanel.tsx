import { useCallback, useEffect, useState } from 'react';

import {
  cancelPaymentLink,
  createPaymentLink,
  listPaymentLinks,
  reconcilePaymentLink,
} from '../../api/billing';
import { useAuth } from '../../auth/AuthContext';
import { formatDate, formatRupees } from '../../lib/money';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import { DialogSection, Message, TOUCH } from '../../crm/billing/ui';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, Pill, Skeleton, type Tone } from '../../crm/ui/primitives';
import ConfirmDialog from '../ConfirmDialog';
import { errorMessage } from '../types';
import { type Invoice, type PaymentLink } from '../../types';

interface Props {
  invoice: Invoice;
  onChanged: () => void;
}

const STATE_TONE: Record<string, Tone> = {
  created: 'notice',
  creating: 'caution',
  unknown: 'caution',
  paid: 'positive',
  cancelled: 'neutral',
  expired: 'neutral',
  failed: 'negative',
};

/**
 * Razorpay payment links for one invoice.
 *
 * THE IDEMPOTENCY KEY IS MINTED ONCE PER ATTEMPT, not per render. The server refuses the same
 * key with a different amount, which is what stops a retry after a timeout quietly opening a
 * second link for one debt - but only if the client sends the same key when retrying the same
 * request. A key regenerated on each render would defeat that entirely.
 *
 * RECONCILE EXISTS BECAUSE WEBHOOKS GET LOST. It asks Razorpay what actually happened to a link,
 * and records any payment the webhook never delivered. Safe to press repeatedly: recording goes
 * through the same deduplicating ledger as the webhook.
 */
const PaymentLinksPanel = ({ invoice, onChanged }: Props) => {
  const { authedRequest, permissions } = useAuth();

  const canManage = hasPermission(permissions, PERMISSIONS.INVOICES_MANAGE);

  const [links, setLinks] = useState<PaymentLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [historyAvailable, setHistoryAvailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<PaymentLink | null>(null);

  /** Held in state so a retry of the SAME attempt reuses it. Cleared only on success. */
  const [attemptKey, setAttemptKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) =>
        listPaymentLinks({ token, invoiceId: invoice.id }),
      );
      setLinks(payload.data ?? []);
      setHistoryAvailable(true);
      setError(null);
    } catch (loadError: unknown) {
      setHistoryAvailable(false);
      setError(errorMessage(loadError, 'Unable to load payment links. Check the history before creating another link.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest, invoice.id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const newKey = () =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `lnk-${Date.now()}-${Math.random().toString(16).slice(2)}`;

  const handleCreate = async () => {
    const key = attemptKey ?? newKey();
    setAttemptKey(key);

    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const payload = await authedRequest((token) =>
        createPaymentLink({ token, invoiceId: invoice.id, idempotencyKey: key }),
      );

      if (payload.data.state === 'created') {
        setAttemptKey(null);
        setNotice('Payment link created. Nothing has been sent to the client.');
      } else {
        setNotice('Razorpay has not confirmed a usable link. Check with Razorpay before creating another link.');
      }
      await load();
      onChanged();
    } catch (createError: unknown) {
      setError(errorMessage(createError, 'Unable to create a payment link.'));
    } finally {
      setBusy(false);
    }
  };

  const run = async (action: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      await action();
      setNotice(success);
      await load();
      onChanged();
    } catch (actionError: unknown) {
      setError(errorMessage(actionError, 'That did not work.'));
    } finally {
      setBusy(false);
    }
  };

  const hasOpenLink = links.some((link) => ['creating', 'created', 'unknown'].includes(link.state));

  return (
    <DialogSection
      title="Payment links"
      action={
        canManage &&
        invoice.status !== 'draft' &&
        invoice.status !== 'cancelled' &&
        invoice.balancePaise > 0 &&
        !hasOpenLink && historyAvailable ? (
          <Button size="sm" variant="secondary" icon={busy ? undefined : 'link'} onClick={handleCreate} disabled={busy} className={TOUCH}>
            {busy ? 'Working…' : 'Create link'}
          </Button>
        ) : null
      }
    >
      <div className="space-y-2">
        {error ? (
          <Message tone="negative" role="alert" compact>
            {error}
          </Message>
        ) : null}

        {notice ? (
          <Message tone="positive" role="status" compact>
            {notice}
          </Message>
        ) : null}

        {loading ? (
          <div aria-busy="true" className="space-y-2 py-1">
            <span className="sr-only">Loading…</span>
            <Skeleton className="h-3 w-28 rounded" />
            <Skeleton className="h-2.5 w-20 rounded" />
          </div>
        ) : links.length === 0 ? (
          <p className="py-1 text-dense text-fg-muted">
            No payment links. Creating one gives the client a way to pay; it does not message them.
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {links.map((link) => (
              <li key={link.id} className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="tnum whitespace-nowrap text-dense font-medium text-fg">
                      {formatRupees(String(link.amountPaise / 100))}
                    </span>
                    <Pill tone={STATE_TONE[link.state] ?? STATE_TONE.cancelled} className="capitalize">
                      {link.state}
                    </Pill>
                    {/* Test keys and live keys look identical in a URL; saying which avoids
                        somebody chasing a client with a link that cannot take real money. */}
                    {!link.isLive ? <Pill tone="caution">Test mode</Pill> : null}
                  </span>
                  <span className="tnum mt-0.5 block text-meta text-fg-muted">
                    {formatDate(link.createdAt)}
                  </span>
                  {link.lastError ? (
                    <span className="mt-0.5 block text-meta text-negative">
                      {link.lastError}
                    </span>
                  ) : null}
                </span>

                <span className="flex shrink-0 flex-wrap gap-1.5">
                  {link.url ? (
                    <a
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={cx(
                        'pressable inline-flex h-7 items-center gap-1.5 rounded-ctl px-2.5 text-dense font-medium text-brand hover:bg-surface-hover',
                        TOUCH,
                      )}
                    >
                      Open link
                      <Icon name="arrowUpRight" size={14} />
                    </a>
                  ) : null}

                  {canManage ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        run(
                          () =>
                            authedRequest((token) =>
                              reconcilePaymentLink({
                                token,
                                invoiceId: invoice.id,
                                linkId: link.id,
                              }),
                            ),
                          'Checked with Razorpay.',
                        )
                      }
                      disabled={busy}
                      className={TOUCH}
                    >
                      Check status
                    </Button>
                  ) : null}

                  {canManage && link.state === 'created' ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setCancelTarget(link)}
                      disabled={busy}
                      className={cx('text-negative hover:bg-negative-soft hover:text-negative', TOUCH)}
                    >
                      Cancel link
                    </Button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {cancelTarget ? (
        <ConfirmDialog
          title="Cancel this payment link?"
          /* It reconciles first, so a payment already made is recorded rather than lost. */
          message="Razorpay is checked for any payment already made before the link is closed. Anyone holding the link will no longer be able to pay through it."
          confirmLabel="Cancel link"
          tone="danger"
          busy={busy}
          onCancel={() => setCancelTarget(null)}
          onConfirm={() => {
            const target = cancelTarget;
            setCancelTarget(null);
            void run(
              () =>
                authedRequest((token) =>
                  cancelPaymentLink({ token, invoiceId: invoice.id, linkId: target.id }),
                ),
              'Payment link cancelled.',
            );
          }}
        />
      ) : null}
    </DialogSection>
  );
};

export default PaymentLinksPanel;
