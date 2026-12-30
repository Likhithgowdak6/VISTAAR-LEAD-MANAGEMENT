/**
 * Exercises the pure inbound-message helpers in baileys.provider.ts: which raw Baileys messages
 * get dropped before normalization, what normalizeBaileysInboundMessage sets for
 * fromMe/isSelfChat given the linked account's own JID, and how each media payload maps onto the
 * CRM's own message types and metadata (without anything ever being downloaded).
 */
import { describe, expect, it, vi } from 'vitest';

// normalizeBaileysInboundMessage now emits pipeline-trace stages 1-3, and pipeline-trace reads
// WHATSAPP_TRACE_ENABLED off the env module - whose real implementation calls process.exit(1)
// under vitest, where none of the required variables are set.
vi.mock('../../../config/env.js', () => ({
  env: {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    WHATSAPP_TRACE_ENABLED: false,
  },
}));

import { MESSAGE_TYPES } from '../../../constants/message-types.js';
import { createPipelineTrace, type PipelineTrace } from '../../../observability/pipeline-trace.js';
import {
  classifyBaileysGatewayDrop,
  createBaileysProvider,
  describeBaileysGatewayDrop,
  isRoutineGatewayDrop,
  extractBaileysMedia,
  isSelfChatJid,
  normalizeBaileysInboundMessage,
  resolveBaileysMessageType,
  shouldIgnoreBaileysInboundMessage,
} from './baileys.provider.js';

describe('a message with reply buttons', () => {
  const buttons = [{ id: '1', text: 'Yes' }, { id: '2', text: 'No' }];

  it('is built by the installed Baileys the way phones show it, and returns its own id', async () => {
    const socket = { user: { id: '911111111111:2@s.whatsapp.net' }, sendMessage: vi.fn(), relayMessage: vi.fn() };
    const result = await createBaileysProvider().sendTextMessage({ socket, to: '919999999999@s.whatsapp.net', text: 'Still active?', buttons });
    const [jid, message, options] = socket.relayMessage.mock.calls[0]!;
    const { proto } = (await import('@whiskeysockets/baileys')) as unknown as {
      proto: { Message: { encode: (m: unknown) => { finish: () => Uint8Array }; decode: (b: Uint8Array) => never } };
    };
    // Through the real encoder and back: a field it does not know would be dropped without a word.
    const received = proto.Message.decode(proto.Message.encode(message).finish()) as {
      interactiveMessage: { body: { text: string }; nativeFlowMessage: { messageVersion: number; buttons: { name: string; buttonParamsJson: string }[] } };
    };

    expect(jid).toBe('919999999999@s.whatsapp.net');
    expect(received.interactiveMessage.body.text).toBe('Still active?');
    expect(received.interactiveMessage.nativeFlowMessage.messageVersion).toBe(1);
    expect(received.interactiveMessage.nativeFlowMessage.buttons.map((b) => [b.name, JSON.parse(b.buttonParamsJson)])).toEqual([
      ['quick_reply', { display_text: 'Yes', id: '1' }],
      ['quick_reply', { display_text: 'No', id: '2' }],
    ]);
    expect(options.additionalNodes[0]).toMatchObject({
      tag: 'biz',
      content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }],
    });
    expect(result.providerMessageId).toBe(options.messageId);
    expect(options.messageId).toBeTruthy();
    expect(socket.sendMessage).not.toHaveBeenCalled();
  });
});

