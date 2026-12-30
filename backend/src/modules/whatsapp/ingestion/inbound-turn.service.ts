/**
 * Answers one customer turn, and makes sure a turn that was not answered gets answered.
 *
 * The debounce window that groups a customer's messages lives in memory, and the reply is written
 * by a model that is sometimes slow or down. Both used to lose the turn for good: a restart inside
 * the window, or one failed call, and the customer was simply never replied to. So every inbound
 * message now opens a turn on its conversation (`aiTurn`), and closing the window is only the usual
 * way of getting to it. The recovery sweep below takes any turn that is still open past its time.
 *
 * ONE WORKER PER TURN. Both ways in go through `claimAiTurn`, which is a single conditional write.
 * The reply itself is keyed on the inbound message id as well, so even a worker that died after
 * queueing one cannot be followed by a second.
 *
 * THE TEXT IS READ BACK FROM THE THREAD, not taken from the window. A customer who writes "I need a
 * photographer for 15 December" and then "ok?" forty seconds later has asked one question. The
 * first reply is dropped because it was overtaken; judged on "ok?" alone, the second turn would
 * decide nothing had been asked and the enquiry would never be answered at all.
 */
import { type HydratedDocument } from 'mongoose';

import { env } from '../../../config/env.js';
import { logger as defaultLogger } from '../../../config/logger.js';
import { isTooLateToAnswer, LATE_REPLY_TO_AI_AFTER_MS } from '../../../constants/late-reply.js';
import { MESSAGE_AUTHORS } from '../../../constants/message-authors.js';
import { MESSAGE_DIRECTIONS } from '../../../constants/message-directions.js';
import { buildTranscript } from '../../ai-brain/ai-brain-transcript.js';
import { MESSAGE_TYPES, type MessageType } from '../../../constants/message-types.js';
import { SALES_REJECTION_PAUSED_REASON } from '../../../constants/sales-rejection.js';
import { type ObjectIdLike } from '../../../types/common.js';
import { type handleInboundMessageForAutomation } from '../../ai-brain/ai-brain.service.js';
import { AI_ELIGIBILITY_REASONS } from '../../ai-brain/ai-eligibility.js';
import {
  AI_TURN_REASONS,
  turnOutcome,
  type AiTurnOutcome,
} from '../../ai-brain/ai-turn-outcome.js';
import { ANSWERING_WINDOW_MS, isStaffReply, REACHED_CUSTOMER } from '../../ai-brain/inbound-history.js';
import {
  checkForEndlessChat,
  LOOP_GUARD_MESSAGE_LIMIT,
  LOOP_GUARD_PAUSED_PREFIX,
  loopPausedReason,
} from '../../ai-brain/loop-guard.js';
import { type pauseEndlessChat as PauseEndlessChat } from '../../ai-brain/loop-guard.service.js';
import { type sendNewLeadAlert as SendNewLeadAlert } from '../../ai-brain/new-lead-alert.service.js';
import {
  AI_TURN_STATUSES,
  type ConversationDocument,
} from '../../conversations/conversation.model.js';
import {
  type claimAiTurn as ClaimAiTurn,
  type findDueAiTurns as FindDueAiTurns,
  type finishAiTurn as FinishAiTurn,
  type isLatestInboundMessage as IsLatestInboundMessage,
} from '../../conversations/conversation.repository.js';
import { type LeadCommitmentService } from '../../followups/lead-commitment.service.js';
import { type SalesRejectionService } from '../../followups/sales-rejection.service.js';
import { type MessageDocument } from '../../messages/message.model.js';
import { REALTIME_REASONS } from '../../realtime/realtime.events.js';
import { joinBurstTexts } from './inbound-burst.js';

const MINUTE_MS = 60 * 1000;

