import { useEffect, useState } from 'react';

import { listWorkspaces, type WorkspaceRow } from '../../api/platform';
import {
  Link,
} from './router';
import {
  useRouter,
} from './routing';
import {
  AttentionPills,
  EmptyState,
  ErrorState,
  LoadingRows,
  Pill,
  PlanBadge,
  SubscriptionBadge,
} from './ui';
import {
  btnSecondary,
  card,
  cx,
  formatCount,
  formatDate,
  headingText,
  inputBase,
  labelText,
  mutedText,
  relativeTime,
  useLoad,
} from './kit';

const FILTERS: { key: string; label: string; options: { value: string; label: string }[] }[] = [
  { key: 'plan', label: 'Plan', options: [{ value: 'basic', label: 'Basic' }, { value: 'mid', label: 'Mid' }, { value: 'max', label: 'Max' }, { value: 'legacy', label: 'Legacy' }] },
  { key: 'status', label: 'Subscription', options: [{ value: 'active', label: 'Active' }, { value: 'expiring', label: 'Renewal due' }, { value: 'expired', label: 'Expired' }, { value: 'not_configured', label: 'No paid term' }] },
  { key: 'channel', label: 'Channels', options: [{ value: 'attention', label: 'Needs attention' }, { value: 'ok', label: 'Healthy' }, { value: 'none', label: 'None connected' }] },
  { key: 'seats', label: 'Seats', options: [{ value: 'near', label: '80% or more used' }, { value: 'full', label: 'Full' }] },
  { key: 'ai', label: 'AI usage', options: [{ value: 'high', label: '80% or more used' }, { value: 'zero', label: 'Not used this month' }] },
  { key: 'activity', label: 'Activity', options: [{ value: 'active', label: 'Active in 30 days' }, { value: 'inactive', label: 'Inactive 30+ days' }] },
];

const SORTS = [
  { value: 'name', label: 'Name' },
  { value: 'renewal', label: 'Renewal date' },
  { value: 'seats', label: 'Seat usage' },
  { value: 'ai', label: 'AI usage' },
  { value: 'activity', label: 'Last activity' },
  { value: 'created', label: 'Newest' },
];

const PARAM_KEYS = ['search', 'plan', 'status', 'channel', 'seats', 'ai', 'activity', 'attention', 'request', 'created_from', 'created_to', 'sort', 'page'];

const pctLabel = (pct: number | null) => (pct === null ? '—' : `${pct}%`);

const Renewal = ({ row }: { row: WorkspaceRow }) => (
  <span className="flex flex-col items-start gap-1">
    <SubscriptionBadge status={row.subscriptionStatus} expiringSoon={row.expiringSoon} daysLeft={row.daysLeft} />
    {row.paidThrough ? <span className="text-xs text-slate-600 dark:text-slate-400">to {formatDate(row.paidThrough)}</span> : null}
  </span>
);

const Channel = ({ row }: { row: WorkspaceRow }) =>
  row.channels.health === 'attention' ? (
    <Pill tone="danger">{row.channels.whatsappAttention + row.channels.instagramAttention} down</Pill>
  ) : row.channels.health === 'ok' ? (
    <Pill tone="good">Healthy</Pill>
  ) : (
    <Pill tone="neutral">None</Pill>
  );

