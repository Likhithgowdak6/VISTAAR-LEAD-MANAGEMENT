import { createPortal } from 'react-dom';
import { useCallback, useEffect, useState } from 'react';

import {
  cancelInvoice,
  deleteInvoice,
  downloadInvoicePdf,
  getInvoice,
  issueInvoice,
} from '../../api/billing';
import { useAuth } from '../../auth/AuthContext';
import { useMobileBackLayer } from '../../hooks/useMobileBackLayer';
import { useBillingModalFocus } from '../../hooks/useBillingModalFocus';
import { formatDate, formatRupees } from '../../lib/money';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import {
  DialogHeader,
  DialogSection,
  Message,
  OVERLAY_ROOT,
  PANEL,
  PANEL_BODY,
  PANEL_FOOTER,
  SCRIM,
  TOUCH,
} from '../../crm/billing/ui';
import { cx } from '../../crm/ui/cx';
import { Button, Skeleton } from '../../crm/ui/primitives';
import ConfirmDialog from '../ConfirmDialog';
import { errorMessage } from '../types';
import { type Invoice } from '../../types';
import InvoiceFormDialog from './InvoiceFormDialog';
import InvoiceStatusBadge from './InvoiceStatusBadge';
import PaymentLinksPanel from './PaymentLinksPanel';
import PaymentsPanel from './PaymentsPanel';

interface Props {
  invoiceId: string;
  onClose: () => void;
  onChanged: () => void;
  openForDelete?: boolean;
}

/**
 * One invoice, everything about it.
 *
 * NO SEND BUTTON ANYWHERE ON THIS SCREEN, and that is deliberate rather than unfinished.
 * Messaging a client about an invoice goes through the existing chase gate - the booking is won,
 * the event has finished, and the owner has confirmed the payment is pending - which lives in
 * the WhatsApp pipeline and has its own approval. A "send this invoice" button here would be a
 * second route to a customer's phone that bypasses quiet hours, opt-out and the owner's say-so.
 *
 * What this screen does instead is SHOW where the automated chase has got to, so somebody can
 * see that it is running without being able to push it.
 */