/** Longer than the slowest honest turn: two short classifiers and one ninety-second reply. */
export const AI_TURN_LEASE_MS = 5 * MINUTE_MS;
/** How long after the window should have closed before the sweep assumes nobody is coming. */
export const AI_TURN_GRACE_MS = MINUTE_MS;
/** Waits before the second, third and fourth attempts. */
export const AI_TURN_RETRY_DELAYS_MS = [MINUTE_MS, 5 * MINUTE_MS, 15 * MINUTE_MS] as const;
/** Past this, "tomorrow at 5" in a message may no longer mean what it says. */
export const REMINDER_MAX_AGE_MS = 12 * 60 * MINUTE_MS;
/** Messages further apart than this are two conversations, not one question. */
export const TURN_GAP_MS = 30 * MINUTE_MS;

export function requestKind(input: string) {
  const text = input.trim().toLowerCase();
  if (/\b(?:cancel|stop|never|no|not|don't|don’t|cannot)\b/.test(text)) return null;
  if (/\b(?:call (?:me|back|us)|give (?:me|us) a call|callback|can we (?:talk|speak)|discuss (?:it )?(?:over|on) a call|call kar(?:na|o))\b/.test(text)) return 'callbackRequest';
  if (/\b(?:available|availability|free on|book a|schedule a|set up a|arrange a|google meet|meeting link)\b/.test(text)) return 'bookingRequest';
  return null;
}

const TURN_MESSAGE_LIMIT = 10;
const TURN_HISTORY_LIMIT = 20;
const RECOVERY_BATCH = 10;

type ThreadMessage = Pick<MessageDocument, 'direction' | 'body' | 'status' | 'sentAt' | 'type'> & {
  _id: { toString: () => string };
  media?: { isVoiceNote?: boolean | null } | null;
} & Partial<Pick<MessageDocument, 'quotedContext' | 'authoredBy' | 'sentByUserId' | 'idempotencyKey'>>;

const timeOf = (message: ThreadMessage): number => message.sentAt?.getTime() ?? 0;

/**
 * Everything the customer has said since something of ours last reached them, up to and including
 * `lastMessageId`. Messages newer than that belong to the turn that replaced this one.
 */
export const unansweredMessages = (
  /** Newest first, as the repository returns them. */
  messages: readonly ThreadMessage[],
  lastMessageId: ObjectIdLike | string,
): ThreadMessage[] => {
  const start = messages.findIndex((message) => message._id.toString() === lastMessageId.toString());

  if (start === -1) {
    return [];
  }

  const turn: ThreadMessage[] = [];

  for (const message of messages.slice(start)) {
    if (message.direction === MESSAGE_DIRECTIONS.OUT) {
      if (REACHED_CUSTOMER.has(message.status ?? '')) {
        break;
      }
      continue;
    }

    const newer = turn.at(-1);

    if (newer && timeOf(newer) - timeOf(message) > TURN_GAP_MS) {
      break;
    }

    turn.push(message);

    if (turn.length === TURN_MESSAGE_LIMIT) {
      break;
    }
  }

  return turn.reverse();
};

/**
 * Whether a person has replied since the turn's last message. Matters for a turn picked up late: by
 * then somebody may well have answered by hand, and the customer should not be answered twice.
 */
export const answeredByStaff = (
  /** Newest first, as the repository returns them. */
  messages: readonly ThreadMessage[],
  lastMessageId: ObjectIdLike | string,
): boolean => {
  const start = messages.findIndex((message) => message._id.toString() === lastMessageId.toString());

  return messages.slice(0, Math.max(0, start)).some(isStaffReply);
};

/**
 * Whether the customer was answering the AI: the last thing that reached them before this message
 * was the AI's, and recent enough to be the same conversation.
 */
export const answersTheAi = (
  /** Newest first, as the repository returns them. */
  messages: readonly ThreadMessage[],
  lastMessageId: ObjectIdLike | string,
): boolean => {
  const start = messages.findIndex((message) => message._id.toString() === lastMessageId.toString());

  if (start === -1) {
    return false;
  }

  const before = messages
    .slice(start + 1)
    .find(
      (message) =>
        message.direction === MESSAGE_DIRECTIONS.OUT && REACHED_CUSTOMER.has(message.status ?? ''),
    );

  return (
    before?.authoredBy === MESSAGE_AUTHORS.AI &&
    timeOf(messages[start]!) - timeOf(before) <= ANSWERING_WINDOW_MS
  );
};

/** Late, and not the answer to something the AI said that is still worth replying to. */
const leaveForAPerson = (
  messages: readonly ThreadMessage[],
  messageId: ObjectIdLike | string,
  sentAt: Date | null | undefined,
  now: Date,
): boolean =>
  isTooLateToAnswer(sentAt, now) &&
  !(
    now.getTime() - sentAt!.getTime() <= LATE_REPLY_TO_AI_AFTER_MS &&
    answersTheAi(messages, messageId)
  );

/** Every method optional: a caller without durable turns still gets its messages answered. */
export interface InboundTurnRepository {
  claimAiTurn?: typeof ClaimAiTurn;
  finishAiTurn?: typeof FinishAiTurn;
  findDueAiTurns?: typeof FindDueAiTurns;
  isLatestInboundMessage?: typeof IsLatestInboundMessage;
}

export interface CreateInboundTurnServiceOptions {
  conversationRepository: InboundTurnRepository;
  /** The thread, newest first. Absent, the turn is just the text it was opened with. */
  findRecentMessages?: (options: {
    organizationId: ObjectIdLike;
    conversationId: ObjectIdLike;
    limit: number;
  }) => Promise<ThreadMessage[]>;
  handleAutomation?: (
    ...args: Parameters<typeof handleInboundMessageForAutomation>
  ) => Promise<AiTurnOutcome | void>;
  extractLeadCommitment?: LeadCommitmentService['extractLeadCommitment'];
  detectSalesRejection?: SalesRejectionService['detectSalesRejection'];
  /** Hands a chat that is going nowhere to a person. */
  pauseEndlessChat?: typeof PauseEndlessChat;
  sendNewLeadAlert?: typeof SendNewLeadAlert;
  /** Only used when a turn is recovered; ingestion already has the number in hand. */
  findPhone?: (options: {
    organizationId: ObjectIdLike;
    contactId: ObjectIdLike;
  }) => Promise<string | null>;
  publishEvent?: (options: {
    organizationId?: ObjectIdLike;
    conversationId?: ObjectIdLike;
    assignedTo?: ObjectIdLike | null;
    reason?: string;
  }) => Promise<unknown>;
  logger?: { error?: (...args: unknown[]) => void; info?: (...args: unknown[]) => void };
  now?: () => Date;
}

export interface InboundTurn {
  conversation: HydratedDocument<ConversationDocument>;
  organizationId: ObjectIdLike;
  whatsappAccountId: ObjectIdLike;
  /** The last message of the turn. Its reply, its claim and its billing are all keyed on it. */
  messageId: ObjectIdLike;
  /** What the window collected. Replaced by the thread's own record when that can be read. */
  text: string;
  messageCount: number;
  messageType: MessageType;
  isVoiceNote: boolean;
  /** Undefined means "look it up if it is needed". */
  phone?: string | null;
  traceId?: string;
}

export const createInboundTurnService = ({
  conversationRepository,
  findRecentMessages,
  handleAutomation,
  extractLeadCommitment,
  detectSalesRejection,
  pauseEndlessChat,
  sendNewLeadAlert,
  findPhone,
  publishEvent,
  logger = defaultLogger,
  now = () => new Date(),
}: CreateInboundTurnServiceOptions) => {
  const logFailure = (error: unknown, conversationId: ObjectIdLike, message: string) => {
    const err = error as { code?: unknown; name?: unknown };
    logger?.error?.(
      { code: err?.code, name: err?.name, conversationId: conversationId.toString() },
      message,
    );
  };

  const loadThread = async (
    turn: InboundTurn,
    limit = TURN_HISTORY_LIMIT,
  ): Promise<ThreadMessage[]> => {
    try {
      return (
        (await findRecentMessages?.({
          organizationId: turn.organizationId,
          conversationId: turn.conversation._id,
          limit,
        })) ?? []
      );
    } catch (error: unknown) {
      logFailure(error, turn.conversation._id, 'Could not read the thread back; using the window.');
      return [];
    }
  };

  /**
   * Tells the owner a real lead just arrived. Handed to the gate as a callback because only the
   * gate knows whether the message is an enquiry: the alert is a once-ever claim, and firing it
   * on "Hi" would spend it on the greeting and say nothing when the enquiry followed.
   */
  const alertOwner = async (turn: InboundTurn, text: string): Promise<void> => {
    try {
      const phone =
        turn.phone === undefined
          ? await findPhone?.({
              organizationId: turn.organizationId,
              contactId: turn.conversation.contactId,
            })
          : turn.phone;

      await sendNewLeadAlert?.({
        organizationId: turn.organizationId,
        whatsappAccountId: turn.whatsappAccountId,
        conversationId: turn.conversation._id,
        leadDisplayName: turn.conversation.displayName,
        phone: phone ?? null,
        firstMessage: text,
      });
    } catch (error: unknown) {
      logFailure(
        error,
        turn.conversation._id,
        'New-lead owner alert threw unexpectedly; inbound ingestion continued.',
      );
    }
  };

  const answer = async (
    turn: InboundTurn,
    conversation: HydratedDocument<ConversationDocument>,
  ): Promise<AiTurnOutcome> => {
    // Decided since the message arrived: "stop" sent while this turn waited its turn.
    if (conversation.optedOutAt) {
      return turnOutcome('skipped', AI_TURN_REASONS.OPTED_OUT);
    }

    if (conversation.deletedAt) {
      return turnOutcome('skipped', AI_TURN_REASONS.CONVERSATION_DELETED);
    }

    // This guard stopped the chat, and whatever is on the other side is still typing. Every check
    // below asks a model something, so nothing runs until a person turns the AI back on.
    if (
      !conversation.aiAutomationEnabled &&
      conversation.aiAutomationPausedReason?.startsWith(LOOP_GUARD_PAUSED_PREFIX)
    ) {
      return turnOutcome('waiting', AI_TURN_REASONS.ENDLESS_CHAT);
    }

    const messages = await loadThread(turn, LOOP_GUARD_MESSAGE_LIMIT);

    if (conversation.aiAutomationEnabled) {
      const loop = checkForEndlessChat(messages, {
        messageId: turn.messageId,
        pausedAt: conversation.aiLoopPausedAt,
        now: now(),
      });

      if (loop.action === 'quiet') {
        return turnOutcome('skipped', loop.reason);
      }

      if (loop.action === 'pause') {
        await pauseEndlessChat?.({
          conversation,
          reason: loopPausedReason(loop.signal),
          signal: loop.signal,
          now: now(),
        });
        return turnOutcome('waiting', AI_TURN_REASONS.ENDLESS_CHAT);
      }
    }

    // Late because WhatsApp was late, not because we were. See late-reply.ts.
    const sentAt = messages.find(
      (message) => message._id.toString() === turn.messageId.toString(),
    )?.sentAt;
    const readableForReminder =
      !sentAt || now().getTime() - sentAt.getTime() <= REMINDER_MAX_AGE_MS;

    const thread = unansweredMessages(messages, turn.messageId);
    const text = joinBurstTexts(thread.map((message) => message.body ?? '')) || turn.text;
    const latest = thread.at(-1);
    const quoted = latest?.quotedContext;
    const common = {
      organizationId: turn.organizationId,
      whatsappAccountId: turn.whatsappAccountId,
      conversationId: conversation._id,
      text,
      optedOut: false,
    };

    // TWO CONSUMERS OF THE SAME TURN, and the order matters.
    //
    // Reminder extraction runs FIRST and UNGATED. handleAutomation returns at its first check when
    // automation is paused, which is exactly what manual takeover sets - so extraction placed
    // inside it would stop working in the one case it matters most: the owner is typing to this
    // lead by hand and "call me tomorrow at 5" is precisely what a busy person forgets. It cannot
    // message the lead; the only thing it writes is a task on the owner's own list.
    //
    // Skipped on a retry, which has a reason recorded: it ran the first time, and it keeps its own
    // queue for a classifier that did not answer. Skipped on an old message as well: "tomorrow at
    // 5" would be counted from today.
    if (!conversation.aiTurn?.reason && readableForReminder) {
      // Only include earlier delivered turns. The current burst is already in text.
      const first = thread[0];
      const earlier = first ? messages.slice(messages.indexOf(first) + 1) : [];
      const transcript = buildTranscript(earlier.filter((message) =>
        message.direction === MESSAGE_DIRECTIONS.IN || REACHED_CUSTOMER.has(message.status ?? ''),
      ));
      const commitment = await extractLeadCommitment?.({ ...common, latestText: latest?.body, messageId: turn.messageId, sentAt,
        transcript: quoted ? [...transcript, { role: quoted.role, text: quoted.text }] : transcript });
      const kind = requestKind(latest?.body || text);
      // Only a persisted chat can own a request. Do not fabricate an appointment time.
      if (typeof conversation.updateOne === 'function' && !conversation.salesRejectedAt && !conversation.optedOutAt) {
        try {
          if (kind === 'callbackRequest' && (commitment?.created || commitment?.updated)) {
            await conversation.updateOne({ $unset: { callbackRequest: 1 } });
          } else if (kind) {
            const { workspaceFeatureEnabled } = await import('../../organizations/feature-access.service.js');
            if (await workspaceFeatureEnabled(turn.organizationId, 'reminders')) {
              const subject = quoted?.text || transcript.filter((t) => t.role === 'lead').slice(-2).map((t) => t.text).join(' ');
              const source = String(turn.messageId);
              const request = { state: 'pending', source, at: now(), context: [subject, text].filter(Boolean).join(' — ').slice(-850) };
              const result = await conversation.updateOne({ $set: { [kind]: request } }).where({
                organizationId: turn.organizationId, optedOutAt: null, salesRejectedAt: null,
                [kind + '.state']: { $ne: 'pending' }, [kind + '.source']: { $ne: source },
              });
              if (result.modifiedCount) {
                const { createOwnerNotifyService } = await import('../automation/owner-notify.service.js');
                await createOwnerNotifyService().notifyOwner({
                  organizationId: turn.organizationId, accountId: turn.whatsappAccountId,
                  text: (kind === 'callbackRequest' ? 'Callback requested' : 'Booking request') +
                    ' — ' + (conversation.displayName || 'Lead') + '\n' + request.context + '\nOpen the chat to review and schedule.',
                });
              }
            }
          }
        } catch (error) {
          logFailure(error, conversation._id, 'Could not record or notify the owner of the request.');
        }
      }
    }

    // THEN: has this lead decided not to go ahead at all?
    //
    // Before handleAutomation deliberately. If the turn is "we booked another photographer", this
    // turns automation off first and the eligibility check below declines on its own, so the
    // rejection is never answered with a sales question - the single most embarrassing thing this
    // system could do.
    const rejection = await detectSalesRejection?.({
      ...common,
      transcript: [],
      alreadyRejected: Boolean(conversation.salesRejectedAt),
    });

    // The database write alone would not stop the pitch: the handler reads these off the object it
    // is given, which was loaded before the rejection was recorded.
    if (rejection?.rejected) {
      conversation.aiAutomationEnabled = false;
      conversation.aiAutomationPausedReason = SALES_REJECTION_PAUSED_REASON;
    }

    if (answeredByStaff(messages, turn.messageId)) {
      return turnOutcome('skipped', AI_TURN_REASONS.ANSWERED_BY_STAFF);
    }

    if (leaveForAPerson(messages, turn.messageId, sentAt, now())) {
      return turnOutcome('waiting', AI_ELIGIBILITY_REASONS.MESSAGE_TOO_OLD);
    }

    // A reconnected number hands its backlog over in pieces. Come back in a minute, when anything
    // a colleague typed on the phone meanwhile is in the thread too.
    if (
      isTooLateToAnswer(sentAt, now()) &&
      conversation.aiAutomationEnabled &&
      conversation.aiTurn &&
      !conversation.aiTurn.reason
    ) {
      return turnOutcome('retry', AI_TURN_REASONS.CATCHING_UP);
    }

    const generationStart = now().getTime();
    const outcome = await handleAutomation?.({
      organizationId: turn.organizationId,
      conversation,
      // The turn's identity: what the reply is keyed on, so a burst can only produce one reply
      // however many messages were in it and however often it is attempted.
      inboundMessageId: turn.messageId,
      inboundText: quoted ? JSON.stringify({ quoted, currentMessage: latest?.body, burst: text }) : text,
      inboundMessageCount: Math.max(turn.messageCount, thread.length),
      onServiceEnquiry: () => alertOwner(turn, text),
      messageType: turn.messageType,
      isVoiceNote: turn.isVoiceNote,
      traceId: turn.traceId,
      isStillLatest: async () =>
        (await conversationRepository.isLatestInboundMessage?.({
          conversationId: conversation._id,
          organizationId: turn.organizationId,
          messageId: turn.messageId,
        })) ?? true,
      // Read again rather than reusing `messages`: writing a reply takes long enough for somebody
      // to have typed one, and delivery only looks for what was sent after the AI's was queued.
      hasStaffReplied: async () => answeredByStaff(await loadThread(turn), turn.messageId),
    });

    logger?.info?.({
      status: outcome?.status,
      sentToAutomationMs: sentAt ? generationStart - sentAt.getTime() : null,
      automationMs: now().getTime() - generationStart,
    }, 'AI_TURN: timing');
    return outcome ?? turnOutcome('skipped', AI_TURN_REASONS.NO_REPLY_NEEDED);
  };

  /** Resolves once the turn is settled or handed back for later. Never throws. */
  const runInboundTurn = async (turn: InboundTurn): Promise<void> => {
    const { organizationId, messageId } = turn;
    const conversationId = turn.conversation._id;
    const startedAt = now();
    let conversation = turn.conversation;

    if (conversationRepository.claimAiTurn) {
      const claimed = await conversationRepository.claimAiTurn({
        conversationId,
        organizationId,
        messageId,
        leaseUntil: new Date(startedAt.getTime() + AI_TURN_LEASE_MS),
        now: startedAt,
      });

      // Taken by another worker, already finished, or replaced by a newer message that will be
      // answered with this one's words included.
      if (!claimed) {
        return;
      }

      // Read this instant rather than when the message arrived: facts, an owner stepping in, or an
      // opt-out may all have landed while the window was open.
      conversation = claimed;
    }

    let outcome: AiTurnOutcome;

    try {
      outcome = await answer(turn, conversation);
    } catch (error: unknown) {
      logFailure(error, conversationId, 'Inbound turn failed; it will be tried again.');
      outcome = turnOutcome('retry', AI_TURN_REASONS.AI_UNAVAILABLE);
    }

    const finishedAt = now();
    const attempts = conversation.aiTurn?.attempts ?? 1;
    const retryDelay = AI_TURN_RETRY_DELAYS_MS[attempts - 1];
    const willRetry = outcome.status === 'retry' && retryDelay !== undefined;

    await conversationRepository.finishAiTurn?.({
      conversationId,
      organizationId,
      messageId,
      status: outcome.status === 'retry' && !willRetry ? AI_TURN_STATUSES.FAILED : outcome.status,
      reason: outcome.reason,
      dueAt: willRetry ? new Date(finishedAt.getTime() + retryDelay) : null,
      now: finishedAt,
    });

    logger?.info?.(
      {
        conversationId: conversationId.toString(),
        status: outcome.status,
        reason: outcome.reason,
        attempts,
        willRetry,
      },
      'AI_TURN: finished.',
    );

    // Queueing a reply repaints the thread by itself. Every other ending has to say so, or the
    // panel goes on showing the AI as working on a message it has already decided about.
    if (outcome.status !== 'replied') {
      await publishEvent?.({
        organizationId,
        conversationId,
        assignedTo: conversation.assignedTo,
        reason: REALTIME_REASONS.STATUS,
      }).catch(() => undefined);
    }
  };

  /** Picks up turns nobody finished. One at a time: they all end at the same model. */
  const recoverDueTurns = async (): Promise<number> => {
    const due =
      (await conversationRepository.findDueAiTurns?.({ now: now(), limit: RECOVERY_BATCH })) ?? [];
    let recovered = 0;

    for (const conversation of due) {
      const open = conversation.aiTurn;

      if (!open) {
        continue;
      }

      const { organizationId, whatsappAccountId, _id: conversationId } = conversation;

      try {
        const messages =
          (await findRecentMessages?.({
            organizationId,
            conversationId,
            limit: TURN_HISTORY_LIMIT,
          })) ?? [];
        const last = messages.find(
          (message) => message._id.toString() === open.messageId.toString(),
        );

        if (!last || leaveForAPerson(messages, open.messageId, last.sentAt, now())) {
          await conversationRepository.finishAiTurn?.({
            conversationId,
            organizationId,
            messageId: open.messageId,
            status: AI_TURN_STATUSES.FAILED,
            reason: open.reason ?? AI_TURN_REASONS.AI_UNAVAILABLE,
            now: now(),
          });
          continue;
        }

        await runInboundTurn({
          conversation: conversation as HydratedDocument<ConversationDocument>,
          organizationId,
          whatsappAccountId,
          messageId: open.messageId,
          text: last.body ?? '',
          messageCount: 1,
          messageType: last.type ?? MESSAGE_TYPES.TEXT,
          isVoiceNote: last.media?.isVoiceNote === true,
        });
        recovered += 1;
      } catch (error: unknown) {
        // One broken conversation must not stop the rest being answered.
        logFailure(error, conversationId, 'Could not recover an inbound turn; it stays open.');
      }
    }

    return recovered;
  };

  return { runInboundTurn, recoverDueTurns };
};

export type InboundTurnService = ReturnType<typeof createInboundTurnService>;

export interface CreateInboundTurnRunnerOptions {
  recoverDueTurns: InboundTurnService['recoverDueTurns'];
  enabled?: boolean;
  intervalMs?: number;
  logger?: { error?: (...args: unknown[]) => void };
}

/** Same handle shape as every other background runner in server-lifecycle.ts. */
export const createInboundTurnRecoveryRunner = ({
  recoverDueTurns,
  enabled = env.AI_BRAIN_ENABLED,
  intervalMs = 30_000,
  logger = defaultLogger,
}: CreateInboundTurnRunnerOptions) => {
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;

  const tick = async () => {
    if (running) {
      return;
    }

    running = true;

    try {
      await recoverDueTurns();
    } catch (error: unknown) {
      const err = error as { code?: unknown; name?: unknown };
      logger?.error?.({ code: err?.code, name: err?.name }, 'Inbound turn recovery failed safely.');
    } finally {
      running = false;
    }
  };

  return {
    start: () => {
      if (!enabled || timer) {
        return false;
      }

      timer = setInterval(() => void tick(), intervalMs);
      timer.unref();
      return true;
    },
    stop: () => {
      if (timer) {
        clearInterval(timer);
      }

      timer = null;
    },
  };
};
