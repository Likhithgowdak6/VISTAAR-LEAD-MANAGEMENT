/**
 * Platform admin -> AI usage & credits -> one workspace.
 *
 * Tokens (input, output, total), managed vs customer-key usage, free credits granted and spent,
 * purchased credits, the balance and its ledger, verified top-ups, Vistaar's own managed cost
 * (labelled by where each number came from), and anything unresolved. Then the three operator
 * controls: grant free credits, correct a balance, and move the workspace onto or off credits.
 *
 * The key is described by provider, status and model only - not even its last four characters.
 *
 * Every grant and correction carries an idempotency key made when the dialog opens, so a double
 * click or a retried request is the same grant, not two. The server writes each to the ledger
 * and the platform audit log.
 */
import { type FormEvent, useState } from 'react';

import {
  adjustAiCredits,
  formatCredits,
  formatRupees,
  formatTokens,
  getPlatformAiWorkspace,
  grantAiCredits,
  MODE_LABELS,
  newRequestId,
  setAiMetering,
} from '../../api/aiCredits';
import { useAuth } from '../../auth/AuthContext';
import { errorMessage } from '../types';
import { AiTabs, DataTable, Figure, ManagedCostBlock } from './aiParts';
import { btnDanger, btnPrimary, btnSecondary, cx, formatDateTime, headingText, inputBase, labelText, mutedText, useLoad } from './kit';
import { Link } from './router';
import { Dialog, ErrorState, LoadingRows, Notice, Pill, Section } from './ui';

type Mode = 'grant' | 'adjust' | 'metering';

