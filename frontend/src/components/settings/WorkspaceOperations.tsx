import { useEffect, useId, useState } from 'react';

import { downloadWorkspaceReport, getWorkspaceOperations, type WorkspaceOperationsData } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { formatRupees } from '../../lib/money';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, ErrorState, Input, Pill, Skeleton } from '../../crm/ui/primitives';
import { DisclosurePanel, PAD, StatusLine, TOUCH } from '../../crm/settings/parts';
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
      anchor.download = `aiware-os-${selected}.csv`;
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

  const monthId = useId();
  const refresh = () => { setResult(null); setReload((n) => n + 1); };
  return (
    <DisclosurePanel icon="chart" title="Operations & monthly report"
      description="Accounts that need attention, monthly numbers and a CSV download."
      onToggle={(event) => setOpen(event.currentTarget.open)}>
      {open && (
        <div className={cx('space-y-5 py-4', PAD)}>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="grid gap-1.5">
              <label htmlFor={monthId} className="text-meta font-medium text-fg-muted">Report month</label>
              <Input id={monthId} type="month" value={month || data?.report.month || ''} onChange={(event) => setMonth(event.target.value)}
                className={cx('tnum w-44', TOUCH)} />
            </div>
            <Button icon="refresh" onClick={refresh} className={TOUCH}>Refresh</Button>
          </div>
          {current?.error && <ErrorState message={current.error} onRetry={refresh} />}
          {!current && (
            <div role="status" className="space-y-3">
              <span className="sr-only">Loading report…</span>
              <Skeleton className="h-3 w-48 rounded" />
              <Skeleton className="h-40 w-full rounded-card" />
            </div>
          )}
          {data && (
            <>
              <div>
                <h3 className="text-dense font-semibold text-fg">Accounts needing attention now</h3>
                {data.attentionAccounts.length ? (
                  <ul className="mt-2 divide-y divide-line overflow-hidden rounded-card border border-line">
                    {data.attentionAccounts.map((account, index) => (
                      <li key={`${account.channel}-${account.name}-${index}`} className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-dense">
                        <Icon name={account.channel === 'Instagram' ? 'instagram' : 'whatsapp'} size={15}
                          className={cx('shrink-0', account.channel === 'Instagram' ? 'text-ig' : 'text-wa')} />
                        <span className="min-w-0 flex-1 truncate text-fg">
                          {account.channel} · {account.name}
                        </span>
                        <Pill tone="caution" icon="alert">{account.status.replaceAll('_', ' ')}</Pill>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-1.5 flex items-center gap-1.5 text-dense text-fg-muted">
                    <Icon name="checkCircle" size={15} className="shrink-0 text-positive" />
                    No disconnected or blocked accounts.
                  </p>
                )}
              </div>
              <div>
                <h3 className="text-dense font-semibold text-fg">
                  Monthly report <span className="tnum font-normal text-fg-muted">· {data.report.month}</span>
                </h3>
                <dl className="mt-2 divide-y divide-line overflow-hidden rounded-card border border-line">
                  {[
                    ['New leads', data.report.newLeads],
                    ['Automated messages sent', data.report.automatedMessagesSent],
                    ['Automated messages with delivery failures', data.report.automatedMessagesFailed],
                    ['Failed conversion events', data.report.conversionEventsFailed],
                    ...(data.report.collected === null ? [] : [['Payments collected', formatRupees(data.report.collected)]]),
                  ].map(([label, value]) => (
                    <div key={label} className="flex min-h-10 items-center justify-between gap-4 px-3 py-2 text-dense">
                      <dt className="min-w-0 text-fg-muted">{label}</dt>
                      <dd className="tnum shrink-0 text-right font-medium text-fg">{value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
              <Button variant="primary" icon="download" loading={downloading} onClick={() => void download(data.report.month)} className={TOUCH}>
                {downloading ? 'Downloading…' : 'Download monthly report'}
              </Button>
            </>
          )}
          {downloadError && <StatusLine tone="negative" role="alert">{downloadError}</StatusLine>}
        </div>
      )}
    </DisclosurePanel>
  );
}
