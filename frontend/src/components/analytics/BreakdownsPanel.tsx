/**
 * Where things stand, cut four ways - and a list of the cuts this schema cannot make.
 *
 * THE "CURRENT STATE" LABEL IS LOAD-BEARING, not a caveat. There is no stage-transition history
 * in this database: the one activity-log call site that records a stage change is the manual
 * dashboard edit, it stores only the new stage, and all three automated transition paths skip
 * it. So these are counts of where conversations sit at `asOf`, and nothing here can become a
 * funnel, a time-in-stage, or a win rate over time. Owner counts have the same problem for the
 * same reason - assignment history stores no user id - so they are current assignment only.
 *
 * The unavailable list is rendered as a plain, quiet list because a reader who wonders where
 * the funnel went deserves a one-line answer rather than silence. It is the server's list, not
 * this component's opinion: if the backend stops sending it the block disappears rather than
 * this file asserting limitations it cannot verify.
 */
import type { AnalyticsBreakdowns } from '../../types/analytics';

import { Pill, Section } from '../../crm/ui/primitives';
import { DASH } from './AnalyticsFormat';
import { NotShown } from './AnalyticsPrimitives';

/** A labelled row with a proportional bar. The bar is scaled to the biggest row, not to a total. */
const BarRow = ({ label, count, max, note }: { label: string; count: number; max: number; note?: string }) => (
  <li className="px-4 py-2">
    <div className="flex items-baseline justify-between gap-3">
      <span className="min-w-0 truncate text-dense text-fg" title={label}>
        {label}
      </span>
      <span className="tnum shrink-0 text-dense font-medium text-fg">{count.toLocaleString()}</span>
    </div>
    <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-sunken" aria-hidden="true">
      <div
        className="h-full rounded-full bg-brand/55"
        style={{ width: max > 0 ? `${(count / max) * 100}%` : '0%' }}
      />
    </div>
    {note ? <p className="tnum mt-1 text-caption text-fg-subtle">{note}</p> : null}
  </li>
);

/** What a panel says when the server sent an empty list. */
const EmptyList = ({ children }: { children: React.ReactNode }) => (
  <p className="px-4 py-6 text-center text-dense text-fg-muted">{children}</p>
);

/** The quiet caveat under a panel's rows. */
const Footnote = ({ children }: { children: React.ReactNode }) => (
  <div className="border-t border-line px-4 py-2.5">
    <NotShown>{children}</NotShown>
  </div>
);

const BreakdownsPanel = ({ breakdowns }: { breakdowns: AnalyticsBreakdowns | null }) => {
  const stages = breakdowns?.currentStageCounts ?? [];
  const sources = breakdowns?.bySource ?? [];
  const owners = breakdowns?.byOwner ?? [];
  const unavailable = breakdowns?.unavailable ?? [];

  const stageMax = stages.reduce((best, entry) => Math.max(best, entry.count), 0);
  const sourceMax = sources.reduce((best, entry) => Math.max(best, entry.conversations), 0);
  const ownerMax = owners.reduce((best, entry) => Math.max(best, entry.conversations), 0);

  const asOf = breakdowns?.asOf ? new Date(breakdowns.asOf) : null;
  const asOfText = asOf && !Number.isNaN(asOf.getTime()) ? asOf.toLocaleString() : null;

  return (
    <div className="grid items-start gap-4 lg:grid-cols-2">
      <Section
        title="Current stage"
        // Said plainly and in the panel itself, because a reader who takes this for a funnel
        // will draw conclusions about conversion that the data cannot support.
        actions={<Pill tone="notice">Current state, not history</Pill>}
      >
        {stages.length === 0 ? (
          <EmptyList>No stage counts returned.</EmptyList>
        ) : (
          <ul className="py-1.5">
            {stages.map((entry) => (
              <BarRow
                key={entry.stage}
                // `label` is the display name when the server sends one; the raw key is a
                // readable fallback and is never replaced with a placeholder.
                label={entry.label ?? entry.stage}
                count={entry.count}
                max={stageMax}
              />
            ))}
          </ul>
        )}

        <Footnote>
          A snapshot{asOfText ? ` taken ${asOfText}` : ''}, not an aggregate over the range. This
          schema keeps no stage-transition history, so time-in-stage and conversion between
          stages cannot be computed.
        </Footnote>
      </Section>

      <Section title="By source" description="Conversations per source, with the enquiries among them">
        {sources.length === 0 ? (
          <EmptyList>No sources returned.</EmptyList>
        ) : (
          <ul className="py-1.5">
            {sources.map((entry) => (
              <BarRow
                key={entry.sourceId ?? `unattributed-${entry.sourceName}`}
                label={entry.sourceName}
                count={entry.conversations}
                max={sourceMax}
                note={`${entry.enquiries.toLocaleString()} enquiries · rate ${
                  typeof entry.enquiryRate === 'number' ? `${entry.enquiryRate}%` : DASH
                }`}
              />
            ))}
          </ul>
        )}
      </Section>

      <Section title="By owner" actions={<Pill tone="notice">Current assignment</Pill>}>
        {owners.length === 0 ? (
          <EmptyList>No owners returned.</EmptyList>
        ) : (
          <ul className="py-1.5">
            {owners.map((entry) => (
              <BarRow
                key={entry.userId ?? `unassigned-${entry.userName}`}
                label={entry.userName}
                count={entry.conversations}
                max={ownerMax}
                note={`${entry.enquiries.toLocaleString()} enquiries · ${entry.needsAttention.toLocaleString()} need attention`}
              />
            ))}
          </ul>
        )}

        <Footnote>
          Who holds a conversation now. Reassignment history stores no user id, so this cannot
          be attributed over time.
        </Footnote>
      </Section>

      {/* Reminder counts used to sit here as well. They are now rendered once, in the Reminders
          overview, which carries all four of them with their definitions - two cards showing
          the same "overdue" under two different wordings is how a dashboard loses an argument
          with its reader. The response still carries followUps; nothing on this page reads it. */}
      <Section title="Not shown, and why">
        {unavailable.length > 0 ? (
          <ul className="divide-y divide-line">
            {unavailable.map((entry) => (
              <li key={entry.metric} className="px-4 py-2.5">
                <p className="text-dense font-medium text-fg">{entry.metric}</p>
                <p className="mt-0.5 text-meta leading-relaxed text-fg-muted">{entry.reason}</p>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyList>The server did not send the list of metrics this schema cannot support.</EmptyList>
        )}
      </Section>
    </div>
  );
};

export default BreakdownsPanel;