describe('Baileys Web version', () => {
  const setup = (fetchLatestBaileysVersion: () => Promise<unknown>) => {
    const makeWASocket = vi.fn((_options: unknown) => ({ ev: { on: vi.fn() } }));
    const provider = createBaileysProvider({
      loadPackage: async () => ({ makeWASocket, fetchLatestBaileysVersion }),
      createAuthState: async () => ({
        state: { creds: {}, keys: { get: async () => ({}), set: async () => {} } },
        saveCreds: async () => { throw new Error('Unexpected credentials update in version test'); },
      }),
    });
    return { provider, makeWASocket };
  };

  it('uses one upstream revision lookup for concurrent sockets and preserves an explicit version', async () => {
    const version = [2, 3000, 1057620564];
    const fetch = vi.fn(async () => ({ isLatest: true, version }));
    const { provider, makeWASocket } = setup(fetch);
    const explicit = [2, 3000, 1056491763];
    await provider.createSession({ socketOptions: { version: explicit } });
    expect(fetch).not.toHaveBeenCalled();
    await Promise.all([provider.createSession(), provider.createSession()]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(makeWASocket.mock.calls.map(([options]) => options)).toEqual([
      expect.objectContaining({ version: explicit }),
      expect.objectContaining({ version }),
      expect.objectContaining({ version }),
    ]);
  });

  it('uses the package default if the upstream lookup fails before a revision is known', async () => {
    const { provider, makeWASocket } = setup(async () => ({ isLatest: false }));
    await provider.createSession();
    expect(makeWASocket.mock.calls[0]?.[0]).not.toHaveProperty('version');
  });
});

/** A trace that records its lines, for the gateway-drop assertions below. */
const recordingTrace = (): { trace: PipelineTrace; lines: string[] } => {
  const lines: string[] = [];

  return {
    lines,
    trace: createPipelineTrace({
      seed: 'test-message-id',
      config: { WHATSAPP_TRACE_ENABLED: true },
      write: (line) => lines.push(line),
    }),
  };
};

const textMessage = (text = 'hi') => ({
  conversation: text,
});

describe('classifyBaileysGatewayDrop', () => {
  it('buckets the four kinds a restart floods the log with', () => {
    expect(
      classifyBaileysGatewayDrop({
        key: { id: 'm1', remoteJid: '1203630@g.us' },
        message: textMessage(),
      }),
    ).toBe('group');

    expect(
      classifyBaileysGatewayDrop({
        key: { id: 'm2', remoteJid: '1203630@newsletter' },
        message: textMessage(),
      }),
    ).toBe('channel');

    expect(
      classifyBaileysGatewayDrop({
        key: { id: 'm3', remoteJid: 'status@broadcast' },
        message: textMessage(),
      }),
    ).toBe('broadcast');

    // A receipt or reaction node: no payload at all.
    expect(classifyBaileysGatewayDrop({ key: { id: 'm4', remoteJid: '911234567890@s.whatsapp.net' } })).toBe(
      'no-payload',
    );
  });

  it('returns null for a 1:1 chat, which is the only thing that can be a lead', () => {
    expect(
      classifyBaileysGatewayDrop({
        key: { id: 'm5', remoteJid: '911234567890@s.whatsapp.net' },
        message: textMessage(),
      }),
    ).toBeNull();
  });

  it('treats a payload with no chat to attach it to as notable, not routine', () => {
    const kind = classifyBaileysGatewayDrop({ key: { id: 'm6' }, message: textMessage() });

    expect(kind).toBe('unattachable');
    // Rare enough that one loud line about it is information rather than noise, so it must not
    // be swallowed into the batch summary with the groups and the status posts.
    expect(isRoutineGatewayDrop(kind)).toBe(false);
  });

  it('marks the flood kinds as routine so they are counted rather than traced one by one', () => {
    expect(isRoutineGatewayDrop('group')).toBe(true);
    expect(isRoutineGatewayDrop('channel')).toBe(true);
    expect(isRoutineGatewayDrop('broadcast')).toBe(true);
    expect(isRoutineGatewayDrop('no-payload')).toBe(true);
    expect(isRoutineGatewayDrop(null)).toBe(false);
  });
});

describe('shouldIgnoreBaileysInboundMessage', () => {
  it('no longer drops a fromMe message', () => {
    expect(
      shouldIgnoreBaileysInboundMessage({
        key: { id: 'm1', remoteJid: '911234567890@s.whatsapp.net', fromMe: true },
        message: textMessage(),
      }),
    ).toBe(false);
  });

  it('still drops a message with no message payload', () => {
    expect(
      shouldIgnoreBaileysInboundMessage({
        key: { id: 'm1', remoteJid: '911234567890@s.whatsapp.net', fromMe: false },
      }),
    ).toBe(true);
  });

  it('still drops a message with no remoteJid', () => {
    expect(
      shouldIgnoreBaileysInboundMessage({
        key: { id: 'm1', fromMe: false },
        message: textMessage(),
      }),
    ).toBe(true);
  });

  it('still drops a group message', () => {
    expect(
      shouldIgnoreBaileysInboundMessage({
        key: { id: 'm1', remoteJid: '123456-789@g.us', fromMe: false },
        message: textMessage(),
      }),
    ).toBe(true);
  });

  it('still drops the status broadcast pseudo-chat', () => {
    expect(
      shouldIgnoreBaileysInboundMessage({
        key: { id: 'm1', remoteJid: 'status@broadcast', fromMe: false },
        message: textMessage(),
      }),
    ).toBe(true);
  });

  it('drops a WhatsApp Channel post - a followed news/job feed is not a lead', () => {
    expect(
      shouldIgnoreBaileysInboundMessage({
        key: { id: 'm1', remoteJid: '120363000000000000@newsletter', fromMe: false },
        message: textMessage(),
      }),
    ).toBe(true);
  });

  it('drops broadcast-list traffic', () => {
    expect(
      shouldIgnoreBaileysInboundMessage({
        key: { id: 'm1', remoteJid: '1234567890@broadcast', fromMe: false },
        message: textMessage(),
      }),
    ).toBe(true);
  });

  it('does not drop a normal inbound lead message', () => {
    expect(
      shouldIgnoreBaileysInboundMessage({
        key: { id: 'm1', remoteJid: '911234567890@s.whatsapp.net', fromMe: false },
        message: textMessage(),
      }),
    ).toBe(false);
  });
});

describe('isSelfChatJid', () => {
  it('matches bare-number JIDs regardless of device suffix', () => {
    expect(isSelfChatJid('911234567890:5@s.whatsapp.net', '911234567890@s.whatsapp.net')).toBe(
      true,
    );
  });

  it('does not match a different number', () => {
    expect(isSelfChatJid('919999999999@s.whatsapp.net', '911234567890@s.whatsapp.net')).toBe(
      false,
    );
  });

  it('is false for missing input', () => {
    expect(isSelfChatJid(undefined, '911234567890@s.whatsapp.net')).toBe(false);
    expect(isSelfChatJid('911234567890@s.whatsapp.net', undefined)).toBe(false);
  });

  it('matches the account own Linked ID when WhatsApp delivers self-chat under its @lid form', () => {
    // The phone-based ownJid does not match an @lid remoteJid at all - this is the case a plain
    // phone comparison misses, and why ownLid exists.
    expect(isSelfChatJid('222222222222222@lid', '911234567890@s.whatsapp.net')).toBe(false);
    expect(
      isSelfChatJid('222222222222222@lid', '911234567890@s.whatsapp.net', '222222222222222@lid'),
    ).toBe(true);
  });

  it('does not match a lead @lid against the account own lid', () => {
    expect(
      isSelfChatJid('333333333333333@lid', '911234567890@s.whatsapp.net', '222222222222222@lid'),
    ).toBe(false);
  });
});

describe('normalizeBaileysInboundMessage', () => {
  const ownJid = '911234567890:12@s.whatsapp.net';

  it('sets fromMe=false and isSelfChat=false for a normal inbound lead message', () => {
    const normalized = normalizeBaileysInboundMessage(
      {
        key: { id: 'm1', remoteJid: '919999999999@s.whatsapp.net', fromMe: false },
        message: textMessage('Hello'),
        pushName: 'Lead One',
      },
      { ownJid },
    );

    expect(normalized).toMatchObject({ fromMe: false, isSelfChat: false });
  });

  it('sets fromMe=true and isSelfChat=true for a message in the owner self-chat', () => {
    const normalized = normalizeBaileysInboundMessage(
      {
        key: { id: 'm2', remoteJid: '911234567890@s.whatsapp.net', fromMe: true },
        message: textMessage('note to self'),
      },
      { ownJid },
    );

    expect(normalized).toMatchObject({ fromMe: true, isSelfChat: true });
  });

  it('sets fromMe=true and isSelfChat=false for a fromMe message to a different direct chat', () => {
    const normalized = normalizeBaileysInboundMessage(
      {
        key: { id: 'm3', remoteJid: '919999999999@s.whatsapp.net', fromMe: true },
        message: textMessage('manual reply to a lead'),
      },
      { ownJid },
    );

    expect(normalized).toMatchObject({ fromMe: true, isSelfChat: false });
  });

  it('defaults isSelfChat to false when ownJid is not passed', () => {
    const normalized = normalizeBaileysInboundMessage({
      key: { id: 'm4', remoteJid: '911234567890@s.whatsapp.net', fromMe: true },
      message: textMessage('note to self'),
    });

    expect(normalized).toMatchObject({ fromMe: true, isSelfChat: false });
  });
});

describe('resolveBaileysMessageType', () => {
  const normalizedTypeOf = (payload: Record<string, unknown>) =>
    normalizeBaileysInboundMessage({
      key: { id: 'm1', remoteJid: '919999999999@s.whatsapp.net', fromMe: false },
      message: payload as never,
    })?.messageType;

  it.each([
    ['imageMessage', MESSAGE_TYPES.IMAGE],
    ['videoMessage', MESSAGE_TYPES.VIDEO],
    ['audioMessage', MESSAGE_TYPES.AUDIO],
    ['documentMessage', MESSAGE_TYPES.DOCUMENT],
    ['stickerMessage', MESSAGE_TYPES.STICKER],
    ['contactMessage', MESSAGE_TYPES.CONTACT],
    ['contactsArrayMessage', MESSAGE_TYPES.CONTACT],
    ['locationMessage', MESSAGE_TYPES.LOCATION],
  ])('maps %s onto "%s"', (key, expected) => {
    expect(resolveBaileysMessageType({ message: { [key]: {} } as never })).toBe(expected);
    expect(normalizedTypeOf({ [key]: {} })).toBe(expected);
  });

  it('leaves plain text as text, in both payload shapes', () => {
    expect(resolveBaileysMessageType({ message: { conversation: 'hi' } })).toBe(MESSAGE_TYPES.TEXT);
    expect(
      resolveBaileysMessageType({ message: { extendedTextMessage: { text: 'hi' } } }),
    ).toBe(MESSAGE_TYPES.TEXT);
  });

  it('falls back to text for an unrecognised payload rather than escalating it as media', () => {
    expect(resolveBaileysMessageType({ message: { protocolMessage: {} } as never })).toBe(
      MESSAGE_TYPES.TEXT,
    );
    expect(resolveBaileysMessageType({})).toBe(MESSAGE_TYPES.TEXT);
  });
});

describe('messages WhatsApp wraps in another layer', () => {
  const read = (message: Record<string, unknown>) =>
    normalizeBaileysInboundMessage({
      key: { id: 'm1', remoteJid: '919999999999@s.whatsapp.net', fromMe: false },
      message: message as never,
    });

  /**
   * With disappearing messages switched on, this is what "Hi" looks like. It used to be saved as
   * a blank message, and a customer who got no answer to a greeting is how that was reported.
   */
  it('reads "Hi" sent in a chat with disappearing messages', () => {
    expect(
      read({ ephemeralMessage: { message: { extendedTextMessage: { text: 'Hi' } } } }),
    ).toMatchObject({ text: 'Hi', messageType: MESSAGE_TYPES.TEXT });
  });

  it.each([
    ['an edit', { editedMessage: { message: { protocolMessage: { editedMessage: { conversation: 'Make it 2 pm' } } } } }],
    ['an edit without its own layer', { protocolMessage: { editedMessage: { conversation: 'Make it 2 pm' } } }],
    ['two layers', { ephemeralMessage: { message: { editedMessage: { message: { conversation: 'Make it 2 pm' } } } } }],
    ['a tapped button', { buttonsResponseMessage: { selectedDisplayText: 'Make it 2 pm' } }],
    ['a tapped template button', { templateButtonReplyMessage: { selectedDisplayText: 'Make it 2 pm' } }],
    ['a list choice', { listResponseMessage: { title: 'Make it 2 pm' } }],
    ['a quick reply', { interactiveResponseMessage: { body: { text: 'Make it 2 pm' } } }],
  ])('reads %s', (_name, message) => {
    expect(read(message)?.text).toBe('Make it 2 pm');
  });

  it.each([
    ['a quick reply', { interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: '{"id":"3"}' }, contextInfo: { stanzaId: 'CARD-1' } } }, '3'],
    ['an older button', { buttonsResponseMessage: { selectedButtonId: 'send', contextInfo: { stanzaId: 'CARD-1' } } }, 'send'],
    ['a template reply', { templateButtonReplyMessage: { selectedId: '2', selectedDisplayText: 'No', contextInfo: { stanzaId: 'CARD-1' } } }, '2'],
    ['broken data', { interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: '{oops' }, contextInfo: { stanzaId: 'CARD-1' } } }, undefined],
    ['an id that is not text', { interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: '{"id":{"a":1}}' }, contextInfo: { stanzaId: 'CARD-1' } } }, undefined],
  ])('knows which button was tapped on which message: %s', (_name, message, id) => {
    const tapped = read(message);

    expect(tapped?.tappedButtonId).toBe(id);
    expect(tapped?.quotedProviderId).toBe('CARD-1');
  });

  it('keeps the file and the caption of a wrapped document', () => {
    expect(
      read({
        documentWithCaptionMessage: {
          message: { documentMessage: { caption: 'Our venue plan', mimetype: 'application/pdf' } },
        },
      }),
    ).toMatchObject({
      text: 'Our venue plan',
      messageType: MESSAGE_TYPES.DOCUMENT,
      media: { mimeType: 'application/pdf' },
    });
  });

  it('knows a wrapped voice note is a voice note', () => {
    expect(
      read({ ephemeralMessage: { message: { audioMessage: { mimetype: 'audio/ogg', ptt: true } } } }),
    ).toMatchObject({ messageType: MESSAGE_TYPES.AUDIO, media: { isVoiceNote: true } });
  });

  it('never offers a view-once photo for download, but still says it was a photo', () => {
    expect(
      read({
        viewOnceMessageV2: { message: { imageMessage: { caption: 'Like this', mimetype: 'image/jpeg' } } },
      }),
    ).toMatchObject({ text: 'Like this', messageType: MESSAGE_TYPES.IMAGE, media: null });
  });

  it('does not read the adverts businesses send as something the customer said', () => {
    const advert = read({ interactiveMessage: { body: { text: 'Flat 50% off today' } } });

    expect(advert?.text).toBe('');
    expect(advert?.payloadKind).toBe('interactiveMessage');
  });

  it('names the kind of a message past the metadata that travels with every one', () => {
    expect(read({ messageContextInfo: {}, reactionMessage: { text: 'x' } })?.payloadKind).toBe(
      'reactionMessage',
    );
  });

  it('stops on a message nested without end', () => {
    const endless: { ephemeralMessage?: { message: unknown } } = {};
    endless.ephemeralMessage = { message: endless };

    expect(read(endless)?.text).toBe('');
  });
});

