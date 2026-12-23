/**
 * A number that has been disconnected must work through everything it missed, however much that is,
 * and must acknowledge status posts - otherwise WhatsApp stops delivering new messages to it.
 */
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../config/env.js', () => ({ env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' } }));

const { keepWhatsAppQueueMoving, OFFLINE_BATCH_QUIET_MS } = await import('./baileys-catch-up.js');

const LIBRARY = dirname(createRequire(import.meta.url).resolve('@whiskeysockets/baileys'));

const setup = () => {
  const ws = Object.assign(new EventEmitter(), { isOpen: true });
  const sendNode = vi.fn(async (_node: { tag: string; attrs: object; content?: unknown }) => undefined);
  const logger = { info: vi.fn(), warn: vi.fn() };
  keepWhatsAppQueueMoving({ ws, sendNode }, { logger, whatsappAccountId: 'account-1' });

  return {
    ws,
    sendNode,
    logger,
    preview: (count: number) =>
      ws.emit('CB:ib,,offline_preview', {
        tag: 'ib', attrs: {}, content: [{ tag: 'offline_preview', attrs: { count: String(count) } }],
      }),
    deliver: (count: number, offline: string | undefined = '1') => {
      for (let index = 0; index < count; index += 1) {
        ws.emit('frame', { tag: 'message', attrs: offline === undefined ? {} : { offline } });
      }
    },
    finish: () =>
      ws.emit('CB:ib,,offline', {
        tag: 'ib', attrs: {}, content: [{ tag: 'offline', attrs: { count: '250' } }],
      }),
    quiet: () => vi.advanceTimersByTimeAsync(OFFLINE_BATCH_QUIET_MS),
  };
};

const BATCH_REQUEST = {
  tag: 'ib', attrs: {}, content: [{ tag: 'offline_batch', attrs: { count: '100' } }],
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('a queue longer than one batch', () => {
  it('asks again after every batch until WhatsApp says the queue is empty', async () => {
    const { sendNode, preview, deliver, finish, quiet, logger } = setup();
    preview(250);
    // The first request is the library's own.
    expect(sendNode).not.toHaveBeenCalled();

    deliver(100);
    await quiet();
    expect(sendNode).toHaveBeenCalledTimes(1);
    expect(sendNode).toHaveBeenLastCalledWith(BATCH_REQUEST);

    deliver(100);
    await quiet();
    expect(sendNode).toHaveBeenCalledTimes(2);

    deliver(50);
    finish();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sendNode).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenLastCalledWith(
      { whatsappAccountId: 'account-1', handled: 250, requests: 3 },
      expect.stringContaining('finished'),
    );
  });

  it('waits for a batch to end before asking for the next', async () => {
    const { sendNode, preview, deliver, quiet } = setup();
    preview(250);

    for (let index = 0; index < 5; index += 1) {
      deliver(20);
      await vi.advanceTimersByTimeAsync(OFFLINE_BATCH_QUIET_MS - 1);
    }

    expect(sendNode).not.toHaveBeenCalled();
    await quiet();
    expect(sendNode).toHaveBeenCalledTimes(1);
  });

  it('counts a message marked offline="0", which is what the first batch carries', async () => {
    const { sendNode, preview, deliver, quiet } = setup();
    preview(250);
    deliver(100, '0');
    await quiet();
    expect(sendNode).toHaveBeenCalledTimes(1);
  });

  it('does not keep asking when nothing comes back', async () => {
    const { sendNode, preview, deliver, quiet } = setup();
    preview(250);
    deliver(100);
    await quiet();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sendNode).toHaveBeenCalledTimes(1);
  });

  it('tries again when a request could not be sent', async () => {
    const { sendNode, preview, deliver, quiet } = setup();
    sendNode.mockRejectedValueOnce(new Error('socket busy'));
    preview(250);
    deliver(100);
    await quiet();
    await quiet();
    expect(sendNode).toHaveBeenCalledTimes(2);
  });

  it('asks a closed connection for nothing', async () => {
    const { ws, sendNode, preview, deliver, quiet } = setup();
    preview(250);
    deliver(100);
    ws.isOpen = false;
    await quiet();
    expect(sendNode).not.toHaveBeenCalled();
  });
});

it('leaves live messages alone', async () => {
  const { sendNode, preview, deliver, finish, quiet } = setup();
  deliver(5, '1');
  preview(1);
  finish();
  deliver(5);
  deliver(5, undefined);
  await quiet();
  expect(sendNode).not.toHaveBeenCalled();
});

describe('status posts', () => {
  it('are acknowledged the way WhatsApp expects', async () => {
    const { ws, sendNode, quiet } = setup();
    ws.emit('CB:status', {
      tag: 'status',
      attrs: { id: 'ST1', from: 'status@broadcast', participant: '27@lid', type: 'media', t: '1', offline: '1' },
      content: [{ tag: 'enc' }],
    });
    await quiet();
    expect(sendNode).toHaveBeenCalledWith({
      tag: 'ack',
      attrs: { id: 'ST1', to: 'status@broadcast', class: 'status', participant: '27@lid', type: 'media' },
    });
  });

  it('never take the connection down when the acknowledgement fails', async () => {
    const { ws, sendNode, quiet } = setup();
    sendNode.mockRejectedValue(new Error('Connection Closed'));
    ws.emit('CB:status', { tag: 'status', attrs: { id: 'ST1', from: 'status@broadcast' } });
    await expect(quiet()).resolves.toBeDefined();
  });
});

it('ignores a socket that exposes neither hook', () => {
  expect(() => keepWhatsAppQueueMoving({ ev: { on: vi.fn() } })).not.toThrow();
});

describe('the installed library', () => {
  const source = (file: string) => readFileSync(join(LIBRARY, 'Socket', file), 'utf8');

  it('still needs this file - delete baileys-catch-up.ts if either of these fails', () => {
    expect(source('messages-recv.js')).not.toContain('CB:status');
    expect(source('socket.js').match(/offline_batch/g)).toHaveLength(1);
  });

  it('still raises the events this file listens for', () => {
    expect(source('socket.js')).toContain("ws.emit('frame', frame)");
    expect(source('socket.js')).toContain("ws.on('CB:ib,,offline_preview'");
    expect(source('socket.js')).toContain("ws.on('CB:ib,,offline'");
  });
});
