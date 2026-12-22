import { useCallback, useEffect, useState } from 'react';

import { getConversationAiStatus } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { cx } from '../../crm/ui/cx';
import { Icon, type IconName } from '../../crm/ui/icons';
import { Pill } from '../../crm/ui/primitives';
import { PropRow, SectionHeader } from '../../crm/lead-panel/ui';
import { formatDue } from '../../lib/reminder-display';
import { useRealtime } from '../../realtime/RealtimeProvider';
import RelativeTime from '../RelativeTime';
import {
  type AiMessageDelivery,
  type AuthValue,
  type ConversationAiStatus,
  type RealtimeEvent,
  type RealtimeValue,
} from '../types';

/**
 * What the AI is doing on this lead, and why it is waiting.
 *
 * READ ONLY, and separate from the switches below it: those say what the AI is allowed to do, this
 * says what it did. Someone asking "why has nobody answered them" should not need the server logs,
 * so every state here arrives with its reason already written out by the API.
 */

const STATE = {
  active: { label: 'Active', tone: 'positive', icon: 'sparkles' },
  paused: { label: 'Paused', tone: 'caution', icon: 'pause' },
  off: { label: 'Off', tone: 'neutral', icon: 'pause' },
  opted_out: { label: 'Opted out', tone: 'negative', icon: 'xCircle' },
} as const;

/** A person has to act, or should know the AI could not. The rest is information. */
const NEEDS_ATTENTION = ['waiting', 'failed'];

/** The AI finishing a turn without sending anything is not announced, so an open one is re-read. */
const RECHECK_MS: Record<string, number> = { pending: 10_000, processing: 10_000, retry: 60_000 };

const Delivery = ({ delivery, empty }: { delivery: AiMessageDelivery | null; empty: string }) => {
  if (!delivery) return <span className="text-dense text-fg-subtle">{empty}</span>;
  const notSent = delivery.status === 'failed' || delivery.status === 'failed_permanent';
  return (
    <span className={cx('text-dense', notSent ? 'text-caution' : 'text-fg')}>
      {delivery.statusText}
      {delivery.at ? <> · <RelativeTime value={delivery.at} /></> : null}
    </span>
  );
};

const Note = ({ icon, attention, children }: { icon: IconName; attention?: boolean; children: string }) => (
  <p className={cx('mt-1 flex items-start gap-1.5 text-meta', attention ? 'text-caution' : 'text-fg-muted')}>
    <Icon name={icon} size={13} className="mt-[2px] shrink-0" />
    <span className="min-w-0">{children}</span>
  </p>
);

type Props = {
  conversationId: string;
  /** Changes when something on the panel was edited, e.g. the AI was switched off. */
  refreshKey?: number;
};

const AiStatusSection = ({ conversationId, refreshKey }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const { subscribe } = useRealtime() as RealtimeValue;
  // Kept with the conversation it describes, so another lead's status is never shown while loading.
  const [loaded, setLoaded] = useState<{ conversationId: string; status: ConversationAiStatus } | null>(null);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => getConversationAiStatus({ token, conversationId }));
      if (payload?.data) setLoaded({ conversationId, status: payload.data });
    } catch {
      // Not worth an error in the panel: the next event or edit reads it again.
    }
  }, [authedRequest, conversationId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, refreshKey]);

  useEffect(
    () =>
      subscribe((event: RealtimeEvent) => {
        if (event?.conversationId === conversationId) void load();
      }),
    [subscribe, conversationId, load],
  );

  const status = loaded?.conversationId === conversationId ? loaded.status : null;
  const recheckIn = status?.lastMessage ? RECHECK_MS[status.lastMessage.status] : undefined;

  useEffect(() => {
    if (!recheckIn) return undefined;
    const timer = setTimeout(() => void load(), recheckIn);
    return () => clearTimeout(timer);
    // `loaded` is a new object after every read, which is what schedules the next one.
  }, [recheckIn, load, loaded]);

  if (!status) return null;

  const { ai, lastReply, lastMessage, followUp } = status;
  const state = STATE[ai.state];
  const { next } = followUp;
  const needsAttention = lastMessage ? NEEDS_ATTENTION.includes(lastMessage.status) : false;

  return (
    <div>
      <SectionHeader title="AI activity" actions={<Pill tone={state.tone} icon={state.icon}>{state.label}</Pill>} />

      {/* Paused and opted out are explained beside their own switch, directly below. */}
      {ai.state === 'off' && ai.reason ? <Note icon="info">{ai.reason}</Note> : null}
      {lastMessage && lastMessage.status !== 'replied' ? (
        <Note icon={needsAttention ? 'alertCircle' : 'info'} attention={needsAttention}>{lastMessage.text}</Note>
      ) : null}

      <PropRow label="Last AI reply" hint={lastReply?.reason}>
        <Delivery delivery={lastReply} empty="None yet" />
      </PropRow>
      <PropRow label="Next follow-up" hint={followUp.reason}>
        {next ? (
          <span className="text-dense text-fg">
            <time dateTime={next.at}>{formatDue(next.at, next.timezone)}</time>
            {next.step && next.total ? <span className="text-fg-subtle"> · {next.step} of {next.total}</span> : null}
          </span>
        ) : (
          <span className="text-dense text-fg-subtle">None planned</span>
        )}
      </PropRow>
      {followUp.last ? (
        <PropRow label="Last follow-up" hint={followUp.last.reason}>
          <Delivery delivery={followUp.last} empty="" />
        </PropRow>
      ) : null}
    </div>
  );
};

export default AiStatusSection;
