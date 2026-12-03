import { createPortal } from 'react-dom';
import { useEffect, useMemo, useState } from 'react';

import { createInvoice, updateInvoice, type InvoiceItemInput } from '../../api/billing';
import { listConversations } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { useMobileBackLayer } from '../../hooks/useMobileBackLayer';
import { useBillingModalFocus } from '../../hooks/useBillingModalFocus';
import { formatRupees, toAmountString } from '../../lib/money';
import {
  DialogHeader,
  INPUT_TOUCH,
  OVERLAY_ROOT,
  PANEL,
  PANEL_BODY,
  PANEL_FOOTER,
  SCRIM,
  SELECT_TOUCH,
  TOUCH,
} from '../../crm/billing/ui';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, Checkbox, Field, Input, Select } from '../../crm/ui/primitives';
import { errorMessage } from '../types';
import { type Invoice } from '../../types';

interface Props {
  /** Absent when raising a new invoice. */
  invoice?: Invoice | null;
  /** Pre-selects a client, e.g. when raising from a lead. */
  contactId?: string | null;
  /** When creating a venue deposit, bind the invoice to the held lead. */
  venueLead?: { id: string; contactId: string; name: string };
  onClose: () => void;
  onSaved: (invoice: Invoice) => void;
}

interface ItemRow {
  description: string;
  quantity: string;
  rate: string;
  discountPercent: string;
  taxRate: string;
  hsnSacCode: string;
  unit: string;
}

const emptyRow = (): ItemRow => ({
  description: '',
  quantity: '1',
  rate: '',
  discountPercent: '0',
  taxRate: '18',
  hsnSacCode: '',
  unit: '',
});

/**
 * Raising or editing an invoice.
 *
 * NO TOTALS ARE CALCULATED HERE. The running figure below the lines is a PREVIEW, computed from
 * the typed numbers purely so somebody is not typing blind - and it is labelled as one. What the
 * invoice actually says comes back from the server, which does the GST split, the discount and
 * the rounding in integer paise. Two implementations of tax arithmetic is one too many, and the
 * browser's would be the wrong one.
 *
 * EDITING IS A WHOLE-CONTENTS REPLACE, matching the API: the full line list is submitted, so
 * deleting a row is expressible. The server refuses edits once a reminder has gone out.
 */
