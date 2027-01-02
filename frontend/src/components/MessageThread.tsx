import { Fragment } from 'react';

import { cx } from '../crm/ui/cx';
import { Icon, type IconName } from '../crm/ui/icons';
import { formatClockTime } from '../lib/format';
import MediaAttachment from './MediaAttachment';
import { type Message } from './types';

const OUTBOUND_STATUS: Record<string, { label: string; icon: IconName; tone: string }> = {
  created: { label: 'Pending', icon: 'clock', tone: '' },
  queued: { label: 'Queued', icon: 'clock', tone: '' },
  sending: { label: 'Sending', icon: 'clock', tone: '' },
  sent: { label: 'Sent', icon: 'check', tone: '' },
  delivered: { label: 'Delivered', icon: 'checkCheck', tone: '' },
  read: { label: 'Read', icon: 'checkCheck', tone: 'read' },
  failed: { label: 'Failed — will retry', icon: 'alertCircle', tone: 'failed' },
  failed_permanent: { label: 'Failed', icon: 'alertCircle', tone: 'failed' },
};

const cancellations = new Map<string, string>([
  ['automation_paused_before_send', 'AI paused before sending'],
  ['superseded_by_staff', 'Staff already replied'],
  ['HUMAN_TAKEOVER', 'A team member took over'],
  ['superseded_by_inbound', 'A newer customer message arrived'],
  ['stale_ai_message_dropped', 'The reply expired'],
  ['recipient_opted_out', 'Customer opted out'],
  ['lead_rejected_service', 'Customer declined the service'],
]);

export function outboundStatus(message: Pick<Message, 'status' | 'lastDeliveryError'>) {
  const status = OUTBOUND_STATUS[message.status ?? ''];
  if (message.status !== 'failed_permanent') return status;
  const code = message.lastDeliveryError ?? '';
  const reason = cancellations.get(code);
  if (reason) return { label: 'Cancelled · Not sent — ' + reason, icon: 'pause' as const, tone: 'cancelled' };
  const failures = new Map([
    ['window_closed', 'WhatsApp reply window closed'],
    ['media_missing', 'Attachment missing'],
    ['no_recipient', 'Recipient unavailable'],
    ['template_unsupported', 'Template unsupported'],
    ['media_unsupported', 'Attachment unsupported'],
  ]);
  return failures.has(code) ? { ...status, label: 'Failed — ' + failures.get(code) } : status;
}

type MessageBubbleProps = {
  message: Message;
  /**
   * Saves this message's text for reuse, or removes it if already saved.
   *
   * Absent means the feature is off for this view - the button is not rendered at all rather
   * than rendered disabled, because a star nobody can press is just clutter on a phone.
   */
  onToggleStar?: (message: Message) => void;
  /** Whether this user has already starred this message. Drives the filled/hollow star. */
  starred?: boolean;
  /** True while the save or delete is in flight, so the button cannot be double-fired. */
  starBusy?: boolean;
  /** Same sender as the bubble above, within a few minutes: drawn tighter, without a new tail. */
  continued?: boolean;
};

/**
 * Three voices, three surfaces. The lead writes on the plain surface; a person on the team
 * writes on the brand colour; the AI writes on its own tint, labelled - so a glance down the
 * thread tells you who said what without reading the footers.
 */
