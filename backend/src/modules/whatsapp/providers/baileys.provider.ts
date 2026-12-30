import qrcodeTerminal from 'qrcode-terminal';

import { MESSAGE_TYPES, type MessageType } from '../../../constants/message-types.js';
import {
  createPipelineTrace,
  maskJid as maskTraceJid,
  PIPELINE_STAGE,
  preview as tracePreview,
  type PipelineTrace,
} from '../../../observability/pipeline-trace.js';
import { createEncryptedBaileysAuthState } from '../auth-state/baileys-auth-state.adapter.js';
import { WhatsAppProviderNotReadyError } from '../whatsapp.errors.js';
import { keepWhatsAppQueueMoving } from './baileys-catch-up.js';
import {
  assertWhatsAppProvider,
  WHATSAPP_PROVIDER_NAMES,
  type CreateSessionOptions,
  type NormalizedInboundMessage,
  type ReplyButton,
  type SendMediaMessageOptions,
  type SendTextMessageOptions,
  type WhatsAppSessionHandle,
} from './whatsapp-provider.interface.js';

export const BAILEYS_IMPORT_TARGET = '@whiskeysockets/baileys';

/** Minimal Baileys package surface used by this provider. Full package types are incomplete. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type BaileysPackage = any;

/** Minimal WASocket surface used by this provider. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type BaileysSocket = any;

/**
 * The handful of fields every Baileys media node carries that can be read straight off the
 * payload. Nothing here requires downloading the media itself - `fileLength` and `mimetype`
 * arrive with the notification, and `ptt` ("push to talk") is how WhatsApp marks a voice note
 * apart from an ordinary audio file.
 */
export interface BaileysMediaPayload {
  caption?: string;
  mimetype?: string;
  fileName?: string;
  /** Number, numeric string, or a protobuf Long depending on Baileys version - always coerced. */
  fileLength?: unknown;
  ptt?: boolean;
}

/** What a message says or carries, once any outer layer WhatsApp put around it is removed. */
export interface BaileysMessageContent {
  conversation?: string | null;
  extendedTextMessage?: { text?: string | null } | null;
  imageMessage?: BaileysMediaPayload | null;
  videoMessage?: BaileysMediaPayload | null;
  audioMessage?: BaileysMediaPayload | null;
  documentMessage?: BaileysMediaPayload | null;
  stickerMessage?: BaileysMediaPayload | null;
  contactMessage?: { displayName?: string | null } | null;
  contactsArrayMessage?: { displayName?: string | null } | null;
  locationMessage?: { degreesLatitude?: number; degreesLongitude?: number } | null;
  /** The customer tapped a reply button, a list row or a quick reply. */
  buttonsResponseMessage?: { selectedDisplayText?: string | null; selectedButtonId?: string | null } | null;
  templateButtonReplyMessage?: { selectedDisplayText?: string | null; selectedId?: string | null } | null;
  listResponseMessage?: { title?: string | null } | null;
  interactiveResponseMessage?: {
    body?: { text?: string | null } | null;
    nativeFlowResponseMessage?: { paramsJson?: string | null } | null;
  } | null;
  /** An edit, when WhatsApp sends it without the `editedMessage` layer. */
  protocolMessage?: { editedMessage?: BaileysMessageContent | null } | null;
  ephemeralMessage?: BaileysMessageLayer | null;
  viewOnceMessage?: BaileysMessageLayer | null;
  viewOnceMessageV2?: BaileysMessageLayer | null;
  viewOnceMessageV2Extension?: BaileysMessageLayer | null;
  documentWithCaptionMessage?: BaileysMessageLayer | null;
  editedMessage?: BaileysMessageLayer | null;
  associatedChildMessage?: BaileysMessageLayer | null;
}

export interface BaileysMessageLayer {
  message?: BaileysMessageContent | null;
}

export interface BaileysInboundRawMessage {
  key?: {
    id?: string | null;
    remoteJid?: string | null;
    fromMe?: boolean | null;
    participant?: string | null;
    /**
     * The sender's PHONE JID, when the message was addressed by `@lid`. Baileys fills these from
     * the stanza's `sender_pn` / `participant_pn` attributes (see its decode-wa-message).
     * `remoteJidAlt` is the 1:1 case, `participantAlt` the group one.
     *
     * Declared here because this interface is the ceiling for everything downstream: a field the
     * provider does not name is invisible to the whole pipeline, and this one is the difference
     * between recognising a returning lead and filing them as a stranger.
     */
    remoteJidAlt?: string | null;
    participantAlt?: string | null;
  };
  message?: BaileysMessageContent | null;
  pushName?: string | null;
  messageTimestamp?: unknown;
}

export interface BaileysMessageUpsert {
  messages?: BaileysInboundRawMessage[];
}

export interface BaileysConnectionUpdateEvent {
  qr?: string;
  connection?: string;
  lastDisconnect?: unknown;
}

export interface SafeCallOptions {
  // Callback arg types vary by event (QR / pairing / inbound); Baileys forces a wide type here.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  callback?: ((value: any) => unknown) | null;
  logger?: { error?: (...args: unknown[]) => void } | null;
  label: string;
  value?: unknown;
}

export interface RenderTerminalQrOptions {
  qr?: string;
  qrOutput?: string;
}

export interface ResolveLidPhoneJidOptions {
  socket?: BaileysSocket;
  jid?: string | null;
}

export interface RenderTerminalPairingCodeOptions {
  pairingCode?: string;
}

