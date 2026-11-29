/**
 * The access editor: one row per feature, Inherit / Unlock / Lock for a workspace or
 * Inherit / Permit / Deny for a person, with the inherited value, the rule that decides the
 * result, and - before anything is saved - a review listing exactly who is affected.
 *
 * The live result shown while editing is computed here with the same rules as the server (plan,
 * override, dependencies; a user override only narrows). The review then asks the SERVER, so the
 * numbers in the confirmation are the authoritative ones, not this file's.
 */
import { useMemo, useState } from 'react';

import {
  type FeatureRow,
  type OverrideImpact,
  type UserOverride,
  type UserOverrideImpact,
  type WorkspaceOverride,
} from '../../api/platform';
import { FEATURE_CATALOG } from '../../lib/featureCatalog';
import { errorMessage } from '../types';
import {
  Dialog,
  Notice,
  Pill,
  TriState,
  type TriOption,
} from './ui';
import {
  btnPrimary,
  btnSecondary,
  cx,
  headingText,
  mutedText,
} from './kit';

const REQUIRES = new Map<string, readonly string[]>(FEATURE_CATALOG.features.map((f) => [f.key, f.requires]));
const LABELS = new Map<string, string>(FEATURE_CATALOG.features.map((f) => [f.key, f.label]));
const DESCRIPTIONS = new Map<string, string>(FEATURE_CATALOG.features.map((f) => [f.key, f.description]));
const GROUP_ORDER = ['Core CRM', 'Messaging', 'AI', 'Workspace', 'Growth', 'Venue', 'Revenue', 'Reporting'];

const WORKSPACE_OPTIONS: TriOption<WorkspaceOverride>[] = [
  { value: 'inherit', label: 'Inherit', tone: 'neutral' },
  { value: 'unlock', label: 'Unlock', tone: 'good' },
  { value: 'lock', label: 'Lock', tone: 'danger' },
];
const USER_OPTIONS: TriOption<UserOverride>[] = [
  { value: 'inherit', label: 'Inherit', tone: 'neutral' },
  { value: 'permit', label: 'Permit', tone: 'good' },
  { value: 'deny', label: 'Deny', tone: 'danger' },
];

type Mode = 'workspace' | 'user';
type Override = WorkspaceOverride | UserOverride;

interface LiveRow {
  enabled: boolean;
  why: string;
}

const applyDependencies = (rows: FeatureRow[], result: Record<string, LiveRow>) => {
  let changed = true;
  while (changed) {
    changed = false;
    const enabled = new Set(rows.filter((row) => result[row.key].enabled).map((row) => row.key));
    for (const row of rows) {
      if (!enabled.has(row.key)) continue;
      const missing = (REQUIRES.get(row.key) ?? []).find((parent) => !enabled.has(parent));
      if (missing) {
        result[row.key] = { enabled: false, why: `Needs ${LABELS.get(missing) ?? missing}` };
        changed = true;
      }
    }
  }
  return result;
};

/** The workspace decision for a draft, with dependency closure - mirrors features.py. */
const liveWorkspace = (rows: FeatureRow[], draft: Record<string, Override>): Record<string, LiveRow> => {
  const result: Record<string, LiveRow> = {};
  for (const row of rows) {
    const override = draft[row.key] ?? 'inherit';
    if (row.core) result[row.key] = { enabled: true, why: 'Always included' };
    else if (override === 'lock') result[row.key] = { enabled: false, why: 'Locked by workspace' };
    else if (override === 'unlock') result[row.key] = { enabled: true, why: 'Unlocked for workspace' };
    else if (row.inPlan) result[row.key] = { enabled: true, why: row.workspaceReason === 'legacy' ? 'Legacy access kept until migration' : 'Included in plan' };
    else result[row.key] = { enabled: false, why: 'Not in plan' };
  }
  return applyDependencies(rows, result);
};

const liveUser = (rows: FeatureRow[], draft: Record<string, Override>): Record<string, LiveRow> => {
  const result: Record<string, LiveRow> = {};
  for (const row of rows) {
    const override = draft[row.key] ?? 'inherit';
    if (!row.workspaceEnabled) result[row.key] = { enabled: false, why: row.parent ? `Needs ${LABELS.get(row.parent) ?? row.parent}` : row.workspaceReasonLabel };
    else if (row.core) result[row.key] = { enabled: true, why: 'Always included' };
    else if (override === 'deny') result[row.key] = { enabled: false, why: 'Hidden for this user' };
    else if (override === 'permit') result[row.key] = { enabled: true, why: 'Allowed for this user' };
    else result[row.key] = { enabled: true, why: row.workspaceReasonLabel };
  }
  return applyDependencies(rows, result);
};

const initialDraft = (rows: FeatureRow[], mode: Mode) =>
  Object.fromEntries(rows.filter((row) => !row.core).map((row) => [row.key, (mode === 'workspace' ? row.workspaceOverride : row.userOverride) ?? 'inherit'])) as Record<string, Override>;