describe('extractBaileysMedia', () => {
  it('reads mimetype, filename and size off a document without downloading it', () => {
    expect(
      extractBaileysMedia({
        message: {
          documentMessage: {
            mimetype: 'application/pdf',
            fileName: 'competitor-quote.pdf',
            fileLength: '284913',
          },
        },
      }),
    ).toEqual({
      mimeType: 'application/pdf',
      fileName: 'competitor-quote.pdf',
      sizeBytes: 284913,
      isVoiceNote: false,
    });
  });

  it('flags a push-to-talk audio message as a voice note', () => {
    expect(
      extractBaileysMedia({
        message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus', fileLength: 8321, ptt: true } },
      }),
    ).toMatchObject({ isVoiceNote: true, mimeType: 'audio/ogg; codecs=opus', sizeBytes: 8321 });
  });

  it('does not flag an ordinary attached audio file as a voice note', () => {
    expect(
      extractBaileysMedia({ message: { audioMessage: { mimetype: 'audio/mp4', ptt: false } } }),
    ).toMatchObject({ isVoiceNote: false });
  });

  it('coerces a protobuf Long fileLength, and refuses an unreadable one', () => {
    expect(
      extractBaileysMedia({
        message: { imageMessage: { fileLength: { toString: () => '90000' } } },
      }),
    ).toMatchObject({ sizeBytes: 90_000 });

    expect(
      extractBaileysMedia({ message: { imageMessage: { fileLength: 'not-a-number' } } }),
    ).toMatchObject({ sizeBytes: null });
  });

  it('returns null for text, and for media nodes with no file behind them', () => {
    expect(extractBaileysMedia({ message: { conversation: 'hi' } })).toBeNull();
    expect(extractBaileysMedia({ message: { locationMessage: { degreesLatitude: 18.5 } } })).toBeNull();
    expect(extractBaileysMedia({})).toBeNull();
  });
});