export interface CreateBaileysProviderOptions {
  loadPackage?: () => Promise<BaileysPackage>;
  createAuthState?: typeof createEncryptedBaileysAuthState;
  renderQr?: (options?: RenderTerminalQrOptions) => void;
  renderPairingCode?: (options?: RenderTerminalPairingCodeOptions) => void;
  logger?: { error?: (...args: unknown[]) => void };
}

type WaWebVersion = [number, number, number];
const WEB_VERSION_TTL_MS = 15 * 60_000;
const WEB_VERSION_RETRY_MS = 30_000;

const createWebVersionResolver = () => {
  let lastGood: WaWebVersion | undefined;
  let refreshAfter = 0;
  let pending: Promise<WaWebVersion | undefined> | undefined;

  return (baileysPackage: BaileysPackage): Promise<WaWebVersion | undefined> => {
    if (Date.now() < refreshAfter || typeof baileysPackage.fetchLatestBaileysVersion !== 'function') {
      return Promise.resolve(lastGood);
    }

    pending ??= Promise.resolve().then(async () => {
      try {
        const { version, isLatest } = await baileysPackage.fetchLatestBaileysVersion({
          signal: AbortSignal.timeout(5000),
        });
        if (isLatest && Array.isArray(version) && version.length === 3 &&
          version.every((part: unknown) => typeof part === 'number' && Number.isSafeInteger(part) && part > 0)) {
          lastGood = [version[0], version[1], version[2]];
          refreshAfter = Date.now() + WEB_VERSION_TTL_MS;
          return lastGood;
        }
      } catch {
        // Keep a known-good revision through temporary upstream failures.
      }
      refreshAfter = Date.now() + WEB_VERSION_RETRY_MS;
      return lastGood;
    }).finally(() => { pending = undefined; });
    return pending;
  };
};

export const loadBaileysPackage = (): Promise<BaileysPackage> => import(BAILEYS_IMPORT_TARGET);

const safeCall = async ({ callback, logger, label, value }: SafeCallOptions) => {
  if (typeof callback !== 'function') {
    return;
  }

  try {
    await callback(value);
  } catch (error: unknown) {
    const err = error as { code?: unknown; name?: unknown; message?: unknown };
    logger?.error?.(`${label} failed safely.`, {
      code: err?.code,
      name: err?.name,
      message: err?.message,
    });
  }
};

const resolveMakeWASocket = (baileysPackage: BaileysPackage) =>
  baileysPackage.makeWASocket ?? baileysPackage.default;

export const renderTerminalQr = ({ qr, qrOutput = 'terminal' }: RenderTerminalQrOptions = {}) => {
  if (!qr || qrOutput !== 'terminal') {
    return;
  }

  console.log('Phase 5 WhatsApp QR is ready. Scan only with POC-WhatsApp-01.');
  console.log('Do not copy, screenshot, paste or store this QR.');
  qrcodeTerminal.generate(qr, {
    small: true,
  });
};

export const createSafeBaileysLogger = () => {
  const noop = () => {};
  const safeLogger: {
    trace: () => void;
    debug: () => void;
    info: () => void;
    warn: () => void;
    error: () => void;
    fatal: () => void;
    child: () => typeof safeLogger;
  } = {
    trace: noop,
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    fatal: noop,
    child: () => safeLogger,
  };

  return safeLogger;
};

export const sanitizePairingPhoneNumber = (phoneNumber: unknown): string => {
  const normalizedPhoneNumber = String(phoneNumber ?? '')
    .trim()
    .replace(/^\+/, '')
    .replace(/[\s()-]/g, '');

  if (!/^\d{8,15}$/.test(normalizedPhoneNumber)) {
    throw new WhatsAppProviderNotReadyError(
      'Pairing phone number must include country code and digits only.',
    );
  }

  return normalizedPhoneNumber;
};

export const resolveDirectMessageJid = (to: unknown): string => {
  const recipient = String(to ?? '').trim();

  if (!recipient) {
    throw new WhatsAppProviderNotReadyError('Baileys message recipient is required.');
  }

  if (recipient.includes('@')) {
    return recipient;
  }

  return `${sanitizePairingPhoneNumber(recipient)}@s.whatsapp.net`;
};

export const maskBaileysJid = (jid = ''): string => {
  if (!jid || typeof jid !== 'string') {
    return 'unknown';
  }

  const [left, domain = 'unknown'] = jid.split('@');
  const visibleStart = left.slice(0, 3);
  const visibleEnd = left.slice(-3);

  return `${visibleStart}***${visibleEnd}@${domain}`;
};

const VIEW_ONCE_LAYERS = [
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
] as const;

const MESSAGE_LAYERS = [
  'ephemeralMessage',
  ...VIEW_ONCE_LAYERS,
  'documentWithCaptionMessage',
  'editedMessage',
  'associatedChildMessage',
] as const;

/** Real messages nest two or three deep. The cap is there so a malformed one cannot loop. */
const MAX_MESSAGE_LAYERS = 6;

/**
 * Takes a message out of the layers WhatsApp wraps around it.
 *
 * In a chat with disappearing messages switched on, "Hi" does not arrive as text. It arrives as
 * an `ephemeralMessage` with the text inside, and read from the outside it is an empty message:
 * a blank row in the inbox, and an AI that finds nothing to answer. Edits, view-once photos and
 * documents with a caption are wrapped the same way.
 */
const openBaileysMessage = (
  message: BaileysInboundRawMessage = {},
): { content: BaileysMessageContent | null; viewOnce: boolean } => {
  let content = message?.message ?? null;
  let viewOnce = false;

  for (let depth = 0; content && depth < MAX_MESSAGE_LAYERS; depth += 1) {
    const current: BaileysMessageContent = content;
    const layer = MESSAGE_LAYERS.find((key) => current[key]?.message);
    const inner = layer ? current[layer]?.message : current.protocolMessage?.editedMessage;

    if (!inner) {
      break;
    }

    viewOnce ||= VIEW_ONCE_LAYERS.some((key) => key === layer);
    content = inner;
  }

  return { content, viewOnce };
};

