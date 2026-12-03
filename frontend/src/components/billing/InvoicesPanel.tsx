import { useCallback, useEffect, useMemo, useState } from 'react';

import { listInvoices } from '../../api/billing';
import { useAuth } from '../../auth/AuthContext';
import { formatDate, formatRupees } from '../../lib/money';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import { SkeletonRows, TOUCH } from '../../crm/billing/ui';
import { cx } from '../../crm/ui/cx';
import { Button, EmptyState, ErrorState, Input, Select } from '../../crm/ui/primitives';
import { errorMessage } from '../types';
import { type Invoice, type InvoiceStatus } from '../../types';
import InvoiceDetailDialog from './InvoiceDetailDialog';
import InvoiceFormDialog from './InvoiceFormDialog';
import InvoiceStatusBadge from './InvoiceStatusBadge';

const STATUS_FILTERS: { value: InvoiceStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'draft', label: 'Drafts' },
  { value: 'issued', label: 'Issued' },
  { value: 'sent', label: 'Sent' },
  { value: 'paid', label: 'Paid' },
  { value: 'cancelled', label: 'Cancelled' },
];

const PAGE_SIZE = 50;

/** Number, client, status, due date, amount - the header and every row share these columns. */
/** From lg the client column is guaranteed a minimum, so the capped number and status tracks give way
 * first on a narrow desktop instead of the client name disappearing. */
const ROW_GRID = 'md:grid-cols-[minmax(0,calc(var(--spacing)*36))_minmax(0,1fr)_minmax(0,calc(var(--spacing)*48))_calc(var(--spacing)*26)_calc(var(--spacing)*34)] lg:grid-cols-[minmax(0,calc(var(--spacing)*36))_minmax(calc(var(--spacing)*28),1fr)_minmax(0,calc(var(--spacing)*48))_calc(var(--spacing)*26)_calc(var(--spacing)*34)] md:gap-x-4';

/**
 * The invoice list.
 *
 * SEARCH IS CLIENT-SIDE OVER THE LOADED PAGE, deliberately. The API filters by status and
 * contact but has no text search, and adding one to match a number or a client name would mean
 * a new endpoint and an index for a list that is fifty rows. Filtering what is on screen is
 * honest about its scope - the count says how many of the loaded invoices matched - and avoids
 * inventing a server feature the backend does not have.
 */