const OnOff = ({ enabled, why }: LiveRow) => (
  <span className="flex min-w-0 flex-col items-start gap-0.5">
    <Pill tone={enabled ? 'good' : 'neutral'}>{enabled ? 'On' : 'Off'}</Pill>
    <span className="text-xs text-slate-600 dark:text-slate-400">{why}</span>
  </span>
);

export default function AccessEditor({
  mode,
  rows,
  subjectName,
  onPreview,
  onSave,
}: {
  mode: Mode;
  rows: FeatureRow[];
  subjectName: string;
  onPreview: (overrides: Record<string, Override>) => Promise<OverrideImpact | UserOverrideImpact>;
  onSave: (overrides: Record<string, Override>) => Promise<FeatureRow[]>;
}) {
  const [saved, setSaved] = useState(() => initialDraft(rows, mode));
  const [draft, setDraft] = useState(saved);
  const [current, setCurrent] = useState(rows);
  const [review, setReview] = useState<OverrideImpact | UserOverrideImpact | null>(null);
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const live = useMemo(() => (mode === 'workspace' ? liveWorkspace(current, draft) : liveUser(current, draft)), [mode, current, draft]);
  const changedKeys = Object.keys(draft).filter((key) => draft[key] !== saved[key]);
  const groups = useMemo(() => {
    const map = new Map<string, FeatureRow[]>();
    for (const row of current) map.set(row.group, [...(map.get(row.group) ?? []), row]);
    return [...map.entries()].sort((a, b) => GROUP_ORDER.indexOf(a[0]) - GROUP_ORDER.indexOf(b[0]));
  }, [current]);

  const nonInherit = (values: Record<string, Override>) =>
    Object.fromEntries(Object.entries(values).filter(([, value]) => value !== 'inherit'));

  const openReview = async () => {
    setBusy('preview');
    setError(null);
    setNotice(null);
    try {
      setReview(await onPreview(nonInherit(draft)));
    } catch (err) {
      setError(errorMessage(err, 'Could not preview this change.'));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy('save');
    setError(null);
    try {
      const next = await onSave(nonInherit(draft));
      const fresh = initialDraft(next, mode);
      setCurrent(next);
      setSaved(fresh);
      setDraft(fresh);
      setReview(null);
      setNotice(`Saved. ${subjectName} sees the change on their next request.`);
    } catch (err) {
      setError(errorMessage(err, 'Could not save. Nothing was changed.'));
    } finally {
      setBusy(null);
    }
  };

  const reviewChanges = review?.changes ?? [];
  const permitWhileLocked = mode === 'user'
    ? changedKeys.filter((key) => draft[key] === 'permit' && !current.find((row) => row.key === key)?.workspaceEnabled)
    : [];

  return (
    <div className="space-y-4">
      {notice ? <Notice tone="good">{notice}</Notice> : null}
      {error && !review ? <Notice tone="danger">{error}</Notice> : null}

      <div className="hidden grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_14rem_minmax(0,1fr)] gap-4 px-3 text-xs font-semibold uppercase tracking-wide text-slate-600 md:grid dark:text-slate-400">
        <span>Feature</span>
        <span>{mode === 'workspace' ? 'Plan default' : 'Workspace'}</span>
        <span>{mode === 'workspace' ? 'Workspace rule' : 'Person rule'}</span>
        <span>Result</span>
      </div>

      {groups.map(([group, groupRows]) => (
        <div key={group} className="space-y-1.5">
          <h3 className="px-3 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{group}</h3>
          <ul className="space-y-1.5">
            {groupRows.map((row) => {
              const changed = changedKeys.includes(row.key);
              const value = (draft[row.key] ?? 'inherit') as Override;
              const requires = REQUIRES.get(row.key) ?? [];
              const inheritedHint = mode === 'workspace'
                ? `Inherit means ${row.inPlan ? 'on, from the plan' : 'off, not in the plan'}.`
                : `Inherit means ${row.workspaceEnabled ? 'on, as the workspace has it' : 'off, the workspace does not have it'}.`;
              return (
                <li
                  key={row.key}
                  className={cx(
                    'relative grid grid-cols-1 gap-3 rounded-xl border px-3 py-3 transition-colors duration-200 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_14rem_minmax(0,1fr)] md:items-center md:gap-4',
                    changed
                      ? 'border-blue-300 bg-blue-50/60 dark:border-blue-500/50 dark:bg-blue-950/30'
                      : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900',
                  )}
                >
                  {changed ? <span aria-hidden="true" className="absolute inset-y-2 left-0 w-1 rounded-full bg-blue-600" /> : null}
                  <div className="min-w-0">
                    <p className={cx('flex flex-wrap items-center gap-2 text-sm font-semibold', headingText)}>
                      {row.label}
                      {changed ? <Pill tone="info">Changed</Pill> : null}
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-400">{DESCRIPTIONS.get(row.key)}</p>
                    {requires.length ? <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">Needs {requires.map((key) => LABELS.get(key) ?? key).join(' and ')}</p> : null}
                  </div>
                  <div className="text-sm">
                    <span className="mr-2 text-xs font-semibold text-slate-500 md:hidden">{mode === 'workspace' ? 'Plan default:' : 'Workspace:'}</span>
                    {mode === 'workspace' ? (
                      row.core ? <Pill tone="neutral">Always</Pill> : <Pill tone={row.inPlan ? 'good' : 'neutral'}>{row.inPlan ? 'Included' : 'Not included'}</Pill>
                    ) : (
                      <Pill tone={row.workspaceEnabled ? 'good' : 'neutral'}>{row.workspaceEnabled ? 'Has it' : row.workspaceReasonLabel}</Pill>
                    )}
                  </div>
                  <div>
                    {row.core ? (
                      <span className="text-xs text-slate-600 dark:text-slate-400">Cannot be changed</span>
                    ) : mode === 'workspace' ? (
                      <TriState label={`${row.label} for ${subjectName}`} value={value as WorkspaceOverride} options={WORKSPACE_OPTIONS}
                        inheritedHint={inheritedHint} onChange={(next) => setDraft((d) => ({ ...d, [row.key]: next }))} />
                    ) : (
                      <TriState label={`${row.label} for ${subjectName}`} value={value as UserOverride} options={USER_OPTIONS}
                        inheritedHint={inheritedHint} onChange={(next) => setDraft((d) => ({ ...d, [row.key]: next }))} />
                    )}
                  </div>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <OnOff {...live[row.key]} />
                    {mode === 'user' && row.roleAllows === false && live[row.key].enabled ? (
                      <span title={`Needs one of: ${(row.roleNeeds ?? []).join(', ')}`}><Pill tone="warn">Role can't use it</Pill></span>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ))}

      {/* The save bar appears only while there is something to save, and stays on screen. */}
      {changedKeys.length ? (
        <div className="sticky bottom-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white/95 p-3 shadow-lg backdrop-blur animate-slide-up dark:border-slate-700 dark:bg-slate-900/95">
          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100" aria-live="polite">
            {changedKeys.length} unsaved change{changedKeys.length === 1 ? '' : 's'}
          </span>
          <span className="flex gap-2">
            <button type="button" className={btnSecondary} onClick={() => setDraft(saved)} disabled={busy !== null}>Discard</button>
            <button type="button" className={btnPrimary} onClick={() => void openReview()} disabled={busy !== null}>
              {busy === 'preview' ? 'Checking impact…' : 'Review changes'}
            </button>
          </span>
        </div>
      ) : null}

      {review ? (
        <Dialog
          title={`Review access for ${subjectName}`}
          onClose={() => (busy === 'save' ? undefined : setReview(null))}
          wide
          footer={(
            <>
              <button type="button" className={btnSecondary} onClick={() => setReview(null)} disabled={busy === 'save'}>Back to editing</button>
              <button type="button" className={btnPrimary} onClick={() => void save()} disabled={busy === 'save'}>
                {busy === 'save' ? 'Saving…' : `Save ${changedKeys.length} change${changedKeys.length === 1 ? '' : 's'}`}
              </button>
            </>
          )}
        >
          <div className="space-y-3">
            {error ? <Notice tone="danger">{error}</Notice> : null}
            {permitWhileLocked.length ? (
              <Notice tone="warn">
                Permit has no effect on {permitWhileLocked.map((key) => LABELS.get(key)).join(', ')} while the workspace does not have it. A workspace lock always wins.
              </Notice>
            ) : null}
            {reviewChanges.length === 0 ? (
              <p className={mutedText}>These rule changes do not change what anybody can use today. They are still recorded, and take effect if the plan changes.</p>
            ) : (
              <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                {reviewChanges.map((change) => (
                  <li key={change.key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                    <span className="min-w-0">
                      <span className={cx('block text-sm font-semibold', headingText)}>{change.label}</span>
                      <span className="text-xs text-slate-600 dark:text-slate-400">
                        {'usersAffected' in change
                          ? `${change.usersAffected} of ${(review as OverrideImpact).people} people affected${change.denied ? ` · ${change.denied} already denied individually` : ''}`
                          : `Rule ${change.beforeOverride} → ${change.afterOverride}`}
                      </span>
                    </span>
                    <span className="flex items-center gap-1.5 text-xs">
                      <Pill tone={change.before ? 'good' : 'neutral'}>{change.before ? 'On' : 'Off'}</Pill>
                      <svg viewBox="0 0 24 24" aria-label="becomes" className="h-4 w-4 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
                      <Pill tone={change.after ? 'good' : 'danger'}>{change.after ? 'On' : 'Off'}</Pill>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {reviewChanges.some((change) => change.before && !change.after) ? (
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Switching a feature off keeps every stored record and setting. New use stops immediately - including scheduled work already queued - and everything reappears as it was if it is switched back on.
              </p>
            ) : null}
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}