export default function AiWorkspaceView({ id }: { id: string }) {
  const detail = useLoad((token) => getPlatformAiWorkspace(token, id, {}), [id]);
  const [dialog, setDialog] = useState<Mode | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const data = detail.data;

  return (
    <div>
      <p className="mb-2 text-sm"><Link to="/admin/ai" className="text-blue-700 hover:underline dark:text-blue-300">← AI usage &amp; credits</Link></p>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className={cx('truncate text-xl font-semibold', headingText)}>{data?.name ?? 'Workspace'}</h1>
          {data ? (
            <p className={cx('mt-1 flex flex-wrap items-center gap-2', mutedText)}>
              <Pill tone={data.account.metering === 'credits' ? 'info' : 'neutral'}>
                {data.account.metering === 'credits' ? 'On credits' : 'Not on credits'}
              </Pill>
              <Pill tone="neutral">{MODE_LABELS[data.account.mode] ?? data.account.mode}</Pill>
              <Link to={`/admin/workspaces/${id}`} className="text-blue-700 hover:underline dark:text-blue-300">Workspace record</Link>
            </p>
          ) : null}
        </div>
        {data ? (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btnPrimary} onClick={() => setDialog('grant')}>Grant free credits</button>
            <button type="button" className={btnSecondary} onClick={() => setDialog('adjust')}>Correct balance</button>
            <button type="button" className={btnSecondary} onClick={() => setDialog('metering')}>
              {data.account.metering === 'credits' ? 'Take off credits' : 'Move to credits'}
            </button>
          </div>
        ) : null}
      </div>
      <AiTabs />

      {notice ? <div className="mb-4"><Notice tone="good">{notice}</Notice></div> : null}
      {detail.error ? <ErrorState message={detail.error} onRetry={detail.reload} /> : null}
      {!data ? <LoadingRows rows={5} /> : (
        <div className={cx('grid gap-4', detail.loading && 'opacity-60 transition-opacity')}>
          <div className="grid gap-4 lg:grid-cols-2">
            <Section title="Credits">
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <Figure label="Balance" value={formatTokens(data.account.balance)}
                  hint={`${formatTokens(data.account.free)} free · ${formatTokens(data.account.purchased)} purchased`} />
                <Figure label="Free granted" value={formatTokens(data.credits.freeGranted)} hint="Welcome and operator grants" />
                <Figure label="Free spent" value={formatTokens(data.credits.freeSpent)} />
                <Figure label="Purchased" value={formatTokens(data.credits.purchased)} hint="Verified top-ups" />
                <Figure label="Purchased spent" value={formatTokens(data.credits.purchasedSpent)} />
                <Figure label="Refunded or disputed" value={formatTokens(data.credits.refundedOrDisputed)} />
              </dl>
              <p className={cx('mt-3', mutedText)}>
                Automation limit: {data.account.automationLimit === null ? 'none' : formatCredits(data.account.automationLimit)} ·
                used this month {formatCredits(data.account.automationUsed)}
              </p>
            </Section>

            <Section title="API key and health">
              <dl className="grid grid-cols-2 gap-4">
                <Figure label="Customer key" value={data.key ? data.key.providerLabel : 'None'}
                  hint={data.key ? `${data.key.status === 'active' ? 'Working' : 'Rejected'} · model ${data.key.model}` : 'Runs on Aiware Credits only'} />
                <Figure label="Key last tested" value={<span className="text-sm">{formatDateTime(data.key?.lastTestedAt)}</span>}
                  hint={data.key?.lastErrorCode ? `Last error: ${data.key.lastErrorCode}` : undefined} />
                <Figure label="Unresolved holds" value={formatTokens(data.health.unresolvedReservations)}
                  hint={`${formatTokens(data.health.openActions)} actions running now`} />
                <Figure label="Requests without usage" value={formatTokens(data.health.missingUsageRequests)} />
              </dl>
            </Section>
          </div>

          <Section title="Tokens">
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
              <Figure label="Input tokens" value={formatTokens(data.usage.inputTokens)} />
              <Figure label="Output tokens" value={formatTokens(data.usage.outputTokens)} />
              <Figure label="Total tokens" value={formatTokens(data.usage.totalTokens)} />
              <Figure label="Requests" value={formatTokens(data.usage.requests)} />
              <Figure label="AI actions" value={formatTokens(data.usage.actions)} />
              <Figure label="Credits charged" value={formatTokens(data.usage.credits)} />
            </dl>
            <div className="mt-4">
              <DataTable caption="Managed and customer-key usage" rows={data.byMode} rowKey={(row) => row.billingMode} empty="No requests yet." minWidth={480}
                columns={[
                  { label: 'Mode', align: 'left', render: (row) => MODE_LABELS[row.billingMode] ?? row.billingMode },
                  { label: 'Requests', render: (row) => formatTokens(row.requests) },
                  { label: 'Input', render: (row) => formatTokens(row.inputTokens) },
                  { label: 'Output', render: (row) => formatTokens(row.outputTokens) },
                  { label: 'Total', render: (row) => formatTokens(row.totalTokens) },
                ]} />
            </div>
          </Section>

          <Section title="Aiware Os's provider cost for this workspace">
            <ManagedCostBlock cost={data.managedCost} />
          </Section>

          <Section title="By AI action">
            <DataTable caption="Usage by AI action" rows={data.byFeature} rowKey={(row) => row.feature} empty="No AI actions yet."
              columns={[
                { label: 'Action', align: 'left', render: (row) => row.label },
                { label: 'Actions', render: (row) => formatTokens(row.actions) },
                { label: 'Credits', render: (row) => formatTokens(row.credits) },
                { label: 'Requests', render: (row) => formatTokens(row.requests) },
                { label: 'Input', render: (row) => formatTokens(row.inputTokens) },
                { label: 'Output', render: (row) => formatTokens(row.outputTokens) },
              ]} />
          </Section>

          <div className="grid gap-4 xl:grid-cols-2">
            <Section title="Verified top-ups" description="Paid orders only, confirmed with Razorpay.">
              <DataTable caption="Verified top-ups" rows={data.topups} rowKey={(row) => row.id} empty="No credits bought yet." minWidth={520}
                columns={[
                  { label: 'Paid', align: 'left', render: (row) => formatDateTime(row.paidAt) },
                  { label: 'Pack', align: 'left', render: (row) => row.label },
                  { label: 'Credits', render: (row) => formatTokens(row.credits) },
                  { label: 'Amount', render: (row) => formatRupees(row.pricePaise) },
                  { label: 'Reversed', render: (row) => (row.creditsReversed ? formatTokens(row.creditsReversed) : '—') },
                ]} />
            </Section>
            <Section title="Ledger" description="The latest 100 entries, newest first. Holds and their releases are included.">
              <div className="max-h-[28rem] overflow-y-auto">
                <DataTable caption="Credit ledger" rows={data.ledger} rowKey={(row) => row.id} empty="No ledger entries." minWidth={520}
                  columns={[
                    { label: 'When', align: 'left', render: (row) => formatDateTime(row.createdAt) },
                    { label: 'Entry', align: 'left', render: (row) => (
                      <span className="whitespace-normal">{row.featureLabel ? `${row.label} · ${row.featureLabel}` : row.label}
                        {row.note ? <span className="block text-xs text-slate-600 dark:text-slate-400">{row.note}</span> : null}</span>
                    ) },
                    // Holds move the balance; a charge confirms its hold and moves nothing itself.
                    { label: 'Credits', render: (row) => (row.type === 'charge'
                      ? <span className="text-slate-600 dark:text-slate-400">{row.charged ?? 0} from hold</span>
                      : `${row.credits > 0 ? '+' : ''}${row.credits}`) },
                    { label: 'Balance after', render: (row) => (typeof row.balanceAfter === 'number' ? formatTokens(row.balanceAfter) : '—') },
                  ]} />
              </div>
            </Section>
          </div>
        </div>
      )}

      {dialog && data ? (
        <CreditDialog mode={dialog} workspaceId={id} workspaceName={data.name} metering={data.account.metering}
          balance={data.account.balance} aiMode={data.account.mode}
          onClose={() => setDialog(null)}
          onDone={(message) => { setDialog(null); setNotice(message); detail.reload(); }} />
      ) : null}
    </div>
  );
}