const InvoicesPanel = () => {
  const { authedRequest, permissions } = useAuth();

  const canManage = hasPermission(permissions, PERMISSIONS.INVOICES_MANAGE);

  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<InvoiceStatus | 'all'>('all');
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);

    try {
      const payload = await authedRequest((token) =>
        listInvoices({
          token,
          status: status === 'all' ? null : status,
          limit: PAGE_SIZE,
        }),
      );

      setInvoices(payload.data ?? []);
      setError(null);
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Unable to load invoices.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest, status]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();

    if (needle === '') {
      return invoices;
    }

    return invoices.filter((invoice) =>
      [invoice.invoiceNumber, invoice.billTo?.name, invoice.total]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(needle)),
    );
  }, [invoices, search]);

  /**
   * What is still owed across everything on screen.
   *
   * Summed from `balancePaise` - the integers - and formatted once at the end. Adding the
   * formatted strings, or dividing each by 100 first, is how a total drifts from its own rows.
   */
  const outstandingPaise = useMemo(
    () =>
      visible
        .filter((invoice) => invoice.status !== 'cancelled' && invoice.status !== 'draft')
        .reduce((sum, invoice) => sum + Math.max(0, invoice.balancePaise), 0),
    [visible],
  );

  const searching = search.trim() !== '';

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 className="text-heading font-semibold text-fg">Invoices</h2>
          <p className="tnum text-meta text-fg-muted">
            {visible.length} shown · {formatRupees(String(outstandingPaise / 100))} outstanding
          </p>
        </div>

        {canManage ? (
          <Button variant="primary" size="sm" icon="plus" onClick={() => setCreating(true)} className={TOUCH}>
            New invoice
          </Button>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          icon="search"
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search number, client or amount"
          aria-label="Search invoices"
          className="min-w-0 flex-1 sm:max-w-80 max-sm:[&_input]:h-10"
        />

        <Select
          value={status}
          onChange={(event) => setStatus(event.target.value as InvoiceStatus | 'all')}
          aria-label="Filter by status"
          className="w-36 max-sm:[&_select]:h-10"
        >
          {STATUS_FILTERS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </div>

      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}

      {/* A failed first load has no rows to frame: the error above stands alone, not over an empty table. */}
      {loading || !error || visible.length > 0 ? (
        <div className="overflow-hidden rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]">
          <div
            aria-hidden="true"
            className={cx(ROW_GRID, 'hidden h-9 items-center border-b border-line bg-surface-sunken/60 px-4 text-meta font-medium text-fg-subtle md:grid')}
          >
            <span>Number</span>
            <span>Client</span>
            <span>Status</span>
            <span>Due</span>
            <span className="text-right">Amount</span>
          </div>

          {loading ? <SkeletonRows rows={5} label="Loading invoices…" /> : null}

          {!loading && !error && visible.length === 0 ? (
            <EmptyState
              compact
              icon={searching ? 'search' : 'receipt'}
              title={searching ? 'Nothing matched' : 'No invoices yet'}
              body={
                searching
                  ? 'Try a different number, client or amount.'
                  : canManage
                    ? 'Raise one for a client to get started.'
                    : 'Invoices raised in this workspace will appear here.'
              }
              actions={
                searching ? (
                  <Button size="sm" variant="secondary" onClick={() => setSearch('')}>Clear search</Button>
                ) : undefined
              }
            />
          ) : null}

          {!loading && visible.length > 0 ? (
            <ul className="divide-y divide-line">
              {visible.map((invoice) => (
                <li key={invoice.id}>
                  <button
                    type="button"
                    onClick={() => setOpenId(invoice.id)}
                    className={cx(
                      'focus-inset grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-2.5 text-left transition-colors duration-100 hover:bg-surface-hover md:min-h-12 md:py-2',
                      ROW_GRID,
                    )}
                  >
                    {/* Number and badges share a line on a phone; on a desktop they are two columns. */}
                    <span className="col-[1] row-[1] flex min-w-0 flex-wrap items-center gap-1.5 md:contents">
                      <span className="tnum truncate text-dense font-medium text-fg md:order-1">
                        {invoice.invoiceNumber ?? 'Draft'}
                      </span>
                      <span className="flex min-w-0 flex-wrap items-center gap-1 md:order-3">
                        <InvoiceStatusBadge invoice={invoice} />
                      </span>
                    </span>

                    <span className="col-[1] row-[2] min-w-0 truncate text-meta text-fg-muted md:order-2 md:col-auto md:row-auto md:text-dense md:text-fg">
                      {invoice.billTo?.name ?? 'No client name'}
                      {invoice.dueDate ? <span className="md:hidden"> · due {formatDate(invoice.dueDate)}</span> : null}
                    </span>

                    <span className="tnum hidden whitespace-nowrap text-dense text-fg-muted md:order-4 md:block">
                      {invoice.dueDate ? formatDate(invoice.dueDate) : '—'}
                    </span>

                    <span className="col-[2] row-[1/span_2] text-right md:order-5 md:col-auto md:row-auto">
                      <span className="tnum block whitespace-nowrap text-dense font-medium text-fg">
                        {formatRupees(invoice.total)}
                      </span>
                      {invoice.balancePaise > 0 && invoice.status !== 'cancelled' ? (
                        <span className="tnum block whitespace-nowrap text-meta text-caution">
                          {formatRupees(invoice.balance)} due
                        </span>
                      ) : invoice.balancePaise < 0 ? (
                        // Surfaced rather than clamped: somebody paid too much and it needs a human.
                        <span className="tnum block whitespace-nowrap text-meta text-notice">
                          {formatRupees(String(Math.abs(invoice.balancePaise) / 100))} overpaid
                        </span>
                      ) : (
                        <span className="block text-meta text-fg-subtle">Settled</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {openId ? (
        <InvoiceDetailDialog
          invoiceId={openId}
          onClose={() => setOpenId(null)}
          onChanged={load}
        />
      ) : null}

      {creating && canManage ? (
        <InvoiceFormDialog
          onClose={() => setCreating(false)}
          onSaved={(invoice) => {
            setCreating(false);
            void load();
            setOpenId(invoice.id);
          }}
        />
      ) : null}
    </div>
  );
};

export default InvoicesPanel;
