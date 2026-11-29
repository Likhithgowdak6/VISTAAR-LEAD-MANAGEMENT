import { type FormEvent, useEffect, useMemo, useState } from 'react';

import {
  type AuditEntry,
  changeWorkspacePlan,
  getWorkspace,
  type Interval,
  type LimitKey,
  listPlans,
  newIdempotencyKey,
  type PaymentMode,
  type PaymentRow,
  type PlanKey,
  type PlanRow,
  previewWorkspaceFeatures,
  recordPayment,
  saveWorkspaceFeatures,
  setWorkspaceLimits,
  supportView,
  type WorkspaceDetail,
} from '../../api/platform';
import { useAuth } from '../../auth/AuthContext';
import { FEATURE_CATALOG } from '../../lib/featureCatalog';
import { errorMessage } from '../types';
import AccessEditor from './AccessEditor';
import {
  Link,
} from './router';
import {
  useRouter,
} from './routing';
import {
  AttentionPills,
  Dialog,
  EmptyState,
  ErrorState,
  LoadingRows,
  Notice,
  Pill,
  PlanBadge,
  Section,
  SubscriptionBadge,
  UsageMeter,
} from './ui';
import {
  btnPrimary,
  btnSecondary,
  card,
  cx,
  formatCount,
  formatDate,
  formatDateTime,
  formatPaise,
  headingText,
  inputBase,
  labelText,
  mutedText,
  relativeTime,
  roleLabel,
  useLoad,
} from './kit';

const LABELS = new Map<string, string>(FEATURE_CATALOG.features.map((f) => [f.key, f.label]));
const REQUIRES = new Map<string, readonly string[]>(FEATURE_CATALOG.features.map((f) => [f.key, f.requires]));
const CORE = new Set<string>(FEATURE_CATALOG.features.filter((f) => f.core).map((f) => f.key));
const PLAN_KEYS: PlanKey[] = ['basic', 'mid', 'max'];
const MODES: { value: PaymentMode; label: string }[] = [
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'upi', label: 'UPI' },
  { value: 'cash', label: 'Cash' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'card', label: 'Card' },
  { value: 'other', label: 'Other' },
];
const LIMIT_LABELS: Record<LimitKey, string> = { users: 'Seats', whatsappAccounts: 'WhatsApp numbers', aiRequests: 'AI requests / month' };

/** Which features a workspace would have on a plan, honouring its overrides and dependencies. */
const featuresOn = (plan: PlanRow | undefined, overrides: Record<string, string>) => {
  const on = new Set<string>();
  for (const f of FEATURE_CATALOG.features) {
    const o = overrides[f.key];
    if (CORE.has(f.key) || o === 'unlock' || (o !== 'lock' && plan?.features.includes(f.key))) on.add(f.key);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const key of [...on]) {
      if ((REQUIRES.get(key) ?? []).some((parent) => !on.has(parent))) {
        on.delete(key);
        changed = true;
      }
    }
  }
  return on;
};

/** YYYY-MM-DD in the browser's own calendar - toISOString() would step back a day east of UTC. */
const localDate = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const addPeriod = (from: string | null, interval: Interval) => {
  const base = from && new Date(`${from}T00:00:00`) > new Date() ? new Date(`${from}T00:00:00`) : new Date();
  if (interval === 'yearly') base.setFullYear(base.getFullYear() + 1);
  else base.setMonth(base.getMonth() + 1);
  return localDate(base);
};

// --------------------------------------------------------------------------------------------
// Renewal: manual payment confirmation, retry-safe
// --------------------------------------------------------------------------------------------

