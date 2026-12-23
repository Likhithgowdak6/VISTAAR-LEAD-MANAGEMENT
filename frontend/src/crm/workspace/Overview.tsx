/**
 * Home: what needs a person today, in the order it needs them.
 *
 * It is a work surface, not a dashboard. The left column is the queue - conversations the
 * server says a human should look at, longest-waiting first - and the right column is what is
 * scheduled (follow-ups) and where the pipeline stands. A small weekly pulse sits under the
 * queue for context, not as the headline.
 *
 * EVERY NUMBER COMES FROM AN EXISTING ANALYTICS ENDPOINT and carries that endpoint's own
 * definition as its tooltip. Nothing is estimated in the browser, and a section whose request
 * fails says so in place instead of showing zeros.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';

import {
  getAnalyticsAttention,
  getAnalyticsBreakdowns,
  getAnalyticsReminders,
  getAnalyticsTrends,
  listStages,
} from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import type { StageOption } from '../../components/types';
import { mergeStages } from '../../lib/stages';
import type {
  AnalyticsAttentionList,
  AnalyticsBreakdowns,
  AnalyticsReminders,
  AnalyticsTrends,
  AttentionRow,
  ReminderRow,
} from '../../types/analytics';
import { AI_STATUS, describeStage } from '../leads/model';
import { cx } from '../ui/cx';
import { Icon, type IconName } from '../ui/icons';
import { Avatar, Button, IconButton, Pill, Skeleton, Tooltip } from '../ui/primitives';
import { GetStarted } from './GetStarted';
import type { WorkspaceView } from './navigation';

type Result<T> = { state: 'loading' } | { state: 'error' } | { state: 'ready'; data: T };
const LOADING = { state: 'loading' } as const;

function useResult<T>(load: (() => Promise<{ data: T }>) | null, deps: unknown[]): Result<T> {
  const [result, setResult] = useState<Result<T>>(LOADING);
  useEffect(() => {
    if (!load) return undefined;
    let active = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setResult(LOADING);
    load().then(({ data }) => { if (active) setResult({ state: 'ready', data }); })
      .catch(() => { if (active) setResult({ state: 'error' }); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return result;
}

function greeting(now = new Date()) {
  const hour = now.getHours();
  return hour < 5 ? 'Working late' : hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

function waited(minutes: number | null): string | null {
  if (minutes === null || minutes < 0) return null;
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const hours = minutes / 60;
  if (hours < 24) return `${Math.round(hours)}h`;
  return `${Math.round(hours / 24)}d`;
}

function Panel({ title, meta, action, children, className }: { title: string; meta?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx('overflow-hidden rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]', className)}>
      <header className="flex h-11 items-center gap-2 border-b border-line px-4">
        <h2 className="text-dense font-semibold text-fg">{title}</h2>
        {meta ? <span className="text-meta text-fg-subtle">{meta}</span> : null}
        <div className="ml-auto flex items-center gap-1">{action}</div>
      </header>
      {children}
    </section>
  );
}

function Unavailable({ what }: { what: string }) {
  return (
    <p role="alert" className="flex items-center gap-2 px-4 py-6 text-dense text-fg-muted">
      <Icon name="alertCircle" size={15} className="text-negative" /> {what} could not be loaded. Refresh to try again.
    </p>
  );
}

function RowsSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="divide-y divide-line" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-3 px-4 py-3">
          <Skeleton className="h-7 w-7 rounded-full" />
          <div className="flex-1 space-y-1.5"><Skeleton className="h-3 w-1/3 rounded" /><Skeleton className="h-2.5 w-2/3 rounded" /></div>
          <Skeleton className="h-3 w-12 rounded" />
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------------------------

function AttentionItem({ row, stages, onOpen }: { row: AttentionRow; stages: StageOption[]; onOpen: () => void }) {
  const stage = describeStage(stages, row.stage);
  const status = AI_STATUS[row.aiResponseStatus];
  const wait = waited(row.waitingMinutes);
  const long = (row.waitingMinutes ?? 0) >= 120;
  return (
    <li>
      <button type="button" onClick={onOpen}
        className="group flex w-full items-start gap-3 px-4 py-3 text-left transition-colors duration-100 hover:bg-surface-hover">
        <Avatar name={row.displayName} size={30} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="truncate text-dense font-medium text-fg">{row.displayName || 'Unnamed lead'}</span>
            {row.assignedToName ? <span className="hidden truncate text-meta text-fg-subtle sm:inline">{row.assignedToName}</span> : null}
            <span className={cx('ml-auto shrink-0 text-meta font-medium tnum', long ? 'text-caution' : 'text-fg-subtle')}>
              {wait ? (wait === 'just now' ? wait : `${wait} waiting`) : ''}
            </span>
          </span>
          <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-fg-muted">
            <span className="inline-flex shrink-0 items-center gap-1.5">
              <span className="h-2 w-2 rounded-[3px]" style={{ background: stage.color }} aria-hidden="true" />{stage.label}
            </span>
            {status && row.aiResponseStatus !== 'needs_review' ? <Pill tone={status.tone} title={status.definition}>{status.label}</Pill> : null}
            <span className="min-w-0 truncate text-fg-subtle">{row.reason}</span>
          </span>
        </span>
      </button>
    </li>
  );
}

// ---------------------------------------------------------------------------------------------
// Follow-ups
// ---------------------------------------------------------------------------------------------

function ReminderItem({ row, timeZone, onOpen }: { row: ReminderRow; timeZone: string; onOpen?: () => void }) {
  const due = new Date(row.dueAt);
  const sameDay = due.toLocaleDateString(undefined, { timeZone }) === new Date().toLocaleDateString(undefined, { timeZone });
  const when = sameDay
    ? due.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone })
    : due.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone });
  const body = (
    <>
      <span className={cx('w-17 shrink-0 pt-px text-meta font-medium tnum', row.overdue ? 'text-negative' : 'text-fg-muted')}>
        {row.overdue ? 'Overdue' : when}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-dense text-fg">{row.title || 'Untitled follow-up'}</span>
        <span className="block truncate text-meta text-fg-subtle">
          {row.isPersonal ? 'Personal reminder' : row.leadName ?? 'No lead'}
          {row.overdue ? ` · was due ${when}` : ''}
        </span>
      </span>
    </>
  );
  return (
    <li>
      {onOpen ? (
        <button type="button" onClick={onOpen} className="flex w-full items-start gap-3 px-4 py-2.5 text-left transition-colors duration-100 hover:bg-surface-hover">{body}</button>
      ) : (
        <div className="flex items-start gap-3 px-4 py-2.5">{body}</div>
      )}
    </li>
  );
}

// ---------------------------------------------------------------------------------------------
// Pipeline and pulse
// ---------------------------------------------------------------------------------------------

function PipelineBar({ counts, stages }: { counts: AnalyticsBreakdowns['currentStageCounts']; stages: StageOption[] }) {
  const rows = counts.filter((row) => row.count > 0);
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  if (!total) return <p className="px-4 py-6 text-dense text-fg-muted">No open leads in the pipeline yet.</p>;
  const ordered = [...rows].sort((a, b) => {
    const ia = describeStage(stages, a.stage); const ib = describeStage(stages, b.stage);
    const ra = ia.terminal ? 100 : ia.index < 0 ? 50 : ia.index; const rb = ib.terminal ? 100 : ib.index < 0 ? 50 : ib.index;
    return ra - rb;
  });
  return (
    <div className="px-4 py-4">
      <div className="flex h-2.5 gap-[2px] overflow-hidden rounded-full" role="img"
        aria-label={ordered.map((row) => `${row.label}: ${row.count}`).join(', ')}>
        {ordered.map((row) => (
          <span key={row.stage} className="h-full first:rounded-l-full last:rounded-r-full"
            style={{ width: `${(row.count / total) * 100}%`, background: describeStage(stages, row.stage).color }} />
        ))}
      </div>
      <ul className="mt-3.5 grid gap-1.5">
        {ordered.map((row) => (
          <li key={row.stage} className="flex items-center gap-2 text-dense">
            <span className="h-2 w-2 rounded-[3px]" style={{ background: describeStage(stages, row.stage).color }} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate text-fg-muted">{row.label || describeStage(stages, row.stage).label}</span>
            <span className="tnum font-medium text-fg">{row.count}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Sparkline({ values, color = 'var(--brand)' }: { values: number[]; color?: string }) {
  const width = 96; const height = 28;
  const max = Math.max(1, ...values);
  const step = values.length > 1 ? width / (values.length - 1) : width;
  const points = values.map((value, index) => `${(index * step).toFixed(1)},${(height - 2 - (value / max) * (height - 4)).toFixed(1)}`);
  const area = `0,${height} ${points.join(' ')} ${width},${height}`;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" className="overflow-visible lg:h-auto lg:min-w-0">
      <polygon points={area} fill={color} opacity={0.1} />
      <polyline points={points.join(' ')} fill="none" stroke={color} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
      {values.length ? <circle cx={(values.length - 1) * step} cy={points[points.length - 1].split(',')[1]} r={2.2} fill={color} /> : null}
    </svg>
  );
}

const PULSE: { key: keyof Omit<AnalyticsTrends['points'][number], 'day'>; label: string; color: string }[] = [
  { key: 'conversationsCreated', label: 'New conversations', color: 'var(--brand)' },
  { key: 'enquiriesConfirmed', label: 'Confirmed enquiries', color: 'var(--positive)' },
  { key: 'inboundMessages', label: 'Messages in', color: 'var(--notice)' },
  { key: 'outboundMessagesDelivered', label: 'Replies delivered', color: 'var(--ai)' },
];

function Pulse({ trends }: { trends: AnalyticsTrends }) {
  return (
    <div className="grid grid-cols-2 divide-line sm:grid-cols-4 sm:divide-x">
      {PULSE.map((metric) => {
        const values = trends.points.map((point) => point[metric.key]);
        const total = values.reduce((sum, value) => sum + value, 0);
        return (
          <div key={metric.key} className="flex flex-col gap-2 px-4 py-3.5" title={trends.definitions?.[metric.key]}>
            <span className="text-meta text-fg-muted">{metric.label}</span>
            <span className="flex items-end justify-between gap-2">
              <span className="text-title font-semibold tnum tracking-[-0.01em] text-fg">{total.toLocaleString()}</span>
              <Sparkline values={values} color={metric.color} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------------------------

export function Overview({ name, organizationId, showReminders, canManageKnowledge, onNavigate, onOpenConversation, onCreateLead }: {
  name?: string;
  organizationId?: string;
  showReminders: boolean;
  canManageKnowledge: boolean;
  onNavigate: (view: WorkspaceView) => void;
  onOpenConversation: (id: string) => void;
  onCreateLead?: () => void;
}) {
  const { authedRequest } = useAuth();
  const [revision, setRevision] = useState(0);
  const [stages, setStages] = useState<StageOption[]>(mergeStages());

  useEffect(() => {
    let active = true;
    authedRequest((token) => listStages({ token }))
      .then((payload) => { if (active) setStages(mergeStages(payload?.data ?? [])); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [authedRequest]);

  // The queue looks back 30 days so a thread that went quiet last week still surfaces; the
  // pulse is the last seven days. Both ranges are stated beside the figures they produce.
  const attention = useResult<AnalyticsAttentionList>(
    () => authedRequest((token) => getAnalyticsAttention({ token, query: { preset: 'last_30_days' }, limit: 8 })), [authedRequest, revision]);
  const reminders = useResult<AnalyticsReminders>(
    showReminders ? () => authedRequest((token) => getAnalyticsReminders({ token, query: { preset: 'today' }, limit: 6 })) : null, [authedRequest, revision, showReminders]);
  const trends = useResult<AnalyticsTrends>(
    () => authedRequest((token) => getAnalyticsTrends({ token, query: { preset: 'last_7_days' } })), [authedRequest, revision]);
  const breakdowns = useResult<AnalyticsBreakdowns>(
    () => authedRequest((token) => getAnalyticsBreakdowns({ token, query: { preset: 'last_30_days' } })), [authedRequest, revision]);

  const today = useMemo(() => new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }), []);
  const firstName = name?.trim().split(/\s+/)[0];

  const summary = (() => {
    if (attention.state !== 'ready') return null;
    const parts: string[] = [];
    const waiting = attention.data.total;
    parts.push(waiting ? `${waiting} conversation${waiting === 1 ? '' : 's'} need${waiting === 1 ? 's' : ''} you` : 'Nothing is waiting on you');
    if (reminders.state === 'ready') {
      const { overdue, dueToday } = reminders.data.counts;
      if (overdue.value) parts.push(`${overdue.value} follow-up${overdue.value === 1 ? ' is' : 's are'} overdue`);
      else if (dueToday.value) parts.push(`${dueToday.value} follow-up${dueToday.value === 1 ? '' : 's'} due today`);
    }
    return parts.join(' · ');
  })();

  return (
    <div className="crm h-full overflow-y-auto bg-canvas">
      <div className="mx-auto w-full max-w-[1200px] px-4 2xl:max-w-[1360px] pb-12 pt-5 sm:px-5 sm:pt-7 md:px-8">
        <header className="anim-rise flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end sm:gap-x-6">
          <div className="min-w-0 flex-1">
            <p className="text-meta text-fg-subtle">{today}</p>
            <h1 className="mt-1 text-display font-semibold tracking-[-0.02em] text-fg">
              {greeting()}{firstName ? `, ${firstName}` : ''}
            </h1>
            <p className="mt-1.5 min-h-[1.5em] text-body text-fg-muted">
              {summary ?? (attention.state === 'loading' ? <Skeleton className="inline-block h-3.5 w-64 rounded align-middle" /> : null)}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" icon="inbox" onClick={() => onNavigate('inbox')}>Open inbox</Button>
            <IconButton icon="refresh" label="Refresh" size="sm" onClick={() => setRevision((value) => value + 1)} />
          </div>
        </header>

        {organizationId ? (
          <GetStarted key={organizationId} organizationId={organizationId} canManageKnowledge={canManageKnowledge}
            revision={revision} onNavigate={onNavigate} onCreateLead={onCreateLead} />
        ) : null}

        <div className="mt-5 grid items-start gap-4 sm:mt-7 sm:gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="grid min-w-0 gap-5">
            <Panel title="Needs you"
              meta={attention.state === 'ready' && attention.data.total ? <span className="tnum">{attention.data.total} · longest waiting first</span> : 'Last 30 days'}
              action={attention.state === 'ready' && attention.data.total > attention.data.rows.length
                ? <Button variant="ghost" size="xs" iconRight="arrowRight" onClick={() => onNavigate('analytics')}>All {attention.data.total}</Button> : null}>
              {attention.state === 'loading' ? <RowsSkeleton rows={5} /> : null}
              {attention.state === 'error' ? <Unavailable what="The attention list" /> : null}
              {attention.state === 'ready' && attention.data.rows.length === 0 ? (
                <div className="flex items-center gap-3 px-4 py-7">
                  <span className="grid h-9 w-9 place-items-center rounded-full bg-positive-soft text-positive"><Icon name="checkCheck" size={17} /></span>
                  <div>
                    <p className="text-dense font-medium text-fg">You’re all caught up</p>
                    <p className="text-meta text-fg-muted">No conversation is waiting on a person right now.</p>
                  </div>
                </div>
              ) : null}
              {attention.state === 'ready' && attention.data.rows.length ? (
                <ul className="divide-y divide-line">
                  {attention.data.rows.map((row) => (
                    <AttentionItem key={row.conversationId} row={row} stages={stages} onOpen={() => onOpenConversation(row.conversationId)} />
                  ))}
                </ul>
              ) : null}
            </Panel>

            <Panel title="This week" meta="Last 7 days"
              action={<Button variant="ghost" size="xs" iconRight="arrowRight" onClick={() => onNavigate('analytics')}>Analytics</Button>}>
              {trends.state === 'loading' ? <div className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14 rounded-card" />)}</div> : null}
              {trends.state === 'error' ? <Unavailable what="This week’s activity" /> : null}
              {trends.state === 'ready' ? <Pulse trends={trends.data} /> : null}
            </Panel>
          </div>

          <div className="grid min-w-0 items-start gap-5 md:grid-cols-2 xl:grid-cols-1">
            {showReminders ? (
              <Panel title="Follow-ups"
                meta={reminders.state === 'ready' ? (
                  <span className="tnum">
                    {reminders.data.counts.overdue.value ? <span className="text-negative">{reminders.data.counts.overdue.value} overdue</span> : null}
                    {reminders.data.counts.overdue.value && reminders.data.counts.dueToday.value ? ' · ' : ''}
                    {reminders.data.counts.dueToday.value ? `${reminders.data.counts.dueToday.value} today` : null}
                  </span>
                ) : undefined}
                action={<Tooltip label="All tasks"><IconButton icon="arrowUpRight" label="Open tasks" size="xs" onClick={() => onNavigate('tasks')} /></Tooltip>}>
                {reminders.state === 'loading' ? <RowsSkeleton rows={3} /> : null}
                {reminders.state === 'error' ? <Unavailable what="Follow-ups" /> : null}
                {reminders.state === 'ready' && reminders.data.next.length === 0 ? (
                  <p className="px-4 py-6 text-dense text-fg-muted">No follow-ups scheduled. Add one from any lead.</p>
                ) : null}
                {reminders.state === 'ready' && reminders.data.next.length ? (
                  <ul className="divide-y divide-line">
                    {reminders.data.next.map((row) => (
                      <ReminderItem key={row.id} row={row} timeZone={reminders.data.range.timeZone}
                        onOpen={row.conversationId ? () => onOpenConversation(row.conversationId as string) : undefined} />
                    ))}
                  </ul>
                ) : null}
              </Panel>
            ) : null}

            <Panel title="Pipeline" meta={breakdowns.state === 'ready' ? 'Right now' : undefined}
              action={<Tooltip label="Open the pipeline"><IconButton icon="kanban" label="Open leads" size="xs" onClick={() => onNavigate('leads')} /></Tooltip>}>
              {breakdowns.state === 'loading' ? <div className="space-y-3 p-4"><Skeleton className="h-2.5 rounded-full" />{[0, 1, 2].map((i) => <Skeleton key={i} className="h-3 w-3/4 rounded" />)}</div> : null}
              {breakdowns.state === 'error' ? <Unavailable what="The pipeline" /> : null}
              {breakdowns.state === 'ready' ? <PipelineBar counts={breakdowns.data.currentStageCounts} stages={stages} /> : null}
            </Panel>

            <QuickLinks onNavigate={onNavigate} />
          </div>
        </div>
      </div>
    </div>
  );
}

function QuickLinks({ onNavigate }: { onNavigate: (view: WorkspaceView) => void }) {
  const links: { view: WorkspaceView; label: string; icon: IconName }[] = [
    { view: 'calendar', label: 'Calendar', icon: 'calendar' },
    { view: 'assistant', label: 'Ask the assistant', icon: 'sparkles' },
    { view: 'lead-sources', label: 'Lead sources', icon: 'plug' },
  ];
  return (
    <nav aria-label="Shortcuts" className="flex flex-wrap gap-2 md:col-span-2 xl:col-span-1">
      {links.map((link) => (
        <button key={link.view} type="button" onClick={() => onNavigate(link.view)}
          className="pressable inline-flex h-8 items-center gap-1.5 rounded-ctl border border-line bg-surface px-2.5 text-dense text-fg-muted shadow-[var(--shadow-1)] hover:border-line-strong hover:text-fg">
          <Icon name={link.icon} size={14} className={link.view === 'assistant' ? 'text-ai' : 'text-fg-subtle'} /> {link.label}
        </button>
      ))}
    </nav>
  );
}
