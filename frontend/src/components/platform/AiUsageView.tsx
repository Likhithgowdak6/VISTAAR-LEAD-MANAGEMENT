/**
 * Platform admin -> AI usage & credits -> Usage.
 *
 * Totals across every workspace, filterable by workspace, date range, AI action, provider, model
 * and billing mode; then where the usage came from, what it cost Vistaar (managed requests only,
 * labelled by where the number came from), the workspaces still waiting for a credits decision,
 * and anything the billing could not resolve on its own.
 *
 * Filters live in the address, so a refresh or a shared link shows the same cut.
 *
 * NOTHING HERE IS CONTENT. No prompt, reply, conversation or key reaches this screen; the API
 * behind it reads usage events, actions and the ledger, which hold none.
 */
import { useState } from 'react';

import {
  formatCredits,
  formatMoney,
  formatTokens,
  getAiMigration,
  getAiUnresolved,
  getPlatformAiOverview,
  MODE_LABELS,
  type MigrationRow,
  PROVIDER_LABELS,
  setAiMetering,
} from '../../api/aiCredits';
import { useAuth } from '../../auth/AuthContext';
import { errorMessage } from '../types';
import { AiTabs, DataTable, Figure, ManagedCostBlock } from './aiParts';
import { btnPrimary, btnSecondary, cx, formatDate, formatDateTime, headingText, inputBase, labelText, mutedText, useLoad } from './kit';
import { Link } from './router';
import { useRouter } from './routing';
import { Dialog, EmptyState, ErrorState, LoadingRows, Notice, Pill, Section } from './ui';

/** Why a request has no token report. Codes from llm_providers.py; anything else shows as-is. */
const MISSING_REASONS: Record<string, string> = {
  PROVIDER_UNAVAILABLE: 'Provider error or timeout',
  PROVIDER_RATE_LIMITED: 'Rate limited by the provider',
  PROVIDER_AUTH_FAILED: 'Customer key rejected',
  PROVIDER_NO_CREDIT: 'Provider account out of credit',
  PROVIDER_MODEL_UNAVAILABLE: 'Model not available to the key',
  PROVIDER_BAD_REQUEST: 'Request refused by the provider',
  EMPTY_OUTPUT: 'Empty reply (not charged)',
  USAGE_MISSING: 'Provider sent no usage',
};

const PRESETS = [
  { value: '', label: 'All time' },
  { value: 'today', label: 'Today' },
  { value: 'last_7_days', label: 'Last 7 days' },
  { value: 'last_30_days', label: 'Last 30 days' },
  { value: 'last_90_days', label: 'Last 90 days' },
  { value: 'custom', label: 'Custom dates' },
];

/** A cost in one or more currencies, never converted into one. */
const amounts = (rows: { currency: string; amount: number }[]) =>
  rows.map((row) => formatMoney(row.amount, row.currency)).join(' + ');

const FILTER_KEYS = ['workspaceId', 'preset', 'fromDate', 'toDate', 'feature', 'provider', 'model', 'mode'] as const;