export function RenewalForm({ detail, plans, onRecorded }: { detail: WorkspaceDetail; plans: PlanRow[]; onRecorded: () => void }) {
  const { authedRequest } = useAuth();
  const row = detail.workspace;
  const initialPlan = (detail.planRequest?.plan ?? (PLAN_KEYS.includes(row.plan as PlanKey) ? row.plan : 'basic')) as PlanKey;
  const initialInterval: Interval = detail.planRequest?.interval ?? row.interval ?? 'monthly';
  const priceFor = (plan: PlanKey, interval: Interval) => {
    const p = plans.find((entry) => entry.key === plan)?.prices;
    const paise = interval === 'yearly' ? p?.yearlyPaise : p?.monthlyPaise;
    return typeof paise === 'number' ? (paise / 100).toFixed(0) : '';
  };
  const [form, setForm] = useState(() => ({
    plan: initialPlan,
    interval: initialInterval,
    paidThrough: addPeriod(row.paidThrough, initialInterval),
    amount: priceFor(initialPlan, initialInterval),
    mode: 'bank_transfer' as PaymentMode,
    reference: '',
    confirmed: false,
  }));
  // ONE KEY PER ATTEMPT. Kept across a retry or a double click so the server answers with the
  // first receipt; replaced the moment any value changes, because that is a different payment.
  const [key, setKey] = useState(newIdempotencyKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ payment: PaymentRow; replayed: boolean } | null>(null);

  const update = <K extends keyof typeof form>(name: K, value: (typeof form)[K]) => {
    setForm((current) => {
      const next = { ...current, [name]: value };
      if (name === 'plan' || name === 'interval') {
        next.amount = priceFor(next.plan, next.interval) || current.amount;
        next.paidThrough = addPeriod(row.paidThrough, next.interval);
      }
      return next;
    });
    if (name !== 'confirmed') setKey(newIdempotencyKey());
    setReceipt(null);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await authedRequest((token) => recordPayment(token, row.id, {
        idempotencyKey: key, plan: form.plan, interval: form.interval, paidThrough: form.paidThrough,
        amount: form.amount, mode: form.mode, reference: form.reference,
      }));
      if (result.data) setReceipt(result.data);
      onRecorded();
    } catch (err) {
      setError(errorMessage(err, 'The payment was not recorded. You can safely try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3" aria-label="Record a confirmed payment">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className="space-y-1"><span className={labelText}>Plan</span>
          <select className={inputBase} value={form.plan} onChange={(e) => update('plan', e.target.value as PlanKey)}>
            {plans.map((plan) => <option key={plan.key} value={plan.key}>{plan.name}</option>)}
          </select>
        </label>
        <label className="space-y-1"><span className={labelText}>Billing cycle</span>
          <select className={inputBase} value={form.interval} onChange={(e) => update('interval', e.target.value as Interval)}>
            <option value="monthly">Monthly</option>
            <option value="yearly">Yearly</option>
          </select>
        </label>
        <label className="space-y-1"><span className={labelText}>Paid through (last day)</span>
          <input className={inputBase} type="date" required value={form.paidThrough} min={localDate(new Date())} onChange={(e) => update('paidThrough', e.target.value)} />
        </label>
        <label className="space-y-1"><span className={labelText}>Amount received (₹)</span>
          <input className={inputBase} inputMode="decimal" required pattern="[0-9]{1,8}(\.[0-9]{1,2})?" value={form.amount} onChange={(e) => update('amount', e.target.value)} placeholder="24999" />
        </label>
        <label className="space-y-1"><span className={labelText}>How it was paid</span>
          <select className={inputBase} value={form.mode} onChange={(e) => update('mode', e.target.value as PaymentMode)}>
            {MODES.map((mode) => <option key={mode.value} value={mode.value}>{mode.label}</option>)}
          </select>
        </label>
        <label className="space-y-1"><span className={labelText}>Reference (UTR, cheque no.)</span>
          <input className={inputBase} maxLength={120} value={form.reference} onChange={(e) => update('reference', e.target.value)} placeholder="Optional" />
        </label>
      </div>
      <label className="flex cursor-pointer items-start gap-2 rounded-xl bg-slate-50 p-3 text-sm text-slate-800 dark:bg-slate-800/60 dark:text-slate-200">
        <input type="checkbox" required className="mt-0.5 h-4 w-4 accent-blue-700" checked={form.confirmed} onChange={(e) => update('confirmed', e.target.checked)} />
        <span>I have confirmed this money arrived. Recording it extends access to {formatDate(form.paidThrough)} and writes a permanent payment record.</span>
      </label>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {receipt ? (
        <Notice tone="good">
          {receipt.replayed ? 'Already recorded - this is the receipt from the first time. Nothing was added. ' : 'Recorded. '}
          Receipt <strong className="font-mono">{receipt.payment.receiptNumber}</strong> · {formatPaise(receipt.payment.amountPaise, true)} · paid through {formatDate(receipt.payment.paidThrough)}.
        </Notice>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={btnPrimary} disabled={busy || !form.confirmed}>{busy ? 'Recording…' : 'Record payment'}</button>
        {receipt ? <button type="button" className={btnSecondary} onClick={() => { setKey(newIdempotencyKey()); setReceipt(null); setForm((f) => ({ ...f, confirmed: false })); }}>Record another payment</button> : null}
      </div>
    </form>
  );
}

// --------------------------------------------------------------------------------------------
// Plan and limits
// --------------------------------------------------------------------------------------------

function PlanAndLimits({ detail, plans, onChanged }: { detail: WorkspaceDetail; plans: PlanRow[]; onChanged: () => void }) {
  const { authedRequest } = useAuth();
  const row = detail.workspace;
  const [target, setTarget] = useState<PlanKey>((PLAN_KEYS.includes(row.plan as PlanKey) ? row.plan : 'basic') as PlanKey);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const overrides = useMemo(
    () => Object.fromEntries(detail.features.filter((f) => f.workspaceOverride !== 'inherit').map((f) => [f.key, f.workspaceOverride])),
    [detail.features],
  );
  const before = new Set(detail.features.filter((f) => f.enabled).map((f) => f.key));
  const after = featuresOn(plans.find((plan) => plan.key === target), overrides);
  const gained = [...after].filter((key) => !before.has(key));
  const lost = [...before].filter((key) => !after.has(key));

  const [limits, setLimits] = useState<Record<LimitKey, string>>(() => ({
    users: detail.limitOverrides.users ? String(detail.limitOverrides.users) : '',
    whatsappAccounts: detail.limitOverrides.whatsappAccounts ? String(detail.limitOverrides.whatsappAccounts) : '',
    aiRequests: detail.limitOverrides.aiRequests ? String(detail.limitOverrides.aiRequests) : '',
  }));

  const changePlan = async () => {
    setBusy(true);
    setError(null);
    try {
      await authedRequest((token) => changeWorkspacePlan(token, row.id, target));
      setConfirming(false);
      setNotice(`Moved to ${plans.find((p) => p.key === target)?.name}.`);
      onChanged();
    } catch (err) {
      setError(errorMessage(err, 'Could not change the plan.'));
    } finally {
      setBusy(false);
    }
  };

  const saveLimits = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, v.trim() ? Number(v) : null]));
      await authedRequest((token) => setWorkspaceLimits(token, row.id, body));
      setNotice('Limits saved.');
      onChanged();
    } catch (err) {
      setError(errorMessage(err, 'Could not save limits.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {notice ? <Notice tone="good">{notice}</Notice> : null}
      {error && !confirming ? <Notice tone="danger">{error}</Notice> : null}
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1"><span className={labelText}>Plan</span>
          <select className={cx(inputBase, 'w-48')} value={target} onChange={(e) => setTarget(e.target.value as PlanKey)}>
            {plans.map((plan) => <option key={plan.key} value={plan.key}>{plan.name}</option>)}
          </select>
        </label>
        <button type="button" className={btnSecondary} disabled={target === row.plan} onClick={() => setConfirming(true)}>
          {row.legacyPlan ? 'Move off legacy plan…' : 'Change plan…'}
        </button>
        <p className={cx('basis-full', mutedText)}>Changing the plan does not touch the paid-through date. Use Record payment for a paid upgrade.</p>
      </div>

      <form onSubmit={saveLimits} className="space-y-3" aria-label="Workspace limits">
        <div className="grid gap-3 sm:grid-cols-3">
          {(Object.keys(LIMIT_LABELS) as LimitKey[]).map((key) => (
            <label key={key} className="space-y-1">
              <span className={labelText}>{LIMIT_LABELS[key]}</span>
              <input className={inputBase} inputMode="numeric" pattern="[0-9]*" value={limits[key]}
                onChange={(e) => setLimits((current) => ({ ...current, [key]: e.target.value }))}
                placeholder={detail.planLimits?.[key] ? `Plan: ${formatCount(detail.planLimits[key] as number)}` : `Current: ${formatCount(row.limits[key] as number)}`} />
            </label>
          ))}
        </div>
        <p className="text-xs text-slate-600 dark:text-slate-400">Leave a box empty to use the plan&apos;s allowance. A value here is this workspace&apos;s own adjustment and survives plan edits.</p>
        <button type="submit" className={btnSecondary} disabled={busy}>{busy ? 'Saving…' : 'Save limits'}</button>
      </form>

      {confirming ? (
        <Dialog
          title={`Move ${row.name} to ${plans.find((p) => p.key === target)?.name}?`}
          onClose={() => setConfirming(false)}
          footer={(
            <>
              <button type="button" className={btnSecondary} onClick={() => setConfirming(false)} disabled={busy}>Cancel</button>
              <button type="button" className={btnPrimary} onClick={() => void changePlan()} disabled={busy}>{busy ? 'Moving…' : 'Change plan'}</button>
            </>
          )}
        >
          <div className="space-y-3 text-sm">
            {error ? <Notice tone="danger">{error}</Notice> : null}
            {gained.length ? <p><strong className="text-green-800 dark:text-green-300">Gains:</strong> {gained.map((k) => LABELS.get(k)).join(', ')}</p> : null}
            {lost.length ? <p><strong className="text-red-700 dark:text-red-300">Loses:</strong> {lost.map((k) => LABELS.get(k)).join(', ')}</p> : null}
            {!gained.length && !lost.length ? <p className={mutedText}>No feature changes - this workspace&apos;s overrides already decide the same set.</p> : null}
            <p className={mutedText}>
              Nothing is deleted. Invoices, payments, conversations and team members stay; locked features stop new use straight away and come back as they were on an upgrade.
            </p>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}

// --------------------------------------------------------------------------------------------
// Support view
// --------------------------------------------------------------------------------------------

function SupportView({ detail }: { detail: WorkspaceDetail }) {
  const { authedRequest } = useAuth();
  const [resource, setResource] = useState<'leads' | 'conversations' | 'billing'>('leads');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Awaited<ReturnType<typeof supportView>>['data'] | null>(null);

  const open = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await authedRequest((token) => supportView(token, detail.workspace.id, resource, reason.trim()));
      setResult(response.data ?? null);
    } catch (err) {
      setError(errorMessage(err, 'Could not open the support view.'));
    } finally {
      setBusy(false);
    }
  };

  const columns: { key: string; label: string; format?: (v: unknown) => string }[] = resource === 'billing'
    ? [{ key: 'invoiceNumber', label: 'Invoice' }, { key: 'client', label: 'Client' }, { key: 'status', label: 'Status' },
        { key: 'totalPaise', label: 'Total', format: (v) => formatPaise(v as number, true) },
        { key: 'amountPaidPaise', label: 'Paid', format: (v) => formatPaise(v as number, true) },
        { key: 'issuedAt', label: 'Date', format: (v) => formatDate(v as string) }]
    : [{ key: 'name', label: 'Lead' }, { key: 'channel', label: 'Channel' }, { key: 'stage', label: 'Stage' },
        ...(resource === 'conversations' ? [{ key: 'preview', label: 'Last message' }] : []),
        { key: 'lastMessageAt', label: 'Last message at', format: (v: unknown) => formatDateTime(v as string) }];

  return (
    <div className="space-y-3">
      <form onSubmit={open} className="grid gap-3 sm:grid-cols-[12rem_1fr_auto] sm:items-end">
        <label className="space-y-1"><span className={labelText}>Records</span>
          <select className={inputBase} value={resource} onChange={(e) => { setResource(e.target.value as typeof resource); setResult(null); }}>
            <option value="leads">Leads</option>
            <option value="conversations">Conversations</option>
            <option value="billing">Billing</option>
          </select>
        </label>
        <label className="space-y-1"><span className={labelText}>Why are you opening customer records?</span>
          <input className={inputBase} required minLength={8} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Owner reported a missing enquiry from 12 March" />
        </label>
        <button type="submit" className={btnSecondary} disabled={busy || reason.trim().length < 8}>{busy ? 'Opening…' : 'Open read-only view'}</button>
      </form>
      <p className="text-xs text-slate-600 dark:text-slate-400">Every opening is logged with your name, the time and this reason, and shown on this page.</p>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {result ? (
        <div className="space-y-2 rounded-xl border-2 border-amber-400/70 p-3 dark:border-amber-500/50">
          <p role="status" className="flex flex-wrap items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-200">
            <Pill tone="warn">Read-only</Pill> Viewing {result.workspace.name}&apos;s {result.resource} · access logged
          </p>
          {result.items.length === 0 ? <p className={mutedText}>No records.</p> : (
            <div className="max-h-[50vh] overflow-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="sticky top-0 bg-white dark:bg-slate-900">
                  <tr className="text-left text-xs uppercase tracking-wide text-slate-600 dark:text-slate-400">
                    {columns.map((c) => <th key={c.key} scope="col" className="py-2 pr-3">{c.label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {result.items.map((item) => (
                    <tr key={String(item.id)} className="border-t border-slate-200 dark:border-slate-800">
                      {columns.map((c) => <td key={c.key} className="max-w-[18rem] truncate py-2 pr-3">{c.format ? c.format(item[c.key]) : (item[c.key] ?? '—')}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}
      {detail.supportAccess.length ? (
        <div>
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">Recent support access</h3>
          <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300">
            {detail.supportAccess.map((entry, index) => (
              <li key={index}>{formatDateTime(entry.at)} · {entry.actor} opened {entry.resource} - &ldquo;{entry.reason}&rdquo;</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export const AuditList = ({ entries }: { entries: AuditEntry[] }) =>
  entries.length === 0 ? <p className={mutedText}>No admin changes yet.</p> : (
    <ul className="divide-y divide-slate-200 dark:divide-slate-800">
      {entries.map((entry) => (
        <li key={entry.id} className="py-2.5">
          <details className="group">
            <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 rounded-lg">
              <span className="min-w-0">
                <span className={cx('block text-sm font-medium', headingText)}>{entry.summary || entry.action}</span>
                <span className="text-xs text-slate-600 dark:text-slate-400">{entry.actor} · {formatDateTime(entry.at)}</span>
              </span>
              <span className="text-xs font-semibold text-blue-700 group-open:hidden dark:text-blue-300">Show before / after</span>
            </summary>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {(['before', 'after'] as const).map((side) => (
                <div key={side}>
                  <p className="text-xs font-semibold uppercase text-slate-500">{side}</p>
                  <pre className="mt-1 max-h-48 overflow-auto rounded-lg bg-slate-50 p-2 text-[11px] leading-relaxed text-slate-800 dark:bg-slate-950 dark:text-slate-200">{JSON.stringify(entry[side], null, 2)}</pre>
                </div>
              ))}
            </div>
          </details>
        </li>
      ))}
    </ul>
  );

// --------------------------------------------------------------------------------------------
// Page
// --------------------------------------------------------------------------------------------

const SECTIONS = [
  { id: 'subscription', label: 'Subscription' },
  { id: 'plan', label: 'Plan & limits' },
  { id: 'access', label: 'Feature access' },
  { id: 'team', label: 'Team' },
  { id: 'channels', label: 'Channels' },
  { id: 'support', label: 'Support view' },
  { id: 'activity', label: 'Activity' },
];

export default function WorkspaceDetailView({ id }: { id: string }) {
  const { authedRequest } = useAuth();
  const { data, error, loading, reload } = useLoad<WorkspaceDetail>((token) => getWorkspace(token, id), [id]);
  const plansLoad = useLoad((token) => listPlans(token), []);
  const plans = plansLoad.data?.plans ?? [];
  const { route } = useRouter();
  // Both loads, so the sections above the target have their final height before scrolling.
  const loaded = Boolean(data) && plans.length > 0;

  // A link such as a renewal row lands on #subscription: scroll there once the page has content.
  useEffect(() => {
    if (!loaded || !route.hash) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    document.getElementById(route.hash)?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  }, [loaded, route.hash]);

  if (error && !data) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return <div className={cx(card, 'p-4')}><LoadingRows rows={8} /></div>;
  const row = data.workspace;

  return (
    <div className="space-y-4">
      <nav aria-label="Breadcrumb" className="text-sm">
        <Link to="/platform/workspaces" className="rounded-md font-semibold text-blue-700 hover:underline dark:text-blue-300">Workspaces</Link>
        <span className="mx-1.5 text-slate-400" aria-hidden="true">/</span>
        <span className="text-slate-600 dark:text-slate-400">{row.slug}</span>
      </nav>

      <header className={cx(card, 'space-y-4 p-4 sm:p-5')}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 id="platform-main-heading" tabIndex={-1} className={cx('break-words text-2xl font-semibold tracking-tight outline-none', headingText)}>{row.name}</h1>
            <p className={mutedText}>{row.slug} · {data.industry || 'Industry not set'} · {data.timezone} · created {formatDate(row.createdAt)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <PlanBadge plan={row.plan} name={row.planName} />
            <SubscriptionBadge status={row.subscriptionStatus} expiringSoon={row.expiringSoon} daysLeft={row.daysLeft} />
            {row.workspaceStatus !== 'active' ? <Pill tone="danger">Workspace {row.workspaceStatus}</Pill> : null}
          </div>
        </div>
        {row.legacyPlan ? (
          <Notice tone="info">On the legacy &ldquo;{row.plan}&rdquo; plan: keeps every feature until it is moved to Basic, Mid or Max, here or through the migration on the Plans page.</Notice>
        ) : null}
        {row.attention.length ? <AttentionPills items={row.attention} /> : null}
        <div className="grid gap-4 sm:grid-cols-3">
          <UsageMeter label="Seats" used={row.seatsUsed} limit={row.limits.users ?? null} />
          <UsageMeter label="WhatsApp numbers" used={row.whatsappAccounts} limit={row.limits.whatsappAccounts ?? null} />
          <UsageMeter label="AI requests this month" used={row.aiUsed} limit={row.limits.aiRequests ?? null} />
        </div>
        <nav aria-label="On this page" className="-mx-1 flex gap-1 overflow-x-auto pb-1">
          {SECTIONS.map((section) => (
            <a key={section.id} href={`#${section.id}`} className="shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:text-slate-300 dark:hover:bg-slate-800">
              {section.label}
            </a>
          ))}
        </nav>
      </header>

      {loading ? <p className="sr-only" role="status">Refreshing…</p> : null}

      <Section id="subscription" title="Subscription and renewals" description="Manual payment confirmation. Recording is safe to retry; the history below can never be edited.">
        <div className="mb-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div><p className={labelText}>Paid through</p><p className={headingText}>{formatDate(row.paidThrough)}</p></div>
          <div><p className={labelText}>Cycle</p><p className={headingText}>{row.interval ? (row.interval === 'yearly' ? 'Yearly' : 'Monthly') : '—'}</p></div>
          <div><p className={labelText}>Last amount</p><p className={headingText}>{formatPaise(row.amountPaise, true)}</p></div>
          <div><p className={labelText}>Last activity</p><p className={headingText}>{relativeTime(row.lastActivityAt)}</p></div>
        </div>
        {data.planRequest ? (
          <div className="mb-4"><Notice tone="info">Requested <strong>{plans.find((p) => p.key === data.planRequest?.plan)?.name ?? data.planRequest.plan}</strong> ({data.planRequest.interval}) on {formatDate(data.planRequest.requestedAt)}. The form below is prefilled with it; the request clears once its payment is recorded.</Notice></div>
        ) : null}
        {plans.length ? <RenewalForm key={row.id} detail={data} plans={plans} onRecorded={reload} /> : <LoadingRows rows={2} />}
        <h3 className="mb-2 mt-6 text-sm font-semibold text-slate-900 dark:text-slate-100">Payment history</h3>
        {data.payments.length === 0 ? <p className={mutedText}>No payments recorded in this dashboard yet.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead><tr className="text-left text-xs uppercase tracking-wide text-slate-600 dark:text-slate-400">
                {['Receipt', 'Recorded', 'Plan', 'Amount', 'Paid via', 'Paid through', 'By'].map((h) => <th key={h} scope="col" className="py-2 pr-3">{h}</th>)}
              </tr></thead>
              <tbody>
                {data.payments.map((payment) => (
                  <tr key={payment.id} className="border-t border-slate-200 dark:border-slate-800">
                    <td className="py-2 pr-3 font-mono text-xs">{payment.receiptNumber}</td>
                    <td className="py-2 pr-3">{formatDateTime(payment.recordedAt)}</td>
                    <td className="py-2 pr-3"><PlanBadge plan={payment.plan} /> <span className="text-xs text-slate-600 dark:text-slate-400">{payment.interval}</span></td>
                    <td className="py-2 pr-3 tabular-nums">{formatPaise(payment.amountPaise, true)}</td>
                    <td className="py-2 pr-3">{MODES.find((m) => m.value === payment.mode)?.label ?? payment.mode}{payment.reference ? <span className="block text-xs text-slate-600 dark:text-slate-400">{payment.reference}</span> : null}</td>
                    <td className="py-2 pr-3">{formatDate(payment.paidThrough)}{payment.previousPaidThrough ? <span className="block text-xs text-slate-600 dark:text-slate-400">was {formatDate(payment.previousPaidThrough)}</span> : null}</td>
                    <td className="py-2 pr-3">{payment.recordedBy}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section id="plan" title="Plan and limits">
        {plans.length ? <PlanAndLimits key={row.id} detail={data} plans={plans} onChanged={reload} /> : <LoadingRows rows={2} />}
      </Section>

      <Section id="access" title="Feature access" description="Inherit follows the plan. Unlock adds a feature the plan lacks; Lock removes one it includes. A lock always wins over any person's own setting.">
        <AccessEditor
          key={`${row.id}-${row.plan}`}
          mode="workspace"
          rows={data.features}
          subjectName={row.name}
          onPreview={async (overrides) => (await authedRequest((token) => previewWorkspaceFeatures(token, row.id, overrides as never))).data!}
          onSave={async (overrides) => {
            const result = await authedRequest((token) => saveWorkspaceFeatures(token, row.id, overrides as never));
            reload();
            return result.data!.features;
          }}
        />
      </Section>

      <Section id="team" title="Team" description={`${row.seatsUsed} enabled${row.disabledUsers ? ` · ${row.disabledUsers} disabled` : ''}. Open a person to see their own access.`}>
        {data.team.length === 0 ? <EmptyState title="No team members" /> : (
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {data.team.map((user) => (
              <li key={user.id}>
                <Link to={`/platform/users/${user.id}`} className="flex cursor-pointer flex-wrap items-center justify-between gap-2 rounded-xl px-2 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/60">
                  <span className="min-w-0">
                    <span className={cx('block truncate text-sm font-semibold', headingText)}>{user.name || 'Unnamed'}</span>
                    <span className="block truncate text-xs text-slate-600 dark:text-slate-400">{user.email}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2 text-xs">
                    <Pill tone="neutral">{roleLabel(user.role)}</Pill>
                    {user.status !== 'active' ? <Pill tone="danger">Disabled</Pill> : null}
                    {user.overrideCount ? <Pill tone="info">{user.overrideCount} override{user.overrideCount === 1 ? '' : 's'}</Pill> : null}
                    <span className="text-slate-600 dark:text-slate-400">{relativeTime(user.lastLoginAt)}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="channels" title="Channels and health">
        {data.channels.whatsapp.length + data.channels.instagram.length === 0 ? <p className={mutedText}>No channels connected.</p> : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {data.channels.whatsapp.map((account) => (
              <li key={account.id} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 dark:border-slate-800">
                <span className="min-w-0"><span className="block truncate text-sm font-semibold text-slate-900 dark:text-slate-100">{account.name || 'WhatsApp number'}</span><span className="text-xs text-slate-600 dark:text-slate-400">WhatsApp · {account.provider || 'baileys'}</span></span>
                <Pill tone={account.status === 'active' ? 'good' : ['disconnected', 'blocked'].includes(account.status) ? 'danger' : 'warn'}>{account.status}</Pill>
              </li>
            ))}
            {data.channels.instagram.map((account) => (
              <li key={account.id} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 dark:border-slate-800">
                <span className="min-w-0"><span className="block truncate text-sm font-semibold text-slate-900 dark:text-slate-100">@{account.username || 'instagram'}</span><span className="text-xs text-slate-600 dark:text-slate-400">Instagram</span></span>
                <Pill tone={account.status === 'active' ? 'good' : account.status === 'disconnected' || account.status === 'needs_attention' ? 'danger' : 'warn'}>{account.status.replace('_', ' ')}</Pill>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="support" title="Support view" description="Read-only. One workspace at a time. Aggregate pages never show customer records.">
        <SupportView detail={data} />
      </Section>

      <Section id="activity" title="Recent admin activity" description="Plan, limit, access and renewal changes, with who made them and what changed.">
        <AuditList entries={data.activity} />
      </Section>
    </div>
  );
}
