/**
 * Analytics & Insights.
 *
 * WHAT THIS SCREEN REFUSES TO DO. There is no deal value in this schema, so Open pipeline is a count
 * of leads and never an amount. There is no stage-transition history and no
 * assignment history, so there is no funnel, no time-in-stage and no win rate. And because the
 * classifications live in current-state columns that are overwritten in place, they are
 * reported as of now and are never drawn against a date. The trend chart uses only fields that
 * are stamped once. Every one of those absences is stated on the screen rather than filled in
 * with something that looks like an answer.
 *
 * SIX REQUESTS, TWO EFFECTS. The five summary panels share one date range and are fetched
 * together so they can never disagree about the window they describe; a partial failure blanks
 * the lot rather than leaving four fresh panels beside one stale one. The reminders overview is
 * in that batch even though three of its four counts ignore the range, because its fourth -
 * completed - does not, and splitting it would let one panel describe two windows at once. The
 * attention list is fetched separately because it also pages, and re-pulling five aggregates to
 * turn a page would be wasteful and would make the summary flicker.
 *
 * NAVIGATION IS NOT THIS SCREEN'S JOB. Drilling into a card and opening a conversation are
 * handed up as callbacks, so the shell owns routing and this page stays renderable in a test
 * without one.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  downloadAttentionCsv,
  getAnalyticsAiPerformance,
  getAnalyticsAttention,
  getAnalyticsBreakdowns,
  getAnalyticsOverview,
  getAnalyticsReminders,
  getAnalyticsTrends,
} from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import { useFeatures } from '../lib/features';
import { Icon } from '../crm/ui/icons';
import { Button, Skeleton } from '../crm/ui/primitives';
import AiPerformancePanel from '../components/analytics/AiPerformancePanel';
import AiUsagePanel from '../components/analytics/AiUsagePanel';
import SalesConversionsPanel from '../components/analytics/SalesConversionsPanel';
import AttentionTable from '../components/analytics/AttentionTable';
import BreakdownsPanel from '../components/analytics/BreakdownsPanel';
import ClassificationPanel from '../components/analytics/ClassificationPanel';
import DateRangeControl from '../components/analytics/DateRangeControl';
import LeadOverview from '../components/analytics/LeadOverview';
import KpiGrid, { type DrillFilters } from '../components/analytics/KpiGrid';
import RemindersOverviewPanel from '../components/analytics/RemindersOverviewPanel';
import TrendsChart from '../components/analytics/TrendsChart';
import { type AuthValue } from '../components/types';
import { hasPermission, PERMISSIONS } from '../lib/permissions';
import type {
  AnalyticsAiPerformance,
  AnalyticsAttentionList,
  AnalyticsBreakdowns,
  AnalyticsOverview,
  AnalyticsQuery,
  AnalyticsReminders,
  AnalyticsTrends,
  DateRangePreset,
} from '../types/analytics';

const PAGE_SIZE = 25;

type Props = {
  /** Opens one conversation in the inbox. */
  onOpenConversation?: (conversationId: string) => void;
  /** Hands the inbox the exact filters the clicked number was computed under. */
  onDrillDown?: (filters: DrillFilters) => void;
};

