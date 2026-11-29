import { useMemo, useState } from 'react';

import { getOverview, type Overview } from '../../api/platform';
import {
  Link,
} from './router';
import {
  useRouter,
} from './routing';
import {
  AttentionPills,
  DefinitionHint,
  EmptyState,
  ErrorState,
  PlanBadge,
  Section,
  Skeleton,
  SubscriptionBadge,
} from './ui';
import {
  card,
  cx,
  focusRing,
  formatCount,
  formatPaise,
  headingText,
  inputBase,
  labelText,
  mutedText,
  useLoad,
} from './kit';

type Preset = '30d' | '90d' | '6m' | '12m' | 'custom';
const PRESETS: { key: Preset; label: string }[] = [
  { key: '30d', label: '30 days' },
  { key: '90d', label: '90 days' },
  { key: '6m', label: '6 months' },
  { key: '12m', label: '12 months' },
  { key: 'custom', label: 'Custom' },
];

// The browser's own calendar day: toISOString() would report yesterday before 05:30 in India.
const iso = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const presetRange = (preset: Preset): { from: string; to: string } => {
  const to = new Date();
  const from = new Date(to);
  if (preset === '30d') from.setDate(from.getDate() - 29);
  else if (preset === '90d') from.setDate(from.getDate() - 89);
  else if (preset === '12m') from.setMonth(from.getMonth() - 11, 1);
  else from.setMonth(from.getMonth() - 5, 1);
  return { from: iso(from), to: iso(to) };
};

const PLAN_ORDER = ['basic', 'mid', 'max', 'legacy'];
const PLAN_BAR: Record<string, string> = {
  basic: 'bg-teal-600 dark:bg-teal-500',
  mid: 'bg-indigo-600 dark:bg-indigo-400',
  max: 'bg-purple-600 dark:bg-purple-400',
  legacy: 'bg-slate-400 dark:bg-slate-500',
};

interface Kpi {
  label: string;
  value: string;
  to: string;
  hint?: string;
  definition?: string;
  tone?: 'danger' | 'warn' | 'default';
}

const KpiCard = ({ kpi }: { kpi: Kpi }) => (
  <Link
    to={kpi.to}
    ariaLabel={`${kpi.label}: ${kpi.value}. Open the list.`}
    className={cx(
      card,
      'group relative flex min-h-[7rem] cursor-pointer flex-col justify-between gap-2 p-4 transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:border-blue-300 hover:shadow-md motion-reduce:hover:translate-y-0 dark:hover:border-blue-500/60',
      'animate-rise',
    )}
  >
    <span className="flex items-center justify-between gap-2">
      <span className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400">{kpi.label}</span>
      <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-400 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-blue-600 motion-reduce:group-hover:translate-x-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 6l6 6-6 6" /></svg>
    </span>
    <span className={cx(
      'text-3xl font-semibold tabular-nums tracking-tight',
      kpi.tone === 'danger' ? 'text-red-700 dark:text-red-300' : kpi.tone === 'warn' ? 'text-amber-700 dark:text-amber-300' : headingText,
    )}>
      {kpi.value}
    </span>
    {kpi.hint ? <span className="text-xs text-slate-600 dark:text-slate-400">{kpi.hint}</span> : null}
  </Link>
);

/** Axis labels in the Indian system: ₹0, ₹50K, ₹1L, ₹2.5L, ₹1Cr. */
const compactRupees = (paise: number) => {
  const rupees = paise / 100;
  if (rupees >= 1e7) return `₹${+(rupees / 1e7).toFixed(1)}Cr`;
  if (rupees >= 1e5) return `₹${+(rupees / 1e5).toFixed(1)}L`;
  if (rupees >= 1e3) return `₹${+(rupees / 1e3).toFixed(1)}K`;
  return `₹${Math.round(rupees)}`;
};

const monthLabel = (month: string) =>
  new Intl.DateTimeFormat('en-IN', { month: 'short', year: '2-digit' }).format(new Date(`${month}-01T00:00:00`));

/**
 * Revenue by month as bars, sign-ups as a dot above each. Hand-drawn SVG (no chart library in this
 * app). Each month is focusable and labelled, and the same numbers are one click away as a table.
 */
