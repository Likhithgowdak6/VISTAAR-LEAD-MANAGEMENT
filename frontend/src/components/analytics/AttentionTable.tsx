/**
 * The list the whole screen exists to produce: conversations somebody has to deal with.
 *
 * ONE RENDERING PATH, NOT TWO. The obvious way to make a table work on a phone is a `<table>`
 * for desktop and a stack of cards for mobile, both in the markup, one hidden by a media
 * query. That ships every row twice to the accessibility tree and to any test that queries by
 * text. Instead each row is a single grid that reflows: stacked label/value pairs on a phone,
 * aligned columns from `md` up, where the per-row labels are hidden and one header row takes
 * over. The row is a button, so it is reachable by keyboard and hits the 44px target.
 *
 * `reason` is given the most room because it is the only column that says what to DO.
 */
import type { AttentionRow } from '../../types/analytics';

import { AI_STATUS } from '../../crm/leads/model';
import { cx } from '../../crm/ui/cx';
import { Button, EmptyState, Pill, Section, Skeleton } from '../../crm/ui/primitives';
import {
  AI_STATUS_LABELS,
  DASH,
  ENQUIRY_CLASS_LABELS,
  formatStamp,
  formatWaiting,
} from './AnalyticsFormat';

type Props = {
  rows: AttentionRow[];
  total: number;
  limit: number;
  skip: number;
  loading: boolean;
  exporting: boolean;
  onPage: (skip: number) => void;
  onExport: () => void;
  onOpenConversation?: (conversationId: string) => void;
};

const COLUMNS = 'md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1.15fr)_minmax(0,0.9fr)_minmax(0,0.9fr)_minmax(0,0.9fr)_minmax(0,1.45fr)]';

/** A phone-only field label. Hidden from `md` up, where the header row says the same thing. */
const FieldLabel = ({ children }: { children: React.ReactNode }) => (
  <span className="block text-caption text-fg-subtle md:hidden">{children}</span>
);