const InvoiceFormDialog = ({ invoice, contactId, venueLead, onClose, onSaved }: Props) => {
  useMobileBackLayer({ active: true, onBack: onClose });
  const { authedRequest } = useAuth();

  const editing = Boolean(invoice);

  /**
   * CLIENTS COME FROM CONVERSATIONS, not from a contacts endpoint - because there isn't one.
   *
   * The CRM has no "list all contacts" route: a contact is reached through the lead thread it
   * belongs to, and `listConversations` already carries `contactId` and `displayName` and
   * supports the same search the inbox uses. Reusing it is the point of merging billing into
   * this CRM rather than beside it - the client being invoiced is the lead already in here.
   */
  const [clients, setClients] = useState<{ contactId: string; name: string }[]>([]);
  const [clientSearch, setClientSearch] = useState('');
  const [selectedContact, setSelectedContact] = useState<string>(
    invoice?.contactId ?? venueLead?.contactId ?? contactId ?? '',
  );
  const [rows, setRows] = useState<ItemRow[]>(() =>
    invoice?.items?.length
      ? invoice.items.map((item) => ({
          description: item.description ?? '',
          quantity: item.quantity ?? '1',
          rate: item.rate ?? '',
          discountPercent: item.discountPercent ?? '0',
          taxRate: item.taxRate ?? '18',
          hsnSacCode: item.hsnSacCode ?? '',
          unit: item.unit ?? '',
        }))
      : [{ ...emptyRow(), description: venueLead ? 'Venue booking deposit' : '' }],
  );
  const [discount, setDiscount] = useState(invoice?.discount ?? '0');
  const [dueDate, setDueDate] = useState(invoice?.dueDate ? invoice.dueDate.slice(0, 10) : '');
  const [billToName, setBillToName] = useState(invoice?.billTo?.name ?? venueLead?.name ?? '');
  const [billToState, setBillToState] = useState(invoice?.billTo?.state ?? '');
  const [billToGstin, setBillToGstin] = useState(invoice?.billTo?.gstin ?? '');
  const [billToAddress, setBillToAddress] = useState(invoice?.billTo?.address ?? '');
  const [notes, setNotes] = useState(invoice?.notes ?? '');
  const [terms, setTerms] = useState(invoice?.terms ?? '');
  const [issueNow, setIssueNow] = useState(false);

  const [saving, setSaving] = useState(false);
  const modalRef = useBillingModalFocus(onClose, saving);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (editing || venueLead) {
      return;
    }

    let cancelled = false;

    // Debounced, because this fires on every keystroke in the client search.
    const timer = setTimeout(() => {
      authedRequest((token) =>
        listConversations({ token, search: clientSearch.trim() || undefined, limit: 50 }),
      )
        .then((payload) => {
          if (cancelled) {
            return;
          }

          // One entry per contact: a client with two threads is still one person to bill.
          const seen = new Map<string, string>();

          for (const conversation of payload.data ?? []) {
            if (conversation.contactId && !seen.has(conversation.contactId)) {
              seen.set(conversation.contactId, conversation.displayName ?? 'Unnamed lead');
            }
          }

          setClients([...seen].map(([id, name]) => ({ contactId: id, name })));
        })
        .catch(() => {
          // The picker simply shows nothing selectable. The error surfaces on submit, where it
          // can say what to do about it.
        });
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [authedRequest, editing, clientSearch, venueLead]);

  const updateRow = (index: number, patch: Partial<ItemRow>) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  /**
   * An indicative total, for the person typing.
   *
   * Float arithmetic on purpose and ONLY here: it is a preview, never submitted, and never
   * compared against anything the server returned. Everything that matters is recomputed
   * server-side in paise.
   */
  const preview = useMemo(() => {
    let subtotal = 0;
    let tax = 0;

    for (const row of rows) {
      const quantity = Number(row.quantity || '0');
      const rate = Number(row.rate || '0');
      const lineDiscount = Number(row.discountPercent || '0');
      const taxRate = Number(row.taxRate || '0');

      if (!Number.isFinite(quantity) || !Number.isFinite(rate)) {
        continue;
      }

      const gross = quantity * rate;
      const net = gross - (gross * lineDiscount) / 100;

      subtotal += net;
      tax += (net * taxRate) / 100;
    }

    const invoiceDiscount = Number(discount || '0');
    const taxable = Math.max(0, subtotal - (Number.isFinite(invoiceDiscount) ? invoiceDiscount : 0));

    return { subtotal, tax, total: taxable + tax };
  }, [rows, discount]);

  const validate = (): string | null => {
    if (!editing && !selectedContact) {
      return 'Choose a client for this invoice.';
    }

    if (rows.length === 0) {
      return 'An invoice needs at least one line.';
    }

    for (const [index, row] of rows.entries()) {
      if (row.description.trim() === '') {
        return `Line ${index + 1} needs a description.`;
      }

      if (toAmountString(row.rate) === null) {
        return `Line ${index + 1} needs a rate, like 1500 or 1500.50.`;
      }

      if (toAmountString(row.quantity) === null || Number(row.quantity) <= 0) {
        return `Line ${index + 1} needs a quantity above zero.`;
      }
    }

    if (discount.trim() !== '' && toAmountString(discount) === null) {
      return 'The discount must be a number, like 250 or 250.50.';
    }

    return null;
  };

  const handleSubmit = async () => {
    const problem = validate();

    if (problem) {
      setError(problem);
      return;
    }

    setSaving(true);
    setError(null);

    const items: InvoiceItemInput[] = rows.map((row) => ({
      description: row.description.trim(),
      quantity: row.quantity.trim() || '1',
      rate: row.rate.trim(),
      discountPercent: row.discountPercent.trim() || '0',
      taxRate: row.taxRate.trim() || '0',
      hsnSacCode: row.hsnSacCode.trim() || null,
      unit: row.unit.trim() || null,
    }));

    const contents = {
      items,
      discount: discount.trim() || '0',
      dueDate: dueDate ? new Date(dueDate).toISOString() : null,
      notes: notes.trim() || null,
      terms: terms.trim() || null,
      billToName: billToName.trim() || null,
      billToState: billToState.trim() || null,
      billToGstin: billToGstin.trim() || null,
      billToAddress: billToAddress.trim() || null,
    };

    try {
      const payload = editing
        ? await authedRequest((token) =>
            updateInvoice({ token, invoiceId: invoice!.id, ...contents }),
          )
        : await authedRequest((token) =>
            createInvoice({ token, contactId: selectedContact, issue: issueNow,
              ...(venueLead ? { conversationId: venueLead.id } : {}), ...contents }),
          );

      onSaved(payload.data);
    } catch (saveError: unknown) {
      setError(errorMessage(saveError, 'Unable to save this invoice.'));
      setSaving(false);
    }
  };

  return createPortal(
    <div
      role="dialog"
      ref={modalRef}
      aria-label={editing ? 'Edit invoice' : 'New invoice'}
      data-mobile-sheet-backdrop
      className={cx(OVERLAY_ROOT, 'z-[60]')}
    >
      <div className={SCRIM} aria-hidden="true" />
      <div className={cx(PANEL, 'lg:max-w-3xl')}>
        <DialogHeader
          title={editing ? `Edit ${invoice?.invoiceNumber ?? 'draft'}` : 'New invoice'}
          onClose={onClose}
        >
          {venueLead && !editing ? (
            <p className="mt-0.5 text-dense text-fg-muted">Deposit invoice for {venueLead.name}</p>
          ) : null}
        </DialogHeader>

        <div className={cx(PANEL_BODY, 'space-y-5')}>
          {venueLead && !editing ? null : !editing ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Find a client" htmlFor="inv-client-search">
                <Input
                  id="inv-client-search"
                  type="search"
                  icon="search"
                  value={clientSearch}
                  onChange={(event) => setClientSearch(event.target.value)}
                  placeholder="Search leads by name"
                  className={INPUT_TOUCH}
                />
              </Field>

              <Field label="Client" htmlFor="inv-contact">
                <Select
                  id="inv-contact"
                  value={selectedContact}
                  onChange={(event) => {
                    setSelectedContact(event.target.value);

                    // Prefills the bill-to name, while leaving it editable: the person who
                    // enquired is often not the entity being billed.
                    const match = clients.find((c) => c.contactId === event.target.value);

                    if (match && billToName.trim() === '') {
                      setBillToName(match.name);
                    }
                  }}
                  className={SELECT_TOUCH}
                >
                  <option value="">Choose a client…</option>
                  {clients.map((client) => (
                    <option key={client.contactId} value={client.contactId}>
                      {client.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          ) : null}

          <fieldset>
            <legend className="mb-2 text-dense font-semibold text-fg">Lines</legend>

            <ol className="divide-y divide-line rounded-card border border-line">
              {rows.map((row, index) => (
                <li key={index} className="p-3">
                  <div className="mb-2 flex min-h-7 items-center justify-between gap-2">
                    <span className="tnum text-meta font-medium text-fg-subtle">Line {index + 1}</span>
                    {rows.length > 1 ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon="trash"
                        onClick={() => setRows((c) => c.filter((_, i) => i !== index))}
                        className={cx('text-negative hover:bg-negative-soft hover:text-negative', TOUCH)}
                      >
                        Remove line
                      </Button>
                    ) : null}
                  </div>

                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-12">
                    <div className="col-span-2 sm:col-span-5">
                      <Field label="Description" htmlFor={`row-desc-${index}`}>
                        <Input
                          id={`row-desc-${index}`}
                          value={row.description}
                          onChange={(e) => updateRow(index, { description: e.target.value })}
                          className={TOUCH}
                        />
                      </Field>
                    </div>

                    <div className="sm:col-span-2">
                      <Field label="Qty" htmlFor={`row-qty-${index}`}>
                        <Input
                          id={`row-qty-${index}`}
                          inputMode="decimal"
                          value={row.quantity}
                          onChange={(e) => updateRow(index, { quantity: e.target.value })}
                          className={cx('tnum', TOUCH)}
                        />
                      </Field>
                    </div>

                    <div className="sm:col-span-3">
                      <Field label="Rate (₹)" htmlFor={`row-rate-${index}`}>
                        <Input
                          id={`row-rate-${index}`}
                          inputMode="decimal"
                          value={row.rate}
                          onChange={(e) => updateRow(index, { rate: e.target.value })}
                          className={cx('tnum', TOUCH)}
                        />
                      </Field>
                    </div>

                    <div className="sm:col-span-2">
                      <Field label="GST %" htmlFor={`row-tax-${index}`}>
                        <Input
                          id={`row-tax-${index}`}
                          inputMode="decimal"
                          value={row.taxRate}
                          onChange={(e) => updateRow(index, { taxRate: e.target.value })}
                          className={cx('tnum', TOUCH)}
                        />
                      </Field>
                    </div>

                    <div className="sm:col-span-3">
                      <Field label="Discount %" htmlFor={`row-disc-${index}`}>
                        <Input
                          id={`row-disc-${index}`}
                          inputMode="decimal"
                          value={row.discountPercent}
                          onChange={(e) => updateRow(index, { discountPercent: e.target.value })}
                          className={cx('tnum', TOUCH)}
                        />
                      </Field>
                    </div>

                    <div className="sm:col-span-3">
                      <Field label="HSN/SAC" htmlFor={`row-hsn-${index}`}>
                        <Input
                          id={`row-hsn-${index}`}
                          value={row.hsnSacCode}
                          onChange={(e) => updateRow(index, { hsnSacCode: e.target.value })}
                          className={TOUCH}
                        />
                      </Field>
                    </div>

                    <div className="sm:col-span-3">
                      <Field label="Unit" htmlFor={`row-unit-${index}`}>
                        <Input
                          id={`row-unit-${index}`}
                          value={row.unit}
                          onChange={(e) => updateRow(index, { unit: e.target.value })}
                          className={TOUCH}
                        />
                      </Field>
                    </div>
                  </div>
                </li>
              ))}
            </ol>

            <Button
              size="sm"
              variant="secondary"
              icon="plus"
              onClick={() => setRows((c) => [...c, emptyRow()])}
              className={cx('mt-2', TOUCH)}
            >
              Add line
            </Button>
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Invoice discount (₹)" htmlFor="inv-discount">
              <Input
                id="inv-discount"
                inputMode="decimal"
                value={discount}
                onChange={(e) => setDiscount(e.target.value)}
                className={cx('tnum', TOUCH)}
              />
            </Field>

            <Field label="Due date" htmlFor="inv-due">
              <Input
                id="inv-due"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className={TOUCH}
              />
            </Field>
          </div>

          <details className="group rounded-card border border-line">
            <summary className="flex h-10 cursor-pointer list-none items-center gap-2 rounded-card px-3 text-dense font-medium text-fg hover:bg-surface-hover [&::-webkit-details-marker]:hidden">
              <Icon name="chevronRight" size={14} className="text-fg-subtle transition-transform duration-150 group-open:rotate-90" />
              Bill to, notes and terms
            </summary>

            <div className="grid gap-3 border-t border-line p-3 sm:grid-cols-2">
              <Field label="Billed to" htmlFor="bill-name">
                <Input
                  id="bill-name"
                  value={billToName}
                  onChange={(e) => setBillToName(e.target.value)}
                  className={TOUCH}
                />
              </Field>

              {/* Not cosmetic: it decides CGST+SGST versus IGST on this invoice. */}
              <Field
                label="State"
                htmlFor="bill-state"
                hint="Decides CGST + SGST or IGST. Leave blank to treat it as the same state as yours."
              >
                <Input
                  id="bill-state"
                  value={billToState}
                  onChange={(e) => setBillToState(e.target.value)}
                  placeholder="Karnataka"
                  className={TOUCH}
                />
              </Field>

              <Field label="Client GSTIN" htmlFor="bill-gstin">
                <Input
                  id="bill-gstin"
                  value={billToGstin}
                  onChange={(e) => setBillToGstin(e.target.value)}
                  className={cx('font-code', TOUCH)}
                />
              </Field>

              <Field label="Address" htmlFor="bill-address">
                <Input
                  id="bill-address"
                  value={billToAddress}
                  onChange={(e) => setBillToAddress(e.target.value)}
                  className={TOUCH}
                />
              </Field>

              <div className="sm:col-span-2">
                <Field label="Notes" htmlFor="inv-notes">
                  <Input
                    id="inv-notes"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className={TOUCH}
                  />
                </Field>
              </div>

              <div className="sm:col-span-2">
                <Field label="Terms" htmlFor="inv-terms">
                  <Input
                    id="inv-terms"
                    value={terms}
                    onChange={(e) => setTerms(e.target.value)}
                    className={TOUCH}
                  />
                </Field>
              </div>
            </div>
          </details>

          <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1 rounded-card bg-surface-sunken px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-meta font-medium text-fg-muted">Estimated total</p>
              {/* Said plainly, because the two can differ by a rounding paisa and somebody will notice. */}
              <p className="text-meta text-fg-subtle">
                An estimate. The exact GST split and rounding are calculated when you save.
              </p>
            </div>
            <p className="tnum whitespace-nowrap text-heading font-semibold text-fg">
              {formatRupees(preview.total.toFixed(2))}
            </p>
          </div>

          {!editing ? (
            <label className="flex cursor-pointer items-start gap-3 rounded-card border border-line p-3 hover:bg-surface-hover">
              <span className="mt-0.5">
                <Checkbox checked={issueNow} onChange={setIssueNow} label="Issue immediately" />
              </span>
              <span className="min-w-0">
                <span className="block text-dense font-medium text-fg">
                  Issue immediately
                </span>
                <span className="mt-0.5 block text-meta text-fg-muted">
                  Allocates an invoice number now. Leave this off to keep it a draft you can still
                  edit. Issuing does not message the client.
                </span>
              </span>
            </label>
          ) : null}

          {error ? (
            <p role="alert" className="flex items-start gap-1.5 text-dense text-negative">
              <Icon name="alertCircle" size={15} className="mt-0.5 shrink-0" />
              {error}
            </p>
          ) : null}
        </div>

        <div className={cx(PANEL_FOOTER, 'max-sm:[&>button]:flex-1')}>
          <Button variant="secondary" onClick={onClose} className={TOUCH}>
            Cancel
          </Button>
          <Button variant="primary" onClick={handleSubmit} disabled={saving} loading={saving} className={TOUCH}>
            {saving ? 'Saving…' : editing ? 'Save changes' : issueNow ? 'Create and issue' : 'Save draft'}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default InvoiceFormDialog;
