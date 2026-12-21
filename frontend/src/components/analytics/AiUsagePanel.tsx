/**
 * Analytics -> AI usage: how much AI this workspace has used through Vistaar, in tokens, requests
 * and credits - kept as separate figures, because they measure different things.
 *
 *   TOKENS are what the provider reported for each request. Input already includes cached input
 *   and output already includes reasoning, so the "of which" lines are never added on top.
 *   REQUESTS are calls to a provider, retries included. A request whose provider reported no
 *   usage is counted as a request and listed as "no token report" - never as zero tokens.
 *   CREDITS are what actions were charged. One action may make several requests, and an action
 *   on the workspace's own API key costs no credits but still has tokens.
 *
 * Only requests made through Vistaar since the tracking start date are counted; nothing before
 * that is estimated. No prompt, reply or conversation text is read to build any of it.
 */
import { useEffect, useState } from 'react';

import {
  type AiOutcomes,
  formatTokens,
  getAiUsage,
  MODE_LABELS,
  PROVIDER_LABELS,
  type UsageTotals,
  type WorkspaceAiUsage,
} from '../../api/aiCredits';
import { useAuth } from '../../auth/AuthContext';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Section, Skeleton } from '../../crm/ui/primitives';
import type { AnalyticsQuery } from '../../types/analytics';
import { errorMessage } from '../types';
import { formatStamp } from './AnalyticsFormat';

const OUTCOME_LABELS: Record<keyof AiOutcomes, string> = {
  draftsGenerated: 'Reply drafts',
  leadReplies: 'Replies to leads',
  greetings: 'Greetings to new leads',
  followUps: 'Follow-ups',
  summaries: 'Conversation summaries',
  assistantAnswers: 'Assistant answers',
  ownerAnswers: 'Answers on your WhatsApp',
  templatesGenerated: 'Template sets',
  proposals: 'Proposals',
};

const ROWS: { key: keyof UsageTotals; label: string; hint?: string }[] = [
  { key: 'totalTokens', label: 'Total tokens', hint: 'Input plus output.' },
  { key: 'inputTokens', label: 'Input tokens' },
  { key: 'outputTokens', label: 'Output tokens' },
  { key: 'requests', label: 'Requests', hint: 'Calls to the AI provider, retries included.' },
  { key: 'actions', label: 'AI actions', hint: 'Finished actions: a draft, a reply, a summary.' },
  { key: 'credits', label: 'Credits spent', hint: 'Only actions on Aiware Credits spend credits.' },
];

const Th = ({ children, className }: { children: React.ReactNode; className?: string }) => (
  <th scope="col" className={cx('whitespace-nowrap px-3 py-2 text-right text-meta font-medium text-fg-muted first:pl-4 first:text-left last:pr-4', className)}>
    {children}
  </th>
);

const Td = ({ children, className }: { children: React.ReactNode; className?: string }) => (
  <td className={cx('tnum whitespace-nowrap px-3 py-2 text-right text-dense text-fg first:pl-4 first:text-left last:pr-4', className)}>
    {children}
  </td>
);

