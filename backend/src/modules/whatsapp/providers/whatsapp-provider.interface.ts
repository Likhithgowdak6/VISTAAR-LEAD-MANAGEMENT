import { type MessageType } from '../../../constants/message-types.js';
import { WHATSAPP_PROVIDER_KINDS } from '../../../constants/whatsapp-providers.js';
import { type ObjectIdLike } from '../../../types/common.js';
import { InvalidWhatsAppProviderError } from '../whatsapp.errors.js';

/**
 * Re-exported from constants/whatsapp-providers.ts rather than declared here, so there is exactly
 * one list of provider names in the codebase. The constants module is the one the account MODEL
 * can import: this file reaches into provider internals, and a schema that imported it would drag
 * Baileys into every process that touches an account document.
 */
export const WHATSAPP_PROVIDER_NAMES = WHATSAPP_PROVIDER_KINDS;

export type WhatsAppProviderName =
  (typeof WHATSAPP_PROVIDER_NAMES)[keyof typeof WHATSAPP_PROVIDER_NAMES];

export const WHATSAPP_PROVIDER_METHODS = Object.freeze([
  'createSession',
  'destroySession',
  'sendTextMessage',
  'normalizeEvent',
  'getConnectionStatus',
] as const);

export type WhatsAppProviderMethod = (typeof WHATSAPP_PROVIDER_METHODS)[number];

/**
 * Media metadata a provider can read off an inbound notification without downloading anything.
 * Null whenever the message carries no media (plain text) or a node with no file behind it
 * (a shared contact card, a location pin).
 */
export interface NormalizedInboundMedia {
  mimeType: string | null;
  fileName: string | null;
  sizeBytes: number | null;
  /** True for a recorded voice note, as opposed to an ordinary audio file the lead attached. */
  isVoiceNote: boolean;
}

/** Normalized inbound message handed to session ingestion callbacks. */
export interface NormalizedInboundMessage {
  quotedProviderId?: string;
  /** The id of the reply button they tapped, exactly as we sent it. */
  tappedButtonId?: string;
  provider: WhatsAppProviderName;
  normalized: boolean;
  eventType: string;
  messageId: string | null;
  remoteJid: string;
  senderJid: string;
  pushName: string | null;
  text: string;
  /**
   * What kind of message this is, on the CRM's own MESSAGE_TYPES vocabulary. Optional so a
   * provider (or a fixture) that only ever produces text need not say so; consumers default it
   * to TEXT, which is what every inbound message was before media was recognised.
   */
  messageType?: MessageType;
  /** Cheaply-available media metadata; nothing is ever downloaded to produce it. */
  media?: NormalizedInboundMedia | null;
  /** WhatsApp's own name for this kind of message. Safe to log: it holds nothing they wrote. */
  payloadKind?: string;
  /**
   * Fetches the bytes behind `media`, when the provider can. Present only on a media message,
   * and deliberately a function: the decision to spend the bandwidth and the disk belongs to
   * the ingestion service, which holds the size cap and the feature flag.
   */
  downloadMedia?: () => Promise<Buffer>;
  timestamp: unknown;
  senderPhoneJid?: string | null;
  /** True when this message was sent by the linked WhatsApp account itself (Baileys `key.fromMe`). */
  fromMe?: boolean;
  /** True when `fromMe` and the chat is the linked account's own "message yourself" thread. */
  isSelfChat?: boolean;
  safe: {
    from: string;
    textPreview: string;
  };
}

export interface PairingCodeInfo {
  provider: WhatsAppProviderName;
  pairingCodeAvailable: boolean;
  pairingCode?: string;
  error?: {
    name?: string;
    message?: string;
    code?: unknown;
    statusCode?: unknown;
  };
}

export interface QrInfo {
  provider: WhatsAppProviderName;
  qrAvailable: boolean;
}

export interface CreateSessionOptions {
  organizationId?: ObjectIdLike;
  whatsappAccountId?: ObjectIdLike;
  qrOutput?: string;
  pairingPhoneNumber?: string;
  pairingCodeRequestDelayMs?: number;
  socketOptions?: Record<string, unknown>;
  onQr?: (info: QrInfo) => void | Promise<void>;
  onPairingCode?: (info: PairingCodeInfo) => void | Promise<void>;
  onPairingCodeError?: (info: PairingCodeInfo) => void | Promise<void>;
  onConnectionUpdate?: (connectionUpdate: unknown) => void | Promise<void>;
  onInboundMessage?: (inboundMessage: NormalizedInboundMessage) => void | Promise<void>;
}

