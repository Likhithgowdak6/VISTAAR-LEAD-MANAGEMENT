import { useEffect, useState } from 'react';

import { getSalesReport, type SalesReport } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Icon } from '../../crm/ui/icons';
import { Button, Spinner } from '../../crm/ui/primitives';
import { formatRupees } from '../../lib/money';
import type { AnalyticsQuery } from '../../types/analytics';
import { errorMessage } from '../types';

const rate = (paid: number, leads: number) =>
  leads ? new Intl.NumberFormat('en-IN', { style: 'percent', maximumFractionDigits: 1 }).format(paid / leads) : '—';

export default function SalesConversionsPanel({ query }: { query: AnalyticsQuery }) {
  const { authedRequest } = useAuth();
  const [state, setState] = useState<{ query: AnalyticsQuery; report?: SalesReport; error?: string } | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const payload = await authedRequest((token) => getSalesReport({ token, query }));
        if (active) setState({ query, report: payload.data });
      } catch (err) {
        if (active) setState({ query, error: errorMessage(err, 'Could not load sales conversions.') });
      }
    })();
    return () => { active = false; };
  }, [authedRequest, query, retry]);

  const current = state?.query === query ? state : null;
  if (current?.error) return (
    <div className="border-t border-line px-4 py-3">
      <div className="flex flex-wrap items-center gap-3 rounded-card border border-line bg-negative-soft px-3 py-2.5 text-dense">
        <Icon name="alertCircle" size={16} className="shrink-0 text-negative" />
        <p role="alert" className="min-w-0 flex-1 text-fg">{current.error}</p>
        <Button size="sm" icon="refresh" className="max-sm:h-10" onClick={() => { setState(null); setRetry((n) => n + 1); }}>
          Retry
        </Button>
      </div>
    </div>
  );

  const report = current?.report;
  if (!report) return (
    <p role="status" className="flex items-center gap-2 border-t border-line px-4 py-4 text-dense text-fg-muted">
      <Spinner />
      Loading sales conversions…
    </p>
  );

  return (
    <div className="border-t border-line">
      <dl className="grid grid-cols-2 gap-px border-b border-line bg-line sm:grid-cols-4">
        {[
          ['New leads', report.leads],
          ['Leads with a payment', report.paidLeads],
          ['Lead-to-paid rate', rate(report.paidLeads, report.leads)],
          ['Payments collected', formatRupees(report.collected)],
        ].map(([label, value]) => (
          <div key={label} className="min-w-0 bg-surface px-4 py-3">
            <dt className="truncate text-meta font-medium text-fg-muted">{label}</dt>
            <dd className="tnum mt-1 truncate text-heading font-semibold text-fg">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="px-4 py-2.5 text-meta leading-relaxed text-fg-subtle">
        A lead counts as paid once a payment on a linked invoice is recorded by the end of the selected period.
        Collected amounts include all payments dated in the period, including those from older leads and unlinked invoices.
      </p>
      {report.sources.length ? (
        <div className="overflow-x-auto border-t border-line">
          <table className="w-full min-w-[520px] text-left text-dense">
            <caption className="sr-only">Conversion and collections by lead source</caption>
            <thead>
              <tr className="border-b border-line bg-surface-sunken text-meta text-fg-muted">
                <th scope="col" className="h-9 px-4 font-medium">Lead source</th>
                <th scope="col" className="h-9 px-3 text-right font-medium">New leads</th>
                <th scope="col" className="h-9 px-3 text-right font-medium">Paid leads</th>
                <th scope="col" className="h-9 px-3 text-right font-medium">Conversion</th>
                <th scope="col" className="h-9 px-4 text-right font-medium">Collected</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {report.sources.map((source) => (
                <tr key={source.sourceId ?? 'direct'} className="transition-colors duration-100 hover:bg-surface-hover">
                  <th scope="row" className="h-10 px-4 font-medium text-fg">{source.sourceName}</th>
                  <td className="tnum h-10 px-3 text-right text-fg-muted">{source.leads}</td>
                  <td className="tnum h-10 px-3 text-right text-fg-muted">{source.paidLeads}</td>
                  <td className="tnum h-10 px-3 text-right text-fg-muted">{rate(source.paidLeads, source.leads)}</td>
                  <td className="tnum h-10 whitespace-nowrap px-4 text-right font-medium text-fg">{formatRupees(source.collected)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="border-t border-line px-4 py-4 text-dense text-fg-muted">No lead sources to report for this period.</p>}
      {report.unlinkedCollections !== '0.00' && (
        <p className="tnum border-t border-line px-4 py-2.5 text-meta text-fg-muted">{formatRupees(report.unlinkedCollections)} collected on invoices without a linked lead.</p>
      )}
      <div className="border-t border-line">
        <div className="px-4 pb-2 pt-3">
          <h3 className="text-dense font-semibold text-fg">Stalled leads by current stage</h3>
          <p className="mt-0.5 text-meta text-fg-subtle">Open leads with no messages for at least seven days. This shows the pipeline today.</p>
        </div>
        {report.stages.length ? (
          <ul className="divide-y divide-line border-t border-line">
            {report.stages.map((stage) => (
              <li key={stage.stage} className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-4 py-2 text-dense">
                <span className="text-fg">{stage.label}</span>
                <span className="tnum text-fg-muted">{stage.stalledLeads} stalled / {stage.openLeads} open</span>
              </li>
            ))}
          </ul>
        ) : <p className="px-4 pb-4 text-dense text-fg-muted">No open leads.</p>}
      </div>
    </div>
  );
}