/** A breakdown table. Rows arrive sorted by the server (most tokens first). */
const Breakdown = <T,>({ title, rows, columns, empty }: {
  title: string;
  rows: T[];
  columns: { label: string; render: (row: T) => React.ReactNode; align?: 'left' }[];
  empty: string;
}) => (
  <div className="min-w-0">
    <h3 className="px-4 pb-1.5 pt-3 text-meta font-medium text-fg">{title}</h3>
    {rows.length === 0 ? (
      <p className="px-4 pb-3 text-dense text-fg-subtle">{empty}</p>
    ) : (
      <div className="overflow-x-auto">
        <table className="w-full min-w-[30rem]">
          <thead>
            <tr className="border-b border-line">
              {columns.map((column) => <Th key={column.label} className={column.align === 'left' ? 'text-left' : undefined}>{column.label}</Th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((row, index) => (
              <tr key={index}>
                {columns.map((column) => (
                  <Td key={column.label} className={column.align === 'left' ? 'text-left' : undefined}>{column.render(row)}</Td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </div>
);

export default function AiUsagePanel({ query, ready }: { query: AnalyticsQuery; ready: boolean }) {
  const { authedRequest } = useAuth();
  const [state, setState] = useState<{ key: string; usage: WorkspaceAiUsage | null; error: string | null } | null>(null);
  const range = { preset: query.preset, fromDate: query.fromDate, toDate: query.toDate };
  const key = JSON.stringify(range);

  useEffect(() => {
    if (!ready) return undefined;
    let active = true;
    authedRequest((token) => getAiUsage(token, JSON.parse(key)))
      .then((result) => { if (active) setState({ key, usage: result.data ?? null, error: null }); })
      .catch((failure: unknown) => {
        if (active) setState((current) => ({ key, usage: current?.usage ?? null, error: errorMessage(failure, 'Could not load AI usage.') }));
      });
    return () => { active = false; };
  }, [authedRequest, key, ready]);

  const usage = state?.usage ?? null;
  const loading = state?.key !== key;

  const description = usage?.trackingStartedAt
    ? `Requests made through Aiware Os since ${formatStamp(usage.trackingStartedAt)}, when tracking began.`
    : 'Requests made through Aiware Os. Tracking starts with the first AI request.';

  return (
    <Section title="AI usage" description={description}
      actions={loading && usage ? <Icon name="refresh" size={14} className="animate-spin text-fg-subtle" /> : undefined}>
      {state?.error ? (
        <p role="alert" className="flex items-center gap-2 border-b border-line bg-negative-soft px-4 py-2.5 text-dense text-fg">
          <Icon name="alertCircle" size={15} className="shrink-0 text-negative" />
          {state.error}
        </p>
      ) : null}

      {!usage ? (
        <div className="grid gap-2 p-4" aria-busy="true">
          <span className="sr-only">Loading AI usage…</span>
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-3/5" />
        </div>
      ) : (
        <div className={cx('transition-opacity duration-150', loading && 'opacity-60')}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[34rem]" aria-label="AI usage totals">
              <thead>
                <tr className="border-b border-line">
                  <Th>Measure</Th>
                  <Th>Selected range</Th>
                  <Th>This month</Th>
                  <Th>Since tracking began</Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {ROWS.map((row) => (
                  <tr key={row.key}>
                    <Td className="text-left">
                      <span className="text-fg">{row.label}</span>
                      {row.hint ? <span className="block text-meta text-fg-subtle">{row.hint}</span> : null}
                    </Td>
                    <Td className="font-medium">{formatTokens(usage.range.totals[row.key])}</Td>
                    <Td>{formatTokens(usage.thisMonth[row.key])}</Td>
                    <Td>{formatTokens(usage.lifetime[row.key])}</Td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <TokenNotes totals={usage.range.totals} />

          <Outcomes outcomes={usage.range.outcomes} />

          <div className="grid border-t border-line xl:grid-cols-2 xl:divide-x xl:divide-line">
            <Breakdown title="By AI action" rows={usage.range.byFeature} empty="No AI actions in this range."
              columns={[
                { label: 'Action', align: 'left', render: (row) => row.label },
                { label: 'Actions', render: (row) => formatTokens(row.actions) },
                { label: 'Credits', render: (row) => formatTokens(row.credits) },
                { label: 'Requests', render: (row) => formatTokens(row.requests) },
                { label: 'Input', render: (row) => formatTokens(row.inputTokens, true) },
                { label: 'Output', render: (row) => formatTokens(row.outputTokens, true) },
              ]} />
            <div className="min-w-0 border-t border-line xl:border-t-0">
              <Breakdown title="By provider and model" rows={usage.range.byModel} empty="No requests in this range."
                columns={[
                  { label: 'Provider', align: 'left', render: (row) => PROVIDER_LABELS[row.provider] ?? row.provider },
                  { label: 'Model', align: 'left', render: (row) => <span className="font-code text-meta">{row.model}</span> },
                  { label: 'Requests', render: (row) => formatTokens(row.requests) },
                  { label: 'Input', render: (row) => formatTokens(row.inputTokens, true) },
                  { label: 'Output', render: (row) => formatTokens(row.outputTokens, true) },
                ]} />
              <Breakdown title="By how it was paid for" rows={usage.range.byMode} empty="No requests in this range."
                columns={[
                  { label: 'Mode', align: 'left', render: (row) => MODE_LABELS[row.billingMode] ?? row.billingMode },
                  { label: 'Requests', render: (row) => formatTokens(row.requests) },
                  { label: 'Total tokens', render: (row) => formatTokens(row.totalTokens, true) },
                ]} />
            </div>
          </div>
        </div>
      )}
    </Section>
  );
}

function TokenNotes({ totals }: { totals: UsageTotals }) {
  const notes: string[] = [];
  if (totals.cachedInputTokens > 0) {
    notes.push(`${formatTokens(totals.cachedInputTokens)} of the input tokens were read from the provider's cache. They are already in the input figure.`);
  }
  if (totals.reasoningTokens > 0) {
    notes.push(`${formatTokens(totals.reasoningTokens)} of the output tokens were the model's reasoning. They are already in the output figure.`);
  }
  if (totals.usageMissing > 0) {
    notes.push(`${formatTokens(totals.usageMissing)} ${totals.usageMissing === 1 ? 'request' : 'requests'} came back without a token report from the provider (usually a failed or timed-out call). They are counted as requests, not as zero tokens.`);
  }
  if (notes.length === 0) return null;
  return (
    <ul className="grid gap-1 border-t border-line px-4 py-2.5 text-meta text-fg-muted">
      {notes.map((note) => (
        <li key={note} className="flex gap-2"><Icon name="info" size={13} className="mt-0.5 shrink-0 text-fg-subtle" />{note}</li>
      ))}
    </ul>
  );
}

function Outcomes({ outcomes }: { outcomes: AiOutcomes }) {
  const shown = (Object.keys(OUTCOME_LABELS) as (keyof AiOutcomes)[]).filter((key) => outcomes[key] > 0);
  return (
    <div className="border-t border-line px-4 py-3">
      <h3 className="text-meta font-medium text-fg">What the AI produced in this range</h3>
      {shown.length === 0 ? (
        <p className="mt-1 text-dense text-fg-subtle">Nothing finished in this range.</p>
      ) : (
        <dl className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-x-6 gap-y-2">
          {shown.map((key) => (
            <div key={key} className="min-w-0">
              <dt className="truncate text-meta text-fg-muted">{OUTCOME_LABELS[key]}</dt>
              <dd className="tnum text-heading font-semibold text-fg">{formatTokens(outcomes[key])}</dd>
            </div>
          ))}
        </dl>
      )}
      <p className="mt-2 text-meta text-fg-subtle">Counts finished actions only. A draft you discarded still counts; a request that failed does not.</p>
    </div>
  );
}
