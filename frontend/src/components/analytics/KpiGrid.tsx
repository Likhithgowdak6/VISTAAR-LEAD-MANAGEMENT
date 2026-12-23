/**
 * The eight headline numbers, each one a door into the inbox.
 *
 * WHY SOME CARDS ARE NOT CLICKABLE. A drill-down is a promise that the inbox will show you the
 * conversations behind the number. Two of these cannot keep it: "unique contacts" counts
 * distinct contacts, not conversations, so the list it opened would be longer than the figure
 * clicked; and a rate is a ratio, not a set. Rather than wire them to an approximate filter and
 * let the owner discover the mismatch by counting rows, they are rendered as plain cards and
 * their tooltip says why. A drill-down that lies once is never trusted again.
 */
import type { AnalyticsOverview, DefinedCount, DefinedRate } from '../../types/analytics';

import { Icon } from '../../crm/ui/icons';
import { countValue, formatCount, formatRate, formatWorking } from './AnalyticsFormat';
import { DefinitionTip, StatValue } from './AnalyticsPrimitives';

export type DrillFilters = {
  enquiryClass?: string;
  aiStatus?: string;
  needsAttention?: boolean;
};

type Props = {
  overview: AnalyticsOverview | null;
  onDrillDown?: (filters: DrillFilters) => void;
};

const KpiCard = ({
  label,
  value,
  definition,
  working,
  onDrill,
}: {
  label: string;
  value: string;
  definition: string;
  /** The numerator/denominator behind a rate. Absent on plain counts. */
  working?: string;
  onDrill?: () => void;
}) => {
  const inner = (
    <>
      <span className="flex items-center gap-1 text-meta font-medium text-fg-muted">
        <span className="min-w-0 break-words">{label}</span>
        {onDrill ? (
          <Icon
            name="arrowUpRight"
            size={12}
            className="shrink-0 text-fg-subtle transition-colors group-hover/drill:text-brand"
          />
        ) : null}
      </span>
      <StatValue text={value} className="mt-1" />
      {working ? (
        <span className="tnum mt-0.5 block text-caption text-fg-subtle">{working}</span>
      ) : null}
    </>
  );

  return (
    <div
      data-metric={label}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-1 bg-surface px-3.5 py-3 transition-colors duration-100 has-[[data-drill]:hover]:bg-surface-hover"
    >
      {onDrill ? (
        <button
          type="button"
          data-drill
          onClick={onDrill}
          className="group/drill -m-1 min-h-11 min-w-0 rounded-ctl p-1 text-left"
        >
          {inner}
          <span className="sr-only">Open in inbox</span>
        </button>
      ) : (
        <div className="min-h-11 min-w-0 text-left">{inner}</div>
      )}

      <DefinitionTip text={definition} label={label} />
    </div>
  );
};

/** Reads a count card off the overview without ever inventing a value for a missing field. */
const countCard = (
  label: string,
  count: DefinedCount | undefined,
  fallbackDefinition: string,
  onDrill?: () => void,
) => ({
  label,
  value: formatCount(countValue(count)),
  definition: count?.definition ?? fallbackDefinition,
  onDrill,
});

const rateCard = (label: string, rate: DefinedRate | undefined, fallbackDefinition: string) => ({
  label,
  value: formatRate(rate),
  working: formatWorking(rate),
  definition: rate?.definition ?? fallbackDefinition,
});

const KpiGrid = ({ overview, onDrillDown }: Props) => {
  const cards = [
    countCard(
      'Conversations',
      overview?.totalConversations,
      'Conversations in the selected range. Definition not supplied by the server.',
      // No filter: the inbox's unfiltered list IS this set.
      onDrillDown ? () => onDrillDown({}) : undefined,
    ),
    countCard(
      'Unique contacts',
      overview?.uniqueContacts,
      'Distinct contacts behind those conversations. The same person on two numbers counts twice, because a contact is unique per phone number.',
    ),
    countCard(
      'Enquiries',
      overview?.enquiries,
      'Conversations classified as a genuine potential customer.',
      onDrillDown ? () => onDrillDown({ enquiryClass: 'enquiry' }) : undefined,
    ),
    countCard(
      'Not enquiries',
      overview?.notEnquiries,
      'Conversations confidently identified as not a customer.',
      onDrillDown ? () => onDrillDown({ enquiryClass: 'not_enquiry' }) : undefined,
    ),
    countCard(
      'Needs review',
      overview?.needsReview,
      'Conversations with too little evidence to classify either way.',
      onDrillDown ? () => onDrillDown({ enquiryClass: 'needs_review' }) : undefined,
    ),
    rateCard(
      'Enquiry rate',
      overview?.enquiryRate,
      'Enquiries as a share of conversations. Blank when nothing was counted.',
    ),
    countCard(
      'Awaiting AI reply',
      overview?.awaitingAiReply,
      'Enquiries whose newest inbound message is newer than the last successful AI reply.',
      onDrillDown ? () => onDrillDown({ aiStatus: 'awaiting_ai_reply' }) : undefined,
    ),
    countCard(
      'Needs attention',
      overview?.needsAttention,
      'Conversations the owner is expected to look at, as of now.',
      onDrillDown ? () => onDrillDown({ needsAttention: true }) : undefined,
    ),
  ];

  // One strip, hairlines between the figures: eight numbers to scan, not eight cards to read.
  // Eight across only from 114rem/1824px (the page's 1560px cap plus the full nav; a rem breakpoint
  // so Tailwind sorts it after md: - a px one is emitted first and loses). Any narrower, the
  // desktop type scale leaves a tile too tight for labels like "Awaiting AI reply".
  return (
    <section
      aria-label="Key figures"
      className="overflow-hidden rounded-panel border border-line bg-line shadow-[var(--shadow-1)]"
    >
      <div className="grid grid-cols-2 gap-px md:grid-cols-4 min-[114rem]:grid-cols-8">
        {cards.map((card) => (
          <KpiCard key={card.label} {...card} />
        ))}
      </div>
    </section>
  );
};

export default KpiGrid;
