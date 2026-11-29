import { useState, type FormEvent } from 'react';

import {
  requestWorkspacePlan,
  type AvailablePlan,
  type WorkspaceDetails,
  type WorkspacePlanName,
  type WorkspacePlanInterval,
} from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { formatRupees } from '../../lib/money';
import { errorMessage } from '../types';

// Fallback names only. The real names, prices and allowances come from the server, where a
// Vistaar operator edits them, so the request form never advertises a stale price.
const PLAN_NAMES: Record<WorkspacePlanName, string> = { basic: 'Basic', mid: 'Mid', max: 'Max' };
const isPlan = (plan: string): plan is WorkspacePlanName => Object.hasOwn(PLAN_NAMES, plan);
const intervalLabel = (interval: WorkspacePlanInterval) => interval === 'yearly' ? 'Yearly' : 'Monthly';

function paidThrough(value: string, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone }).format(
    new Date(new Date(value).getTime() - 1),
  );
}

export default function WorkspacePlan({
  workspace,
  onChange,
}: {
  workspace: WorkspaceDetails;
  onChange: (workspace: WorkspaceDetails) => void;
}) {
  const { authedRequest } = useAuth();
  const plans: AvailablePlan[] = workspace.availablePlans?.length
    ? workspace.availablePlans
    : (Object.keys(PLAN_NAMES) as WorkspacePlanName[]).map((key) => ({
        key, name: PLAN_NAMES[key], tagline: '', prices: {}, limits: {}, features: [] as string[],
      }));
  const nameFor = (key: string) => plans.find((entry) => entry.key === key)?.name
    ?? (isPlan(key) ? PLAN_NAMES[key] : workspace.planName ?? key);
  const [plan, setPlan] = useState<WorkspacePlanName>(
    workspace.planRequest?.plan ?? (isPlan(workspace.plan) ? workspace.plan : 'basic'),
  );
  const [interval, setInterval] = useState<WorkspacePlanInterval>(
    workspace.planRequest?.interval ?? workspace.subscription?.interval ?? 'monthly',
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const result = await authedRequest((token) => requestWorkspacePlan({ token, plan, interval }));
      onChange(result.data);
    } catch (err) {
      setError(errorMessage(err, 'Could not request a plan.'));
    } finally {
      setSaving(false);
    }
  };

  const subscription = workspace.subscription;
  return (
    <section aria-label="Vistaar subscription" className="mt-4 space-y-3 border-t border-slate-200 pt-3">
      <h3 className="text-sm font-semibold text-slate-900">Vistaar subscription</h3>
      {subscription ? (
        <>
          <p className="text-sm text-slate-700">
            {nameFor(workspace.plan)} · {intervalLabel(subscription.interval)} · {formatRupees(subscription.amount)}
          </p>
          <p className="text-xs text-slate-600">
            {workspace.billingStatus === 'expired'
              ? 'Expired. Renew to use AI or add seats and numbers.'
              : `Paid through ${paidThrough(subscription.paidUntil, workspace.profile.timezone ?? 'Asia/Kolkata')}.`}
          </p>
          <p className="text-xs text-slate-600">
            {subscription.aiRequestsUsed.toLocaleString('en-IN')} / {subscription.aiRequestsLimit.toLocaleString('en-IN')} AI requests used
            {' '}in {subscription.usageMonth}. The allowance resets on the first of each month (UTC).
          </p>
        </>
      ) : (
        <p className="text-xs text-slate-500">No paid Vistaar subscription is active.</p>
      )}
      {workspace.planRequest && (
        <p role="status" className="rounded-lg bg-blue-50 p-2 text-xs text-blue-800">
          Requested {nameFor(workspace.planRequest.plan)} · {intervalLabel(workspace.planRequest.interval)}.
          Your plan updates after Vistaar confirms payment.
        </p>
      )}
      <details>
        <summary className="cursor-pointer text-sm font-medium text-blue-600">Request or renew a plan</summary>
        <form onSubmit={submit} className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs text-slate-600">
            <span className="block">Plan</span>
            <select value={plan} onChange={(event) => setPlan(event.target.value as WorkspacePlanName)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
              {plans.map((entry) => <option key={entry.key} value={entry.key}>{entry.name}</option>)}
            </select>
          </label>
          <label className="space-y-1 text-xs text-slate-600">
            <span className="block">Billing cycle</span>
            <select value={interval} onChange={(event) => setInterval(event.target.value as WorkspacePlanInterval)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="monthly">Monthly</option>
              <option value="yearly">Yearly</option>
            </select>
          </label>
          {(() => {
            const chosen = plans.find((entry) => entry.key === plan);
            const price = interval === 'yearly' ? chosen?.prices.yearlyPaise : chosen?.prices.monthlyPaise;
            return chosen ? (
              <p className="text-xs text-slate-600 sm:col-span-2">
                {chosen.tagline ? `${chosen.tagline} ` : ''}
                {typeof price === 'number' ? `${formatRupees((price / 100).toFixed(2))} per ${interval === 'yearly' ? 'year' : 'month'}. ` : 'Vistaar confirms the price with you. '}
                {chosen.limits.users ? `${chosen.limits.users} seats, ${chosen.limits.whatsappAccounts ?? 1} WhatsApp number(s), ${(chosen.limits.aiRequests ?? 0).toLocaleString('en-IN')} AI requests a month.` : ''}
              </p>
            ) : null;
          })()}
          <button type="submit" disabled={saving} className="justify-self-start rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {saving ? 'Submitting…' : 'Request plan'}
          </button>
        </form>
      </details>
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </section>
  );
}
