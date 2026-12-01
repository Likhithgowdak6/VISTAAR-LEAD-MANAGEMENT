import { useState } from 'react';
import { apiFetch } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { errorMessage } from '../types';
import { btnSecondary, card, cx, formatDateTime, inputBase, mutedText, useLoad } from './kit';
import { Link } from './router';
import { useRouter } from './routing';
import { EmptyState, ErrorState, LoadingRows, Pill } from './ui';

interface Enquiry {
  id: string;
  reference: string;
  name: string | null;
  businessName: string | null;
  createdAt: string | null;
  source: string;
  email: string | null;
  phone: string | null;
  message: string | null;
  interestedPlan: string | null;
  planSummary: string | null;
  lead: {
    status: string;
    explanation: string;
    canRetry: boolean;
    workspaceId: string | null;
    workspaceName: string | null;
  };
}

interface EnquiriesPage {
  enquiries: Enquiry[];
  hasMore: boolean;
  needsAttention: number;
  routing: { workspaceSlug: string | null };
}

export default function EnquiriesView() {
  const { authedRequest } = useAuth();
  const { route, setParams } = useRouter();
  const filter = route.params.get('view');
  const view = filter === 'attention' || filter === 'filed' ? filter : 'all';
  const rawPage = Number(route.params.get('page'));
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 ? rawPage : 0;
  const { data, loading, error, reload } = useLoad((token) => apiFetch<{ data: EnquiriesPage }>(
    '/platform/enquiries?view=' + view + '&skip=' + page * 25, { token },
  ), [view, page]);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [retryError, setRetryError] = useState('');

  async function file(row: Enquiry) {
    if (retrying) return;
    setRetrying(row.id);
    setNotice('');
    setRetryError('');
    try {
      const result = await authedRequest((token) => apiFetch<{ data: { enquiry: Enquiry } }>(
        '/platform/enquiries/' + encodeURIComponent(row.id) + '/file', { token, method: 'POST' },
      ));
      setNotice(row.reference + ' · ' + result.data.enquiry.lead.explanation);
      reload();
    } catch (err) {
      setRetryError(errorMessage(err, 'Could not file the enquiry.'));
    } finally {
      setRetrying(null);
    }
  }

  return <div className="space-y-5">
    <header>
      <h1 id="platform-main-heading" tabIndex={-1} className="text-2xl font-semibold">Website enquiries</h1>
      <p className={mutedText}>Review submissions from the public site and see where they were filed.</p>
    </header>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <label className="flex items-center gap-2 text-sm">Show
        <select className={inputBase} value={view} onChange={(event) => setParams({ view: event.target.value, page: null })}>
          <option value="all">All enquiries</option><option value="attention">Needs attention</option><option value="filed">Filed as leads</option>
        </select>
      </label>
      {data && <p className={mutedText}>Routing workspace: {data.routing.workspaceSlug ?? 'Unconfigured'} · {data.needsAttention} need attention</p>}
    </div>
    {notice && <p role="status" className={mutedText}>{notice}</p>}
    {retryError && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{retryError}</p>}
    {loading ? <LoadingRows /> : error ? <ErrorState message={error} onRetry={reload} />
      : !data?.enquiries.length ? <EmptyState title="No enquiries in this view" /> : (
        <ul className="space-y-3">
          {data.enquiries.map((row) => <li key={row.id} className={cx(card, 'space-y-3 p-4')}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div><h2 className="font-semibold">{row.name ?? 'Contact unavailable'}{row.businessName ? ' · ' + row.businessName : ''}</h2>
                <p className={mutedText}>{row.reference} · {row.source} · {formatDateTime(row.createdAt)}</p></div>
              <Pill tone={row.lead.status === 'filed' ? 'good' : 'warn'}>{row.lead.status === 'filed' ? 'Filed as a lead' : 'Needs attention'}</Pill>
            </div>
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">Contact and enquiry details</summary>
              <div className="mt-2 space-y-1 break-words">
                <p>Email: {row.email ?? 'Unavailable'}</p><p>Phone: {row.phone ?? 'Unavailable'}</p>
                {row.interestedPlan && <p>Plan: {row.interestedPlan}</p>}
                {row.planSummary && <p className="whitespace-pre-wrap">{row.planSummary}</p>}
                {row.message && <p className="whitespace-pre-wrap">{row.message}</p>}
              </div>
            </details>
            <div className="flex flex-wrap items-center gap-3">
              <p className={mutedText}>{row.lead.explanation}</p>
              {row.lead.workspaceId && <Link to={'/admin/workspaces/' + row.lead.workspaceId} className="text-sm font-medium text-blue-700 dark:text-blue-300">
                {row.lead.workspaceName ?? 'View workspace'}
              </Link>}
              {row.lead.canRetry && <button type="button" className={btnSecondary} disabled={retrying !== null} onClick={() => void file(row)}>
                {retrying === row.id ? 'Filing…' : 'File again'}
              </button>}
            </div>
          </li>)}
        </ul>
      )}
    {(page > 0 || data?.hasMore) && <div className="flex gap-2">
      <button type="button" className={btnSecondary} disabled={!page || loading} onClick={() => setParams({ page: page > 1 ? String(page - 1) : null })}>Previous</button>
      <button type="button" className={btnSecondary} disabled={!data?.hasMore || loading} onClick={() => setParams({ page: String(page + 1) })}>Next</button>
    </div>}
  </div>;
}