describe('normalizeBaileysInboundMessage - media', () => {
  const normalize = (payload: Record<string, unknown>) =>
    normalizeBaileysInboundMessage({
      key: { id: 'm1', remoteJid: '919999999999@s.whatsapp.net', fromMe: false },
      message: payload as never,
      pushName: 'Lead One',
    });

  it('keeps an image caption as the message body', () => {
    const normalized = normalize({
      imageMessage: { caption: 'This is the venue', mimetype: 'image/jpeg', fileLength: 90_000 },
    });

    expect(normalized).toMatchObject({
      text: 'This is the venue',
      messageType: MESSAGE_TYPES.IMAGE,
      media: { mimeType: 'image/jpeg', sizeBytes: 90_000, isVoiceNote: false },
    });
    expect(normalized?.safe.textPreview).toBe('This is the venue');
  });

  it('keeps a document caption as the message body too', () => {
    expect(
      normalize({ documentMessage: { caption: 'their quote', fileName: 'quote.pdf' } }),
    ).toMatchObject({ text: 'their quote', messageType: MESSAGE_TYPES.DOCUMENT });
  });

  it('leaves the body empty for a voice note and says so in the flag', () => {
    expect(normalize({ audioMessage: { mimetype: 'audio/ogg', ptt: true } })).toMatchObject({
      text: '',
      messageType: MESSAGE_TYPES.AUDIO,
      media: { isVoiceNote: true },
    });
  });

  it('carries no media block for a plain text message', () => {
    expect(normalize({ conversation: 'Hello' })).toMatchObject({
      text: 'Hello',
      messageType: MESSAGE_TYPES.TEXT,
      media: null,
    });
  });
});