const AttentionTable = ({
  rows,
  total,
  limit,
  skip,
  loading,
  exporting,
  onPage,
  onExport,
  onOpenConversation,
}: Props) => {
  const from = total === 0 ? 0 : skip + 1;
  const to = Math.min(skip + rows.length, total);
  const hasPrevious = skip > 0;
  const hasNext = skip + rows.length < total;

  return (
    <Section
      title="Needs attention"
      className="overflow-hidden"
      actions={
        <div className="flex shrink-0 items-center gap-3">
          <span className="tnum text-meta text-fg-subtle">
            {total === 0 ? 'None' : `${from}–${to} of ${total.toLocaleString()}`}
          </span>
          <Button
            size="sm"
            icon="download"
            onClick={onExport}
            disabled={exporting}
            className="max-sm:h-10"
          >
            {exporting ? 'Exporting…' : 'Export CSV'}
          </Button>
        </div>
      }
    >
      {/* The header exists only where the columns line up. */}
      <div
        className={`hidden h-9 items-center gap-x-3 border-b border-line bg-surface-sunken px-4 md:grid ${COLUMNS}`}
        aria-hidden="true"
      >
        {['Customer', 'Classification', 'AI status', 'Stage', 'Owner', 'Waiting', 'Reason'].map(
          (heading) => (
            <span key={heading} className="truncate text-meta font-medium text-fg-muted">
              {heading}
            </span>
          ),
        )}
      </div>

      {loading ? (
        <div aria-busy="true">
          <p className="sr-only">Loading…</p>
          <ul className="divide-y divide-line" aria-hidden="true">
            {[0, 1, 2, 3].map((row) => (
              <li key={row} className={`grid grid-cols-2 gap-x-3 gap-y-2 px-4 py-3 md:items-center ${COLUMNS}`}>
                <Skeleton className="col-span-2 h-4 w-32 md:col-span-1" />
                <Skeleton className="h-3.5 w-16" />
                <Skeleton className="h-5 w-20" />
                <Skeleton className="h-3.5 w-14" />
                <Skeleton className="h-3.5 w-16" />
                <Skeleton className="h-3.5 w-12" />
                <Skeleton className="col-span-2 h-3.5 w-full md:col-span-1" />
              </li>
            ))}
          </ul>
        </div>
      ) : rows.length === 0 ? (
        <EmptyState
          compact
          icon="checkCircle"
          title="Nothing is waiting on you in this range."
        />
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((row) => {
            const waiting = formatWaiting(row.waitingMinutes);

            return (
              <li key={row.conversationId}>
                <button
                  type="button"
                  onClick={() => onOpenConversation?.(row.conversationId)}
                  className={`focus-inset grid w-full grid-cols-2 gap-x-3 gap-y-2 px-4 py-3 text-left transition-colors duration-100 hover:bg-surface-hover md:min-h-11 md:items-center md:py-2 ${COLUMNS}`}
                >
                  <span className="col-span-2 min-w-0 md:col-span-1">
                    <span className="block truncate text-dense font-medium text-fg">
                      {row.displayName}
                    </span>
                    {/* Only present when the caller holds the reveal permission; absent is not
                        the same as "no phone number", so nothing is printed when it is null. */}
                    {row.phone ? (
                      <span className="tnum block truncate text-caption text-fg-subtle">
                        {row.phone}
                      </span>
                    ) : null}
                  </span>

                  <span className="min-w-0 text-dense text-fg-muted">
                    <FieldLabel>Classification</FieldLabel>
                    <span className="block truncate">
                      {ENQUIRY_CLASS_LABELS[row.enquiryClass] ?? row.enquiryClass}
                    </span>
                  </span>

                  <span className="min-w-0">
                    <FieldLabel>AI status</FieldLabel>
                    <Pill tone={AI_STATUS[row.aiResponseStatus]?.tone ?? 'neutral'}>
                      {AI_STATUS_LABELS[row.aiResponseStatus] ?? row.aiResponseStatus}
                    </Pill>
                  </span>

                  <span className="min-w-0 text-dense text-fg-muted">
                    <FieldLabel>Stage</FieldLabel>
                    <span className="block truncate">{row.stage}</span>
                  </span>

                  <span className="min-w-0 text-dense">
                    <FieldLabel>Owner</FieldLabel>
                    <span className={cx('block truncate', row.assignedToName ? 'text-fg-muted' : 'text-fg-subtle')}>
                      {row.assignedToName ?? 'Unassigned'}
                    </span>
                  </span>

                  <span className="min-w-0 text-dense">
                    <FieldLabel>Waiting</FieldLabel>
                    <span
                      className={cx('tnum block font-medium', waiting === DASH ? 'text-fg-subtle' : 'text-caution')}
                      data-unknown={waiting === DASH ? 'true' : 'false'}
                      title={`Last inbound ${formatStamp(row.lastInboundAt)}`}
                    >
                      {waiting}
                    </span>
                    <span className="tnum block truncate text-caption text-fg-subtle">
                      {formatStamp(row.lastInboundAt)}
                    </span>
                  </span>

                  <span className="col-span-2 min-w-0 text-dense leading-snug text-fg md:col-span-1">
                    <FieldLabel>Reason</FieldLabel>
                    <span className="block">{row.reason}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {hasPrevious || hasNext ? (
        <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-2">
          <Button
            size="sm"
            icon="chevronLeft"
            onClick={() => onPage(Math.max(0, skip - limit))}
            disabled={!hasPrevious || loading}
            className="max-sm:h-10"
          >
            Previous
          </Button>
          <Button
            size="sm"
            iconRight="chevronRight"
            onClick={() => onPage(skip + limit)}
            disabled={!hasNext || loading}
            className="max-sm:h-10"
          >
            Next
          </Button>
        </div>
      ) : null}
    </Section>
  );
};

export default AttentionTable;