export default function WorkspacesView() {
  const { route, setParams } = useRouter();
  const params = route.params;
  const page = Math.max(0, Number(params.get('page') ?? 0) || 0);
  const filters = Object.fromEntries(PARAM_KEYS.filter((key) => key !== 'page').map((key) => [key, params.get(key) ?? '']));
  const [search, setSearch] = useState(filters.search);
  const [filtersOpen, setFiltersOpen] = useState(false);

  // Typing is debounced into the URL, so a refresh, a shared link or Back from a workspace keeps it.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (search !== (params.get('search') ?? '')) setParams({ search, page: null });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search, params, setParams]);

  const key = PARAM_KEYS.map((name) => params.get(name) ?? '').join('|');
  const { data, error, loading, reload } = useLoad(
    (token) => listWorkspaces(token, {
      ...filters,
      attention: filters.attention ? 'true' : undefined,
      request: filters.request ? 'true' : undefined,
      skip: page * 25,
    }),
    [key],
  );

  const active = PARAM_KEYS.filter((name) => !['search', 'sort', 'page'].includes(name) && params.get(name));
  const selectsOn = FILTERS.filter((filter) => params.get(filter.key)).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 id="platform-main-heading" tabIndex={-1} className={cx('text-2xl font-semibold tracking-tight outline-none', headingText)}>Workspaces</h1>
          <p className={mutedText} aria-live="polite">
            {data ? `${formatCount(data.total)} workspace${data.total === 1 ? '' : 's'}` : 'Loading…'}
            {data ? ` · AI usage for ${data.usageMonth}` : ''}
          </p>
        </div>
      </div>

      <div className={cx(card, 'space-y-3 p-3 sm:p-4')}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="flex-1 space-y-1">
            <span className={labelText}>Search</span>
            <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Workspace name or address" className={inputBase} />
          </label>
          <label className="space-y-1 sm:w-48">
            <span className={labelText}>Sort by</span>
            <select value={filters.sort || 'name'} onChange={(event) => setParams({ sort: event.target.value === 'name' ? null : event.target.value, page: null })} className={inputBase}>
              {SORTS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        </div>
        {/* On a phone the six filters fold behind one button; the URL keeps them either way. */}
        <button type="button" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((open) => !open)}
          className={cx(btnSecondary, 'flex w-full sm:hidden')}>
          <span>Filters{selectsOn ? ` · ${selectsOn} on` : ''}</span>
          <span aria-hidden="true">{filtersOpen ? '−' : '+'}</span>
        </button>
        <div className={cx('grid-cols-2 gap-2 sm:grid sm:grid-cols-3 lg:grid-cols-6', filtersOpen ? 'grid' : 'hidden')}>
          {FILTERS.map((filter) => (
            <label key={filter.key} className="space-y-1">
              <span className={labelText}>{filter.label}</span>
              <select value={filters[filter.key]} onChange={(event) => setParams({ [filter.key]: event.target.value || null, page: null })} className={inputBase}>
                <option value="">Any</option>
                {filter.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex min-h-[2.25rem] cursor-pointer items-center gap-2 rounded-xl px-2 text-sm text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800">
            <input type="checkbox" className="h-4 w-4 accent-blue-700" checked={Boolean(filters.attention)} onChange={(event) => setParams({ attention: event.target.checked ? '1' : null, page: null })} />
            Needs attention
          </label>
          <label className="inline-flex min-h-[2.25rem] cursor-pointer items-center gap-2 rounded-xl px-2 text-sm text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800">
            <input type="checkbox" className="h-4 w-4 accent-blue-700" checked={Boolean(filters.request)} onChange={(event) => setParams({ request: event.target.checked ? '1' : null, page: null })} />
            Pending plan request
          </label>
          {filters.created_from ? <Pill tone="info">Created {formatDate(filters.created_from)} – {formatDate(filters.created_to)}</Pill> : null}
          {active.length ? (
            <button type="button" className={cx(btnSecondary, 'ml-auto min-h-[2.25rem] text-xs')} onClick={() => {
              setSearch('');
              setParams(Object.fromEntries(PARAM_KEYS.map((name) => [name, null])));
            }}>Clear filters</button>
          ) : null}
        </div>
      </div>

      {error ? <ErrorState message={error} onRetry={reload} /> : null}

      <div className={cx(card, 'overflow-hidden')} aria-busy={loading}>
        {!data && loading ? <div className="p-4"><LoadingRows rows={6} /></div> : null}
        {data && data.workspaces.length === 0 ? (
          <div className="p-4"><EmptyState title="No workspaces match" body="Try removing a filter, or clear them all." /></div>
        ) : null}
        {data && data.workspaces.length > 0 ? (
          <>
            {/* Desktop: a real table with a sticky header. */}
            <div className={cx('hidden max-h-[70vh] overflow-auto lg:block', loading && 'opacity-60 transition-opacity')}>
              <table className="w-full min-w-[960px] border-separate border-spacing-0 text-sm">
                <caption className="sr-only">Workspaces</caption>
                <thead className="sticky top-0 z-10 bg-slate-50/95 backdrop-blur dark:bg-slate-900/95">
                  <tr className="text-left text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
                    {['Workspace', 'Plan', 'Renewal', 'Seats', 'AI this month', 'Channels', 'Last activity', 'Attention'].map((heading) => (
                      <th key={heading} scope="col" className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">{heading}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.workspaces.map((row) => (
                    <tr key={row.id} className="group hover:bg-slate-50 dark:hover:bg-slate-800/60">
                      <td className="max-w-[16rem] border-b border-slate-100 px-4 py-3 dark:border-slate-800/70">
                        <Link to={`/platform/workspaces/${row.id}`} className="block rounded-md font-semibold text-slate-900 hover:text-blue-700 dark:text-slate-100 dark:hover:text-blue-300">
                          <span className="block truncate" title={row.name}>{row.name}</span>
                        </Link>
                        <span className="block truncate text-xs text-slate-600 dark:text-slate-400">{row.slug}{row.overrideCount ? ` · ${row.overrideCount} override${row.overrideCount === 1 ? '' : 's'}` : ''}</span>
                      </td>
                      <td className="border-b border-slate-100 px-4 py-3 dark:border-slate-800/70"><PlanBadge plan={row.plan} name={row.planName} /></td>
                      <td className="border-b border-slate-100 px-4 py-3 dark:border-slate-800/70"><Renewal row={row} /></td>
                      <td className="border-b border-slate-100 px-4 py-3 tabular-nums dark:border-slate-800/70">{row.seatsUsed}{row.limits.users ? ` / ${row.limits.users}` : ''}<span className="block text-xs text-slate-600 dark:text-slate-400">{pctLabel(row.seatPct)}</span></td>
                      <td className="border-b border-slate-100 px-4 py-3 tabular-nums dark:border-slate-800/70">{formatCount(row.aiUsed)}<span className="block text-xs text-slate-600 dark:text-slate-400">{pctLabel(row.aiPct)}</span></td>
                      <td className="border-b border-slate-100 px-4 py-3 dark:border-slate-800/70"><Channel row={row} /></td>
                      <td className="border-b border-slate-100 px-4 py-3 text-slate-700 dark:border-slate-800/70 dark:text-slate-300">{relativeTime(row.lastActivityAt)}</td>
                      <td className="border-b border-slate-100 px-4 py-3 dark:border-slate-800/70"><AttentionPills items={row.attention} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {/* Phone and tablet: stacked rows, the name as the tap target. */}
            <ul className={cx('divide-y divide-slate-200 lg:hidden dark:divide-slate-800', loading && 'opacity-60')}>
              {data.workspaces.map((row) => (
                <li key={row.id}>
                  <Link to={`/platform/workspaces/${row.id}`} className="block cursor-pointer space-y-2 px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/60">
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        <span className="block truncate font-semibold text-slate-900 dark:text-slate-100">{row.name}</span>
                        <span className="block truncate text-xs text-slate-600 dark:text-slate-400">{row.slug}</span>
                      </span>
                      <PlanBadge plan={row.plan} name={row.planName} />
                    </span>
                    <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-700 dark:text-slate-300">
                      <SubscriptionBadge status={row.subscriptionStatus} expiringSoon={row.expiringSoon} daysLeft={row.daysLeft} />
                      <span className="tabular-nums">Seats {row.seatsUsed}{row.limits.users ? `/${row.limits.users}` : ''}</span>
                      <span className="tabular-nums">AI {formatCount(row.aiUsed)}</span>
                      <span>{relativeTime(row.lastActivityAt)}</span>
                    </span>
                    {/* The badge above already says expired / due; repeat only the other reasons. */}
                    {row.attention.some((item) => item !== 'expired' && item !== 'expiring')
                      ? <AttentionPills items={row.attention.filter((item) => item !== 'expired' && item !== 'expiring')} /> : null}
                  </Link>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>

      {data && (page > 0 || data.hasMore) ? (
        <nav aria-label="Pages" className="flex items-center justify-between gap-2">
          <button type="button" className={btnSecondary} disabled={page === 0} onClick={() => setParams({ page: page > 1 ? String(page - 1) : null }, { replace: false })}>Previous</button>
          <span className={mutedText}>Page {page + 1} of {Math.max(1, Math.ceil(data.total / 25))}</span>
          <button type="button" className={btnSecondary} disabled={!data.hasMore} onClick={() => setParams({ page: String(page + 1) }, { replace: false })}>Next</button>
        </nav>
      ) : null}
    </div>
  );
}