const MessageBubble = ({ message, onToggleStar, starred = false, starBusy = false, continued = false }: MessageBubbleProps) => {
  const isOutbound = message.direction === 'out';
  const isAi = isOutbound && (message.authoredBy ? message.authoredBy === 'ai' : !message.sentByUserId);
  const isPerson = isOutbound && !isAi;
  // Anything that is not plain text has an attachment block, which shows the file itself when
  // the bytes were stored and falls back to a label when they were not. See MediaAttachment.
  const hasMedia = Boolean(message.type) && message.type !== 'text';
  const body = message.body ?? '';
  // Only text can be starred. A saved message is something to send again, and the composer
  // sends text - starring a photo would save an empty string that does nothing when reused.
  const canStar = Boolean(onToggleStar) && body.trim() !== '';
  const status = isOutbound ? outboundStatus(message) : undefined;
  const statusLabel = isOutbound ? (status?.label ?? message.status) : null;

  return (
    <div className={cx('group/msg flex', isOutbound ? 'justify-end' : 'justify-start', continued ? 'mt-0.5' : 'mt-3')}>
      <div
        className={cx(
          'relative max-w-[min(82%,calc(var(--spacing)*144))] px-3 py-2 text-body anim-rise',
          isPerson && 'bg-brand-solid text-fg-on-solid',
          isAi && 'bg-ai-soft text-fg ring-1 ring-inset ring-[color-mix(in_oklch,var(--ai)_22%,transparent)]',
          !isOutbound && 'bg-surface text-fg shadow-[var(--shadow-1)] ring-1 ring-inset ring-line',
          'rounded-[14px]',
          !continued && (isOutbound ? 'rounded-br-[5px]' : 'rounded-bl-[5px]'),
        )}
      >
        {isAi && !continued ? (
          <div className="mb-0.5 flex items-center gap-1 text-caption font-semibold text-ai">
            <Icon name="sparkles" size={11} />
            <span>AI reply</span>
          </div>
        ) : null}

        {hasMedia ? (
          <div className="mb-1.5">
            <MediaAttachment message={message} />
          </div>
        ) : null}

        {/* A caption still shows under its label; a media message with no caption shows only the
            label, instead of the blank bubble this used to render. */}
        {body !== '' ? <p className="whitespace-pre-wrap break-words leading-[1.5]">{body}</p> : null}

        {/* Automated business messages, reactions and the like arrive with nothing we can read. */}
        {!hasMedia && body.trim() === '' ? (
          <p className="text-meta italic opacity-80">
            This message can’t be shown here. Open WhatsApp on your phone to see it.
          </p>
        ) : null}

        <div className={cx('mt-0.5 flex items-center justify-end gap-1.5 text-caption tnum', isPerson ? 'text-fg-on-solid/75' : 'text-fg-subtle')}>
          {/* First in the row and quiet until hovered: a reading aid, not a call to action. The
              accessible name says which way the press goes, because the glyph alone does not. */}
          {canStar ? (
            <button
              type="button"
              onClick={() => onToggleStar?.(message)}
              disabled={starBusy}
              aria-pressed={starred}
              aria-label={starred ? 'Remove from starred messages' : 'Save to starred messages'}
              title={starred ? 'Remove from starred messages' : 'Save to starred messages'}
              className={cx(
                '-my-1 -ml-1 mr-auto grid h-6 w-6 place-items-center rounded-[6px] transition-[opacity,color] duration-150 disabled:opacity-50',
                starred
                  ? isPerson ? 'text-fg-on-solid' : 'text-caution'
                  : cx('opacity-0 focus-visible:opacity-100 group-hover/msg:opacity-100 [@media(hover:none)]:opacity-60', isPerson ? 'hover:text-fg-on-solid' : 'hover:text-fg'),
              )}
            >
              <Icon name="star" size={13} className={starred ? '[&_path]:fill-current [&_polygon]:fill-current' : ''} />
            </button>
          ) : null}
          <time dateTime={message.sentAt ?? undefined}>{formatClockTime(message.sentAt)}</time>
          {isOutbound ? (
            <span
              className={cx('inline-flex items-center gap-1',
                status?.tone === 'cancelled' && 'rounded bg-surface px-1.5 py-1 text-fg-muted',
                status?.tone === 'failed' && (isPerson ? 'font-medium text-fg-on-solid' : 'font-medium text-negative'),
                status?.tone === 'read' && !isPerson && 'text-brand')}
              title={statusLabel ?? undefined}
            >
              {status ? <Icon name={status.icon} size={12} /> : null}
              {/* The word stays for failures (it has to be read) and is otherwise for assistive
                  tech: the tick says it to everyone else. */}
              <span className={status && status.tone !== 'failed' && status.tone !== 'cancelled' ? 'sr-only' : ''}>{statusLabel}</span>
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
};

/** "Today", "Yesterday", "Mon 14 Dec", "14 Dec 2025": the divider above a new day. */
const dayLabel = (value: string | null | undefined, now = new Date()): string | null => {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(now) - start(date)) / 86400000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return date.toLocaleDateString(undefined, {
    weekday: days < 7 ? 'long' : 'short',
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
};

const dayKey = (value: string | null | undefined) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
};

const voiceOf = (message: Message) => (message.direction !== 'out' ? 'lead' : message.sentByUserId ? 'person' : 'ai');

type Props = {
  messages: Message[];
  hasMore: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  onToggleStar?: (message: Message) => void;
  /**
   * Ids of messages this user has starred. A Set rather than a list: this is consulted once per
   * bubble on every render of a thread that can run to hundreds.
   */
  starredMessageIds?: ReadonlySet<string>;
  /** The one message whose star is mid-flight, if any. */
  starPendingId?: string | null;
};

const MessageThread = ({
  messages,
  hasMore,
  loadingOlder,
  onLoadOlder,
  onToggleStar,
  starredMessageIds,
  starPendingId = null,
}: Props) => (
  <div className="crm flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-canvas px-3 pb-4 pt-2 sm:px-5 lg:px-8">
    <div className="mx-auto flex w-full max-w-3xl flex-col xl:max-w-4xl">
      {hasMore ? (
        <div className="flex justify-center py-2">
          <button
            type="button"
            onClick={onLoadOlder}
            disabled={loadingOlder}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-meta font-medium text-fg-muted transition-colors hover:border-line-strong hover:text-fg disabled:opacity-50"
          >
            <Icon name="history" size={13} />
            {loadingOlder ? 'Loading…' : 'Load older'}
          </button>
        </div>
      ) : null}

      {messages.map((message, index) => {
        const previous = index > 0 ? messages[index - 1] : null;
        const newDay = !previous || dayKey(previous.sentAt) !== dayKey(message.sentAt);
        const label = newDay ? dayLabel(message.sentAt) : null;
        const gap = previous?.sentAt && message.sentAt ? new Date(message.sentAt).getTime() - new Date(previous.sentAt).getTime() : Infinity;
        const continued = !newDay && previous !== null && voiceOf(previous) === voiceOf(message) && gap < 5 * 60_000;
        return (
          <Fragment key={message.id}>
            {label ? (
              <div className="flex justify-center pb-1 pt-4" role="separator" aria-label={label}>
                <span className="rounded-full bg-surface px-2.5 py-0.5 text-caption font-medium text-fg-muted ring-1 ring-inset ring-line">
                  {label}
                </span>
              </div>
            ) : null}
            <MessageBubble
              message={message}
              onToggleStar={onToggleStar}
              starred={starredMessageIds?.has(message.id) ?? false}
              starBusy={starPendingId === message.id}
              continued={continued}
            />
          </Fragment>
        );
      })}
    </div>
  </div>
);

export default MessageThread;
