import { useEffect, useState } from 'react';

import { getSalesReport, type SalesReport } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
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
    <div className="mt-3">
      <p role="alert" className="text-sm text-red-600">{current.error}</p>
      <button type="button" className="mt-2 text-sm text-blue-600" onClick={() => { setState(null); setRetry((n) => n + 1); }}>
        Retry
      </button>
    </div>
  );

  const report = current?.report;
  if (!report) return <p role="status" className="mt-3 text-sm text-muted">Loading sales conversions…</p>;

  return (
    <div className="mt-3 space-y-4">
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        {[
          ['New leads', report.leads],
          ['Leads with a payment', report.paidLeads],
          ['Lead-to-paid rate', rate(report.paidLeads, report.leads)],
          ['Payments collected', formatRupees(report.collected)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg border border-hairline p-3">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="mt-1 font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted">
        A lead counts as paid once a payment on a linked invoice is recorded by the end of the selected period.
        Collected amounts include all payments dated in the period, including those from older leads and unlinked invoices.
      </p>
      {report.sources.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Conversion and collections by lead source</caption>
            <thead>
              <tr className="border-b border-hairline text-xs text-muted">
                <th scope="col" className="py-2 pr-3">Lead source</th>
                <th scope="col" className="py-2 pr-3 text-right">New leads</th>
                <th scope="col" className="py-2 pr-3 text-right">Paid leads</th>
                <th scope="col" className="py-2 pr-3 text-right">Conversion</th>
                <th scope="col" className="py-2 text-right">Collected</th>
              </tr>
            </thead>
            <tbody>
              {report.sources.map((source) => (
                <tr key={source.sourceId ?? 'direct'} className="border-b border-hairline">
                  <th scope="row" className="py-2 pr-3 font-medium">{source.sourceName}</th>
                  <td className="py-2 pr-3 text-right tabular-nums">{source.leads}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{source.paidLeads}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{rate(source.paidLeads, source.leads)}</td>
                  <td className="whitespace-nowrap py-2 text-right tabular-nums">{formatRupees(source.collected)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="text-sm text-muted">No lead sources to report for this period.</p>}
      {report.unlinkedCollections !== '0.00' && (
        <p className="text-xs text-muted">{formatRupees(report.unlinkedCollections)} collected on invoices without a linked lead.</p>
      )}
      <div>
        <h3 className="text-sm font-semibold">Stalled leads by current stage</h3>
        <p className="mb-2 text-xs text-muted">Open leads with no messages for at least seven days. This shows the pipeline today.</p>
        {report.stages.length ? (
          <ul className="divide-y divide-hairline rounded-lg border border-hairline">
            {report.stages.map((stage) => (
              <li key={stage.stage} className="flex flex-wrap justify-between gap-2 px-3 py-2 text-sm">
                <span>{stage.label}</span>
                <span className="text-muted">{stage.stalledLeads} stalled / {stage.openLeads} open</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">No open leads.</p>}
      </div>
    </div>
  );
}
