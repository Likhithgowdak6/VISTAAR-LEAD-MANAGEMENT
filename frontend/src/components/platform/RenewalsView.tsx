import { listAudit, listRenewals } from '../../api/platform';
import {
  Link,
} from './router';
import {
  useRouter,
} from './routing';
import { AuditList } from './WorkspaceDetailView';
import {
  EmptyState,
  ErrorState,
  LoadingRows,
  PlanBadge,
  SubscriptionBadge,
} from './ui';
import {
  btnSecondary,
  card,
  cx,
  focusRing,
  formatDate,
  formatDateTime,
  formatPaise,
  headingText,
  mutedText,
  useLoad,
} from './kit';

type View = 'requests' | 'expiring' | 'expired' | 'payments';
const VIEWS: { key: View; label: string; hint: string }[] = [
  { key: 'requests', label: 'Plan requests', hint: 'Oldest first. Record the payment on the workspace to grant the plan.' },
  { key: 'expiring', label: 'Renewal due', hint: 'Paid term ends within 14 days, soonest first.' },
  { key: 'expired', label: 'Expired', hint: 'Term has ended. Records and seats are kept; AI and new seats are paused.' },
  { key: 'payments', label: 'Payment history', hint: 'Every recorded subscription payment, newest first. These records cannot be edited.' },
];