const RevenueChart = ({ series }: { series: Overview['revenue']['series'] }) => {
  const [asTable, setAsTable] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  // A "nice" ceiling (1, 2, 2.5 or 5 x 10^n) so the axis reads ₹50K / ₹1L, not ₹61,249.
  const raw = Math.max(1, ...series.map((point) => point.amountPaise));
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const max = ([1, 2, 2.5, 5, 10].find((step) => step * magnitude >= raw) ?? 10) * magnitude;
  const maxSignups = Math.max(1, ...series.map((point) => point.signups));
  const width = 640;
  const height = 220;
  const pad = { top: 16, right: 12, bottom: 28, left: 56 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const step = plotW / Math.max(1, series.length);
  const barW = Math.min(36, step * 0.6);
  const ticks = [0, 0.5, 1].map((fraction) => Math.round(max * fraction));

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm bg-blue-600" />Recorded revenue</span>
          <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-full border-2 border-purple-600 bg-white dark:bg-slate-900" />New workspaces</span>
        </div>
        <button type="button" onClick={() => setAsTable((value) => !value)} className={cx('cursor-pointer rounded-lg px-2 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-blue-900/30', focusRing)}>
          {asTable ? 'Show chart' : 'Show as table'}
        </button>
      </div>
      {asTable ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Recorded subscription revenue and new workspaces by month</caption>
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-slate-600 dark:text-slate-400">
                <th scope="col" className="py-2 pr-4">Month</th>
                <th scope="col" className="py-2 pr-4 text-right">Revenue</th>
                <th scope="col" className="py-2 text-right">New workspaces</th>
              </tr>
            </thead>
            <tbody>
              {series.map((point) => (
                <tr key={point.month} className="border-t border-slate-200 dark:border-slate-800">
                  <th scope="row" className="py-2 pr-4 text-left font-medium">{monthLabel(point.month)}</th>
                  <td className="py-2 pr-4 text-right tabular-nums">{formatPaise(point.amountPaise)}</td>
                  <td className="py-2 text-right tabular-nums">{formatCount(point.signups)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="relative">
          <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Recorded revenue and new workspaces by month" className="h-auto w-full overflow-visible">
            {ticks.map((tick) => {
              const y = pad.top + plotH - (tick / max) * plotH;
              return (
                <g key={tick}>
                  <line x1={pad.left} x2={width - pad.right} y1={y} y2={y} className="stroke-slate-200 dark:stroke-slate-800" strokeDasharray={tick === 0 ? undefined : '3 4'} />
                  <text x={pad.left - 8} y={y + 4} textAnchor="end" className="fill-slate-500 text-[11px] dark:fill-slate-400">{compactRupees(tick)}</text>
                </g>
              );
            })}
            {series.map((point, position) => {
              const x = pad.left + step * position + (step - barW) / 2;
              const h = Math.max(point.amountPaise > 0 ? 3 : 0, (point.amountPaise / max) * plotH);
              const y = pad.top + plotH - h;
              const dotY = pad.top + plotH - (point.signups / maxSignups) * plotH * 0.92;
              const label = `${monthLabel(point.month)}: ${formatPaise(point.amountPaise)} recorded, ${point.signups} new workspace${point.signups === 1 ? '' : 's'}`;
              return (
                <g
                  key={point.month}
                  tabIndex={0}
                  role="img"
                  aria-label={label}
                  onMouseEnter={() => setActive(position)}
                  onMouseLeave={() => setActive(null)}
                  onFocus={() => setActive(position)}
                  onBlur={() => setActive(null)}
                  className="cursor-default outline-none"
                >
                  <rect x={pad.left + step * position} y={pad.top} width={step} height={plotH} className={active === position ? 'fill-blue-500/[0.07]' : 'fill-transparent'} />
                  <rect x={x} y={y} width={barW} height={h} rx={5} className="fill-blue-600 transition-[y,height] duration-500 dark:fill-blue-500" />
                  {point.signups > 0 ? (
                    <circle cx={x + barW / 2} cy={dotY} r={4.5} className="fill-white stroke-purple-600 dark:fill-slate-900 dark:stroke-purple-400" strokeWidth={2.5} />
                  ) : null}
                  <text x={x + barW / 2} y={height - 8} textAnchor="middle" className="fill-slate-500 text-[11px] dark:fill-slate-400">{monthLabel(point.month)}</text>
                </g>
              );
            })}
          </svg>
          {active !== null && series[active] ? (
            <div aria-hidden="true" className="pointer-events-none absolute left-1/2 top-0 -translate-x-1/2 rounded-xl bg-slate-900 px-3 py-2 text-xs text-white shadow-lg dark:bg-slate-700">
              <span className="font-semibold">{monthLabel(series[active].month)}</span> · {formatPaise(series[active].amountPaise)} · {series[active].signups} new
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};

export default function OverviewView() {
  const { route, setParams } = useRouter();
  const preset = (route.params.get('range') as Preset | null) ?? '6m';
  const range = useMemo(
    () => (preset === 'custom'
      ? { from: route.params.get('from') ?? presetRange('6m').from, to: route.params.get('to') ?? iso(new Date()) }
      : presetRange(PRESETS.some((p) => p.key === preset) ? preset : '6m')),
    [preset, route.params],
  );
  const { data, error, loading, reload } = useLoad<Overview>((token) => getOverview(token, range), [range.from, range.to]);

  const kpis: Kpi[] = data
    ? [
        { label: 'Workspaces', value: formatCount(data.workspaces), to: '/platform/workspaces', hint: `${formatCount(data.seats)} seats in use` },
        { label: 'Enabled users', value: formatCount(data.users.enabled), to: '/platform/users?status=enabled', hint: `${formatCount(data.users.disabled)} disabled` },
        { label: 'Active · 30 days', value: formatCount(data.active30), to: '/platform/users?active=yes', hint: 'Signed in or session refreshed', definition: data.activeDefinition },
        { label: 'New sign-ups', value: formatCount(data.newSignups), to: `/platform/workspaces?created_from=${range.from}&created_to=${range.to}&sort=created`, hint: 'In the selected range' },
        { label: 'Renewal due', value: formatCount(data.expiringSoon), to: '/platform/workspaces?status=expiring&sort=renewal', hint: data.expiringDefinition.replace(/\.$/, ''), tone: data.expiringSoon ? 'warn' : 'default' },
        { label: 'Expired', value: formatCount(data.expired), to: '/platform/workspaces?status=expired&sort=renewal', hint: 'Paid term has ended', tone: data.expired ? 'danger' : 'default' },
        { label: 'Recorded revenue', value: formatPaise(data.revenue.totalPaise), to: '/platform/renewals?view=payments', hint: `${formatCount(data.revenue.payments)} payments in range`, definition: data.revenue.definition },
        { label: 'Needs attention', value: formatCount(data.needsAttention), to: '/platform/workspaces?attention=1&sort=renewal', hint: `${data.channelAttention} channel issue${data.channelAttention === 1 ? '' : 's'} · ${data.pendingRequests} plan request${data.pendingRequests === 1 ? '' : 's'}`, tone: data.needsAttention ? 'warn' : 'default' },
      ]
    : [];

  const totalPlans = data?.planMix.reduce((sum, row) => sum + row.count, 0) ?? 0;
  const mix = data ? [...data.planMix].sort((a, b) => PLAN_ORDER.indexOf(a.plan) - PLAN_ORDER.indexOf(b.plan)) : [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 id="platform-main-heading" tabIndex={-1} className={cx('text-2xl font-semibold tracking-tight outline-none', headingText)}>Overview</h1>
          <p className={mutedText}>Every number opens the list behind it. Venue invoices and deposits are not included.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div role="group" aria-label="Date range" className="inline-flex flex-wrap rounded-xl bg-slate-100 p-0.5 dark:bg-slate-800">
            {PRESETS.map((option) => (
              <button
                key={option.key}
                type="button"
                aria-pressed={preset === option.key}
                onClick={() => setParams(option.key === 'custom'
                  ? { range: 'custom', from: range.from, to: range.to }
                  : { range: option.key === '6m' ? null : option.key, from: null, to: null })}
                className={cx(
                  'min-h-[2.25rem] cursor-pointer rounded-[0.6rem] px-3 text-xs font-semibold transition-colors',
                  preset === option.key ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-600 dark:text-white' : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white',
                  focusRing,
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
          {preset === 'custom' ? (
            <div className="flex items-end gap-2">
              <label className="space-y-1"><span className={labelText}>From</span>
                <input type="date" value={range.from} max={range.to} onChange={(event) => setParams({ from: event.target.value })} className={cx(inputBase, 'w-36')} />
              </label>
              <label className="space-y-1"><span className={labelText}>To</span>
                <input type="date" value={range.to} min={range.from} onChange={(event) => setParams({ to: event.target.value })} className={cx(inputBase, 'w-36')} />
              </label>
            </div>
          ) : null}
        </div>
      </div>

      {error ? <ErrorState message={error} onRetry={reload} /> : null}

      <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-4" aria-busy={loading}>
        {!data && loading
          ? Array.from({ length: 8 }, (_, index) => (
              <div key={index} className={cx(card, 'space-y-3 p-4')}><Skeleton className="h-3 w-24" /><Skeleton className="h-8 w-20" /><Skeleton className="h-3 w-32" /></div>
            ))
          : kpis.map((kpi) => (
              <div key={kpi.label} className="relative">
                <KpiCard kpi={kpi} />
                {kpi.definition ? (
                  <span className="absolute bottom-3 right-3">
                    <DefinitionHint>{kpi.definition}</DefinitionHint>
                  </span>
                ) : null}
              </div>
            ))}
      </div>

      {data && data.workspaces === 0 ? (
        <EmptyState title="No workspaces yet" body="Workspaces appear here as soon as the first business signs up." />
      ) : null}

      {data && data.workspaces > 0 ? (
        <div className="grid gap-4 lg:grid-cols-5">
          <div className="lg:col-span-3">
            <Section title="Revenue and sign-ups" description={data.revenue.definition} id="revenue">
              <RevenueChart series={data.revenue.series} />
            </Section>
          </div>
          <div className="space-y-4 lg:col-span-2">
            <Section title="Plan mix" description="Legacy workspaces keep full access until the migration is applied." id="plan-mix">
              <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800" aria-hidden="true">
                {mix.map((row) => (
                  <span key={row.plan} className={cx('h-full transition-[width] duration-700', PLAN_BAR[row.plan] ?? PLAN_BAR.legacy)} style={{ width: `${(row.count / Math.max(1, totalPlans)) * 100}%` }} />
                ))}
              </div>
              <ul className="mt-3 grid grid-cols-2 gap-2">
                {mix.map((row) => (
                  <li key={row.plan}>
                    <Link to={`/platform/workspaces?plan=${row.plan}`} className="flex cursor-pointer items-center justify-between gap-2 rounded-xl px-2 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800">
                      <PlanBadge plan={row.plan} name={row.plan === 'legacy' ? 'Legacy' : undefined} />
                      <span className="text-sm font-semibold tabular-nums text-slate-900 dark:text-slate-100">{row.count}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Section>
            <Section
              title="Needs attention"
              description="Expired first, then renewals due soonest."
              id="attention"
              actions={<Link to="/platform/workspaces?attention=1&sort=renewal" className="rounded-lg px-2 py-1 text-sm font-semibold text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-blue-900/30">See all</Link>}
            >
              {data.attentionList.length === 0 ? (
                <p className={mutedText}>Nothing needs attention right now.</p>
              ) : (
                <ul className="-mx-2 divide-y divide-slate-200 dark:divide-slate-800">
                  {data.attentionList.map((row) => (
                    <li key={row.id}>
                      <Link to={`/platform/workspaces/${row.id}`} className="flex cursor-pointer flex-col gap-1 rounded-xl px-2 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800">
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">{row.name}</span>
                          <SubscriptionBadge status={row.subscriptionStatus} expiringSoon={row.expiringSoon} daysLeft={row.daysLeft} />
                        </span>
                        <AttentionPills items={row.attention.filter((item) => item !== 'expired' && item !== 'expiring')} />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>
        </div>
      ) : null}
    </div>
  );
}
