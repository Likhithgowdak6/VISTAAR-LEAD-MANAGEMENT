import { SCORE_BANDS } from '../../crm/leads/model';
import { SectionHeader } from '../../crm/lead-panel/ui';
import { cx } from '../../crm/ui/cx';
import { Pill, type Tone } from '../../crm/ui/primitives';
import {
  getLeadScoreBandStyle,
  LEAD_SCORE_BAND_STOPS,
  LEAD_SCORE_MAX,
  LEAD_SCORE_SIGNALS,
} from '../../lib/lead-score';

type Props = {
  /** 0-100. Absent on a conversation loaded from a build that predates scoring. */
  leadScore?: number | null;
  leadScoreBand?: string | null;
  /** The signal keys that fired. Everything else in LEAD_SCORE_SIGNALS is still missing. */
  leadScoreSignals?: readonly string[] | null;
};

/** The band's pill tone: the same hues the lead list's score bars use (crm/leads/model). */
const BAND_TONE: Record<string, Tone> = { hot: 'negative', warm: 'caution', cold: 'notice', low_intent: 'neutral' };

/**
 * How warm this lead is, and - the part that matters - WHY.
 *
 * Drawn as an EXPOSURE METER, because that is the instrument this business already reads. A lead
 * with nothing known is an underexposed frame; one that has given us a date, a venue and a budget
 * is properly lit. The scale carries the band thresholds as labelled stops, so the owner can see
 * not only where the lead sits but how far it is from the next band - which a bare percentage bar
 * cannot say.
 *
 * The fill takes the band's own colour, so the meter, the pill beside the title and the score
 * bars in the lead list all agree; an unscored lead draws no fill at all.
 *
 * Under the meter, the breakdown stays as it was, because it is the actionable half: the ticked
 * signals are what this lead has told us, and the unticked ones are exactly what to ask next.
 */
const LeadScoreSection = ({ leadScore, leadScoreBand, leadScoreSignals }: Props) => {
  const score = typeof leadScore === 'number' ? leadScore : 0;
  const fired = new Set(leadScoreSignals ?? []);
  // No band at all means nobody has scored this conversation yet, which is a 0 - and a 0 is
  // low intent by definition. Rendering it as such beats rendering it as a blank.
  const bandKey = leadScoreBand ?? 'low_intent';
  const band = getLeadScoreBandStyle(bandKey);

  const exposed = Math.max(0, Math.min(100, score)) / LEAD_SCORE_MAX;
  const fill = SCORE_BANDS[bandKey]?.color ?? 'var(--fg-subtle)';
  // The band pill, as the list shows it: nothing for an unscored lead (the default low-intent
  // zero), because a pill that says "Low intent" about a lead nobody has read tells no one anything.
  const showBand = !(bandKey === 'low_intent' && !score);

  return (
    <div>
      {/* "Lead score" and not "Exposure": the meter below is the metaphor, but the label has to
          be the thing the owner already calls it - and what every other screen calls it too. */}
      <SectionHeader
        title="Lead score"
        actions={
          showBand ? (
            <Pill tone={BAND_TONE[bandKey] ?? 'neutral'} title={band.handling}>
              {band.label}
              {` · ${score}`}
            </Pill>
          ) : null
        }
      />

      {/* ---- The meter ---------------------------------------------------- */}
      <div className="flex items-baseline justify-between gap-3">
        <output className="tnum text-heading font-semibold text-fg">
          {score}
          <span className="text-dense font-normal text-fg-subtle">/{LEAD_SCORE_MAX}</span>
        </output>
        <span className="truncate text-meta text-fg-muted">{band.handling}</span>
      </div>

      <div className="mt-2" aria-hidden="true">
        {/* The track, with a hairline tick at each band threshold so the fill can be read
            against the stops rather than as a bare percentage. */}
        <div className="relative h-1.5 overflow-hidden rounded-full bg-surface-sunken ring-1 ring-inset ring-line">
          <div
            className="h-full rounded-full transition-[width] duration-500 ease-crm"
            style={{ width: `${exposed * 100}%`, background: fill }}
          />
          {LEAD_SCORE_BAND_STOPS.filter((stop) => stop.at > 0).map((stop) => (
            <span key={stop.label} className="absolute inset-y-0 w-px bg-line-strong" style={{ left: `${stop.at}%` }} />
          ))}
        </div>
        {/* The stop scale, each label sitting at its own threshold. */}
        <div className="relative mt-1 h-4">
          {LEAD_SCORE_BAND_STOPS.map((stop) => (
            <span
              key={stop.label}
              className="absolute top-0 text-caption text-fg-subtle"
              style={{ left: `${stop.at}%`, transform: stop.at > 0 ? 'translateX(-50%)' : undefined }}
            >
              {stop.label}
            </span>
          ))}
        </div>
      </div>

      {/* ---- Why ---------------------------------------------------------- */}
      <ul className="mt-2.5 space-y-1 border-t border-line pt-2.5">
        {LEAD_SCORE_SIGNALS.map((signal) => {
          const hit = fired.has(signal.key);

          return (
            <li
              key={signal.key}
              className={cx('flex min-h-6 items-center justify-between gap-2 text-meta', hit ? 'text-fg' : 'text-fg-muted')}
            >
              {/* The tick stays a character rather than becoming a coloured dot: it survives
                  a screen reader, and it is the difference between "fired" and "still to ask"
                  being readable without relying on colour. */}
              <span>
                <span className={cx('inline-block w-3.5 font-semibold', hit ? 'text-positive' : 'text-fg-subtle')} aria-hidden="true">
                  {hit ? '✓' : '○'}
                </span>{' '}
                {signal.label}
              </span>
              <span className={cx('tnum shrink-0 text-meta', hit ? 'font-medium text-fg-muted' : 'text-fg-subtle')}>
                {hit ? `+${signal.points}` : `+${signal.points} if asked`}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export default LeadScoreSection;
