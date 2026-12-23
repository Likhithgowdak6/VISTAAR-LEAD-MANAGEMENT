/**
 * Reminders overview: what is still owed, and what is owed next.
 *
 * TWO KINDS OF NUMBER SIT SIDE BY SIDE HERE, and the panel's main job is to stop them being
 * read as one. Pending, overdue and due-today are OUTSTANDING NOW - they are taken at `asOf`
 * and the date range at the top of the page does not touch them. Completed is the only figure
 * counted over the range. Four numbers in a row invite being added up, so each tile says which
 * clock it is on, and the header says it again for the three that share one.
 *
 * THEY ALSO OVERLAP, deliberately. Overdue is a subset of pending; due-today is another subset
 * and it overlaps overdue, because a reminder due at nine this morning is both once it is past
 * nine. Nothing on this panel totals them, and the definition behind each "?" says why.
 *
 * WHY A PERSONAL REMINDER IS NOT A BUTTON. A row that is about a lead opens that conversation.
 * A personal reminder - "review the campaign at five" - has no conversation behind it, so there
 * is nothing to open, and a button that did nothing would teach the owner to distrust the other
 * rows. It renders as plain text and says, in the row and in its tooltip, why.
 *
 * DUE TIMES ARE DRAWN IN THE STUDIO'S ZONE, not the reader's. A reminder was set for five
 * o'clock in the business's own timezone; rendering it in the browser's would show the wrong
 * hour to anyone reading it from anywhere else.
 */
import type { AnalyticsReminders, DefinedCount, ReminderRow } from '../../types/analytics';

import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { EmptyState, Pill, Section, Skeleton } from '../../crm/ui/primitives';
import {
  countValue,
  DASH,
  formatCount,
  formatStamp,
  REMINDER_SOURCE_LABELS,
  UNTITLED_REMINDER,
} from './AnalyticsFormat';
import { DefinitionTip, NotShown } from './AnalyticsPrimitives';

type Props = {
  reminders: AnalyticsReminders | null;
  /** True while a load is in flight. Only shown as "loading" when there is nothing to keep. */
  loading?: boolean;
  /**
   * The page's load failure, if there was one. Shown in place of the numbers rather than
   * beside them - a stale count under a fresh heading is worse than no count. Retrying belongs
   * to the page's own banner, so there is no second Retry button in here.
   */
  error?: string | null;
  /** Opens the conversation a lead-linked reminder belongs to. */
  onOpenConversation?: (conversationId: string) => void;
};

const WHY_NOT_CLICKABLE =
  'A personal reminder is about your own work rather than a lead, so there is no conversation to open.';

/**
 * Why a row does not click through.
 *
 * Two wordings, because there are two reasons and only one of them is "this is personal". A
 * row that claims not to be personal and still carries no conversation id is a malformed row,
 * and saying "personal reminder" about it would be a guess dressed up as an explanation.
 */
const whyNotClickable = (row: ReminderRow): string =>
  row.isPersonal
    ? WHY_NOT_CLICKABLE
    : 'This reminder carries no conversation, so there is nothing to open.';

/** One count, with its definition one press away and its clock stated in the tile. */
const ReminderFigure = ({
  label,
  count,
  basis,
  fallbackDefinition,
  overRange = false,
}: {
  label: string;
  count: DefinedCount | undefined;
  /** Which clock this number is on. Printed, not implied. */
  basis: string;
  fallbackDefinition: string;
  /** Counted over the selected range rather than as of now - drawn in a different tone. */
  overRange?: boolean;
}) => {
  const text = formatCount(countValue(count));

  return (
    <div
      data-reminder-metric={label}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-1 bg-surface px-4 py-3"
    >
      <span className="min-w-0">
        <span className="block break-words text-meta font-medium text-fg-muted">{label}</span>
        <span
          className={cx(
            'tnum mt-1 block text-title tracking-[-0.01em]',
            text === DASH ? 'font-normal text-fg-subtle' : 'font-semibold text-fg',
          )}
          data-unknown={text === DASH ? 'true' : 'false'}
        >
          {text}
        </span>
        <Pill tone={overRange ? 'notice' : 'neutral'} className="mt-1.5">
          {basis}
        </Pill>
      </span>

      <DefinitionTip text={count?.definition ?? fallbackDefinition} label={label} />
    </div>
  );
};

/** The body of a row, identical whether or not the row turns out to be clickable. */
const RowBody = ({ row, timeZone }: { row: ReminderRow; timeZone: string | undefined }) => (
  <>
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
      <span
        className={cx(
          'min-w-0 truncate text-dense font-medium',
          row.title ? 'text-fg' : 'italic text-fg-subtle',
        )}
      >
        {/* Null is a real state on this model. Said plainly rather than filled in from the
            note or the lead's name, which would put words in the owner's mouth. */}
        {row.title ?? UNTITLED_REMINDER}
      </span>

      {row.overdue ? <Pill tone="negative">Overdue</Pill> : null}
    </span>

    <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 text-meta">
      <span className={row.isPersonal ? 'text-fg-subtle' : 'truncate text-fg-muted'}>
        {/* A personal reminder gets this label, never a borrowed lead name. A lead row with no
            display name gets the dash - the server did not send one, and inventing one here
            would be the same mistake one layer up. */}
        {row.isPersonal ? 'Personal reminder' : (row.leadName ?? DASH)}
      </span>

      <span className="tnum font-medium text-fg">{formatStamp(row.dueAt, timeZone)}</span>

      <span className="text-fg-subtle">{REMINDER_SOURCE_LABELS[row.source] ?? row.source}</span>

      {/* Absent for a manual reminder, and for an extracted one whose quote was not kept.
          Nothing is printed in that case rather than an empty pair of quote marks. */}
      {row.sourceQuote ? (
        <span className="min-w-0 basis-full truncate italic text-fg-muted" title={row.sourceQuote}>
          “{row.sourceQuote}”
        </span>
      ) : null}
    </span>

    <span className="truncate text-meta text-fg-muted md:text-right">
      {/* Unassigned is impossible on this model - assignedTo is required - so a missing name
          means the lookup found no user, which is stated rather than guessed at. */}
      {row.assignedToName ?? 'Assignee not found'}
    </span>
  </>
);