describe('describeBaileysGatewayDrop', () => {
  it('names the rule that dropped a group message', () => {
    expect(
      describeBaileysGatewayDrop({
        key: { id: 'm1', remoteJid: '1203630@g.us' },
        message: textMessage(),
      }),
    ).toContain('group chat');
  });

  it('names the rule that dropped a channel message', () => {
    expect(
      describeBaileysGatewayDrop({
        key: { id: 'm1', remoteJid: '120363@newsletter' },
        message: textMessage(),
      }),
    ).toContain('Channel');
  });

  it('names the rule that dropped a broadcast message', () => {
    expect(
      describeBaileysGatewayDrop({
        key: { id: 'm1', remoteJid: 'status@broadcast' },
        message: textMessage(),
      }),
    ).toContain('broadcast');
  });

  it('names a missing payload and a missing remoteJid separately', () => {
    expect(describeBaileysGatewayDrop({ key: { id: 'm1', remoteJid: 'x@s.whatsapp.net' } })).toContain(
      'no message payload',
    );
    expect(describeBaileysGatewayDrop({ key: { id: 'm1' }, message: textMessage() })).toContain(
      'no remoteJid',
    );
  });

  it('returns null for an ordinary 1:1 chat, and agrees with shouldIgnore', () => {
    const message = {
      key: { id: 'm1', remoteJid: '911234567890@s.whatsapp.net' },
      message: textMessage(),
    };

    expect(describeBaileysGatewayDrop(message)).toBeNull();
    expect(shouldIgnoreBaileysInboundMessage(message)).toBe(false);
  });
});