export default function AiUsageView() {
  const { route, setParams } = useRouter();
  const filters = Object.fromEntries(FILTER_KEYS.map((key) => [key, route.params.get(key) ?? ''])) as Record<(typeof FILTER_KEYS)[number], string>;
  const customIncomplete = filters.preset === 'custom' && !(filters.fromDate && filters.toDate);
  const request = customIncomplete ? { ...filters, preset: '', fromDate: '', toDate: '' } : filters;
  const overview = useLoad((token) => getPlatformAiOverview(token, request), [request]);
  // The workspace picker lists what the unfiltered view saw, so choosing one never empties it.
  const all = useLoad((token) => getPlatformAiOverview(token, {}), ['all']);
  const data = overview.data;
  const workspaceOptions = all.data?.byWorkspace ?? [];

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className={cx('text-xl font-semibold', headingText)}>AI usage &amp; credits</h1>
          <p className={cx('mt-1 max-w-3xl', mutedText)}>
            AI requests made through Aiware Os{data?.trackingStartedAt ? `, tracked since ${formatDate(data.trackingStartedAt)}` : ''}.
            Tokens, requests and credits are separate measures and are never converted into one another.
          </p>
        </div>
      </div>
      <AiTabs />

      <Section title="Filters">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1">
            <span className={labelText}>Workspace</span>
            <select className={inputBase} value={filters.workspaceId} onChange={(event) => setParams({ workspaceId: event.target.value || null })}>
              <option value="">All workspaces</option>
              {workspaceOptions.map((row) => <option key={row.organizationId} value={row.organizationId}>{row.name}</option>)}
            </select>
          </label>
          <label className="space-y-1">
            <span className={labelText}>Date range</span>
            <select className={inputBase} value={filters.preset} onChange={(event) => setParams({
              preset: event.target.value || null,
              ...(event.target.value === 'custom' ? {} : { fromDate: null, toDate: null }),
            })}>
              {PRESETS.map((preset) => <option key={preset.value} value={preset.value}>{preset.label}</option>)}
            </select>
          </label>
          {filters.preset === 'custom' ? (
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className={labelText}>From</span>
                <input type="date" className={inputBase} value={filters.fromDate} onChange={(event) => setParams({ fromDate: event.target.value || null })} />
              </label>
              <label className="space-y-1">
                <span className={labelText}>To</span>
                <input type="date" className={inputBase} value={filters.toDate} onChange={(event) => setParams({ toDate: event.target.value || null })} />
              </label>
            </div>
          ) : null}
          <label className="space-y-1">
            <span className={labelText}>AI action</span>
            <select className={inputBase} value={filters.feature} onChange={(event) => setParams({ feature: event.target.value || null })}>
              <option value="">All actions</option>
              {(data?.filters.features ?? all.data?.filters.features ?? []).map((feature) => (
                <option key={feature.key} value={feature.key}>{feature.label}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className={labelText}>Billing mode</span>
            <select className={inputBase} value={filters.mode} onChange={(event) => setParams({ mode: event.target.value || null })}>
              <option value="">Both modes</option>
              <option value="managed">{MODE_LABELS.managed}</option>
              <option value="byok">{MODE_LABELS.byok}</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className={labelText}>Provider</span>
            <select className={inputBase} value={filters.provider} onChange={(event) => setParams({ provider: event.target.value || null })}>
              <option value="">All providers</option>
              {(all.data?.filters.providers ?? []).map((provider) => (
                <option key={provider} value={provider}>{PROVIDER_LABELS[provider] ?? provider}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className={labelText}>Model</span>
            <select className={inputBase} value={filters.model} onChange={(event) => setParams({ model: event.target.value || null })}>
              <option value="">All models</option>
              {(all.data?.byModel ?? []).map((row) => (
                <option key={`${row.provider}/${row.model}`} value={row.model}>{row.model}</option>
              ))}
            </select>
          </label>
        </div>
        {customIncomplete ? <p className={cx('mt-2', mutedText)}>Pick both dates to apply a custom range. Showing all time until then.</p> : null}
      </Section>

      <div className="mt-4 grid gap-4">
        {overview.error ? <ErrorState message={overview.error} onRetry={overview.reload} /> : null}
        {!data ? <LoadingRows rows={4} /> : (
          <div className={cx('grid gap-4', overview.loading && 'opacity-60 transition-opacity')}>
            <Section title="Totals" description={data.creditsNote ?? undefined}>
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
                <Figure label="Input tokens" value={formatTokens(data.totals.inputTokens)} />
                <Figure label="Output tokens" value={formatTokens(data.totals.outputTokens)} />
                <Figure label="Total tokens" value={formatTokens(data.totals.totalTokens)} />
                <Figure label="Requests" value={formatTokens(data.totals.requests)}
                  hint={data.totals.usageMissing ? `${formatTokens(data.totals.usageMissing)} without a token report` : undefined} />
                <Figure label="AI actions" value={formatTokens(data.totals.actions)} />
                <Figure label="Credits charged" value={formatTokens(data.totals.credits)} />
              </dl>
              {(data.totals.cachedInputTokens || data.totals.reasoningTokens) ? (
                <p className={cx('mt-3', mutedText)}>
                  Of the input, {formatTokens(data.totals.cachedInputTokens)} tokens were cached; of the output,{' '}
                  {formatTokens(data.totals.reasoningTokens)} were reasoning. Both are already inside the input and output figures.
                </p>
              ) : null}
            </Section>

            <Section title="Aiware Os's provider cost" description="What managed AI cost Aiware Os in this view.">
              <ManagedCostBlock cost={data.managedCost} />
            </Section>

            <Section title="By workspace"
              description="Every workspace on credits, plus any other with AI usage in this view. Free credits granted and the balance are all-time; usage, credits spent and cost follow the filters. Open a workspace for its ledger and credit controls.">
              <DataTable caption="AI usage by workspace" rows={data.byWorkspace} rowKey={(row) => row.organizationId}
                empty="No AI usage in this view." minWidth={1180}
                columns={[
                  { label: 'Workspace', align: 'left', render: (row) => (
                    <span>
                      <Link to={`/admin/ai/workspaces/${row.organizationId}`} className="font-semibold text-blue-700 hover:underline dark:text-blue-300">{row.name}</Link>
                      {row.metering ? (
                        <span className="block text-xs text-slate-600 dark:text-slate-400">
                          {row.metering === 'credits' ? (MODE_LABELS[row.mode ?? 'managed'] ?? row.mode) : MODE_LABELS.legacy}
                        </span>
                      ) : null}
                    </span>
                  ) },
                  { label: 'Free granted', render: (row) => (row.freeGranted === undefined ? '—' : formatTokens(row.freeGranted)) },
                  { label: 'Credits spent', render: (row) => formatTokens(row.credits) },
                  { label: 'Balance', render: (row) => (row.balance === undefined || row.metering !== 'credits' ? '—' : formatTokens(row.balance)) },
                  { label: 'Input', render: (row) => formatTokens(row.inputTokens) },
                  { label: 'Output', render: (row) => formatTokens(row.outputTokens) },
                  { label: 'Managed tokens', render: (row) => formatTokens(row.managed?.totalTokens ?? 0) },
                  { label: 'Own-key tokens', render: (row) => formatTokens(row.customerKey?.totalTokens ?? 0) },
                  { label: 'Requests', render: (row) => formatTokens(row.requests) },
                  { label: 'Est. Aiware Os cost', render: (row) => {
                    const cost = row.managedCost;
                    if (!cost) return '—';
                    const known = [...cost.estimated, ...cost.providerReported];
                    return (
                      <span title="Managed requests only: estimated from the rate table, or as the provider reported.">
                        {known.length ? amounts(known) : (row.managed?.requests ? 'Unavailable' : 'None')}
                        {cost.unavailableRequests ? <span className="block text-xs text-slate-600 dark:text-slate-400">{formatTokens(cost.unavailableRequests)} unavailable</span> : null}
                      </span>
                    );
                  } },
                ]} />
            </Section>

            <div className="grid gap-4 xl:grid-cols-2">
              <Section title="By AI action">
                <DataTable caption="AI usage by action" rows={data.byFeature} rowKey={(row) => row.feature} empty="No AI actions in this view."
                  columns={[
                    { label: 'Action', align: 'left', render: (row) => row.label },
                    { label: 'Actions', render: (row) => formatTokens(row.actions) },
                    { label: 'Credits', render: (row) => formatTokens(row.credits) },
                    { label: 'Requests', render: (row) => formatTokens(row.requests) },
                    { label: 'Tokens', render: (row) => formatTokens(row.totalTokens, true) },
                  ]} />
              </Section>
              <Section title="By provider and model">
                <DataTable caption="AI usage by model" rows={data.byModel} rowKey={(row) => `${row.provider}/${row.model}`} empty="No requests in this view."
                  columns={[
                    { label: 'Provider', align: 'left', render: (row) => PROVIDER_LABELS[row.provider] ?? row.provider },
                    { label: 'Model', align: 'left', render: (row) => <code className="text-xs">{row.model}</code> },
                    { label: 'Requests', render: (row) => formatTokens(row.requests) },
                    { label: 'Input', render: (row) => formatTokens(row.inputTokens, true) },
                    { label: 'Output', render: (row) => formatTokens(row.outputTokens, true) },
                  ]} />
              </Section>
            </div>

            <Section title="Managed vs customer key" description="Customer-key requests appear in token counts but never in credits or Aiware Os's cost.">
              <DataTable caption="AI usage by billing mode" rows={data.byMode} rowKey={(row) => row.billingMode} empty="No requests in this view." minWidth={480}
                columns={[
                  { label: 'Mode', align: 'left', render: (row) => MODE_LABELS[row.billingMode] ?? row.billingMode },
                  { label: 'Requests', render: (row) => formatTokens(row.requests) },
                  { label: 'Input', render: (row) => formatTokens(row.inputTokens) },
                  { label: 'Output', render: (row) => formatTokens(row.outputTokens) },
                  { label: 'Total tokens', render: (row) => formatTokens(row.totalTokens) },
                ]} />
            </Section>
          </div>
        )}

        <MigrationSection />
        <UnresolvedSection />
      </div>
    </div>
  );
}

function MigrationSection() {
  const { authedRequest } = useAuth();
  const migration = useLoad((token) => getAiMigration(token), ['migration']);
  const [confirming, setConfirming] = useState<MigrationRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const move = async () => {
    if (!confirming || busy) return;
    setBusy(true);
    setError(null);
    try {
      await authedRequest((token) => setAiMetering(token, confirming.organizationId, 'credits'));
      setDone(`${confirming.name} is now on AI credits, with a balance of zero. Grant credits from its page if that was agreed.`);
      setConfirming(null);
      migration.reload();
    } catch (failure) {
      setError(errorMessage(failure, 'Could not move the workspace onto credits.'));
    } finally {
      setBusy(false);
    }
  };

  const rows = migration.data?.workspaces ?? [];
  return (
    <Section id="ai-migration" title={`Existing workspaces not on credits${migration.data ? ` (${migration.data.count})` : ''}`}
      description="These predate AI credits and still use AI without spending any. Moving one is an operator decision; it grants nothing by itself.">
      {done ? <div className="mb-3"><Notice tone="good">{done}</Notice></div> : null}
      {migration.error ? <ErrorState message={migration.error} onRetry={migration.reload} /> : null}
      {!migration.data ? <LoadingRows rows={3} /> : rows.length === 0 ? (
        <EmptyState title="Every workspace is on credits" />
      ) : (
        <DataTable caption="Workspaces not on AI credits" rows={rows} rowKey={(row) => row.organizationId} empty="" minWidth={720}
          columns={[
            { label: 'Workspace', align: 'left', render: (row) => (
              <Link to={`/admin/ai/workspaces/${row.organizationId}`} className="font-semibold text-blue-700 hover:underline dark:text-blue-300">{row.name}</Link>
            ) },
            { label: 'Plan', align: 'left', render: (row) => row.plan ?? '—' },
            { label: 'Created', align: 'left', render: (row) => formatDate(row.createdAt) },
            { label: 'AI requests, last 30 days', render: (row) => formatTokens(row.aiRequestsLast30Days) },
            { label: '', render: (row) => (
              <button type="button" className={cx(btnSecondary, 'min-h-[2rem] text-xs')} onClick={() => { setError(null); setConfirming(row); }}>
                Move to credits…
              </button>
            ) },
          ]} />
      )}
      {confirming ? (
        <Dialog title={`Move ${confirming.name} onto AI credits?`} onClose={() => setConfirming(null)}
          footer={(
            <>
              <button type="button" className={btnSecondary} onClick={() => setConfirming(null)}>Cancel</button>
              <button type="button" className={btnPrimary} disabled={busy} onClick={() => void move()}>
                {busy ? 'Moving…' : 'Move to credits'}
              </button>
            </>
          )}>
          <div className="space-y-3 text-sm text-slate-700 dark:text-slate-300">
            <p>
              From the next AI request, this workspace spends credits. Its balance starts at <strong>zero</strong> - no welcome
              credits are given to existing workspaces automatically.
            </p>
            <p>
              It made <strong>{formatTokens(confirming.aiRequestsLast30Days)}</strong> AI requests in the last 30 days. Unless you grant
              credits or the workspace connects its own API key, its AI pauses straight away.
            </p>
            <p>This is recorded in the platform audit log and can be reversed from the workspace's AI page.</p>
            {error ? <Notice tone="danger">{error}</Notice> : null}
          </div>
        </Dialog>
      ) : null}
    </Section>
  );
}

function UnresolvedSection() {
  const unresolved = useLoad((token) => getAiUnresolved(token), ['unresolved']);
  const data = unresolved.data;
  const stale = data?.staleReservations ?? [];
  const missing = data?.missingUsage ?? [];
  return (
    <Section id="ai-unresolved" title="Needs a look"
      description="Credit holds past their expiry that the sweeper has not settled yet, and requests that came back without a token report.">
      {unresolved.error ? <ErrorState message={unresolved.error} onRetry={unresolved.reload} /> : null}
      {!data ? <LoadingRows rows={2} /> : stale.length === 0 && missing.length === 0 ? (
        <p className={mutedText}>Nothing unresolved.</p>
      ) : (
        <div className="grid gap-4">
          {stale.length > 0 ? (
            <div>
              <h3 className={cx('mb-1 text-sm font-semibold', headingText)}>Unresolved credit holds <Pill tone="warn">{stale.length}</Pill></h3>
              <DataTable caption="Unresolved credit holds" rows={stale} rowKey={(row) => row.actionId} empty="" minWidth={720}
                columns={[
                  { label: 'Workspace', align: 'left', render: (row) => <Link to={`/admin/ai/workspaces/${row.organizationId}`} className="text-blue-700 hover:underline dark:text-blue-300">{row.workspaceName || 'Unnamed workspace'}</Link> },
                  { label: 'Action', align: 'left', render: (row) => row.featureLabel ?? row.feature ?? '—' },
                  { label: 'Started', align: 'left', render: (row) => formatDateTime(row.createdAt) },
                  { label: 'Expired', align: 'left', render: (row) => formatDateTime(row.expiresAt) },
                  { label: 'Calls (ok)', render: (row) => `${row.calls ?? 0} (${row.okCalls ?? 0})` },
                  { label: 'Held', render: (row) => formatCredits((row.reserved?.free ?? 0) + (row.reserved?.purchased ?? 0)) },
                ]} />
            </div>
          ) : null}
          {missing.length > 0 ? (
            <div>
              <h3 className={cx('mb-1 text-sm font-semibold', headingText)}>Requests without a token report</h3>
              <DataTable caption="Requests without usage" rows={missing} rowKey={(row, index) => `${row.organizationId}-${row.reason}-${index}`} empty="" minWidth={480}
                columns={[
                  { label: 'Workspace', align: 'left', render: (row) => <Link to={`/admin/ai/workspaces/${row.organizationId}`} className="text-blue-700 hover:underline dark:text-blue-300">{row.workspaceName || 'Unnamed workspace'}</Link> },
                  { label: 'Reason', align: 'left', render: (row) => (row.reason ? MISSING_REASONS[row.reason] ?? row.reason : 'Provider sent no usage') },
                  { label: 'Requests', render: (row) => formatTokens(row.requests) },
                ]} />
            </div>
          ) : null}
        </div>
      )}
    </Section>
  );
}
