import { useEffect, useState } from 'react';

import { getUser, listUsers, previewUserFeatures, saveUserFeatures, type UserDetail } from '../../api/platform';
import { useAuth } from '../../auth/AuthContext';
import AccessEditor from './AccessEditor';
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
  Pill,
  Section,
} from './ui';
import {
  btnSecondary,
  card,
  cx,
  formatCount,
  formatDate,
  formatDateTime,
  headingText,
  inputBase,
  labelText,
  mutedText,
  relativeTime,
  roleLabel,
  useLoad,
} from './kit';

const KEYS = ['search', 'workspace', 'role', 'status', 'active', 'page'];

export function UsersView() {
  const { route, setParams } = useRouter();
  const params = route.params;
  const page = Math.max(0, Number(params.get('page') ?? 0) || 0);
  const [search, setSearch] = useState(params.get('search') ?? '');

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (search !== (params.get('search') ?? '')) setParams({ search, page: null });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search, params, setParams]);

  const key = KEYS.map((name) => params.get(name) ?? '').join('|');
  const { data, error, loading, reload } = useLoad((token) => listUsers(token, {
    search: params.get('search'), workspace: params.get('workspace'), role: params.get('role'),
    status: params.get('status'), active: params.get('active'), skip: page * 25,
  }), [key]);
  const filtered = ['workspace', 'role', 'status', 'active'].some((name) => params.get(name));

  return (
    <div className="space-y-4">
      <div>
        <h1 id="platform-main-heading" tabIndex={-1} className={cx('text-2xl font-semibold tracking-tight outline-none', headingText)}>Users</h1>
        <p className={mutedText} aria-live="polite">{data ? `${formatCount(data.total)} ${data.total === 1 ? 'person' : 'people'}` : 'Loading…'} across every workspace.</p>
      </div>

      <div className={cx(card, 'grid gap-2 p-3 sm:grid-cols-2 sm:p-4 lg:grid-cols-[2fr_1fr_1fr_1fr_auto] lg:items-end')}>
        <label className="space-y-1 sm:col-span-2 lg:col-span-1"><span className={labelText}>Search</span>
          <input type="search" className={inputBase} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, email or workspace" />
        </label>
        <label className="space-y-1"><span className={labelText}>Role</span>
          <select className={inputBase} value={params.get('role') ?? ''} onChange={(e) => setParams({ role: e.target.value || null, page: null })}>
            <option value="">Any</option><option value="super_admin">Owner</option><option value="admin">Admin</option><option value="manager">Manager</option><option value="staff">Staff</option>
          </select>
        </label>
        <label className="space-y-1"><span className={labelText}>Status</span>
          <select className={inputBase} value={params.get('status') ?? ''} onChange={(e) => setParams({ status: e.target.value || null, page: null })}>
            <option value="">Any</option><option value="enabled">Enabled</option><option value="disabled">Disabled</option>
          </select>
        </label>
        <label className="space-y-1"><span className={labelText}>Last 30 days</span>
          <select className={inputBase} value={params.get('active') ?? ''} onChange={(e) => setParams({ active: e.target.value || null, page: null })}>
            <option value="">Any</option><option value="yes">Active</option><option value="no">Not active</option>
          </select>
        </label>
        {filtered || search ? (
          <button type="button" className={btnSecondary} onClick={() => { setSearch(''); setParams(Object.fromEntries(KEYS.map((n) => [n, null]))); }}>Clear</button>
        ) : <span />}
        {params.get('workspace') ? <p className="text-xs text-slate-600 sm:col-span-2 lg:col-span-5 dark:text-slate-400">Showing one workspace&apos;s people.</p> : null}
      </div>

      {error ? <ErrorState message={error} onRetry={reload} /> : null}

      <div className={cx(card, 'overflow-hidden')} aria-busy={loading}>
        {!data && loading ? <div className="p-4"><LoadingRows /></div> : null}
        {data && data.users.length === 0 ? <div className="p-4"><EmptyState title="Nobody matches" body="Try a different search or clear the filters." /></div> : null}
        {data && data.users.length > 0 ? (
          <>
            <div className={cx('hidden max-h-[70vh] overflow-auto md:block', loading && 'opacity-60')}>
              <table className="w-full min-w-[760px] border-separate border-spacing-0 text-sm">
                <caption className="sr-only">Users</caption>
                <thead className="sticky top-0 z-10 bg-slate-50/95 backdrop-blur dark:bg-slate-900/95">
                  <tr className="text-left text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">
                    {['Person', 'Workspace', 'Role', 'Status', 'Last sign-in', 'Overrides'].map((h) => (
                      <th key={h} scope="col" className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.users.map((user) => (
                    <tr key={user.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/60">
                      <td className="max-w-[18rem] border-b border-slate-100 px-4 py-3 dark:border-slate-800/70">
                        <Link to={`/platform/users/${user.id}`} className="block rounded-md font-semibold text-slate-900 hover:text-blue-700 dark:text-slate-100 dark:hover:text-blue-300"><span className="block truncate">{user.name || 'Unnamed'}</span></Link>
                        <span className="block truncate text-xs text-slate-600 dark:text-slate-400">{user.email}</span>
                      </td>
                      <td className="max-w-[14rem] border-b border-slate-100 px-4 py-3 dark:border-slate-800/70">
                        {user.workspace ? <Link to={`/platform/workspaces/${user.workspace.id}`} className="block truncate rounded-md text-slate-800 hover:text-blue-700 dark:text-slate-200">{user.workspace.name}</Link> : '—'}
                      </td>
                      <td className="border-b border-slate-100 px-4 py-3 dark:border-slate-800/70"><Pill tone="neutral">{roleLabel(user.role)}</Pill></td>
                      <td className="border-b border-slate-100 px-4 py-3 dark:border-slate-800/70">{user.status === 'active' ? <Pill tone="good">Enabled</Pill> : <Pill tone="danger">Disabled</Pill>}</td>
                      <td className="border-b border-slate-100 px-4 py-3 text-slate-700 dark:border-slate-800/70 dark:text-slate-300">{relativeTime(user.lastLoginAt)}</td>
                      <td className="border-b border-slate-100 px-4 py-3 tabular-nums dark:border-slate-800/70">{user.overrideCount || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className={cx('divide-y divide-slate-200 md:hidden dark:divide-slate-800', loading && 'opacity-60')}>
              {data.users.map((user) => (
                <li key={user.id}>
                  <Link to={`/platform/users/${user.id}`} className="block cursor-pointer space-y-1.5 px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/60">
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        <span className="block truncate font-semibold text-slate-900 dark:text-slate-100">{user.name || 'Unnamed'}</span>
                        <span className="block truncate text-xs text-slate-600 dark:text-slate-400">{user.email}</span>
                      </span>
                      {user.status === 'active' ? <Pill tone="good">Enabled</Pill> : <Pill tone="danger">Disabled</Pill>}
                    </span>
                    <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-700 dark:text-slate-300">
                      <span>{user.workspace?.name}</span><span>{roleLabel(user.role)}</span><span>{relativeTime(user.lastLoginAt)}</span>
                    </span>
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

export function UserDetailView({ id }: { id: string }) {
  const { authedRequest } = useAuth();
  const { data, error, reload } = useLoad<UserDetail>((token) => getUser(token, id), [id]);
  if (error && !data) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return <div className={cx(card, 'p-4')}><LoadingRows rows={8} /></div>;
  const { user } = data;
  const on = data.features.filter((f) => f.enabled).length;

  return (
    <div className="space-y-4">
      <nav aria-label="Breadcrumb" className="text-sm">
        <Link to="/platform/users" className="rounded-md font-semibold text-blue-700 hover:underline dark:text-blue-300">Users</Link>
        {user.workspace ? (
          <>
            <span className="mx-1.5 text-slate-400" aria-hidden="true">/</span>
            <Link to={`/platform/workspaces/${user.workspace.id}`} className="rounded-md text-slate-700 hover:underline dark:text-slate-300">{user.workspace.name}</Link>
          </>
        ) : null}
      </nav>
      <header className={cx(card, 'space-y-3 p-4 sm:p-5')}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 id="platform-main-heading" tabIndex={-1} className={cx('break-words text-2xl font-semibold tracking-tight outline-none', headingText)}>{user.name || 'Unnamed'}</h1>
            <p className={cx('break-all', mutedText)}>{user.email}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Pill tone="neutral">{roleLabel(user.role)}</Pill>
            {user.status === 'active' ? <Pill tone="good">Enabled</Pill> : <Pill tone="danger">Disabled</Pill>}
          </div>
        </div>
        <dl className="grid gap-3 text-sm sm:grid-cols-4">
          <div><dt className={labelText}>Workspace</dt><dd className={headingText}>{user.workspace?.name ?? '—'}</dd></div>
          <div><dt className={labelText}>Last sign-in</dt><dd className={headingText}>{formatDateTime(user.lastLoginAt)}</dd></div>
          <div><dt className={labelText}>Joined</dt><dd className={headingText}>{formatDate(user.createdAt)}</dd></div>
          <div><dt className={labelText}>Features available</dt><dd className={headingText}>{on} of {data.features.length}</dd></div>
        </dl>
      </header>

      <Section
        id="access"
        title="Feature access"
        description="Permit or deny within what the workspace has. Using a feature still needs the role's permission and this person's account access - this changes neither."
      >
        <AccessEditor
          key={user.id}
          mode="user"
          rows={data.features}
          subjectName={user.name || user.email || 'this person'}
          onPreview={async (overrides) => (await authedRequest((token) => previewUserFeatures(token, user.id, overrides as never))).data!}
          onSave={async (overrides) => {
            const result = await authedRequest((token) => saveUserFeatures(token, user.id, overrides as never));
            reload();
            return result.data!.features;
          }}
        />
      </Section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Section id="activity" title="Recent activity" description="From the workspace's own audit trail.">
          {data.activity.length === 0 ? <p className={mutedText}>No recorded activity.</p> : (
            <ul className="divide-y divide-slate-200 text-sm dark:divide-slate-800">
              {data.activity.map((entry, index) => (
                <li key={index} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="font-medium text-slate-800 dark:text-slate-200">{entry.event.replaceAll('_', ' ').toLowerCase()}</span>
                  <span className="text-xs text-slate-600 dark:text-slate-400">{entry.outcome} · {formatDateTime(entry.at)}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section id="changes" title="Access changes" description="Every operator change to this person's access.">
          <AuditList entries={data.changes} />
        </Section>
      </div>
    </div>
  );
}
