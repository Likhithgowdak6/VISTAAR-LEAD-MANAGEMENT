/**
 * Plans: the comparison matrix IS the editor. Toggle a cell, change a price or an allowance, and
 * that plan gets a draft. Nothing is saved until its impact has been previewed - which workspaces
 * gain or lose each feature, and which keep their access because of a workspace override.
 */
import { Fragment, useEffect, useMemo, useState } from 'react';

import {
  applyMigration,
  type CatalogFeature,
  getMigration,
  type LimitKey,
  listPlans,
  type MigrationPlan,
  type PlanImpact,
  type PlanKey,
  type PlanRow,
  previewPlan,
  savePlan,
} from '../../api/platform';
import { useAuth } from '../../auth/AuthContext';
import { errorMessage } from '../types';
import {
  Link,
} from './router';
import {
  Dialog,
  ErrorState,
  LoadingRows,
  Notice,
  Pill,
  PlanBadge,
  Section,
} from './ui';
import {
  btnPrimary,
  btnSecondary,
  card,
  cx,
  focusRing,
  formatCount,
  formatDate,
  formatPaise,
  headingText,
  inputBase,
  mutedText,
  useLoad,
} from './kit';

type Draft = Pick<PlanRow, 'name' | 'tagline' | 'features' | 'limits' | 'prices'>;
const LIMITS: { key: LimitKey; label: string }[] = [
  { key: 'users', label: 'Seats' },
  { key: 'whatsappAccounts', label: 'WhatsApp numbers' },
  { key: 'aiRequests', label: 'AI requests / month' },
];
const GROUP_ORDER = ['Core CRM', 'Messaging', 'AI', 'Workspace', 'Growth', 'Venue', 'Revenue', 'Reporting'];

const toDraft = (plan: PlanRow): Draft => ({
  name: plan.name, tagline: plan.tagline, features: [...plan.features], limits: { ...plan.limits }, prices: { ...plan.prices },
});
const same = (a: Draft, b: Draft) =>
  a.name === b.name && a.tagline === b.tagline && a.features.length === b.features.length && a.features.every((f) => b.features.includes(f))
  && LIMITS.every(({ key }) => a.limits[key] === b.limits[key])
  && a.prices.monthlyPaise === b.prices.monthlyPaise && a.prices.yearlyPaise === b.prices.yearlyPaise;

const rupeesToPaise = (value: string) => (value.trim() === '' ? null : Math.round(Number(value) * 100));
const paiseToRupees = (value: number | null) => (value === null ? '' : String(value / 100));

const Check = ({ on }: { on: boolean }) => (on ? (
  <svg viewBox="0 0 24 24" aria-hidden="true" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
) : (
  <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M7 12h10" /></svg>
));