export const extractBaileysText = (message: BaileysInboundRawMessage = {}): string => {
  const { content } = openBaileysMessage(message);

  return (
    content?.conversation ||
    content?.extendedTextMessage?.text ||
    content?.imageMessage?.caption ||
    content?.videoMessage?.caption ||
    content?.documentMessage?.caption ||
    // What the customer tapped is what they said. The buttons and templates businesses SEND are
    // deliberately not read here: those are adverts, and reading them would invite a reply.
    content?.buttonsResponseMessage?.selectedDisplayText ||
    content?.templateButtonReplyMessage?.selectedDisplayText ||
    content?.listResponseMessage?.title ||
    content?.interactiveResponseMessage?.body?.text ||
    ''
  );
};

/** The id of the reply button they tapped, or null. The JSON comes from their phone: read warily. */
export const extractTappedButtonId = (message: BaileysInboundRawMessage = {}): string | null => {
  const { content } = openBaileysMessage(message);
  // Some phones answer our buttons as a template reply, not as the native flow they were sent as.
  let id: unknown =
    content?.buttonsResponseMessage?.selectedButtonId ||
    content?.templateButtonReplyMessage?.selectedId;
  const params = content?.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;

  if (!id && params) {
    try {
      id = (JSON.parse(params) as { id?: unknown } | null)?.id;
    } catch {
      return null;
    }
  }

  return typeof id === 'string' && id ? id.slice(0, 256) : null;
};

/** Metadata about an inbound media message that is readable without downloading anything. */
export interface BaileysInboundMedia {
  mimeType: string | null;
  fileName: string | null;
  sizeBytes: number | null;
  /** True only for an `audioMessage` WhatsApp marked as push-to-talk, i.e. a recorded voice note. */
  isVoiceNote: boolean;
}

/**
 * Which media node a raw Baileys payload carries, paired with the MESSAGE_TYPES value it maps
 * onto. Order matters only in that the first match wins; a real payload carries exactly one.
 */
const BAILEYS_MEDIA_KINDS = Object.freeze([
  ['imageMessage', MESSAGE_TYPES.IMAGE],
  ['videoMessage', MESSAGE_TYPES.VIDEO],
  ['audioMessage', MESSAGE_TYPES.AUDIO],
  ['documentMessage', MESSAGE_TYPES.DOCUMENT],
  ['stickerMessage', MESSAGE_TYPES.STICKER],
  ['contactMessage', MESSAGE_TYPES.CONTACT],
  ['contactsArrayMessage', MESSAGE_TYPES.CONTACT],
  ['locationMessage', MESSAGE_TYPES.LOCATION],
] as const);

/**
 * The MESSAGE_TYPES value for a raw inbound payload.
 *
 * Anything not recognised as one of the media kinds above falls back to TEXT, which is exactly
 * what this provider produced for every message before media existed. That is deliberate rather
 * than mapping the unknown remainder to UNSUPPORTED: WhatsApp delivers a steady trickle of
 * protocol/reaction/edit nodes with no text in them, and downstream (ai-brain.service.ts) a
 * non-TEXT message with no text is an owner escalation. Calling those UNSUPPORTED would page the
 * owner about invisible plumbing.
 */
export const resolveBaileysMessageType = (
  message: BaileysInboundRawMessage = {},
): MessageType => {
  const payload = openBaileysMessage(message).content;

  if (!payload) {
    return MESSAGE_TYPES.TEXT;
  }

  for (const [key, messageType] of BAILEYS_MEDIA_KINDS) {
    if (payload[key]) {
      return messageType;
    }
  }

  return MESSAGE_TYPES.TEXT;
};

/** Baileys hands `fileLength` back as a number, a numeric string or a protobuf Long. */
const toSizeBytes = (fileLength: unknown): number | null => {
  if (fileLength === null || fileLength === undefined) {
    return null;
  }

  const size = Number(
    typeof fileLength === 'object' ? (fileLength as { toString?: () => string }).toString?.() : fileLength,
  );

  return Number.isFinite(size) && size >= 0 ? size : null;
};

const nonEmptyString = (value: unknown): string | null => {
  const text = typeof value === 'string' ? value.trim() : '';

  return text === '' ? null : text;
};

/**
 * Mimetype / filename / size / voice-note flag for an inbound media message, or null when the
 * message carries no media node (plain text) or a node with nothing to read off it (a contact
 * card, a location pin). NOTHING is downloaded here - this provider stays pure and stateless,
 * and fetching the bytes is a separate piece of work.
 */
export const extractBaileysMedia = (
  message: BaileysInboundRawMessage = {},
): BaileysInboundMedia | null => {
  const { content: payload, viewOnce } = openBaileysMessage(message);

  // The sender asked for it to be seen once and then gone, so no copy is ever fetched.
  if (!payload || viewOnce) {
    return null;
  }

  const mediaPayload =
    payload.imageMessage ??
    payload.videoMessage ??
    payload.audioMessage ??
    payload.documentMessage ??
    payload.stickerMessage;

  if (!mediaPayload) {
    return null;
  }

  return {
    mimeType: nonEmptyString(mediaPayload.mimetype),
    fileName: nonEmptyString(mediaPayload.fileName),
    sizeBytes: toSizeBytes(mediaPayload.fileLength),
    isVoiceNote: Boolean(payload.audioMessage) && mediaPayload.ptt === true,
  };
};