export interface WhatsAppSessionHandle {
  provider: WhatsAppProviderName;
  /** Baileys WASocket (or equivalent); shape varies by provider version. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Baileys socket typing is incomplete across versions
  socket?: any;
  createdAt?: Date;
  close?: () => void | Promise<void>;
  [key: string]: unknown;
}

export interface DestroySessionResult {
  provider: WhatsAppProviderName;
  destroyed: boolean;
}

/** A button under a message. Tapping it sends `text` back as a reply, carrying `id`. */
export interface ReplyButton {
  id: string;
  text: string;
}

export interface SendTextMessageOptions {
  /** At most three: WhatsApp folds the rest into a list. */
  buttons?: ReplyButton[];
  sessionHandle?: WhatsAppSessionHandle | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- alternate socket injection for tests/POC
  socket?: any;
  to?: string;
  recipientJid?: string;
  text?: string;
  message?: string;
}

export interface SendTextMessageResult {
  provider: WhatsAppProviderName;
  sent: boolean;
  recipientType: 'group' | 'direct';
  providerMessageId: string | null;
}

/** The four attachment kinds the CRM can send. Stickers and locations are inbound-only. */
export type OutboundMediaKind = 'image' | 'video' | 'audio' | 'document';

export interface SendMediaMessageOptions {
  sessionHandle?: WhatsAppSessionHandle | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- alternate socket injection for tests/POC
  socket?: any;
  to?: string;
  recipientJid?: string;
  kind: OutboundMediaKind;
  /** The file itself. Read from disk by the delivery service, never a URL for WhatsApp to fetch. */
  data: Buffer;
  mimeType: string;
  fileName?: string | null;
  /** Shown under the attachment. WhatsApp ignores it on audio. */
  caption?: string | null;
  /**
   * Sends an audio file as a recorded voice note rather than an attached track. The caller is
   * responsible for the bytes already being Ogg/Opus - the flag alone does not make a playable
   * voice note. See media/voice-note.ts.
   */
  isVoiceNote?: boolean;
}

export type SendMediaMessageResult = SendTextMessageResult;

export interface NormalizeEventResult {
  provider: WhatsAppProviderName;
  normalized: boolean;
  eventType: string;
}

export interface ConnectionStatusResult {
  provider: WhatsAppProviderName;
  status: string;
}

export interface WhatsAppProvider {
  name: string;
  createSession: (sessionInput?: CreateSessionOptions) => Promise<WhatsAppSessionHandle>;
  destroySession: (sessionHandle?: WhatsAppSessionHandle | null) => Promise<DestroySessionResult>;
  sendTextMessage: (messageInput?: SendTextMessageOptions) => Promise<SendTextMessageResult>;
  /**
   * Optional so an older or stubbed provider still satisfies the interface; the delivery service
   * checks for it and fails the message cleanly rather than crashing the poller if it is absent.
   */
  sendMediaMessage?: (messageInput: SendMediaMessageOptions) => Promise<SendMediaMessageResult>;
  normalizeEvent: (providerEvent?: { type?: string }) => NormalizeEventResult;
  getConnectionStatus: () => ConnectionStatusResult;
}

export const assertWhatsAppProvider = (provider: unknown): WhatsAppProvider => {
  if (!provider || typeof provider !== 'object') {
    throw new InvalidWhatsAppProviderError('Provider must be an object.');
  }

  const candidate = provider as Partial<WhatsAppProvider> & Record<string, unknown>;

  if (!candidate.name || typeof candidate.name !== 'string') {
    throw new InvalidWhatsAppProviderError('Provider must expose a name.');
  }

  const missingMethods = WHATSAPP_PROVIDER_METHODS.filter(
    (methodName) => typeof candidate[methodName] !== 'function',
  );

  if (missingMethods.length > 0) {
    throw new InvalidWhatsAppProviderError(
      `Provider is missing methods: ${missingMethods.join(', ')}`,
    );
  }

  return candidate as WhatsAppProvider;
};