function ImpactDialog({ plan, draft, onClose, onSaved }: { plan: PlanRow; draft: Draft; onClose: () => void; onSaved: (message: string) => void }) {
  const { authedRequest } = useAuth();
  const [impact, setImpact] = useState<PlanImpact | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const body = { ...draft, expectedRevision: plan.revision };

  // Previewed once, on open: the dialog is a snapshot of exactly the draft being saved.
  useEffect(() => {
    authedRequest((token) => previewPlan(token, plan.key, body))
      .then((result) => setImpact(result.data ?? null))
      .catch((err: unknown) => setError(errorMessage(err, 'Could not preview this plan change.')));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const result = await authedRequest((token) => savePlan(token, plan.key, body));
      onSaved(`${draft.name} saved.${result.data?.workspacesWithNewLimits ? ` ${result.data.workspacesWithNewLimits} workspace(s) got the new limits.` : ''}`);
    } catch (err) {
      setError(errorMessage(err, 'Could not save. Nothing was changed.'));
    } finally {
      setSaving(false);
    }
  };

  const names = (list: { id: string; name: string }[]) => (
    <span className="flex flex-wrap gap-1">
      {list.slice(0, 12).map((w) => <Link key={w.id} to={`/platform/workspaces/${w.id}`} className="rounded-md text-xs font-medium text-blue-700 underline-offset-2 hover:underline dark:text-blue-300">{w.name}</Link>)}
      {list.length > 12 ? <span className="text-xs text-slate-600">+{list.length - 12} more</span> : null}
    </span>
  );

  return (
    <Dialog
      title={`Impact of saving ${draft.name}`}
      onClose={() => (saving ? undefined : onClose())}
      wide
      footer={(
        <>
          <button type="button" className={btnSecondary} onClick={onClose} disabled={saving}>Back to editing</button>
          <button type="button" className={btnPrimary} onClick={() => void save()} disabled={saving || !impact}>{saving ? 'Saving…' : `Save ${draft.name}`}</button>
        </>
      )}
    >
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {!impact && !error ? <LoadingRows rows={4} /> : null}
      {impact ? (
        <div className="space-y-4 text-sm">
          <p className={mutedText}>{formatCount(impact.workspaces)} workspace{impact.workspaces === 1 ? '' : 's'} on {plan.name}. Legacy workspaces are unaffected until migrated.</p>
          {impact.features.length === 0 && impact.limits.length === 0 ? <Notice tone="info">No workspace&apos;s access changes. Names, taglines and prices only.</Notice> : null}
          {impact.features.map((feature) => (
            <div key={feature.key} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
              <p className={cx('flex flex-wrap items-center gap-2 font-semibold', headingText)}>
                {feature.label}
                <Pill tone={feature.inPlanAfter ? 'good' : 'danger'}>{feature.inPlanAfter ? 'Added to plan' : 'Removed from plan'}</Pill>
              </p>
              <dl className="mt-2 grid gap-2 sm:grid-cols-2">
                {feature.lose.length ? <div><dt className="text-xs font-semibold text-red-700 dark:text-red-300">Lose access · {feature.lose.length}</dt><dd>{names(feature.lose)}</dd></div> : null}
                {feature.gain.length ? <div><dt className="text-xs font-semibold text-green-800 dark:text-green-300">Gain access · {feature.gain.length}</dt><dd>{names(feature.gain)}</dd></div> : null}
                {feature.keptByOverride.length ? <div><dt className="text-xs font-semibold text-slate-700 dark:text-slate-300">Keep it - workspace Unlock · {feature.keptByOverride.length}</dt><dd>{names(feature.keptByOverride)}</dd></div> : null}
                {feature.blockedByOverride.length ? <div><dt className="text-xs font-semibold text-slate-700 dark:text-slate-300">Still off - workspace Lock · {feature.blockedByOverride.length}</dt><dd>{names(feature.blockedByOverride)}</dd></div> : null}
                {!feature.lose.length && !feature.gain.length && !feature.keptByOverride.length && !feature.blockedByOverride.length
                  ? <p className={mutedText}>No workspace on this plan is affected.</p> : null}
              </dl>
            </div>
          ))}
          {impact.limits.map((limit) => (
            <div key={limit.key} className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
              <p className={cx('font-semibold', headingText)}>{LIMITS.find((l) => l.key === limit.key)?.label}: {formatCount(limit.before)} → {formatCount(limit.after)}</p>
              <p className={mutedText}>{limit.changed.length} workspace(s) take the new value{limit.keptByOverride.length ? `; ${limit.keptByOverride.length} keep their own adjustment` : ''}.</p>
              {limit.overLimit.length ? <Notice tone="warn">Already above the new value - nothing is removed, but they cannot add more: {limit.overLimit.map((w) => `${w.name} (${w.usage})`).join(', ')}</Notice> : null}
            </div>
          ))}
        </div>
      ) : null}
    </Dialog>
  );
}

