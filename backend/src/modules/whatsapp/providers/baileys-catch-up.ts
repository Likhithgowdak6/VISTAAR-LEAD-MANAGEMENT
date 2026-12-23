/**
 * Keeps a WhatsApp number receiving messages when a queue has built up for it.
 *
 * WhatsApp holds everything that arrives while a socket is down and hands it over in batches, each
 * one only when asked. NOTHING NEW IS DELIVERED UNTIL THAT QUEUE IS EMPTY. The installed Baileys
 * (7.0.0-rc14) gets two things wrong there, and together they left a customer's number a full day
 * behind while the CRM showed it as connected:
 *
 *  1. It asks for one batch of 100 and never asks again. With 101 things waiting, the rest - and
 *     every live message behind them - stay on WhatsApp's side until the next reconnect.
 *  2. It ignores `<status>` stanzas. WhatsApp waits for an acknowledgement, drops the connection
 *     after about fifty minutes, and puts the same statuses back at the front of the queue.
 *
 * Both are fixed upstream (Baileys #2958 in 7.0.1, #3014 in 7.2.0). DELETE THIS FILE WHEN THE
 * LIBRARY IS UPGRADED PAST THOSE; baileys-catch-up.test.ts fails when that has happened.
 */
import { logger as defaultLogger } from '../../../config/logger.js';

import type { BaileysSocket } from './baileys.provider.js';

/** The library's own first request uses the same size. */
const OFFLINE_BATCH_SIZE = 100;
/** A batch is over once nothing from the queue has arrived for this long. WhatsApp Web's figure. */
export const OFFLINE_BATCH_QUIET_MS = 100;

interface BinaryNode {
  tag?: string;
  attrs?: Record<string, string | undefined>;
  content?: unknown;
}

const childAttrs = (node: BinaryNode, tag: string): Record<string, string | undefined> =>
  (Array.isArray(node?.content) ? (node.content as BinaryNode[]) : []).find(
    (child) => child?.tag === tag,
  )?.attrs ?? {};

export interface KeepWhatsAppQueueMovingOptions {
  logger?: { info?: (...args: unknown[]) => void; warn?: (...args: unknown[]) => void };
  /** Which number this is, for the log. An internal id, never a phone number. */
  whatsappAccountId?: string | null;
}

export const keepWhatsAppQueueMoving = (
  socket: BaileysSocket,
  { logger = defaultLogger, whatsappAccountId = null }: KeepWhatsAppQueueMovingOptions = {},
): void => {
  const ws = socket?.ws;

  if (typeof ws?.on !== 'function' || typeof socket.sendNode !== 'function') {
    return;
  }

  let catchingUp = false;
  let receivedSinceRequest = 0;
  let requests = 0;
  let quietTimer: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    catchingUp = false;
    receivedSinceRequest = 0;
    clearTimeout(quietTimer);
  };

  const whenQuiet = (next: () => void) => {
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => {
      // A closed socket is asked nothing: the next connection starts its own catch-up.
      if (catchingUp && ws.isOpen) {
        next();
      }
    }, OFFLINE_BATCH_QUIET_MS);
    quietTimer.unref?.();
  };

  const requestBatch = async (): Promise<void> => {
    receivedSinceRequest = 0;
    requests += 1;

    try {
      await socket.sendNode({
        tag: 'ib',
        attrs: {},
        content: [{ tag: 'offline_batch', attrs: { count: String(OFFLINE_BATCH_SIZE) } }],
      });
    } catch {
      // A request that never left would stall the queue on a socket that is otherwise fine.
      whenQuiet(() => void requestBatch());
    }
  };

  ws.on('CB:ib,,offline_preview', (node: BinaryNode) => {
    stop();
    catchingUp = true;
    // The library sends the first request itself, on this same event.
    requests = 1;
    logger?.info?.(
      { whatsappAccountId, queued: Number(childAttrs(node, 'offline_preview').count ?? 0) },
      'WHATSAPP_CATCH_UP: started.',
    );
  });

  ws.on('frame', (frame: BinaryNode) => {
    if (!catchingUp || frame?.attrs?.offline === undefined) {
      return;
    }

    receivedSinceRequest += 1;
    whenQuiet(() => {
      if (receivedSinceRequest > 0) {
        void requestBatch();
      }
    });
  });

  ws.on('CB:ib,,offline', (node: BinaryNode) => {
    stop();
    logger?.info?.(
      { whatsappAccountId, handled: Number(childAttrs(node, 'offline').count ?? 0), requests },
      'WHATSAPP_CATCH_UP: finished; new messages arrive live.',
    );
  });

  // Acknowledged and dropped: a contact's status post is never a lead.
  ws.on('CB:status', (node: BinaryNode) => {
    const { id, from, participant, recipient, type } = node?.attrs ?? {};

    if (!id || !from) {
      return;
    }

    void Promise.resolve()
      .then(() =>
        socket.sendNode({
          tag: 'ack',
          attrs: {
            id,
            to: from,
            class: 'status',
            ...(participant ? { participant } : {}),
            ...(recipient ? { recipient } : {}),
            ...(type ? { type } : {}),
          },
        }),
      )
      // WhatsApp sends it again after a reconnect, so a lost acknowledgement costs nothing.
      .catch(() => undefined);
  });
};
