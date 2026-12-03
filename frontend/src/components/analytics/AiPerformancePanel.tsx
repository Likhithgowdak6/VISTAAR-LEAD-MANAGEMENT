/**
 * How the AI is doing - told as two separate stories, in two separate boxes.
 *
 * THE SEPARATION IS THE DESIGN. One conversation can carry twenty AI messages, so a
 * conversation count and a message count are counts of different objects. Put them in one row
 * of identical cards and somebody will add them together, or read "18 delivered" as eighteen
 * customers when it was three customers and a lot of back-and-forth. They are therefore given
 * their own headed sub-panels, their own unit stated in the heading, and a rule between them.
 *
 * First response time is reported with its sample size attached, because a median over two
 * conversations is an anecdote. When the server cannot compute it the value is null and prints
 * as a dash - a zero there would claim instant replies.
 */
import type { AnalyticsAiPerformance, DefinedCount } from '../../types/analytics';

import { cx } from '../../crm/ui/cx';
import { Section } from '../../crm/ui/primitives';
import {
  countValue,
  DASH,
  formatCount,
  formatRate,
  formatSeconds,
  formatWorking,
} from './AnalyticsFormat';

const Figure = ({ label, count }: { label: string; count: DefinedCount | undefined }) => {
  const text = formatCount(countValue(count));

  return (
    <div className="min-w-0" title={count?.definition}>
      <dt className="truncate text-meta text-fg-muted">{label}</dt>
      <dd
        className={cx('tnum mt-0.5 text-heading', text === DASH ? 'text-fg-subtle' : 'font-semibold text-fg')}
        data-unknown={text === DASH ? 'true' : 'false'}
      >
        {text}
      </dd>
    </div>
  );
};

/** One of the two stories: a small heading that names the unit, then its figures. */
const Story = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="flex min-w-0 flex-col px-4 py-3">
    <h3 className="text-meta font-medium text-fg">{title}</h3>
    {children}
  </div>
);

/** A secondary figure on one line: label left, value right. */
const Measure = ({
  label,
  text,
  detail,
  title,
}: {
  label: string;
  text: string;
  detail?: string;
  title?: string;
}) => (
  <span className="flex items-baseline gap-1.5" title={title}>
    <span className="text-meta text-fg-muted">{label}</span>
    <span
      className={cx('tnum text-dense', text === DASH ? 'text-fg-subtle' : 'font-semibold text-fg')}
      data-unknown={text === DASH ? 'true' : 'false'}
    >
      {text}
    </span>
    {detail ? <span className="tnum text-caption text-fg-subtle">{detail}</span> : null}
  </span>
);

const AiPerformancePanel = ({ performance }: { performance: AnalyticsAiPerformance | null }) => {
  const first = performance?.firstResponseSeconds;
  const coverage = formatRate(performance?.coverageRate);

  return (
    <Section
      title="AI performance"
      description="Conversations and messages are counted apart and do not add up"
      className="overflow-hidden"
    >
      <div className="grid divide-y divide-line lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        {/* ---- Conversation-level ------------------------------------------ */}
        <Story title="Counted in conversations">
          <dl className="mt-2.5 grid grid-cols-3 gap-3">
            <Figure label="With AI reply" count={performance?.enquiriesWithAiReply} />
            <Figure label="Awaiting reply" count={performance?.enquiriesAwaitingReply} />
            <Figure label="Paused / owner" count={performance?.pausedOrOwnerHandled} />
          </dl>

          <div
            className="mt-3 flex items-baseline justify-between gap-2 border-t border-line pt-2.5"
            title={performance?.coverageRate?.definition}
          >
            <span className="text-meta text-fg-muted">Coverage</span>
            <span className="flex items-baseline gap-2">
              <span className="tnum text-caption text-fg-subtle">
                {formatWorking(performance?.coverageRate)}
              </span>
              <span
                className={cx('tnum text-heading', coverage === DASH ? 'text-fg-subtle' : 'font-semibold text-fg')}
                data-unknown={coverage === DASH ? 'true' : 'false'}
              >
                {coverage}
              </span>
            </span>
          </div>
        </Story>

        {/* ---- Message-level ----------------------------------------------- */}
        <Story title="Counted in messages">
          <dl className="mt-2.5 grid grid-cols-3 gap-3">
            <Figure label="Delivered" count={performance?.aiMessagesDelivered} />
            <Figure label="Failed" count={performance?.aiMessagesFailed} />
            <Figure label="Pending" count={performance?.aiMessagesPending} />
          </dl>

          <p className="mt-3 border-t border-line pt-2.5 text-meta leading-relaxed text-fg-subtle">
            One conversation can carry many AI messages. These do not add up with the
            conversation counts beside them.
          </p>
        </Story>
      </div>

      {/* ---- First response ------------------------------------------------ */}
      <div
        className="flex flex-wrap items-baseline gap-x-5 gap-y-1 border-t border-line bg-surface-sunken/60 px-4 py-2.5"
        title={first?.definition}
      >
        <span className="text-meta font-medium text-fg">First AI response</span>
        <Measure label="median" text={formatSeconds(first?.median)} />
        <Measure label="mean" text={formatSeconds(first?.average)} />
        {/* The sample size is not decoration: a median over three threads is an anecdote. */}
        <span className="tnum text-meta text-fg-subtle">n = {formatCount(first?.sampleSize)}</span>
      </div>
    </Section>
  );
};

export default AiPerformancePanel;
