import { useCallback, useEffect, useRef, useState } from 'react';

import {
  listInvoices,
  listRecurringTemplates,
  setRecurringTemplateActive,
} from '../../api/billing';
import { useAuth } from '../../auth/AuthContext';
import { formatDate, formatRupees } from '../../lib/money';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import { SkeletonRows, TOUCH } from '../../crm/billing/ui';
import { Icon } from '../../crm/ui/icons';
import { Button, EmptyState, ErrorState, Pill, Skeleton } from '../../crm/ui/primitives';
import ConfirmDialog from '../ConfirmDialog';
import { errorMessage } from '../types';
import { type Invoice, type RecurringTemplate } from '../../types';
import InvoiceDetailDialog from './InvoiceDetailDialog';
import InvoiceStatusBadge from './InvoiceStatusBadge';
import RecurringFormDialog from './RecurringFormDialog';

/**
 * Repeating invoices.
 *
 * THE SCREEN SAYS WHAT WILL HAPPEN UNATTENDED, prominently, because that is the whole risk of
 * this feature: a template set up in March still bills in September with nobody watching. Each
 * row states whether it produces a draft for somebody to check or issues an invoice outright,
 * and when the next one is due.
 *
 * There is no "generate now". Generation belongs to the daily job, which holds the lease and the
 * period key that make it safe to run twice; a button here would be a second path into the same
 * invariant for no reason beyond impatience.
 */