export function RenewalsView() {
  const { route, setParams } = useRouter();
  const view = (VIEWS.some((v) => v.key === route.params.get('view')) ? route.params.get('view') : 'requests') as View;
  const page = Math.max(0, Number(route.params.get('page') ?? 0) || 0);
  const { data, error, loading, reload } = useLoad((token) => listRenewals(token, view, page * 25), [view, page]);
  const current = VIEWS.find((v) => v.key === view)!;

  return (
    <div className="space-y-4">
      <div>
        <h1 id="platform-main-heading" tabIndex={-1} className={cx('text-2xl font-semibold tracking-tight outline-none', headingText)}>Renewals</h1>
        <p className={mutedText}>Manual payment confirmation: check the money arrived, then record it on the workspace.</p>
      </div>
      <div role="tablist" aria-label="Renewal views" className="flex gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
        {VIEWS.map((option) => (
          <button
            key={option.key}
            type="button"
            role="tab"
            aria-selected={view === option.key}
            onClick={() => setParams({ view: option.key === 'requests' ? null : option.key, page: null }, { replace: false })}
            className={cx(
              'min-h-[2.5rem] shrink-0 cursor-pointer rounded-lg px-3 text-sm font-semibold transition-colors',
              view === option.key ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-600 dark:text-white' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white',
              focusRing,
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
      <p className={mutedText}>{current.hint}</p>
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      <div className={cx(card, 'overflow-hidden')} aria-busy={loading}>
        {!data && loading ? <div className="p-4"><LoadingRows /></div> : null}
        {data && view === 'payments' ? (
          (data.payments ?? []).length === 0 ? <div className="p-4"><EmptyState title="No payments recorded yet" body="Payments recorded on a workspace appear here." /></div> : (
            <div className="max-h-[70vh] overflow-auto">
              <table className="w-full min-w-[760px] border-separate border-spacing-0 text-sm">
                <thead className="sticky top-0 z-10 bg-slate-50/95 backdrop-blur dark:bg-slate-900/95"><tr className="text-left text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
                  {['Receipt', 'Workspace', 'Plan', 'Amount', 'Paid through', 'Recorded'].map((h) => <th key={h} scope="col" className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">{h}</th>)}
                </tr></thead>
                <tbody>
                  {(data.payments ?? []).map((payment) => (
                    <tr key={payment.id}>
                      <td className="border-b border-slate-100 px-4 py-2.5 font-mono text-xs dark:border-slate-800">{payment.receiptNumber}</td>
                      <td className="max-w-[14rem] truncate border-b border-slate-100 px-4 py-2.5 dark:border-slate-800">{payment.workspace ? <Link to={`/platform/workspaces/${payment.workspace.id}#subscription`} className="rounded-md font-medium text-blue-700 hover:underline dark:text-blue-300">{payment.workspace.name}</Link> : '—'}</td>
                      <td className="border-b border-slate-100 px-4 py-2.5 dark:border-slate-800"><PlanBadge plan={payment.plan} /></td>
                      <td className="border-b border-slate-100 px-4 py-2.5 tabular-nums dark:border-slate-800">{formatPaise(payment.amountPaise, true)}</td>
                      <td className="border-b border-slate-100 px-4 py-2.5 dark:border-slate-800">{formatDate(payment.paidThrough)}</td>
                      <td className="border-b border-slate-100 px-4 py-2.5 text-xs dark:border-slate-800">{formatDateTime(payment.recordedAt)} · {payment.recordedBy}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : null}
        {data && view !== 'payments' ? (
          (data.workspaces ?? []).length === 0 ? <div className="p-4"><EmptyState title="Nothing here" body={view === 'requests' ? 'No workspace is waiting on a plan.' : 'No workspace is in this state.'} /></div> : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-800">
              {(data.workspaces ?? []).map((row) => (
                <li key={row.id}>
                  <Link to={`/platform/workspaces/${row.id}#subscription`} className="flex cursor-pointer flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/60">
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-slate-900 dark:text-slate-100">{row.name}</span>
                      <span className="block text-xs text-slate-600 dark:text-slate-400">
                        {view === 'requests' && row.request
                          ? `Wants ${row.request.plan.charAt(0).toUpperCase()}${row.request.plan.slice(1)} (${row.request.interval}) · asked ${formatDate(row.request.requestedAt)}`
                          : `Paid through ${formatDate(row.paidThrough)} · ${formatPaise(row.amountPaise, true)} ${row.interval ?? ''}`}
                      </span>
                    </span>
                    <span className="flex items-center gap-2">
                      <PlanBadge plan={row.plan} name={row.planName} />
                      <SubscriptionBadge status={row.subscriptionStatus} expiringSoon={row.expiringSoon} daysLeft={row.daysLeft} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )
        ) : null}
      </div>
      {data && (page > 0 || data.hasMore) ? (
        <nav aria-label="Pages" className="flex items-center justify-between">
          <button type="button" className={btnSecondary} disabled={page === 0} onClick={() => setParams({ page: page > 1 ? String(page - 1) : null }, { replace: false })}>Previous</button>
          <button type="button" className={btnSecondary} disabled={!data.hasMore} onClick={() => setParams({ page: String(page + 1) }, { replace: false })}>Next</button>
        </nav>
      ) : null}
    </div>
  );
}

export function AuditView() {
  const { route, setParams } = useRouter();
  const page = Math.max(0, Number(route.params.get('page') ?? 0) || 0);
  const { data, error, loading, reload } = useLoad((token) => listAudit(token, page * 25), [page]);
  return (
    <div className="space-y-4">
      <div>
        <h1 id="platform-main-heading" tabIndex={-1} className={cx('text-2xl font-semibold tracking-tight outline-none', headingText)}>Audit log</h1>
        <p className={mutedText}>Every plan, limit, access, renewal and migration change: who, what, when, and the before and after.</p>
      </div>
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      <div className={cx(card, 'p-4')} aria-busy={loading}>
        {!data && loading ? <LoadingRows /> : null}
        {data ? <AuditList entries={data.entries} /> : null}
      </div>
      {data && (page > 0 || data.hasMore) ? (
        <nav aria-label="Pages" className="flex items-center justify-between">
          <button type="button" className={btnSecondary} disabled={page === 0} onClick={() => setParams({ page: page > 1 ? String(page - 1) : null }, { replace: false })}>Newer</button>
          <button type="button" className={btnSecondary} disabled={!data.hasMore} onClick={() => setParams({ page: String(page + 1) }, { replace: false })}>Older</button>
        </nav>
      ) : null}
    </div>
  );
}