/**
 * True for any JID that is not a 1:1 human conversation. None of these can ever be a lead, and
 * all of them would otherwise land in the dashboard as noise:
 *
 *   @g.us        group chats
 *   @newsletter  WhatsApp Channels the connected number follows (job alerts, news feeds)
 *   @broadcast   status updates and broadcast-list traffic
 */
const NON_CONVERSATIONAL_JID_RULES = Object.freeze([
  ['@g.us', 'group chat (@g.us) - a group is never a lead'],
  ['@newsletter', 'WhatsApp Channel (@newsletter) - a channel is never a lead'],
  ['@broadcast', 'broadcast or status list (@broadcast) - never a lead'],
] as const);

/** Which of the rules above a JID trips, in words, or null for an ordinary 1:1 chat. */
export const describeNonConversationalJid = (jid: unknown): string | null => {
  const value = typeof jid === 'string' ? jid.trim().toLowerCase() : '';

  return NON_CONVERSATIONAL_JID_RULES.find(([suffix]) => value.endsWith(suffix))?.[1] ?? null;
};

export const isNonConversationalJid = (jid: unknown): boolean =>
  describeNonConversationalJid(jid) !== null;

/**
 * WHY the gateway filter would drop this message, in the owner's words, or null when it lets the
 * message through. `shouldIgnoreBaileysInboundMessage` is this function's boolean, so the reason
 * printed in a trace can never disagree with the decision actually taken.
 *
 * These four drops used to be entirely invisible: a message hitting one of them produced no log
 * line anywhere, which is indistinguishable from WhatsApp never delivering it.
 */
export const describeBaileysGatewayDrop = (
  message: BaileysInboundRawMessage = {},
): string | null => {
  const remoteJid = message?.key?.remoteJid;

  if (!message?.message) {
    return 'no message payload on the event (a receipt, reaction or protocol node, not a message)';
  }

  if (!remoteJid) {
    return 'no remoteJid on the event, so there is no chat to attach it to';
  }

  return describeNonConversationalJid(remoteJid);
};

/**
 * Which bucket a gateway drop falls in, for the batch summary below. `null` means the message
 * was not dropped at all.
 *
 * The four buckets are all "structurally not a lead": a group, a channel, a status broadcast, or
 * an event with no message payload (a receipt, a reaction, a protocol node). None of them is ever
 * a person enquiring about a shoot, which is why they are counted rather than traced one by one.
 */
export type GatewayDropKind = 'group' | 'channel' | 'broadcast' | 'no-payload' | 'unattachable';

export const classifyBaileysGatewayDrop = (
  message: BaileysInboundRawMessage = {},
): GatewayDropKind | null => {
  const remoteJid = message?.key?.remoteJid;

  if (!message?.message) {
    return 'no-payload';
  }

  if (!remoteJid) {
    return 'unattachable';
  }

  const jid = typeof remoteJid === 'string' ? remoteJid.trim().toLowerCase() : '';

  if (jid.endsWith('@g.us')) {
    return 'group';
  }

  if (jid.endsWith('@newsletter')) {
    return 'channel';
  }

  if (jid.endsWith('@broadcast')) {
    return 'broadcast';
  }

  return null;
};

/**
 * True for the drops worth summarising instead of tracing individually.
 *
 * `unattachable` is deliberately NOT routine: an event with a payload but no chat to attach it to
 * is a genuine oddity, rare enough that one loud line about it is information rather than noise.
 */
export const isRoutineGatewayDrop = (kind: GatewayDropKind | null): boolean =>
  kind === 'group' || kind === 'channel' || kind === 'broadcast' || kind === 'no-payload';

export const shouldIgnoreBaileysInboundMessage = (
  message: BaileysInboundRawMessage = {},
): boolean =>
  // `fromMe` is intentionally NOT an ignore condition here: it must flow through so the
  // ingestion layer can tell an echo of our own send apart from the owner manually typing a
  // reply from their own phone (see automation/inbound-router.service.ts).
  describeBaileysGatewayDrop(message) !== null;

/**
 * The payload node WhatsApp actually sent, for the "a raw message arrived" trace line and for the
 * log line about a message nobody could read. Field names only, never anything a customer wrote.
 */
const rawPayloadKind = (message: BaileysInboundRawMessage = {}): string => {
  const { content } = openBaileysMessage(message);

  if (!content) {
    return '(none)';
  }

  const kinds = Object.entries(content)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([key]) => key);

  // Sent alongside almost everything, so on its own it says nothing about the message.
  return kinds.find((kind) => kind !== 'messageContextInfo') ?? kinds[0] ?? '(empty)';
};

export const isLidJid = (jid: unknown): jid is string =>
  typeof jid === 'string' && jid.trim().endsWith('@lid');

/**
 * True when `remoteJid` is the linked account's own "message yourself" chat - Baileys
 * represents that as an inbound/outbound message whose remoteJid bare-number matches the
 * socket's own JID. Both sides are normalized by dropping the `:<device>` suffix Baileys
 * appends to some JIDs before comparing the phone-number portion.
 *
 * `ownLid` is the account's own Linked ID (`socket.user?.lid`), checked alongside its phone JID
 * because WhatsApp increasingly delivers a self-chat message under `<lid>@lid` rather than
 * `<phone>@s.whatsapp.net` - the two forms are unrelated numbers, so a phone-only comparison
 * reads a growing share of self-chat traffic as an ordinary lead conversation with someone the
 * CRM has no contact for. Omit it (or pass null) where it isn't known; the phone comparison alone
 * still covers every JID that arrives in phone form.
 */
