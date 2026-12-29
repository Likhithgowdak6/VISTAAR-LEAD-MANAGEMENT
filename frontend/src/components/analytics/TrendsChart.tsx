/**
 * The only part of this screen that is allowed to have an x-axis.
 *
 * WHY ONLY THESE FOUR SERIES. A trend needs a field that is stamped once and never rewritten.
 * The classifications are not that - they are derived from current-state columns that are
 * overwritten in place, so "enquiries over time" computed from them would really be "today's
 * classification, back-dated", which is a graph of a lie. These four are bucketed on genuinely
 * dated fields (conversation creation, lead qualification, message send) and so can honestly
 * be drawn against a date.
 *
 * HAND-ROLLED, because the app has no chart library and adding one to draw four polylines
 * would be the largest dependency in the frontend. The drawing follows the console's house
 * idiom: the measurement is light, the grid is hairline, and nothing is coloured that is not
 * also distinguishable by its dash pattern.
 *
 * The SVG carries only the lines and the grid, stretched to the panel's width; every piece of
 * text (axis values, dates, the hover readout) is HTML laid over it, so type never stretches
 * with the plot and always takes the theme's own colours.
 *
 * A SERIES THE SERVER DID NOT SEND IS NOT A FLAT ZERO LINE. It is dropped from the plot and
 * named in the legend as not reported. Drawing it along the bottom would assert that nothing
 * happened, which is a different and much more damaging claim than "we do not have this".
 */
import { type KeyboardEvent, type PointerEvent, useState } from 'react';

import type { AnalyticsTrends, TrendPoint } from '../../types/analytics';

import { cx } from '../../crm/ui/cx';
import { EmptyState, Pill, Section } from '../../crm/ui/primitives';
import { DASH } from './AnalyticsFormat';
import { NotShown } from './AnalyticsPrimitives';

type SeriesKey =
  | 'conversationsCreated'
  | 'enquiriesConfirmed'
  | 'inboundMessages'
  | 'outboundMessagesDelivered';

// Categorical hues from the stage palette (matched lightness, distinct hue), plus a dash pattern
// on the two message series so no line depends on colour alone.
const SERIES: { key: SeriesKey; label: string; color: string; dash?: string }[] = [
  { key: 'conversationsCreated', label: 'Conversations created', color: 'var(--stage-1)' },
  { key: 'enquiriesConfirmed', label: 'Enquiries confirmed', color: 'var(--stage-3)' },
  {
    key: 'inboundMessages',
    label: 'Inbound messages',
    color: 'var(--stage-6)',
    dash: '4 3',
  },
  {
    key: 'outboundMessagesDelivered',
    label: 'Outbound delivered',
    color: 'var(--stage-8)',
    dash: '1 3',
  },
];

/** The plot's own coordinate space. Stretched to the panel; strokes stay 1.75px regardless. */
const WIDTH = 100;
const HEIGHT = 100;

/** Reads one series off a point. Typed through `unknown` because the wire may omit the key. */
const readSeries = (point: TrendPoint, key: SeriesKey): number | null => {
  const raw: unknown = point[key];

  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
};

/**
 * "2026-10-18" as "18 Oct". Parsed from its parts and formatted in UTC, because the day is
 * already the organisation's calendar day - letting the browser's zone near it could shift it.
 */
const formatDay = (day: string | undefined, withYear = false): string => {
  if (!day) return '';

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);

  if (!match) return day;

  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));

  return Number.isNaN(date.getTime())
    ? day
    : date.toLocaleDateString(undefined, {
        day: 'numeric', month: 'short', year: withYear ? 'numeric' : undefined, timeZone: 'UTC',
      });
};

/** A legend swatch that shows the line's dash pattern as well as its colour. */
const Swatch = ({ color, dash }: { color: string; dash?: string }) => (
  <svg width="18" height="6" viewBox="0 0 18 6" aria-hidden="true" className="shrink-0">
    <line
      x1="1.5"
      x2="16.5"
      y1="3"
      y2="3"
      stroke={color}
      strokeWidth={2}
      strokeDasharray={dash}
      strokeLinecap="round"
    />
  </svg>
);

