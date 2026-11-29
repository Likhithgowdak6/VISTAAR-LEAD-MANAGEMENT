import { useEffect, useState } from 'react';

import { downloadWorkspaceReport, getWorkspaceOperations, type WorkspaceOperationsData } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { formatRupees } from '../../lib/money';
import { errorMessage } from '../types';

export default function WorkspaceOperations() {
  const { authedRequest } = useAuth();
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState('');
  const [result, setResult] = useState<{ selection: string; data?: WorkspaceOperationsData; error?: string } | null>(null);
  const [reload, setReload] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void (async () => {
      try {
        const response = await authedRequest((token) => getWorkspaceOperations({ token, month }));
        if (active) setResult({ selection: month, data: response.data });
      } catch (err) {
        if (active) setResult({ selection: month, error: errorMessage(err, 'Could not load workspace operations.') });
      }
    })();
    return () => { active = false; };
  }, [authedRequest, month, open, reload]);

  const current = result?.selection === month ? result : null;
  const data = current?.data;
  const download = async (selected: string) => {
    setDownloading(true);
    setDownloadError(null);
    try {
      const blob = await authedRequest((token) => downloadWorkspaceReport({ token, month: selected }));
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `vistaar-${selected}.csv`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setDownloadError(errorMessage(err, 'Could not download the report.'));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}
      className="rounded-xl border border-slate-200 bg-white p-4">
      <summary className="cursor-pointer text-sm font-bold text-slate-900">Operations &amp; monthly report</summary>
      {open && (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <label className="space-y-1 text-xs text-slate-600">
              <span className="block">Report month</span>
              <input type="month" value={month || data?.report.month || ''} onChange={(event) => setMonth(event.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </label>
            <button type="button" onClick={() => { setResult(null); setReload((n) => n + 1); }}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm">Refresh</button>
          </div>
          {current?.error && <p role="alert" className="text-sm text-red-600">{current.error}</p>}
          {!current && <p role="status" className="text-sm text-slate-500">Loading report…</p>}
          {data && (
            <>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Accounts needing attention now</h3>
                {data.attentionAccounts.length ? (
                  <ul className="mt-2 space-y-1 text-sm text-amber-700">
                    {data.attentionAccounts.map((account, index) => (
                      <li key={`${account.channel}-${account.name}-${index}`}>
                        {account.channel} · {account.name} · {account.status.replaceAll('_', ' ')}
                      </li>
                    ))}
                  </ul>
                ) : <p className="mt-1 text-xs text-slate-600">No disconnected or blocked accounts.</p>}
              </div>
              <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
                {[
                  ['New leads', data.report.newLeads],
                  ['Automated messages sent', data.report.automatedMessagesSent],
                  ['Automated messages with delivery failures', data.report.automatedMessagesFailed],
                  ['Failed conversion events', data.report.conversionEventsFailed],
                  ...(data.report.collected === null ? [] : [['Payments collected', formatRupees(data.report.collected)]]),
                ].map(([label, value]) => (
                  <div key={label} className="rounded-lg border border-slate-200 p-3">
                    <dt className="text-xs text-slate-600">{label}</dt>
                    <dd className="mt-1 font-semibold tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
              <button type="button" disabled={downloading} onClick={() => void download(data.report.month)}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                {downloading ? 'Downloading…' : 'Download monthly report'}
              </button>
            </>
          )}
          {downloadError && <p role="alert" className="text-sm text-red-600">{downloadError}</p>}
        </div>
      )}
    </details>
  );
}