function CreditDialog({ mode, workspaceId, workspaceName, metering, balance, aiMode, onClose, onDone }: {
  mode: Mode; workspaceId: string; workspaceName: string; metering: string; balance: number; aiMode: string;
  onClose: () => void; onDone: (message: string) => void;
}) {
  const { authedRequest } = useAuth();
  // Made once per dialog: a retry of this same form is the same grant.
  const [idempotencyKey] = useState(() => newRequestId('opg'));
  const [credits, setCredits] = useState('');
  const [bucket, setBucket] = useState<'free' | 'purchased'>('free');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    setError(null);
    if (mode === 'metering') {
      setBusy(true);
      try {
        const next = metering === 'credits' ? 'legacy' : 'credits';
        await authedRequest((token) => setAiMetering(token, workspaceId, next));
        onDone(next === 'credits' ? `${workspaceName} now spends AI credits.` : `${workspaceName} no longer spends AI credits.`);
      } catch (failure) {
        setError(errorMessage(failure, 'Could not change metering.'));
      } finally {
        setBusy(false);
      }
      return;
    }
    const amount = Number(credits);
    if (!Number.isInteger(amount) || amount === 0 || (mode === 'grant' && amount < 0)) {
      setError(mode === 'grant' ? 'Enter a whole number of credits above zero.' : 'Enter a whole number, positive to add or negative to remove.');
      return;
    }
    if (reason.trim().length < 3) {
      setError('Say why, in a few words. It goes into the ledger and the audit log.');
      return;
    }
    setBusy(true);
    try {
      const result = mode === 'grant'
        ? await authedRequest((token) => grantAiCredits(token, workspaceId, { credits: amount, reason: reason.trim(), idempotencyKey }))
        : await authedRequest((token) => adjustAiCredits(token, workspaceId, { credits: amount, bucket, reason: reason.trim(), idempotencyKey }));
      const replayed = result.data?.replayed;
      onDone(replayed
        ? 'That was already applied; nothing was added twice.'
        : mode === 'grant'
          ? `Granted ${formatCredits(amount)} to ${workspaceName}.`
          : `Corrected ${workspaceName}'s ${bucket} credits by ${amount > 0 ? '+' : ''}${amount}.`);
    } catch (failure) {
      setError(errorMessage(failure, 'Could not apply the change.'));
    } finally {
      setBusy(false);
    }
  };

  const title = mode === 'grant' ? `Grant free credits to ${workspaceName}`
    : mode === 'adjust' ? `Correct ${workspaceName}'s balance`
      : metering === 'credits' ? `Take ${workspaceName} off credits?` : `Move ${workspaceName} onto credits?`;

  return (
    <Dialog title={title} onClose={onClose}
      footer={(
        <>
          <button type="button" className={btnSecondary} onClick={onClose}>Cancel</button>
          <button type="button" className={mode === 'metering' && metering === 'credits' ? btnDanger : btnPrimary} disabled={busy} onClick={() => void submit()}>
            {busy ? 'Saving…' : mode === 'grant' ? 'Grant credits' : mode === 'adjust' ? 'Apply correction' : 'Confirm'}
          </button>
        </>
      )}>
      {mode === 'metering' ? (
        <div className="space-y-3 text-sm text-slate-700 dark:text-slate-300">
          {metering === 'credits' ? (
            <p>AI for this workspace will stop spending credits and run unmetered on Aiware Os's key. The balance is kept and comes back if you move it onto credits again.</p>
          ) : (
            <p>From the next AI request this workspace spends credits. Nothing is granted by this; its balance is what it is now. Grant credits separately if that was agreed.</p>
          )}
          {metering !== 'credits' && aiMode === 'managed' && balance <= 0 ? (
            <Notice tone="warn">
              {workspaceName} has <strong>no credits</strong>. Its AI replies, follow-ups and drafts pause at the next request until
              credits are granted or bought, or it connects its own API key. Grant credits first, or tell the customer.
            </Notice>
          ) : null}
          {error ? <Notice tone="danger">{error}</Notice> : null}
        </div>
      ) : (
        <form className="space-y-3" onSubmit={(event) => void submit(event)}>
          <label className="block space-y-1">
            <span className={labelText}>{mode === 'grant' ? 'Credits to grant' : 'Credits (+ adds, − removes)'}</span>
            <input className={inputBase} inputMode="numeric" value={credits} autoFocus
              onChange={(event) => setCredits(event.target.value.replace(mode === 'grant' ? /[^0-9]/g : /[^0-9-]/g, ''))} />
          </label>
          {mode === 'adjust' ? (
            <label className="block space-y-1">
              <span className={labelText}>Which credits</span>
              <select className={inputBase} value={bucket} onChange={(event) => setBucket(event.target.value as 'free' | 'purchased')}>
                <option value="free">Free credits</option>
                <option value="purchased">Purchased credits</option>
              </select>
            </label>
          ) : null}
          <label className="block space-y-1">
            <span className={labelText}>Reason</span>
            <input className={inputBase} value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)}
              placeholder={mode === 'grant' ? 'e.g. Agreed launch credit for migration' : 'e.g. Correct a double charge on 2 Dec'} />
          </label>
          <p className={mutedText}>
            {mode === 'grant'
              ? 'Free credits only: this is not a purchase and creates no invoice.'
              : 'For fixing a mistake. It moves no money, and free credits cannot go below zero.'}
            {' '}It is written to the workspace's ledger and the platform audit log.
          </p>
          {error ? <Notice tone="danger">{error}</Notice> : null}
        </form>
      )}
    </Dialog>
  );
}
