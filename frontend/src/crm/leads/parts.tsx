/**
 * The small pieces every lead view is built from. Each one renders nothing when the fact it
 * shows is absent - an empty cell is honest, a dash or a default is not.
 */
import type { Conversation, Tag } from '../../components/types';
import { cx } from '../ui/cx';
import { Icon } from '../ui/icons';
import { Avatar, Pill, Tooltip } from '../ui/primitives';
import { AI_STATUS, eventDay, isWaiting, scoreOf, since } from './model';

/** A pixel length that grows with `--icon-scale`, like the avatar it sits on. */
const px = (value: number) => `calc(${value}px * var(--icon-scale, 1))`;

/** The lead's avatar with the channel it writes on, badged in the corner. */
export function LeadAvatar({ lead, size = 28 }: { lead: Pick<Conversation, 'displayName' | 'channel'>; size?: number }) {
  const instagram = lead.channel === 'instagram';
  return (
    <span className="relative inline-flex shrink-0 self-start">
      <Avatar name={lead.displayName || '?'} size={size} />
      <span className={cx('absolute grid place-items-center rounded-full ring-2 ring-surface',
        instagram ? 'bg-ig text-surface' : 'bg-wa text-surface')}
        // Sits on the avatar's lower-right rim, outside the initials: a third of the circle,
        // pushed a quarter of its own width past the edge.
        style={{ width: px(Math.max(12, Math.round(size * 0.38))), height: px(Math.max(12, Math.round(size * 0.38))), right: px(-Math.round(size * 0.1)), bottom: px(-Math.round(size * 0.1)) }}
        title={instagram ? 'Instagram' : 'WhatsApp'}>
        <Icon name={instagram ? 'instagram' : 'whatsapp'} size={Math.max(8, Math.round(size * 0.26))} strokeWidth={2.2} />
      </span>
    </span>
  );
}

/** Buying intent: a coloured bar of four steps and the number, e.g. "Hot 82". */
export function ScoreChip({ lead, showLabel = true }: { lead: Pick<Conversation, 'leadScore' | 'leadScoreBand'>; showLabel?: boolean }) {
  const score = scoreOf(lead);
  if (!score) return null;
  const filled = Math.max(1, Math.ceil(score.value / 25));
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-meta" title={`Lead score ${score.value} of 100 · ${score.label}: ${score.handling}`}>
      <span className="flex items-end gap-[2px]" aria-hidden="true">
        {[0, 1, 2, 3].map((step) => (
          <span key={step} className="w-[3px] rounded-[1px]" style={{ height: 5 + step * 2, background: step < filled ? score.color : 'var(--line-strong)' }} />
        ))}
      </span>
      {showLabel ? <span className="font-medium text-fg">{score.label}</span> : null}
      <span className="tnum text-fg-subtle">{score.value}</span>
    </span>
  );
}

/**
 * "Waiting 3h": the lead wrote last and the thread needs a person or the AI to answer. Shown
 * only when both are true, so a conversation the AI already handled never looks overdue.
 */
export function WaitingChip({ lead, now }: { lead: Conversation; now?: number }) {
  if (!isWaiting(lead)) return null;
  const span = since(lead.lastInboundAt, now);
  if (!span) return null;
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-meta font-medium text-caution" title="The lead wrote last and is waiting for an answer">
      <span className="live-dot h-1.5 w-1.5 rounded-full bg-caution" aria-hidden="true" />
      Waiting {span === 'now' ? 'now' : span}
    </span>
  );
}

export function AiChip({ lead }: { lead: Pick<Conversation, 'aiResponseStatus' | 'optedOutAt'> }) {
  if (lead.optedOutAt) return <Pill tone="negative" icon="xCircle" title="This lead asked not to be contacted again">Opted out</Pill>;
  const status = AI_STATUS[lead.aiResponseStatus];
  if (!status || lead.aiResponseStatus === 'needs_review') return null;
  return <Pill tone={status.tone} icon={lead.aiResponseStatus === 'ai_replied' ? 'sparkles' : undefined} title={status.definition}>{status.label}</Pill>;
}

export function EventChip({ value, now }: { value: string | null; now?: number }) {
  const day = eventDay(value, now);
  if (!day) return null;
  return (
    <span className={cx('inline-flex items-center gap-1.5 whitespace-nowrap text-meta', day.past ? 'text-fg-subtle' : 'text-fg')} title="Event date, read from the lead's messages">
      <Icon name="calendar" size={12} className="text-fg-subtle" />
      <span className="tnum">{day.label}</span>
      {day.distance ? <span className="text-fg-subtle">{day.distance}</span> : null}
    </span>
  );
}

export function TagList({ ids, tags, max = 2 }: { ids: readonly string[]; tags: ReadonlyMap<string, Tag>; max?: number }) {
  const named = ids.flatMap((id) => {
    const tag = tags.get(id);
    return tag ? [tag] : [];
  });
  if (!named.length) return null;
  const shown = named.slice(0, max);
  const rest = named.length - shown.length;
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      {shown.map((tag) => (
        <span key={tag.id} className="inline-flex h-5 min-w-0 items-center gap-1 rounded-[5px] px-1.5 text-caption font-medium text-fg-muted ring-1 ring-inset ring-line">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: tag.color || 'var(--fg-subtle)' }} aria-hidden="true" />
          <span className="truncate">{tag.name}</span>
        </span>
      ))}
      {rest > 0 ? (
        <Tooltip label={named.slice(max).map((tag) => tag.name).join(', ')}><span className="text-caption text-fg-subtle">+{rest}</span></Tooltip>
      ) : null}
    </span>
  );
}

export function UnreadBadge({ count }: { count: number }) {
  if (!count) return null;
  return (
    <span className="tnum inline-grid h-4.5 min-w-4.5 place-items-center rounded-full bg-brand-solid px-1 text-[10.5px] font-semibold lg:text-caption text-fg-on-solid"
      aria-label={`${count} unread`}>{count > 99 ? '99+' : count}</span>
  );
}