const AnalyticsPage = ({ onOpenConversation, onDrillDown }: Props) => {
  const { authedRequest, permissions } = useAuth() as AuthValue;
  const [salesOpen, setSalesOpen] = useState(false);
  const can = useFeatures();
  // Sales conversions is the Advanced sales reports feature; the attention list and its CSV are
  // Full reporting. Locked, they are not fetched at all - not fetched and then hidden.
  const reportingAllowed = can('full_reporting');
  // Workspace-wide, like the rest of this page's aggregates; crm-api checks the same pair.
  const canViewAiUsage = hasPermission(permissions, PERMISSIONS.CONVERSATIONS_READ_ALL)
    || hasPermission(permissions, PERMISSIONS.SETTINGS_MANAGE);
  const canViewSales = can('sales_reports') && hasPermission(permissions, PERMISSIONS.CONVERSATIONS_READ_ALL)
    && hasPermission(permissions, PERMISSIONS.INVOICES_READ);

  const [preset, setPreset] = useState<DateRangePreset>('last_30_days');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const [overview, setOverview] = useState<AnalyticsOverview | null>(null);
  const [trends, setTrends] = useState<AnalyticsTrends | null>(null);
  const [performance, setPerformance] = useState<AnalyticsAiPerformance | null>(null);
  const [breakdowns, setBreakdowns] = useState<AnalyticsBreakdowns | null>(null);
  const [reminders, setReminders] = useState<AnalyticsReminders | null>(null);
  const [attention, setAttention] = useState<AnalyticsAttentionList | null>(null);

  const [loadingSummary, setLoadingSummary] = useState(true);
  const [loadingAttention, setLoadingAttention] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [skip, setSkip] = useState(0);
  // Bumped by Retry. Having the effects depend on it re-runs them without duplicating the
  // fetch logic into a second code path that could drift from the first.
  const [reloadToken, setReloadToken] = useState(0);

  // A custom range is only a range once BOTH ends exist and they are the right way round.
  // Firing a request on a half-typed date would return a window nobody asked for.
  const customReady = preset !== 'custom' || (fromDate !== '' && toDate !== '' && fromDate <= toDate);

  const query = useMemo<AnalyticsQuery>(
    () => (preset === 'custom' ? { preset, fromDate, toDate } : { preset }),
    [preset, fromDate, toDate],
  );

  useEffect(() => {
    if (!customReady) return;

    let cancelled = false;

    const run = async () => {
      setLoadingSummary(true);

      try {
        // In parallel: five reads of the same window, so they land as one consistent picture.
        const [
          overviewResponse,
          trendsResponse,
          performanceResponse,
          breakdownsResponse,
          remindersResponse,
        ] = await Promise.all([
          authedRequest((token) => getAnalyticsOverview({ token, query })),
          authedRequest((token) => getAnalyticsTrends({ token, query })),
          authedRequest((token) => getAnalyticsAiPerformance({ token, query })),
          authedRequest((token) => getAnalyticsBreakdowns({ token, query })),
          authedRequest((token) => getAnalyticsReminders({ token, query })),
        ]);

        if (cancelled) return;

        setOverview(overviewResponse?.data ?? null);
        setTrends(trendsResponse?.data ?? null);
        setPerformance(performanceResponse?.data ?? null);
        setBreakdowns(breakdownsResponse?.data ?? null);
        setReminders(remindersResponse?.data ?? null);
        setError(null);
      } catch (loadError: unknown) {
        if (cancelled) return;

        // Blanked rather than left stale: a panel showing last week's numbers under this
        // week's heading is worse than a panel showing nothing.
        setOverview(null);
        setTrends(null);
        setPerformance(null);
        setBreakdowns(null);
        setReminders(null);
        setError(loadError instanceof Error ? loadError.message : 'Unable to load analytics.');
      } finally {
        if (!cancelled) setLoadingSummary(false);
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [authedRequest, query, customReady, reloadToken]);

  useEffect(() => {
    if (!customReady || !reportingAllowed) return;

    let cancelled = false;

    const run = async () => {
      setLoadingAttention(true);

      try {
        const response = await authedRequest((token) =>
          getAnalyticsAttention({ token, query, limit: PAGE_SIZE, skip }),
        );

        if (cancelled) return;

        setAttention(response?.data ?? null);
      } catch (loadError: unknown) {
        if (cancelled) return;

        setAttention(null);
        setError(loadError instanceof Error ? loadError.message : 'Unable to load analytics.');
      } finally {
        if (!cancelled) setLoadingAttention(false);
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [authedRequest, query, skip, customReady, reloadToken, reportingAllowed]);

  const changePreset = (next: DateRangePreset) => {
    setPreset(next);
    // Page 3 of the old window is not page 3 of the new one.
    setSkip(0);
  };

  const changeCustom = (nextFrom: string, nextTo: string) => {
    setFromDate(nextFrom);
    setToDate(nextTo);
    setSkip(0);
  };

  const exportCsv = useCallback(async () => {
    setExporting(true);
    setError(null);
    setNotice(null);

    try {
      const blob = await authedRequest((token) => downloadAttentionCsv({ token, query }));

      // jsdom and older embedded webviews have no object-URL support. Saying so beats a
      // silent no-op that looks like the download was blocked by the browser.
      if (typeof URL.createObjectURL !== 'function') {
        setError('This browser cannot download files directly.');
        return;
      }

      const href = URL.createObjectURL(blob);
      const anchor = document.createElement('a');

      anchor.href = href;
      anchor.download = 'needs-attention.csv';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(href);
      setNotice('CSV downloaded.');
    } catch (exportError: unknown) {
      setError(exportError instanceof Error ? exportError.message : 'Could not export the CSV.');
    } finally {
      setExporting(false);
    }
  }, [authedRequest, query]);

  const range = overview?.range ?? trends?.range ?? attention?.range ?? null;
  const firstLoad = loadingSummary && overview === null;

  return (
    <div className="mx-auto flex w-full max-w-[1400px] flex-col 2xl:max-w-[1560px] gap-4 px-4 py-5 sm:px-6 sm:py-6 lg:px-8">
      <header className="flex flex-col gap-3 xl:flex-row xl:items-start xl:justify-between xl:gap-6">
        <div className="min-w-0">
          <h1 className="text-title font-semibold tracking-[-0.01em] text-fg">Analytics</h1>
          <p className="mt-0.5 max-w-xl text-dense text-fg-muted">
            What came in, what the AI did about it, and what is still waiting on you. Press the ?
            beside a number for its definition.
          </p>
        </div>

        <DateRangeControl
          preset={preset}
          fromDate={fromDate}
          toDate={toDate}
          resolved={range}
          onPresetChange={changePreset}
          onCustomChange={changeCustom}
        />
      </header>

      {!customReady ? (
        <p className="flex items-center gap-2 rounded-card border border-line bg-surface px-4 py-2.5 text-dense text-fg-muted">
          <Icon name="calendar" size={15} className="shrink-0 text-fg-subtle" />
          Pick a start and an end date. The end cannot be before the start.
        </p>
      ) : null}

      {/* Dashes until both custom dates are in: the last period's counts would sit under the wrong one. */}
      <LeadOverview overview={customReady ? overview : null} loading={loadingSummary && customReady} />

      {/* Under the overview. Collapsed until asked for: the report is only fetched once the
          panel is opened. */}
      {canViewSales && (
        <details
          className="group overflow-hidden rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]"
          onToggle={(event) => setSalesOpen(event.currentTarget.open)}
        >
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 py-2.5 text-dense font-semibold text-fg transition-colors duration-100 hover:bg-surface-hover [&::-webkit-details-marker]:hidden">
            <Icon
              name="chevronRight"
              size={14}
              className="shrink-0 text-fg-subtle transition-transform duration-150 group-open:rotate-90"
            />
            Sales conversions
          </summary>
          {salesOpen && customReady && <SalesConversionsPanel query={query} />}
        </details>
      )}

      {notice ? (
        <p
          role="status"
          className="anim-fade flex items-center gap-2 rounded-card border border-line bg-positive-soft px-4 py-2.5 text-dense font-medium text-fg"
        >
          <Icon name="checkCircle" size={15} className="shrink-0 text-positive" />
          {notice}
        </p>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="anim-fade flex flex-wrap items-center gap-3 rounded-card border border-line bg-negative-soft px-4 py-2.5"
        >
          <Icon name="alertCircle" size={16} className="shrink-0 text-negative" />
          <span className="min-w-0 flex-1 text-dense text-fg">{error}</span>
          <Button
            size="sm"
            icon="refresh"
            className="max-sm:h-10"
            onClick={() => {
              setError(null);
              setReloadToken((token) => token + 1);
            }}
          >
            Retry
          </Button>
        </div>
      ) : null}

      {firstLoad && customReady ? (
        <AnalyticsLoading />
      ) : (
        <>
          <KpiGrid overview={overview} onDrillDown={onDrillDown} />
          <ClassificationPanel overview={overview} onDrillDown={onDrillDown} />
          <TrendsChart trends={trends} />
          <AiPerformancePanel performance={performance} />
          <BreakdownsPanel breakdowns={breakdowns} />

          {/* Reminders sit beside the breakdowns rather than in the KPI row: three of its four
              numbers are "right now" and would be read as range-filtered up there. */}
          {/* `error` is handed down so the panel can say what actually went wrong in the space
              its numbers would have filled. Retrying stays with the page's own banner - five
              panels each offering their own Retry for one failed batch would be five buttons
              that all do the same thing. */}
          <RemindersOverviewPanel
            reminders={reminders}
            loading={loadingSummary}
            error={error}
            onOpenConversation={onOpenConversation}
          />

          {reportingAllowed ? <AttentionTable
            rows={attention?.rows ?? []}
            total={attention?.total ?? 0}
            limit={attention?.limit ?? PAGE_SIZE}
            skip={attention?.skip ?? skip}
            loading={loadingAttention}
            exporting={exporting}
            onPage={setSkip}
            onExport={() => void exportCsv()}
            onOpenConversation={onOpenConversation}
          /> : null}

          {canViewAiUsage ? <AiUsagePanel query={query} ready={customReady} /> : null}
        </>
      )}

      <aside aria-labelledby="analytics-how-to-read" className="rounded-panel border border-line px-4 py-3">
        <h2 id="analytics-how-to-read" className="text-dense font-semibold text-fg">
          How to read this
        </h2>
        <ul className="mt-1.5 list-disc space-y-1 pl-4 text-meta leading-relaxed text-fg-muted marker:text-fg-subtle">
          <li>
            <span className="font-medium text-fg">0</span> means it was counted and the answer was none.{' '}
            <span className="font-medium text-fg">—</span> means there is no number to show, and the
            panel says why.
          </li>
          <li>
            Classification and AI status describe conversations{' '}
            <span className="font-medium text-fg">as they stand now</span>. They are stored in fields
            that get overwritten, so they cannot be replayed over a date range.
          </li>
          <li>
            Leads, Qualified and Converted follow the date the lead was created.{' '}
            <span className="font-medium text-fg">Open pipeline</span> counts the leads being worked
            right now, whatever date is selected.
          </li>
          <li>
            This system records no deal value, so Open pipeline is a number of leads, not an amount
            of money.
          </li>
        </ul>
      </aside>
    </div>
  );
};

/** The first load: the shape of the page that is coming, not a spinner in a void. */
const AnalyticsLoading = () => (
  <div aria-busy="true" className="flex flex-col gap-4">
    <p role="status" className="sr-only">Loading analytics…</p>
    <div className="overflow-hidden rounded-panel border border-line bg-line" aria-hidden="true">
      <div className="grid grid-cols-2 gap-px md:grid-cols-4 min-[114rem]:grid-cols-8">
        {Array.from({ length: 8 }, (_, cell) => (
          <div key={cell} className="bg-surface px-3.5 py-3">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-2.5 h-6 w-12" />
          </div>
        ))}
      </div>
    </div>
    <div className="grid gap-4 lg:grid-cols-2" aria-hidden="true">
      {[3, 6].map((rows) => (
        <div key={rows} className="overflow-hidden rounded-panel border border-line bg-surface">
          <div className="flex h-11 items-center border-b border-line px-4">
            <Skeleton className="h-3.5 w-36" />
          </div>
          <div className="divide-y divide-line">
            {Array.from({ length: rows }, (_, row) => (
              <div key={row} className="flex h-10 items-center justify-between px-4">
                <Skeleton className="h-3 w-28" />
                <Skeleton className="h-3 w-8" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
    <div className="rounded-panel border border-line bg-surface" aria-hidden="true">
      <div className="flex h-11 items-center border-b border-line px-4">
        <Skeleton className="h-3.5 w-20" />
      </div>
      <div className="px-4 py-4">
        <Skeleton className="h-44 w-full" />
      </div>
    </div>
  </div>
);

export default AnalyticsPage;