function MigrationPanel({ legacy, onApplied }: { legacy: number; onApplied: () => void }) {
  const { authedRequest } = useAuth();
  const [preserve, setPreserve] = useState(true);
  const [plan, setPlan] = useState<MigrationPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const load = async (keep = preserve) => {
    setBusy(true);
    setError(null);
    try {
      setPlan((await authedRequest((token) => getMigration(token, keep))).data ?? null);
    } catch (err) {
      setError(errorMessage(err, 'Could not prepare the migration.'));
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!plan) return;
    setBusy(true);
    setError(null);
    try {
      const result = await authedRequest((token) => applyMigration(token, plan.token, preserve));
      setDone(`Moved ${result.data?.applied ?? 0} of ${result.data?.planned ?? 0} workspaces. Paid-through dates were not changed.`);
      setConfirming(false);
      setPlan(null);
      onApplied();
    } catch (err) {
      setError(errorMessage(err, 'The migration was not applied.'));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      id="migration"
      title="Move legacy workspaces onto Basic, Mid and Max"
      description={`${legacy} workspace(s) are on older plans and keep every feature until this is applied. Nothing runs until you apply it.`}
    >
      {done ? <Notice tone="good">{done}</Notice> : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-800 dark:text-slate-200">
          <input type="checkbox" className="h-4 w-4 accent-blue-700" checked={preserve} onChange={(e) => { setPreserve(e.target.checked); if (plan) void load(e.target.checked); }} />
          Keep everyone&apos;s current access (adds Unlock overrides to remove deliberately later)
        </label>
        <button type="button" className={btnSecondary} onClick={() => void load()} disabled={busy || legacy === 0}>{busy && !plan ? 'Preparing…' : plan ? 'Refresh preview' : 'Preview migration'}</button>
      </div>
      {plan ? (
        <div className="mt-4 space-y-3">
          <p className={mutedText}>{plan.note} {plan.losingAccess ? `${plan.losingAccess} workspace(s) would lose features.` : 'Nobody loses access.'}</p>
          <div className="max-h-[50vh] overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="sticky top-0 bg-slate-50 dark:bg-slate-900"><tr className="text-left text-xs uppercase tracking-wide text-slate-600 dark:text-slate-400">
                {['Workspace', 'From', 'To', 'Paid through', 'Outside new plan', 'Loses'].map((h) => <th key={h} scope="col" className="px-3 py-2">{h}</th>)}
              </tr></thead>
              <tbody>
                {plan.entries.map((entry) => (
                  <tr key={entry.id} className="border-t border-slate-200 dark:border-slate-800">
                    <td className="max-w-[14rem] truncate px-3 py-2 font-medium">{entry.name}</td>
                    <td className="px-3 py-2"><PlanBadge plan={entry.from} /></td>
                    <td className="px-3 py-2"><PlanBadge plan={entry.to} name={entry.toName} /></td>
                    <td className="px-3 py-2">{formatDate(entry.paidThrough)}</td>
                    <td className="px-3 py-2 text-xs">{entry.featuresOutsidePlan.length ? `${entry.featuresOutsidePlan.length} kept by Unlock` : '—'}</td>
                    <td className="px-3 py-2 text-xs">{entry.losesAccess.length ? <span className="text-red-700 dark:text-red-300">{entry.losesAccess.join(', ')}</span> : 'Nothing'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" className={btnPrimary} onClick={() => setConfirming(true)} disabled={busy || plan.count === 0}>Apply this migration…</button>
        </div>
      ) : null}
      {confirming && plan ? (
        <Dialog
          title={`Apply migration to ${plan.count} workspace(s)?`}
          onClose={() => setConfirming(false)}
          footer={(
            <>
              <button type="button" className={btnSecondary} onClick={() => setConfirming(false)} disabled={busy}>Cancel</button>
              <button type="button" className={btnPrimary} onClick={() => void apply()} disabled={busy}>{busy ? 'Applying…' : 'Apply exactly this'}</button>
            </>
          )}
        >
          <p className="text-sm text-slate-800 dark:text-slate-200">
            Applies exactly the preview you reviewed (reference <span className="font-mono">{plan.token}</span>). If any workspace changed since, it is refused and you preview again. Every move is recorded with the old plan, so it can be reversed by hand.
          </p>
        </Dialog>
      ) : null}
    </Section>
  );
}

export default function PlansView() {
  const { data, error, loading, reload } = useLoad((token) => listPlans(token), []);
  const [drafts, setDrafts] = useState<Partial<Record<PlanKey, Draft>>>({});
  const [reviewing, setReviewing] = useState<PlanKey | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [depNote, setDepNote] = useState<string | null>(null);

  const plans = data?.plans ?? [];
  const catalog = useMemo(() => data?.catalog ?? [], [data]);
  const groups = useMemo(() => {
    const map = new Map<string, CatalogFeature[]>();
    for (const f of catalog) map.set(f.group, [...(map.get(f.group) ?? []), f]);
    return [...map.entries()].sort((a, b) => GROUP_ORDER.indexOf(a[0]) - GROUP_ORDER.indexOf(b[0]));
  }, [catalog]);
  const label = (key: string) => catalog.find((f) => f.key === key)?.label ?? key;

  const draftFor = (plan: PlanRow): Draft => drafts[plan.key] ?? toDraft(plan);
  const setDraft = (plan: PlanRow, next: Draft) => {
    setNotice(null);
    setDrafts((current) => {
      const copy = { ...current };
      if (same(next, toDraft(plan))) delete copy[plan.key];
      else copy[plan.key] = next;
      return copy;
    });
  };

  /** Toggling keeps a plan coherent: adding a feature adds what it needs; removing one removes what needs it. */
  const toggle = (plan: PlanRow, key: string) => {
    const draft = draftFor(plan);
    const has = draft.features.includes(key);
    let features = new Set(draft.features);
    const touched: string[] = [];
    if (has) {
      features.delete(key);
      let changed = true;
      while (changed) {
        changed = false;
        for (const f of catalog) {
          if (features.has(f.key) && f.requires.some((parent) => !features.has(parent))) {
            features.delete(f.key);
            touched.push(f.label);
            changed = true;
          }
        }
      }
      setDepNote(touched.length ? `Also removed ${touched.join(', ')} from ${draft.name} - ${touched.length === 1 ? 'it needs' : 'they need'} ${label(key)}.` : null);
    } else {
      const stack = [key];
      while (stack.length) {
        const next = stack.pop()!;
        if (!features.has(next)) {
          features.add(next);
          if (next !== key) touched.push(label(next));
        }
        stack.push(...(catalog.find((f) => f.key === next)?.requires ?? []));
      }
      setDepNote(touched.length ? `Also added ${touched.join(', ')} to ${draft.name} - ${label(key)} needs ${touched.length === 1 ? 'it' : 'them'}.` : null);
    }
    features = new Set(catalog.map((f) => f.key).filter((k) => features.has(k)));
    setDraft(plan, { ...draft, features: [...features] });
  };

  if (error && !data) return <ErrorState message={error} onRetry={reload} />;

  return (
    <div className="space-y-5">
      <div>
        <h1 id="platform-main-heading" tabIndex={-1} className={cx('text-2xl font-semibold tracking-tight outline-none', headingText)}>Plans</h1>
        <p className={mutedText}>The matrix is editable. Changes stay a draft until you preview who they affect and save.</p>
      </div>
      {notice ? <Notice tone="good">{notice}</Notice> : null}
      {depNote ? <Notice tone="info">{depNote}</Notice> : null}

      <div className={cx(card, 'overflow-hidden')}>
        {!data && loading ? <div className="p-4"><LoadingRows rows={10} /></div> : null}
        {data ? (
          <div className="max-h-[78vh] overflow-auto">
            <table className="w-full min-w-[600px] border-separate border-spacing-0 text-sm sm:min-w-[720px]">
              <caption className="sr-only">Plan comparison and editor</caption>
              <thead className="sticky top-0 z-20">
                <tr>
                  <th scope="col" className="sticky left-0 z-30 w-36 border-b sm:w-[34%] border-slate-200 bg-slate-50/95 px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-600 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95 dark:text-slate-400">Feature</th>
                  {plans.map((plan) => {
                    const draft = draftFor(plan);
                    const dirty = Boolean(drafts[plan.key]);
                    return (
                      <th key={plan.key} scope="col" className={cx('border-b border-slate-200 px-3 py-3 text-left align-top backdrop-blur dark:border-slate-800', dirty ? 'bg-blue-50/95 dark:bg-blue-950/80' : 'bg-slate-50/95 dark:bg-slate-900/95')}>
                        <span className="flex items-center justify-between gap-2">
                          <PlanBadge plan={plan.key} name={draft.name} />
                          {dirty ? <Pill tone="info">Draft</Pill> : null}
                        </span>
                        <span className="mt-1 block text-xs font-normal text-slate-600 dark:text-slate-400">{plan.workspaces} workspace{plan.workspaces === 1 ? '' : 's'}</span>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row" className="sticky left-0 z-10 border-b border-slate-100 bg-white px-4 py-2 text-left text-xs font-semibold text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">Name and tagline</th>
                  {plans.map((plan) => {
                    const draft = draftFor(plan);
                    return (
                      <td key={plan.key} className="space-y-1.5 border-b border-slate-100 px-3 py-2 dark:border-slate-800">
                        <input aria-label={`${plan.name} name`} className={cx(inputBase, 'min-h-[2.25rem]')} maxLength={40} value={draft.name} onChange={(e) => setDraft(plan, { ...draft, name: e.target.value })} />
                        <input aria-label={`${plan.name} tagline`} className={cx(inputBase, 'min-h-[2.25rem] text-xs')} maxLength={120} value={draft.tagline} onChange={(e) => setDraft(plan, { ...draft, tagline: e.target.value })} />
                      </td>
                    );
                  })}
                </tr>
                {(['monthlyPaise', 'yearlyPaise'] as const).map((priceKey) => (
                  <tr key={priceKey}>
                    <th scope="row" className="sticky left-0 z-10 border-b border-slate-100 bg-white px-4 py-2 text-left text-xs font-semibold text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">{priceKey === 'monthlyPaise' ? 'Monthly price (₹)' : 'Yearly price (₹)'}</th>
                    {plans.map((plan) => {
                      const draft = draftFor(plan);
                      return (
                        <td key={plan.key} className="border-b border-slate-100 px-3 py-2 dark:border-slate-800">
                          <input aria-label={`${plan.name} ${priceKey === 'monthlyPaise' ? 'monthly' : 'yearly'} price in rupees`} inputMode="decimal" placeholder="Not set"
                            className={cx(inputBase, 'min-h-[2.25rem] tabular-nums')} value={paiseToRupees(draft.prices[priceKey])}
                            onChange={(e) => { if (/^\d{0,9}(\.\d{0,2})?$/.test(e.target.value)) setDraft(plan, { ...draft, prices: { ...draft.prices, [priceKey]: rupeesToPaise(e.target.value) } }); }} />
                          <span className="mt-0.5 block text-[11px] text-slate-500">{formatPaise(draft.prices[priceKey])}</span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
                {LIMITS.map((limit) => (
                  <tr key={limit.key}>
                    <th scope="row" className="sticky left-0 z-10 border-b border-slate-200 bg-white px-4 py-2 text-left text-xs font-semibold text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">{limit.label}</th>
                    {plans.map((plan) => {
                      const draft = draftFor(plan);
                      return (
                        <td key={plan.key} className="border-b border-slate-200 px-3 py-2 dark:border-slate-800">
                          <input aria-label={`${plan.name} ${limit.label}`} inputMode="numeric" className={cx(inputBase, 'min-h-[2.25rem] tabular-nums', draft.limits[limit.key] !== plan.limits[limit.key] && 'border-blue-400')}
                            value={String(draft.limits[limit.key] ?? '')}
                            onChange={(e) => { const value = e.target.value.replace(/\D/g, ''); setDraft(plan, { ...draft, limits: { ...draft.limits, [limit.key]: value ? Number(value) : 0 } }); }} />
                        </td>
                      );
                    })}
                  </tr>
                ))}
                {groups.map(([group, features]) => (
                  <Fragment key={group}>
                    <tr>
                      <th scope="rowgroup" colSpan={plans.length + 1} className="bg-slate-50 px-4 pb-1.5 pt-4 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-950/60 dark:text-slate-400">{group}</th>
                    </tr>
                    {features.map((feature) => (
                      <tr key={feature.key} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <th scope="row" className="sticky left-0 z-10 border-b border-slate-100 bg-white px-4 py-2.5 text-left font-normal dark:border-slate-800 dark:bg-slate-900">
                          <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">{feature.label}</span>
                          <span className="hidden text-xs text-slate-600 sm:block dark:text-slate-400">{feature.description}</span>
                          {feature.requires.length ? <span className="block text-[11px] text-slate-500">Needs {feature.requires.map(label).join(' and ')}</span> : null}
                        </th>
                        {plans.map((plan) => {
                          const draft = draftFor(plan);
                          const on = draft.features.includes(feature.key);
                          const changed = on !== plan.features.includes(feature.key);
                          return (
                            <td key={plan.key} className={cx('border-b border-slate-100 px-3 py-2 dark:border-slate-800', changed && 'bg-blue-50 dark:bg-blue-950/40')}>
                              <button
                                type="button"
                                role="checkbox"
                                aria-checked={on}
                                aria-label={`${feature.label} in ${draft.name}`}
                                disabled={feature.core}
                                onClick={() => toggle(plan, feature.key)}
                                className={cx(
                                  'inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl transition-colors duration-150 disabled:cursor-not-allowed',
                                  on ? 'bg-green-700 text-white hover:bg-green-800 dark:bg-green-600' : 'bg-slate-100 text-slate-500 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:hover:bg-slate-700',
                                  feature.core && 'opacity-70',
                                  focusRing,
                                )}
                              >
                                <Check on={on} />
                              </button>
                              {changed ? <span className="ml-2 text-[11px] font-semibold text-blue-700 dark:text-blue-300">{on ? 'Adding' : 'Removing'}</span> : null}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>

      {Object.keys(drafts).length ? (
        <div className="sticky bottom-3 z-30 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white/95 p-3 shadow-lg backdrop-blur animate-slide-up dark:border-slate-700 dark:bg-slate-900/95">
          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">Unsaved: {plans.filter((p) => drafts[p.key]).map((p) => draftFor(p).name).join(', ')}</span>
          <span className="flex flex-wrap gap-2">
            <button type="button" className={btnSecondary} onClick={() => { setDrafts({}); setDepNote(null); }}>Discard all</button>
            {plans.filter((p) => drafts[p.key]).map((p) => (
              <button key={p.key} type="button" className={btnPrimary}
                disabled={LIMITS.some(({ key }) => !(draftFor(p).limits[key] >= 1)) || draftFor(p).name.trim().length < 2}
                onClick={() => setReviewing(p.key)}>
                Preview {draftFor(p).name}
              </button>
            ))}
          </span>
        </div>
      ) : null}

      {reviewing ? (() => {
        const plan = plans.find((p) => p.key === reviewing)!;
        return (
          <ImpactDialog
            plan={plan}
            draft={draftFor(plan)}
            onClose={() => setReviewing(null)}
            onSaved={(message) => {
              setReviewing(null);
              setDrafts((current) => { const copy = { ...current }; delete copy[plan.key]; return copy; });
              setDepNote(null);
              setNotice(message);
              reload();
            }}
          />
        );
      })() : null}

      {data && data.legacyWorkspaces > 0 ? <MigrationPanel legacy={data.legacyWorkspaces} onApplied={reload} /> : null}
      {data && data.legacyWorkspaces === 0 ? <p className={mutedText}>Every workspace is on Basic, Mid or Max.</p> : null}
    </div>
  );
}