const ROW_LAYOUT =
  'grid w-full gap-x-4 gap-y-1 px-4 py-2.5 text-left md:grid-cols-[minmax(0,1.3fr)_minmax(0,2fr)_minmax(0,0.7fr)] md:items-baseline';

const RemindersOverviewPanel = ({
  reminders,
  loading = false,
  error = null,
  onOpenConversation,
}: Props) => {
  const counts = reminders?.counts;
  const rows = reminders?.next ?? [];
  const timeZone = reminders?.range.timeZone;

  const asOf = reminders?.asOf ? new Date(reminders.asOf) : null;
  /**
   * Drawn in the STUDIO's zone, not the reader's browser zone.
   *
   * Every due time above it is rendered in `range.timeZone`, and the counts were bucketed
   * against that same zone. A bare `toLocaleString()` here would print the reader's local time
   * with no suffix - so an owner opening this abroad would see due times at 09:30 IST beside an
   * "as of 04:00" line and conclude the overdue count was wrong.
   */
  const asOfText =
    asOf && !Number.isNaN(asOf.getTime()) && timeZone
      ? `${new Intl.DateTimeFormat('en-GB', {
          timeZone,
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        }).format(asOf)} ${timeZone}`
      : null;

  return (
    <Section
      title="Reminders overview"
      description="Outstanding now, except where marked"
      className="overflow-hidden"
    >
      {loading && !reminders ? (
        <div aria-busy="true">
          <p className="sr-only">Loading…</p>
          <div className="grid grid-cols-2 gap-px bg-line xl:grid-cols-4" aria-hidden="true">
            {[0, 1, 2, 3].map((tile) => (
              <div key={tile} className="bg-surface px-4 py-3">
                <Skeleton className="h-3 w-16" />
                <Skeleton className="mt-2.5 h-6 w-10" />
                <Skeleton className="mt-2 h-4 w-20" />
              </div>
            ))}
          </div>
        </div>
      ) : !reminders ? (
        <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
          <Icon name="alertCircle" size={18} className={error ? 'text-negative' : 'text-fg-subtle'} />
          <p data-reminders-error="true" className="max-w-md text-dense text-fg-muted">
            {/* The failure, in the server's own words, where the numbers would have been. Never
                a zero: "0 pending" would be a confident claim that nothing is owed. */}
            {error ?? 'Reminder figures were not returned by the server.'}
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-px border-b border-line bg-line xl:grid-cols-4">
            <ReminderFigure
              label="Pending"
              count={counts?.pending}
              basis="As of now"
              fallbackDefinition="Reminders still pending. Definition not supplied by the server."
            />
            <ReminderFigure
              label="Overdue"
              count={counts?.overdue}
              basis="As of now"
              fallbackDefinition="Pending reminders whose due time has passed. A subset of pending."
            />
            <ReminderFigure
              label="Due today"
              count={counts?.dueToday}
              basis={timeZone ? `Today, ${timeZone}` : 'Today'}
              fallbackDefinition="Pending reminders due inside today's local calendar day. A subset of pending that overlaps overdue."
            />
            <ReminderFigure
              label="Completed"
              count={counts?.completed}
              basis="In the range"
              overRange
              fallbackDefinition="Reminders completed inside the selected range, counted on their completion time."
            />
          </div>

          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-4 pb-2 pt-3">
            <h3 className="text-dense font-semibold text-fg">Next up</h3>
            <span className="text-meta text-fg-subtle">
              Soonest first{timeZone ? ` · times in ${timeZone}` : ''}
            </span>
          </div>

          {rows.length === 0 ? (
            <div className="border-t border-line">
              <EmptyState
                compact
                icon="alarm"
                title="Nothing is pending right now."
                body="Reminders appear here as soon as one is set — by hand, from something a lead said, or from a message you send yourself on WhatsApp."
              />
            </div>
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {rows.map((row) => {
                // Both conditions, resolved once. `isPersonal` is the server's own judgement
                // and the null id is the fact behind it; a row that somehow disagreed with
                // itself is treated as personal, which is the side that opens nothing.
                const opens = row.isPersonal ? null : row.conversationId;

                return (
                  <li key={row.id} data-reminder-row={row.id}>
                    {opens === null ? (
                      <div className={ROW_LAYOUT} title={whyNotClickable(row)}>
                        <RowBody row={row} timeZone={timeZone} />
                        <span className="col-span-full flex items-center gap-1.5 text-caption text-fg-subtle">
                          <Icon name="info" size={12} className="shrink-0" />
                          <span>{whyNotClickable(row)}</span>
                        </span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onOpenConversation?.(opens)}
                        className={cx(
                          ROW_LAYOUT,
                          'focus-inset transition-colors duration-100 hover:bg-surface-hover',
                        )}
                      >
                        <RowBody row={row} timeZone={timeZone} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <div className="border-t border-line px-4 py-2.5">
            <NotShown>
              {reminders.definitions.next ??
                'The nearest pending reminders, soonest first. A preview, not the whole list.'}
              {asOfText ? ` Outstanding counts taken ${asOfText}.` : ''}
            </NotShown>
          </div>
        </>
      )}
    </Section>
  );
};

export default RemindersOverviewPanel;