export const isSelfChatJid = (remoteJid: unknown, ownJid: unknown, ownLid?: unknown): boolean => {
  if (typeof remoteJid !== 'string') {
    return false;
  }

  const bareNumber = (jid: string): string => jid.split('@')[0]?.split(':')[0]?.toLowerCase() ?? '';

  const remoteNumber = bareNumber(remoteJid);

  if (remoteNumber === '') {
    return false;
  }

  if (typeof ownJid === 'string' && remoteNumber === bareNumber(ownJid)) {
    return true;
  }

  return typeof ownLid === 'string' && remoteNumber === bareNumber(ownLid);
};

/**
 * Resolves a `@lid` sender to its phone-number JID using the session's LID mapping store.
 *
 * WhatsApp increasingly delivers direct messages from an opaque LinkedID (`<id>@lid`) rather
 * than `<phone>@s.whatsapp.net`, so the phone cannot be parsed out of the JID. Baileys keeps a
 * reverse mapping in the `lid-mapping` keystore (Mongo-backed here through the auth-state
 * adapter). Returns null for non-LID input or when the mapping is not known yet — callers must
 * treat a missing phone as normal, not an error.
 */
export const resolveLidPhoneJid = async ({ socket, jid }: ResolveLidPhoneJidOptions = {}): Promise<
  string | null
> => {
  if (!isLidJid(jid)) {
    return null;
  }

  const lidMapping = socket?.signalRepository?.lidMapping;

  if (typeof lidMapping?.getPNForLID !== 'function') {
    return null;
  }

  try {
    return (await lidMapping.getPNForLID(jid)) ?? null;
  } catch {
    // A missing or unreadable mapping must never drop the inbound message.
    return null;
  }
};

export const normalizeBaileysInboundMessage = (
  message: BaileysInboundRawMessage = {},
  {
    ownJid,
    // The account's own Linked ID (`socket.user?.lid`) - see isSelfChatJid on why self-chat
    // detection needs this alongside the phone JID.
    ownLid,
    // Stages 1-3 of the pipeline trace. Created here rather than passed in from the socket
    // handler because this is the only place that sees a message the gateway filter is about to
    // drop - beyond this function that message no longer exists. Seeded with the WhatsApp
    // message id so every later stage, in every other file, derives the same correlation id.
    trace = createPipelineTrace({ seed: message?.key?.id }),
  }: { ownJid?: string | null; ownLid?: string | null; trace?: PipelineTrace } = {},
): NormalizedInboundMessage | null => {
  trace.pass(PIPELINE_STAGE.PROVIDER_RECEIVED, () => ({
    from: maskTraceJid(message?.key?.participant || message?.key?.remoteJid),
    chat: maskTraceJid(message?.key?.remoteJid),
    node: rawPayloadKind(message),
  }));

  const gatewayDropReason = describeBaileysGatewayDrop(message);

  if (gatewayDropReason !== null) {
    trace.stop(PIPELINE_STAGE.PROVIDER_GATEWAY, gatewayDropReason, () => ({
      chat: maskTraceJid(message?.key?.remoteJid),
    }));

    return null;
  }

  const remoteJid = message.key?.remoteJid;

  if (!remoteJid) {
    // Unreachable while describeBaileysGatewayDrop covers a missing remoteJid; kept as a type
    // narrowing guard, and traced anyway so it can never become a silent drop.
    trace.stop(PIPELINE_STAGE.PROVIDER_GATEWAY, 'no remoteJid on the event');

    return null;
  }

  trace.pass(PIPELINE_STAGE.PROVIDER_GATEWAY, () => ({ verdict: 'not a group, channel or broadcast' }));

  const text = extractBaileysText(message);
  const tappedButtonId = extractTappedButtonId(message);
  const context = Object.values(openBaileysMessage(message).content ?? {})
    .map((part) => (part as { contextInfo?: { stanzaId?: unknown } } | null)?.contextInfo)
    .find((info) => typeof info?.stanzaId === 'string');
  const media = extractBaileysMedia(message);
  const messageType = resolveBaileysMessageType(message);

  trace.pass(PIPELINE_STAGE.PROVIDER_NORMALIZED, () => ({
    fromMe: Boolean(message.key?.fromMe),
    isSelfChat: isSelfChatJid(remoteJid, ownJid, ownLid),
    type: messageType,
    media: media ? (media.isVoiceNote ? 'voice-note' : (media.mimeType ?? 'yes')) : 'none',
    body: tracePreview(text),
  }));

  return {
    provider: WHATSAPP_PROVIDER_NAMES.BAILEYS,
    normalized: true,
    eventType: 'message.received',
    messageId: message.key?.id ?? null,
    ...(typeof context?.stanzaId === 'string' ? { quotedProviderId: context.stanzaId.slice(0, 256) } : {}),
    ...(tappedButtonId ? { tappedButtonId } : {}),
    remoteJid,
    // Use participant only when it is a non-empty value; newer WhatsApp/LID direct
    // messages set `participant` to '' which must fall back to remoteJid (|| not ??).
    senderJid: message.key?.participant || remoteJid,
    // The sender's phone JID, when WhatsApp addressed the message by `@lid` and told us the
    // number anyway. Taken straight off the key here rather than looked up: the LID mapping
    // store is only populated as a side effect of traffic, so it is empty for the very first
    // message from a lead - which is precisely the message that decides whether an imported
    // lead is recognised or filed as a stranger. `participantAlt` is the group form.
    senderPhoneJid: message.key?.remoteJidAlt || message.key?.participantAlt || null,
    pushName: message.pushName ?? null,
    text,
    messageType,
    media,
    payloadKind: rawPayloadKind(message),
    timestamp: message.messageTimestamp ?? null,
    fromMe: Boolean(message.key?.fromMe),
    isSelfChat: isSelfChatJid(remoteJid, ownJid, ownLid),
    safe: {
      from: maskBaileysJid(remoteJid),
      textPreview: text.slice(0, 80),
    },
  };
};