const TrendsChart = ({ trends }: { trends: AnalyticsTrends | null }) => {
  const points = trends?.points ?? [];
  // "All time" can cross a new year, where "10 Mar" alone would be ambiguous.
  const withYear = points[0]?.day.slice(0, 4) !== points[points.length - 1]?.day.slice(0, 4);
  // The day under the pointer (or stepped to by keyboard), for the readout. Presentation only.
  const [hover, setHover] = useState<number | null>(null);

  const available = SERIES.filter((series) =>
    points.some((point) => readSeries(point, series.key) !== null),
  );
  const missing = SERIES.filter((series) => !available.includes(series));

  const max = available.reduce((highest, series) => {
    const seriesMax = points.reduce((best, point) => {
      const value = readSeries(point, series.key);
      return value !== null && value > best ? value : best;
    }, 0);

    return Math.max(highest, seriesMax);
  }, 0);

  const xAt = (index: number) =>
    points.length <= 1 ? WIDTH / 2 : (index / (points.length - 1)) * WIDTH;
  const yAt = (value: number) => HEIGHT - (max === 0 ? 0 : (value / max) * HEIGHT);

  /** Breaks the line wherever a day is missing rather than bridging across the hole. */
  const pathFor = (key: SeriesKey) => {
    let path = '';
    let penDown = false;

    points.forEach((point, index) => {
      const value = readSeries(point, key);

      if (value === null) {
        penDown = false;
        return;
      }

      path += `${penDown ? 'L' : 'M'}${xAt(index).toFixed(2)} ${yAt(value).toFixed(2)} `;
      penDown = true;
    });

    return path.trim();
  };

  const totalFor = (key: SeriesKey) =>
    points.reduce((sum, point) => sum + (readSeries(point, key) ?? 0), 0);

  const everythingZero = available.length > 0 && max === 0;

  const indexAtPointer = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();

    if (rect.width <= 0 || points.length === 0) return null;

    const fraction = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));

    return points.length <= 1 ? 0 : Math.round(fraction * (points.length - 1));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;

    event.preventDefault();
    const step = event.key === 'ArrowLeft' ? -1 : 1;

    setHover((current) =>
      Math.min(points.length - 1, Math.max(0, (current ?? (step > 0 ? -1 : points.length)) + step)),
    );
  };

  const hovered = hover !== null ? points[hover] : undefined;
  const hoverX = hover !== null ? (xAt(hover) / WIDTH) * 100 : 0;

  return (
    <Section
      title="Trends"
      description="Counted on fields stamped once, so they can be drawn against a date"
      actions={<Pill>By day</Pill>}
    >
      {points.length === 0 ? (
        <EmptyState compact icon="chart" title="No days in this range yet." />
      ) : everythingZero ? (
        <EmptyState
          compact
          icon="chart"
          title="Nothing happened on any day in this range."
          body="Every series is zero."
        />
      ) : (
        <div className="px-4 pb-3 pt-5">
          <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
            {/* Three hairline gridlines and their values - enough to read a magnitude off,
                few enough that the lines stay the brightest thing in the frame. */}
            <div className="relative h-44 min-w-6" aria-hidden="true">
              {[0, 0.5, 1].map((fraction) => (
                <span
                  key={fraction}
                  className="tnum absolute right-0 -translate-y-1/2 text-caption text-fg-subtle"
                  style={{ top: `${(1 - fraction) * 100}%` }}
                >
                  {Math.round(max * fraction).toLocaleString()}
                </span>
              ))}
            </div>

            <div
              className="relative h-44 touch-pan-y rounded-[2px]"
              role="group"
              tabIndex={0}
              aria-label="Daily readout. Use the left and right arrow keys to step through the days."
              onPointerMove={(event) => setHover(indexAtPointer(event))}
              onPointerDown={(event) => setHover(indexAtPointer(event))}
              onPointerLeave={() => setHover(null)}
              onKeyDown={onKeyDown}
              onBlur={() => setHover(null)}
            >
              <svg
                viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
                preserveAspectRatio="none"
                overflow="visible"
                role="img"
                aria-label={`Daily trend across ${points.length} days, peak ${max}`}
                className="absolute inset-0 h-full w-full"
              >
                {[0, 0.5, 1].map((fraction) => {
                  const y = HEIGHT * (1 - fraction);

                  return (
                    <line
                      key={fraction}
                      x1={0}
                      x2={WIDTH}
                      y1={y}
                      y2={y}
                      stroke="var(--line)"
                      strokeWidth={1}
                      vectorEffect="non-scaling-stroke"
                    />
                  );
                })}

                {available.map((series) => (
                  <path
                    key={series.key}
                    d={pathFor(series.key)}
                    fill="none"
                    stroke={series.color}
                    strokeWidth={1.75}
                    strokeDasharray={series.dash}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
              </svg>

              <p className="sr-only" aria-live="polite">
                {hovered
                  ? `${formatDay(hovered.day, withYear)}: ${available
                      .map((series) => {
                        const value = readSeries(hovered, series.key);
                        return `${series.label} ${value === null ? 'not reported' : value.toLocaleString()}`;
                      })
                      .join(', ')}`
                  : ''}
              </p>

              {hovered ? (
                <>
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 w-px bg-line-strong"
                    style={{ left: `${hoverX}%` }}
                  />
                  {available.map((series) => {
                    const value = readSeries(hovered, series.key);

                    return value === null ? null : (
                      <span
                        key={series.key}
                        aria-hidden="true"
                        className="pointer-events-none absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-surface"
                        style={{
                          left: `${hoverX}%`,
                          top: `${(yAt(value) / HEIGHT) * 100}%`,
                          background: series.color,
                        }}
                      />
                    );
                  })}
                  <div
                    aria-hidden="true"
                    className={cx(
                      'pointer-events-none absolute top-0 z-10 w-48 rounded-card border border-line bg-surface-raised px-2.5 py-2 shadow-[var(--shadow-2)]',
                      hoverX < 30 ? 'ml-3' : hoverX > 70 ? '-ml-3 -translate-x-full' : '-translate-x-1/2',
                    )}
                    style={{ left: `${hoverX}%` }}
                  >
                    <p className="text-meta font-medium text-fg">{formatDay(hovered.day, withYear)}</p>
                    <ul className="mt-1 space-y-0.5">
                      {available.map((series) => {
                        const value = readSeries(hovered, series.key);

                        return (
                          <li key={series.key} className="flex items-center gap-2 text-meta">
                            <Swatch color={series.color} dash={series.dash} />
                            <span className="min-w-0 flex-1 truncate text-fg-muted">{series.label}</span>
                            <span className={cx('tnum font-medium', value === null ? 'text-fg-subtle' : 'text-fg')}>
                              {value === null ? DASH : value.toLocaleString()}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </>
              ) : null}
            </div>

            {/* First and last day, so the axis is anchored without crowding it with labels. */}
            <span aria-hidden="true" />
            <div className="tnum mt-1.5 flex justify-between gap-2 text-caption text-fg-subtle">
              <span>{formatDay(points[0]?.day, withYear)}</span>
              {points.length > 1 ? <span>{formatDay(points[points.length - 1]?.day, withYear)}</span> : null}
            </div>
          </div>
        </div>
      )}

      <ul className="grid gap-x-6 gap-y-1.5 border-t border-line px-4 py-3 sm:grid-cols-2 xl:grid-cols-4">
        {SERIES.map((series) => {
          const isAvailable = available.includes(series);

          return (
            <li
              key={series.key}
              className="flex min-w-0 items-center justify-between gap-2"
              title={trends?.definitions?.[series.key]}
            >
              <span className="flex min-w-0 items-center gap-2">
                <Swatch color={isAvailable ? series.color : 'var(--line-strong)'} dash={series.dash} />
                <span className={cx('truncate text-meta', isAvailable ? 'text-fg-muted' : 'text-fg-subtle')}>
                  {series.label}
                </span>
              </span>
              <span
                className={cx('tnum text-dense', isAvailable ? 'font-medium text-fg' : 'text-fg-subtle')}
                data-unknown={isAvailable ? 'false' : 'true'}
              >
                {isAvailable ? totalFor(series.key).toLocaleString() : DASH}
              </span>
            </li>
          );
        })}
      </ul>

      {missing.length > 0 ? (
        <div className="border-t border-line px-4 py-2.5">
          <NotShown>
            Not plotted, because the server did not return{' '}
            {missing.map((series) => series.key).join(', ')} on any day in this range. These are
            absent, not zero.
          </NotShown>
        </div>
      ) : null}
    </Section>
  );
};

export default TrendsChart;