const InvoiceDetailDialog = ({ invoiceId, onClose, onChanged, openForDelete = false }: Props) => {
  useMobileBackLayer({ active: true, onBack: onClose });
  const { authedRequest, permissions } = useAuth();

  const canManage = hasPermission(permissions, PERMISSIONS.INVOICES_MANAGE);

  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(openForDelete);
  const modalRef = useBillingModalFocus(onClose, busy);
  const [notice, setNotice] = useState<string | null>(null);
  const canDeleteDraft = invoice?.status === 'draft' && !invoice.invoiceNumber
    && !invoice.issuedAt && invoice.amountPaidPaise === 0;
  const canArchive = Boolean(invoice && !canDeleteDraft && !invoice.archivedAt);
  const canDelete = canManage && (canDeleteDraft || canArchive);
  const deleteLabel = canArchive ? 'Delete invoice' : 'Delete draft';

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => getInvoice({ token, invoiceId }));
      setInvoice(payload.data);
      setError(null);
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Unable to load this invoice.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest, invoiceId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const run = async (action: () => Promise<Invoice>, success: string) => {
    setBusy(true);
    setError(null);

    try {
      setInvoice(await action());
      setNotice(success);
      onChanged();
    } catch (actionError: unknown) {
      setError(errorMessage(actionError, 'That did not work.'));
    } finally {
      setBusy(false);
    }
  };

  const handlePdf = async () => {
    setBusy(true);
    setError(null);

    try {
      const blob = await authedRequest((token) => downloadInvoicePdf({ token, invoiceId }));
      const url = URL.createObjectURL(blob);

      // Opened rather than force-downloaded: an owner checking what a client will see wants to
      // look at it, and the browser's own viewer offers the download.
      window.open(url, '_blank', 'noopener');

      // Revoked after the new tab has had a chance to take it.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (pdfError: unknown) {
      setError(errorMessage(pdfError, 'Unable to produce the PDF.'));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (busy) return;
    setConfirmDelete(false);
    setBusy(true);
    setError(null);
    try {
      await authedRequest((token) => deleteInvoice({ token, invoiceId }));
      onChanged();
      onClose();
    } catch (deleteError: unknown) {
      setError(errorMessage(deleteError, 'Unable to delete this invoice.'));
    } finally {
      setBusy(false);
    }
  };

  const row = (label: string, value: string, emphasis = false) => (
    <div className="flex items-baseline justify-between gap-4 py-1">
      <span className={emphasis ? 'text-dense font-medium text-fg' : 'text-dense text-fg-muted'}>{label}</span>
      {/* `whitespace-nowrap` for the same reason as the line totals: a rupee figure broken
          across two lines reads as two different numbers. */}
      <span
        className={
          emphasis
            ? 'tnum whitespace-nowrap text-body font-semibold text-fg'
            : 'tnum whitespace-nowrap text-dense text-fg'
        }
      >
        {value}
      </span>
    </div>
  );

  return createPortal(
    <div
      role="dialog"
      ref={modalRef}
      aria-label="Invoice"
      data-mobile-sheet-backdrop
      className={cx(OVERLAY_ROOT, 'z-50')}
    >
      <div className={SCRIM} aria-hidden="true" />
      <div className={cx(PANEL, 'lg:max-w-192')}>
        <DialogHeader title={invoice?.invoiceNumber ?? 'Draft invoice'} titleClassName="tnum" onClose={onClose}>
          {invoice ? (
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <InvoiceStatusBadge invoice={invoice} />
            </div>
          ) : null}
        </DialogHeader>

        <div className={cx(PANEL_BODY, 'space-y-4')}>
          {loading ? (
            <div aria-busy="true" className="space-y-3">
              <span className="sr-only">Loading invoice…</span>
              <Skeleton className="h-4 w-40 rounded" />
              <Skeleton className="h-3 w-64 rounded" />
              <Skeleton className="h-24 w-full rounded-card" />
              <Skeleton className="ml-auto h-20 w-56 rounded-card" />
            </div>
          ) : null}

          {error ? (
            <Message tone="negative" role="alert">
              {error}
            </Message>
          ) : null}

          {notice ? (
            <Message tone="positive" role="status">
              {notice}
            </Message>
          ) : null}

          {invoice ? (
            <>
              <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
                <div className="min-w-0">
                  <p className="text-meta text-fg-subtle">Billed to</p>
                  <p className="mt-0.5 text-dense font-medium text-fg">
                    {invoice.billTo?.name ?? 'No client name'}
                  </p>
                  {invoice.billTo?.gstin ? (
                    <p className="font-code text-meta text-fg-muted">
                      {invoice.billTo.gstin}
                    </p>
                  ) : null}
                  {invoice.billTo?.address ? (
                    <p className="text-meta text-fg-muted">
                      {invoice.billTo.address}
                    </p>
                  ) : null}
                </div>

                <div className="sm:w-56">
                  {row('Issued', formatDate(invoice.issuedAt))}
                  {row('Due', formatDate(invoice.dueDate))}
                  {invoice.paidAt ? row('Settled', formatDate(invoice.paidAt)) : null}
                </div>
              </div>

              {/*
                TWO LAYOUTS, BECAUSE FOUR MONEY COLUMNS DO NOT FIT A PHONE.

                The table was previously inside `overflow-hidden`, and at 375px the right-hand edge
                of the line total was simply cut off - a clipped figure on an invoice, which is the
                one thing this screen must never do. A horizontal scrollbar would technically
                expose it, but a scroll somebody has to discover is a poor way to show money, so
                below `sm` each line is stacked instead and every column is on screen at once.

                `whitespace-nowrap` on the amounts is what stops "₹1,77,000.00" being broken across
                two lines, which reads as two different numbers.
              */}
              <ul className="divide-y divide-line rounded-card border border-line sm:hidden">
                {invoice.items.map((item, index) => (
                  <li key={index} className="px-3 py-2.5">
                    <p className="break-words text-dense font-medium text-fg">
                      {item.description}
                      {item.hsnSacCode ? (
                        <span className="ml-1 font-normal text-fg-subtle">· {item.hsnSacCode}</span>
                      ) : null}
                    </p>

                    <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                      <span className="tnum text-meta text-fg-muted">
                        {item.quantity}
                        {item.unit ? ` ${item.unit}` : ''} × {formatRupees(item.rate)}
                      </span>
                      <span className="tnum whitespace-nowrap text-dense font-medium text-fg">
                        {formatRupees(item.total)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>

              <div className="hidden overflow-x-auto rounded-card border border-line sm:block">
                <table className="w-full text-left text-dense">
                  <thead className="bg-surface-sunken/60 text-meta text-fg-subtle">
                    <tr>
                      <th className="h-9 px-3 font-medium">Description</th>
                      <th className="h-9 px-3 text-right font-medium">Qty</th>
                      <th className="h-9 px-3 text-right font-medium">Rate</th>
                      <th className="h-9 whitespace-nowrap px-3 text-right font-medium">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line border-t border-line">
                    {invoice.items.map((item, index) => (
                      <tr key={index}>
                        <td className="break-words px-3 py-2 text-fg">
                          {item.description}
                          {item.hsnSacCode ? (
                            <span className="ml-1 text-fg-subtle">· {item.hsnSacCode}</span>
                          ) : null}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right text-fg-muted">
                          {item.quantity}
                          {item.unit ? ` ${item.unit}` : ''}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right text-fg-muted">
                          {formatRupees(item.rate)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-medium text-fg">
                          {formatRupees(item.total)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="ml-auto w-full sm:max-w-80">
                {row('Taxable', formatRupees(invoice.taxable))}
                {invoice.discountPaise > 0 ? row('Discount', `− ${formatRupees(invoice.discount)}`) : null}
                {/* The GST split, shown the way it was charged rather than as one tax figure. */}
                {invoice.isInterstate
                  ? row('IGST', formatRupees(invoice.igst))
                  : (
                      <>
                        {row('CGST', formatRupees(invoice.cgst))}
                        {row('SGST', formatRupees(invoice.sgst))}
                      </>
                    )}
                {/* Shown so the figures visibly add up; the PDF prints the same line. */}
                {invoice.roundOffPaise !== 0 ? row('Round off', formatRupees(invoice.roundOff)) : null}
                <div className="mt-1 border-t border-line pt-1">
                  {row('Total', formatRupees(invoice.total), true)}
                </div>
                {invoice.amountPaidPaise > 0 ? row('Paid', `− ${formatRupees(invoice.amountPaid)}`) : null}
                {row('Balance', formatRupees(invoice.balance), true)}
              </div>

              {/*
                REMINDER STATE IS READ-ONLY. It reports what the automated chase has done; there is
                no control here to start or advance it, because authorising a message to a customer
                belongs to the owner approval flow, not to this screen.
              */}
              {invoice.remindersSentCount > 0 ||
              invoice.promiseDate ||
              invoice.paymentFollowUp?.state ? (
                <DialogSection title="Payment chase">
                  <div className="sm:max-w-96">
                    {row('Reminders sent', String(invoice.remindersSentCount))}
                    {invoice.lastReminderAt ? row('Last reminder', formatDate(invoice.lastReminderAt)) : null}
                    {invoice.promiseDate ? row('Client promised', formatDate(invoice.promiseDate)) : null}
                    {invoice.paymentFollowUp?.state
                      ? row('State', String(invoice.paymentFollowUp.state))
                      : null}
                  </div>
                  <p className="mt-2 text-meta text-fg-muted">
                    Reminders are sent by the owner approval flow after a booking is won and its
                    event has finished. They cannot be started from here.
                  </p>
                </DialogSection>
              ) : null}

              <PaymentsPanel
                invoice={invoice}
                onChanged={(updated) => {
                  setInvoice(updated);
                  onChanged();
                }}
              />

              <PaymentLinksPanel invoice={invoice} onChanged={load} />
            </>
          ) : null}
        </div>

        <div className={cx(PANEL_FOOTER, 'justify-between')}>
          {invoice ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" icon="file" onClick={handlePdf} disabled={busy} className={TOUCH}>
                {busy ? 'Working…' : 'View PDF'}
              </Button>

              {canManage && invoice.status === 'draft' ? (
                <>
                  <Button variant="secondary" icon="pencil" onClick={() => setEditing(true)} disabled={busy} className={TOUCH}>
                    Edit
                  </Button>
                  <Button
                    variant="primary"
                    onClick={() =>
                      run(
                        async () =>
                          (await authedRequest((token) => issueInvoice({ token, invoiceId }))).data,
                        'Invoice issued. The client has not been messaged.',
                      )
                    }
                    disabled={busy}
                    className={TOUCH}
                  >
                    Issue
                  </Button>
                </>
              ) : null}

              {canDelete ? (
                <Button variant="ghost" icon="trash" onClick={() => setConfirmDelete(true)} disabled={busy}
                  className={cx('text-negative hover:bg-negative-soft hover:text-negative', TOUCH)}>
                  {deleteLabel}
                </Button>
              ) : null}

              {canManage && invoice.status !== 'cancelled' && invoice.status !== 'paid' ? (
                <Button
                  variant="ghost"
                  onClick={() => setConfirmCancel(true)}
                  disabled={busy}
                  className={cx('text-negative hover:bg-negative-soft hover:text-negative', TOUCH)}
                >
                  Cancel invoice
                </Button>
              ) : null}
            </div>
          ) : null}

          <Button variant="secondary" onClick={onClose} className={cx('ml-auto', TOUCH)}>
            Close
          </Button>
        </div>
      </div>

      {editing && invoice ? (
        <InvoiceFormDialog
          invoice={invoice}
          onClose={() => setEditing(false)}
          onSaved={(updated) => {
            setEditing(false);
            setInvoice(updated);
            onChanged();
          }}
        />
      ) : null}

      {confirmCancel ? (
        <ConfirmDialog
          title="Cancel this invoice?"
          /* The number is kept on purpose, and saying so stops somebody expecting it back. */
          message="It keeps its number so the sequence has no gap anyone has to explain, and it stops being chased. This cannot be undone."
          confirmLabel="Cancel invoice"
          tone="danger"
          onCancel={() => setConfirmCancel(false)}
          onConfirm={() => {
            setConfirmCancel(false);
            void run(
              async () => (await authedRequest((token) => cancelInvoice({ token, invoiceId }))).data,
              'Invoice cancelled.',
            );
          }}
        />
      ) : null}
      {confirmDelete && canDelete ? (
        <ConfirmDialog
          title={canArchive ? 'Delete this invoice?' : 'Delete this draft?'}
          message={canArchive
            ? 'The invoice will move to Archived. Its balance, payment history and any active payment follow-ups will stay in place.'
            : 'The draft will disappear from your invoices. You can create a new draft if needed.'}
          confirmLabel={deleteLabel}
          tone="danger"
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => void handleDelete()}
        />
      ) : null}
    </div>,
    document.body,
  );
};

export default InvoiceDetailDialog;