/**
 * A message with reply buttons. The installed Baileys (7.0.0-rc14) has no option for one, so it is
 * built here the way 7.3 builds it. Phones hide the buttons unless the `biz` tag says exactly this,
 * `v: '9'` included. See WhiskeySockets/Baileys#3199.
 */
const sendWithButtons = async ({
  baileysPackage,
  socket,
  jid,
  text,
  buttons,
}: {
  baileysPackage: BaileysPackage;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same loose socket as the senders
  socket: any;
  jid: string;
  text: string;
  buttons: ReplyButton[];
}): Promise<{ key?: { id?: string | null } }> => {
  const generate = baileysPackage.generateWAMessageFromContent;

  if (typeof generate !== 'function' || typeof socket.relayMessage !== 'function') {
    throw new WhatsAppProviderNotReadyError('Baileys cannot send buttons.');
  }

  const message = generate(
    jid,
    {
      interactiveMessage: {
        body: { text },
        nativeFlowMessage: {
          buttons: buttons.map((button) => ({
            name: 'quick_reply',
            buttonParamsJson: JSON.stringify({ display_text: button.text, id: button.id }),
          })),
          messageVersion: 1,
        },
      },
    },
    { userJid: socket.user?.id },
  );

  await socket.relayMessage(jid, message.message, {
    messageId: message.key.id,
    additionalNodes: [
      {
        tag: 'biz',
        attrs: {},
        content: [
          {
            tag: 'interactive',
            attrs: { type: 'native_flow', v: '1' },
            content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }],
          },
        ],
      },
    ],
  });

  return message;
};

export interface DownloadBaileysMediaOptions {
  baileysPackage: BaileysPackage;
  socket: BaileysSocket;
  message: BaileysInboundRawMessage;
}

/**
 * Fetches and decrypts the bytes behind an inbound media node.
 *
 * `reuploadRequest` is what makes this work on anything but a message that has just arrived:
 * WhatsApp expires media on its servers, and that callback asks the sender's device to put it
 * back. Without it an older photo fails with a 404 that reads like a bug.
 */
export const downloadBaileysMedia = async ({
  baileysPackage,
  socket,
  message,
}: DownloadBaileysMediaOptions): Promise<Buffer> => {
  const download = baileysPackage?.downloadMediaMessage;

  if (typeof download !== 'function') {
    throw new WhatsAppProviderNotReadyError('This Baileys build cannot download media.');
  }

  return download(
    message,
    'buffer',
    {},
    {
      reuploadRequest: socket?.updateMediaMessage,
      // No logger: Baileys logs the media key and direct path at debug level, and both are
      // secrets for the message's contents.
      logger: undefined,
    },
  );
};

export const renderTerminalPairingCode = ({
  pairingCode,
}: RenderTerminalPairingCodeOptions = {}) => {
  if (!pairingCode) {
    return;
  }

  console.log('Phase 5 WhatsApp pairing code is ready.');
  console.log('Enter this code only on POC-WhatsApp-01.');
  console.log('Do not copy, screenshot, paste or store this pairing code.');
  console.log(`Pairing code: ${pairingCode}`);
};

const summarizePairingCodeError = (error: unknown) => {
  const err = error as {
    name?: string;
    message?: string;
    code?: unknown;
    output?: { statusCode?: unknown };
  };

  return {
    name: err?.name,
    message: err?.message,
    code: err?.code,
    statusCode: err?.output?.statusCode,
  };
};