describe('normalizeBaileysInboundMessage pipeline trace', () => {
  it('says WHERE and WHY a gateway-filtered message stopped instead of dropping it silently', () => {
    const { trace, lines } = recordingTrace();

    const normalized = normalizeBaileysInboundMessage(
      { key: { id: 'm1', remoteJid: '1203630@g.us' }, message: textMessage('hello') },
      { trace },
    );

    expect(normalized).toBeNull();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(' 1/13');
    expect(lines[1]).toContain('!!!');
    expect(lines[1]).toContain(' 2/13');
    expect(lines[1]).toContain('STOPPED');
    expect(lines[1]).toContain('group chat');
  });

  it('prints all three provider stages for a message that gets through', () => {
    const { trace, lines } = recordingTrace();

    normalizeBaileysInboundMessage(
      {
        key: { id: 'm1', remoteJid: '911234567890@s.whatsapp.net' },
        message: textMessage('need a photographer'),
      },
      { trace },
    );

    expect(lines).toHaveLength(3);
    expect(lines.every((line) => line.includes('STOPPED'))).toBe(false);
    expect(lines[2]).toContain(' 3/13');
    expect(lines[2]).toContain('body="need a photographer"');
  });

  it('masks the sender JID on every provider line', () => {
    const { trace, lines } = recordingTrace();

    normalizeBaileysInboundMessage(
      {
        key: { id: 'm1', remoteJid: '911234567890@s.whatsapp.net' },
        message: textMessage('hi'),
      },
      { trace },
    );

    expect(lines.join('\n')).not.toContain('911234567890');
    expect(lines[0]).toContain('911***890@s.whatsapp.net');
  });

  it('writes nothing at all while WHATSAPP_TRACE_ENABLED is off', () => {
    const write = vi.fn();

    normalizeBaileysInboundMessage(
      {
        key: { id: 'm1', remoteJid: '911234567890@s.whatsapp.net' },
        message: textMessage('hi'),
      },
      { trace: createPipelineTrace({ seed: 'm1', config: { WHATSAPP_TRACE_ENABLED: false }, write }) },
    );

    expect(write).not.toHaveBeenCalled();
  });
});
