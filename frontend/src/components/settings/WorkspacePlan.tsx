import { useId, useState, type FormEvent } from 'react';

import {
  requestWorkspacePlan,
  type AvailablePlan,
  type WorkspaceDetails,
  type WorkspacePlanName,
  type WorkspacePlanInterval,
} from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { formatRupees } from '../../lib/money';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, Field, Pill, Select } from '../../crm/ui/primitives';
import { Callout, PAD, SELECT_TOUCH, SettingsPanel, StatusLine, TOUCH } from '../../crm/settings/parts';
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
  const planId = useId();
  const intervalId = useId();
  const usedShare = subscription && subscription.aiRequestsLimit > 0
    ? Math.min(100, (subscription.aiRequestsUsed / subscription.aiRequestsLimit) * 100)
    : null;
  return (
    <SettingsPanel title="Aiware Os subscription"
      actions={subscription && workspace.billingStatus === 'expired' ? <Pill tone="negative" icon="alertCircle">Expired</Pill> : null}>
      <div className={cx('space-y-3 py-4', PAD)}>
        {subscription ? (
          <>
            <p className="text-body font-medium text-fg">
              {nameFor(workspace.plan)} · {intervalLabel(subscription.interval)} · <span className="tnum">{formatRupees(subscription.amount)}</span>
            </p>
            <p className={cx('text-dense', workspace.billingStatus === 'expired' ? 'text-negative' : 'text-fg-muted')}>
              {workspace.billingStatus === 'expired'
                ? 'Expired. Renew to use AI or add seats and numbers.'
                : `Paid through ${paidThrough(subscription.paidUntil, workspace.profile.timezone ?? 'Asia/Kolkata')}.`}
            </p>
            <div className="space-y-1.5">
              {usedShare === null ? null : (
                <div className="h-1.5 overflow-hidden rounded-full bg-surface-sunken ring-1 ring-inset ring-line" aria-hidden="true">
                  <div className={cx('h-full rounded-full', usedShare >= 90 ? 'bg-caution' : 'bg-brand-solid')} style={{ width: `${usedShare}%` }} />
                </div>
              )}
              <p className="tnum text-meta text-fg-muted">
                {subscription.aiRequestsUsed.toLocaleString('en-IN')} / {subscription.aiRequestsLimit.toLocaleString('en-IN')} AI requests used
                {' '}in {subscription.usageMonth}. The allowance resets on the first of each month (UTC).
              </p>
            </div>
          </>
        ) : (
          <p className="text-dense text-fg-muted">No paid Aiware Os subscription is active.</p>
        )}
        {workspace.planRequest && (
          <Callout tone="notice" icon="clock">
            <p role="status">
              Requested {nameFor(workspace.planRequest.plan)} · {intervalLabel(workspace.planRequest.interval)}.
              Your plan updates after Aiware Os confirms payment.
            </p>
          </Callout>
        )}
      </div>
      <details className="group/plan border-t border-line">
        <summary className={cx('flex min-h-11 cursor-pointer list-none items-center gap-2 py-2.5 text-dense font-medium text-brand transition-colors duration-150 hover:bg-surface-hover',
          '[&::-webkit-details-marker]:hidden', PAD)}>
          <Icon name="chevronRight" size={15} className="shrink-0 transition-transform duration-200 group-open/plan:rotate-90" />
          Request or renew a plan
        </summary>
        <form onSubmit={submit} className={cx('grid gap-4 pb-4 pt-1 sm:grid-cols-2', PAD)}>
          <Field label="Plan" htmlFor={planId}>
            <Select id={planId} value={plan} onChange={(event) => setPlan(event.target.value as WorkspacePlanName)}
              className={SELECT_TOUCH}>
              {plans.map((entry) => <option key={entry.key} value={entry.key}>{entry.name}</option>)}
            </Select>
          </Field>
          <Field label="Billing cycle" htmlFor={intervalId}>
            <Select id={intervalId} value={interval} onChange={(event) => setInterval(event.target.value as WorkspacePlanInterval)}
              className={SELECT_TOUCH}>
              <option value="monthly">Monthly</option>
              <option value="yearly">Yearly</option>
            </Select>
          </Field>
          {(() => {
            const chosen = plans.find((entry) => entry.key === plan);
            const price = interval === 'yearly' ? chosen?.prices.yearlyPaise : chosen?.prices.monthlyPaise;
            return chosen ? (
              <p className="text-meta text-fg-muted sm:col-span-2">
                {chosen.tagline ? `${chosen.tagline} ` : ''}
                {typeof price === 'number' ? `${formatRupees((price / 100).toFixed(2))} per ${interval === 'yearly' ? 'year' : 'month'}. ` : 'Aiware Os confirms the price with you. '}
                {chosen.limits.users ? `${chosen.limits.users} seats, ${chosen.limits.whatsappAccounts ?? 1} WhatsApp number(s), ${(chosen.limits.aiRequests ?? 0).toLocaleString('en-IN')} AI requests a month.` : ''}
              </p>
            ) : null;
          })()}
          <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
            <Button type="submit" variant="primary" loading={saving} className={TOUCH}>
              {saving ? 'Submitting…' : 'Request plan'}
            </Button>
            {error && <StatusLine tone="negative" role="alert">{error}</StatusLine>}
          </div>
        </form>
      </details>
    </SettingsPanel>
  );
}