export const createBaileysProvider = ({
  loadPackage = loadBaileysPackage,
  createAuthState = createEncryptedBaileysAuthState,
  renderQr = renderTerminalQr,
  renderPairingCode = renderTerminalPairingCode,
  logger = console,
}: CreateBaileysProviderOptions = {}) => {
  const resolveWebVersion = createWebVersionResolver();
  return assertWhatsAppProvider({
    name: WHATSAPP_PROVIDER_NAMES.BAILEYS,

    async createSession(sessionInput: CreateSessionOptions = {}) {
      const baileysPackage = await loadPackage();
      const makeWASocket = resolveMakeWASocket(baileysPackage);

      if (typeof makeWASocket !== 'function') {
        throw new WhatsAppProviderNotReadyError('Baileys makeWASocket export is unavailable.');
      }

      const authState = await createAuthState({
        organizationId: sessionInput.organizationId,
        whatsappAccountId: sessionInput.whatsappAccountId,
        initAuthCreds: baileysPackage.initAuthCreds,
        proto: baileysPackage.proto,
      });

      const version = sessionInput.socketOptions?.version ?? await resolveWebVersion(baileysPackage);
      const socket: BaileysSocket = makeWASocket({
        auth: authState.state,
        browser: ['WAM CRM AI', 'Chrome', '1.0.0'],
        markOnlineOnConnect: false,
        logger: createSafeBaileysLogger(),
        syncFullHistory: false,
        ...(version ? { version } : {}),
        ...(sessionInput.socketOptions ?? {}),
      });

      socket.ev.on('creds.update', authState.saveCreds);
      keepWhatsAppQueueMoving(socket, {
        whatsappAccountId: sessionInput.whatsappAccountId?.toString() ?? null,
      });

      let pairingCodeRequested = false;

      const requestPairingCodeSafely = async () => {
        if (!sessionInput.pairingPhoneNumber || pairingCodeRequested) {
          return;
        }

        pairingCodeRequested = true;

        if (typeof socket.requestPairingCode !== 'function') {
          const errorSummary = {
            name: 'WhatsAppProviderNotReadyError',
            message: 'Baileys requestPairingCode export is unavailable.',
            code: 'PAIRING_CODE_UNAVAILABLE',
            statusCode: undefined,
          };

          await safeCall({
            callback: sessionInput.onPairingCodeError,
            logger,
            label: 'Baileys pairing-code unavailable callback',
            value: {
              provider: WHATSAPP_PROVIDER_NAMES.BAILEYS,
              pairingCodeAvailable: false,
              error: errorSummary,
            },
          });

          return;
        }

        // WhatsApp rejects a pairing-code request (HTTP 428, "Connection Closed") if it is
        // issued before the socket has actually established its link. Wait a moment first.
        const delayMs = Number(sessionInput.pairingCodeRequestDelayMs ?? 0);
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }

        try {
          const pairingCode = await socket.requestPairingCode(
            sanitizePairingPhoneNumber(sessionInput.pairingPhoneNumber),
          );

          renderPairingCode({
            pairingCode,
          });

          await safeCall({
            callback: sessionInput.onPairingCode,
            logger,
            label: 'Baileys pairing-code callback',
            value: {
              provider: WHATSAPP_PROVIDER_NAMES.BAILEYS,
              pairingCodeAvailable: true,
              pairingCode,
            },
          });
        } catch (error: unknown) {
          const errorSummary = summarizePairingCodeError(error);

          logger?.error?.('Baileys pairing-code request failed safely.', errorSummary);

          await safeCall({
            callback: sessionInput.onPairingCodeError,
            logger,
            label: 'Baileys pairing-code error callback',
            value: {
              provider: WHATSAPP_PROVIDER_NAMES.BAILEYS,
              pairingCodeAvailable: false,
              error: errorSummary,
            },
          });
        }
      };

      socket.ev.on('connection.update', (connectionUpdate: BaileysConnectionUpdateEvent) => {
        if (connectionUpdate.qr && !sessionInput.pairingPhoneNumber) {
          renderQr({
            qr: connectionUpdate.qr,
            qrOutput: sessionInput.qrOutput,
          });

          void safeCall({
            callback: sessionInput.onQr,
            logger,
            label: 'Baileys QR callback',
            value: {
              provider: WHATSAPP_PROVIDER_NAMES.BAILEYS,
              qrAvailable: true,
            },
          });
        }

        void safeCall({
          callback: sessionInput.onConnectionUpdate,
          logger,
          label: 'Baileys connection update callback',
          value: connectionUpdate,
        });

        // A QR event means WhatsApp is ready to link — the right moment to request a pairing
        // code (adapts to the connection speed, unlike firing on the early "connecting" event).
        if (connectionUpdate.qr) {
          void requestPairingCodeSafely();
        }
      });

      socket.ev.on('messages.upsert', async (messageUpdate: BaileysMessageUpsert = {}) => {
        const ownJid: string | null = socket.user?.id ?? null;
        const ownLid: string | null = socket.user?.lid ?? null;
        const batch = messageUpdate.messages ?? [];

        /*
         * Routine drops are counted, not traced one at a time.
         *
         * Every restart, WhatsApp hands over everything it buffered while the socket was down -
         * every group, every followed channel, every status post - and each one used to print two
         * trace lines, one of them with the `!!!` gutter. A few hundred of those buries the one
         * line that actually mattered, and it does it while claiming to be an alarm: exactly the
         * failure this trace's own design notes warn about for echoes ("a reader who learns to
         * skip !!! has lost the one thing this trace is for").
         *
         * Nothing vanishes silently, which was the original point: the batch still reports how
         * many it dropped and of what kind, in one line. A 1:1 chat - the only thing that can
         * ever be a lead - is still traced in full, message by message.
         */
        const routineDrops = new Map<GatewayDropKind, number>();
        const traceable: BaileysInboundRawMessage[] = [];

        for (const message of batch) {
          const kind = classifyBaileysGatewayDrop(message);

          if (isRoutineGatewayDrop(kind)) {
            routineDrops.set(kind!, (routineDrops.get(kind!) ?? 0) + 1);
            continue;
          }

          traceable.push(message);
        }

        if (routineDrops.size > 0) {
          const total = [...routineDrops.values()].reduce((sum, count) => sum + count, 0);
          const batchTrace = createPipelineTrace({ seed: `batch:${batch[0]?.key?.id ?? total}` });

          batchTrace.done(
            PIPELINE_STAGE.PROVIDER_GATEWAY,
            'events that can never be a lead (groups, channels, status broadcasts, receipts) - counted here rather than one line each',
            () => Object.fromEntries([['dropped', total], ...routineDrops]),
          );
        }

        // The raw node is kept alongside the normalized one: downloading the bytes later needs
        // the original message (its media key and direct path), and normalisation deliberately
        // throws all of that away.
        const inboundMessages = traceable
          .map((raw) => ({ raw, normalized: normalizeBaileysInboundMessage(raw, { ownJid, ownLid }) }))
          .filter(
            (entry): entry is { raw: BaileysInboundRawMessage; normalized: NormalizedInboundMessage } =>
              Boolean(entry.normalized),
          );

        for (const { raw, normalized: inboundMessage } of inboundMessages) {
          // `@lid` senders carry no phone in the JID. Two ways to recover it, in this order:
          //
          //  1. Off the message key itself (`remoteJidAlt`), set from the stanza's `sender_pn`.
          //     Already extracted during normalisation, and the only one that works on a first
          //     contact.
          //  2. The session's LID mapping store, which Baileys populates as a side effect of
          //     traffic - reliable for someone we have exchanged messages with before, empty for
          //     everyone else.
          const senderPhoneJid =
            inboundMessage.senderPhoneJid ??
            (await resolveLidPhoneJid({
              socket,
              jid: inboundMessage.senderJid,
            }));

          const withPhone = senderPhoneJid
            ? { ...inboundMessage, senderPhoneJid }
            : inboundMessage;

          // A closure, not the bytes: whether to spend the bandwidth is the ingestion service's
          // decision (it has the size cap and the feature flag), and most callers never call it.
          await safeCall({
            callback: sessionInput.onInboundMessage,
            logger,
            label: 'Baileys inbound message callback',
            value: inboundMessage.media
              ? {
                  ...withPhone,
                  downloadMedia: () =>
                    downloadBaileysMedia({ baileysPackage, socket, message: raw }),
                }
              : withPhone,
          });
        }
      });

      return {
        provider: WHATSAPP_PROVIDER_NAMES.BAILEYS,
        socket,
        createdAt: new Date(),
        async close() {
          socket.end?.();
          socket.ws?.close?.();
        },
      };
    },

    async destroySession(sessionHandle?: WhatsAppSessionHandle | null) {
      await sessionHandle?.close?.();

      return {
        provider: WHATSAPP_PROVIDER_NAMES.BAILEYS,
        destroyed: true,
      };
    },

    async sendTextMessage(messageInput: SendTextMessageOptions = {}) {
      const socket = messageInput.sessionHandle?.socket ?? messageInput.socket;

      if (!socket || typeof socket.sendMessage !== 'function') {
        throw new WhatsAppProviderNotReadyError('Baileys socket is not ready for sending.');
      }

      const text = String(messageInput.text ?? messageInput.message ?? '').trim();

      if (!text) {
        throw new WhatsAppProviderNotReadyError('Baileys text message is required.');
      }

      const recipientJid = resolveDirectMessageJid(messageInput.to ?? messageInput.recipientJid);
      const sendResult = messageInput.buttons?.length
        ? await sendWithButtons({
            baileysPackage: await loadPackage(),
            socket,
            jid: recipientJid,
            text,
            buttons: messageInput.buttons,
          })
        : await socket.sendMessage(recipientJid, {
            text,
          });

      return {
        provider: WHATSAPP_PROVIDER_NAMES.BAILEYS,
        sent: true,
        recipientType: recipientJid.endsWith('@g.us') ? 'group' : 'direct',
        providerMessageId: sendResult?.key?.id ?? null,
      };
    },

    /**
     * Sends a stored attachment.
     *
     * THE SHAPE IS THE MESSAGE TYPE. Baileys decides what kind of WhatsApp message to build from
     * which key is present in the content object - `image`, `video`, `audio` or `document` - not
     * from the mimetype, so the switch below is the whole of the mapping. Verified against the
     * installed 7.0.0-rc14 typings (Types/Message.d.ts, AnyMediaMessageContent).
     *
     * A DOCUMENT MUST CARRY ITS NAME. `fileName` is what the recipient sees and what their phone
     * uses to pick an app to open it with; without one WhatsApp shows an unnamed blob.
     *
     * `ptt: true` IS NOT ENOUGH ON ITS OWN. It marks the bubble as a voice note, but WhatsApp
     * plays voice notes as Ogg/Opus - the caller converts before reaching here (media/voice-note).
     */
    async sendMediaMessage(messageInput: SendMediaMessageOptions) {
      const socket = messageInput.sessionHandle?.socket ?? messageInput.socket;

      if (!socket || typeof socket.sendMessage !== 'function') {
        throw new WhatsAppProviderNotReadyError('Baileys socket is not ready for sending.');
      }

      const { data, mimeType, kind } = messageInput;

      if (!Buffer.isBuffer(data) || data.length === 0) {
        throw new WhatsAppProviderNotReadyError('Baileys media message has no data.');
      }

      const caption = String(messageInput.caption ?? '').trim();
      const recipientJid = resolveDirectMessageJid(messageInput.to ?? messageInput.recipientJid);

      let content;

      switch (kind) {
        case 'image':
          content = {
            image: data,
            mimetype: mimeType,
            ...(caption === '' ? {} : { caption }),
          };
          break;
        case 'video':
          content = {
            video: data,
            mimetype: mimeType,
            ...(caption === '' ? {} : { caption }),
          };
          break;
        case 'audio':
          // No caption key: WhatsApp drops captions on audio, and passing one would make the
          // owner think a note went with it.
          content = {
            audio: data,
            mimetype: mimeType,
            ptt: messageInput.isVoiceNote === true,
          };
          break;
        case 'document':
          content = {
            document: data,
            mimetype: mimeType,
            fileName: messageInput.fileName ?? 'attachment',
            ...(caption === '' ? {} : { caption }),
          };
          break;
        default:
          throw new WhatsAppProviderNotReadyError(`Unsupported media kind: ${String(kind)}`);
      }

      const sendResult = await socket.sendMessage(recipientJid, content);

      return {
        provider: WHATSAPP_PROVIDER_NAMES.BAILEYS,
        sent: true,
        recipientType: recipientJid.endsWith('@g.us') ? ('group' as const) : ('direct' as const),
        providerMessageId: sendResult?.key?.id ?? null,
      };
    },

    normalizeEvent(providerEvent: { type?: string } = {}) {
      return {
        provider: WHATSAPP_PROVIDER_NAMES.BAILEYS,
        normalized: false,
        eventType: providerEvent.type ?? 'unknown',
      };
    },

    getConnectionStatus() {
      return {
        provider: WHATSAPP_PROVIDER_NAMES.BAILEYS,
        status: 'not_started',
      };
    },
  });
};