const RecurringPanel = () => {
  const { authedRequest, permissions } = useAuth();

  const canManage = hasPermission(permissions, PERMISSIONS.INVOICES_MANAGE);

  const [templates, setTemplates] = useState<RecurringTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<RecurringTemplate | null>(null);
  const [pauseTarget, setPauseTarget] = useState<RecurringTemplate | null>(null);

  /** Which schedule's billing history is expanded, and what it has raised. */
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const [history, setHistory] = useState<Invoice[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [openInvoiceId, setOpenInvoiceId] = useState<string | null>(null);
  const historyRequest = useRef(0);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => listRecurringTemplates({ token }));
      setTemplates(payload.data ?? []);
      setError(null);
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Unable to load recurring invoices.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  /**
   * What a schedule has actually billed.
   *
   * Loaded on demand rather than with the list: most people open this screen to check a next
   * run date, and fetching a history for every row would be a request per template for
   * something nobody looked at.
   */
  const showHistory = async (template: RecurringTemplate) => {
    const request = ++historyRequest.current;
    if (historyFor === template.id) {
      setHistoryFor(null);
      return;
    }

    setHistoryFor(template.id);
    setHistory([]);
    setHistoryLoading(true);

    try {
      const payload = await authedRequest((token) =>
        listInvoices({ token, recurringTemplateId: template.id, limit: 50 }),
      );
      if (request !== historyRequest.current) return;
      setHistory(payload.data ?? []);
    } catch (historyError: unknown) {
      if (request !== historyRequest.current) return;
      setError(errorMessage(historyError, 'Unable to load what this schedule has billed.'));
    } finally {
      if (request === historyRequest.current) setHistoryLoading(false);
    }
  };

  const toggle = async (template: RecurringTemplate, active: boolean) => {
    setBusy(true);
    setError(null);

    try {
      await authedRequest((token) =>
        setRecurringTemplateActive({ token, templateId: template.id, active }),
      );
      await load();
    } catch (toggleError: unknown) {
      setError(errorMessage(toggleError, 'Unable to change that schedule.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 className="text-heading font-semibold text-fg">
            Recurring invoices
          </h2>
          <p className="text-meta text-fg-muted">
            Generated automatically. Clients are never messaged by a schedule.
          </p>
        </div>

        {canManage ? (
          <Button variant="primary" size="sm" icon="plus" onClick={() => setCreating(true)} className={TOUCH}>
            New schedule
          </Button>
        ) : null}
      </div>

      {error ? <ErrorState message={error} /> : null}

      <div className="overflow-hidden rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]">
        {loading ? (
          <SkeletonRows rows={3} label="Loading schedules…" />
        ) : templates.length === 0 ? (
          <EmptyState
            compact
            icon="refresh"
            title="No recurring invoices"
            body={
              canManage
                ? 'Set one up for a retainer or an annual charge.'
                : 'Recurring schedules in this workspace will appear here.'
            }
          />
        ) : (
          <ul className="divide-y divide-line">
            {/*
              `sm:flex-wrap` on each row IS WHAT KEEPS THE HISTORY OFF THE ROW'S OWN LINE.

              Without it the expanded history was a third item on a `flex-row` line, competing
              for width with the schedule's own text and squashing "Monthly on day 5 · Riya
              Sharma" into a column two words wide on a full desktop screen. With wrapping, the
              `w-full` history cannot fit beside its siblings and takes a line of its own.
            */}
            {templates.map((template) => (
              <li
                key={template.id}
                className="flex flex-col gap-x-4 gap-y-2 px-4 py-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between"
              >
                <div className="min-w-0 sm:flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-dense font-medium text-fg">
                      {template.name ?? 'Recurring invoice'}
                    </span>

                    {!template.active ? <Pill tone="neutral">Paused</Pill> : null}

                    {/*
                      THE FIELD THAT MATTERS MOST ON THIS ROW. `issued` means an invoice with a
                      real number appears without anybody present; `draft` means somebody checks
                      it first. Shown as a badge rather than buried in a detail view.
                    */}
                    <Pill tone={template.generateAs === 'issued' ? 'caution' : 'neutral'}>
                      {template.generateAs === 'issued' ? 'Issues automatically' : 'Creates drafts'}
                    </Pill>
                  </div>

                  <p className="mt-0.5 truncate text-meta text-fg-muted">
                    {template.intervalLabel} on day {template.dayOfMonth} ·{' '}
                    {template.billTo?.name ?? 'No client name'}
                  </p>

                  <p className="tnum mt-0.5 text-meta text-fg-muted">
                    {template.active ? (
                      <>
                        Next: {formatDate(template.nextRunAt)}
                        {template.nextPeriod ? ` · ${template.nextPeriod}` : ''}
                      </>
                    ) : (
                      <>Paused · resumes from {formatDate(template.nextRunAt)}</>
                    )}
                    {template.generatedCount > 0
                      ? ` · ${template.generatedCount} generated`
                      : ''}
                  </p>

                  {/*
                    A template that has quietly stopped working is the failure nobody notices
                    until a client asks why they have not been invoiced. Surfaced on the row.
                  */}
                  {template.lastError ? (
                    <p className="mt-1 flex items-start gap-1 text-meta text-negative">
                      <Icon name="alertCircle" size={13} className="mt-px shrink-0" />
                      <span>Last run failed: {template.lastError}</span>
                    </p>
                  ) : null}
                </div>

                <div className="flex shrink-0 flex-wrap gap-1.5">
                  {template.generatedCount > 0 ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      iconRight={historyFor === template.id ? 'chevronUp' : 'chevronDown'}
                      onClick={() => showHistory(template)}
                      aria-expanded={historyFor === template.id}
                      className={TOUCH}
                    >
                      {historyFor === template.id ? 'Hide invoices' : 'Invoices'}
                    </Button>
                  ) : null}

                  {canManage ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setEditing(template)}
                      disabled={busy}
                      className={TOUCH}
                    >
                      Edit
                    </Button>
                  ) : null}

                  {canManage ? (
                    template.active ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon="pause"
                        onClick={() => setPauseTarget(template)}
                        disabled={busy}
                        className={TOUCH}
                      >
                        Pause
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon="play"
                        onClick={() => toggle(template, true)}
                        disabled={busy}
                        className={TOUCH}
                      >
                        Resume
                      </Button>
                    )
                  ) : null}
                </div>

                {historyFor === template.id ? (
                  <div className="w-full rounded-card border border-line bg-surface-sunken/40">
                    <p className="border-b border-line px-3 py-2 text-meta font-medium text-fg-muted">
                      Invoices from this schedule
                    </p>

                    {historyLoading ? (
                      <div aria-busy="true" className="space-y-2 px-3 py-2.5">
                        <span className="sr-only">Loading…</span>
                        <Skeleton className="h-3 w-40 rounded" />
                        <Skeleton className="h-3 w-32 rounded" />
                      </div>
                    ) : history.length === 0 ? (
                      <p className="px-3 py-2.5 text-meta text-fg-muted">
                        Nothing yet.
                      </p>
                    ) : (
                      <ul className="divide-y divide-line">
                        {history.map((invoice) => (
                          <li key={invoice.id}>
                            <button
                              type="button"
                              onClick={() => setOpenInvoiceId(invoice.id)}
                              className="focus-inset flex min-h-10 w-full items-center justify-between gap-3 px-3 py-1.5 text-left transition-colors duration-100 hover:bg-surface-hover"
                            >
                              <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                                <span className="tnum text-dense font-medium text-fg">
                                  {invoice.invoiceNumber ?? 'Draft'}
                                </span>
                                <InvoiceStatusBadge invoice={invoice} />
                              </span>
                              <span className="tnum shrink-0 whitespace-nowrap text-dense text-fg-muted">
                                {formatRupees(invoice.total)}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      {editing && canManage ? (
        <RecurringFormDialog
          template={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : null}

      {openInvoiceId ? (
        <InvoiceDetailDialog
          invoiceId={openInvoiceId}
          onClose={() => setOpenInvoiceId(null)}
          onChanged={() => undefined}
        />
      ) : null}

      {creating && canManage ? (
        <RecurringFormDialog
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            void load();
          }}
        />
      ) : null}

      {pauseTarget ? (
        <ConfirmDialog
          title="Pause this schedule?"
          /*
            Said explicitly because it surprises people: pausing does not move the next run date,
            so resuming after the billing day bills the period that was missed.
          */
          message="No invoices are generated while it is paused. The next run date does not move, so resuming after the billing day has passed will bill that period."
          confirmLabel="Pause"
          busy={busy}
          onCancel={() => setPauseTarget(null)}
          onConfirm={() => {
            const target = pauseTarget;
            setPauseTarget(null);
            void toggle(target, false);
          }}
        />
      ) : null}
    </div>
  );
};

export default RecurringPanel;
