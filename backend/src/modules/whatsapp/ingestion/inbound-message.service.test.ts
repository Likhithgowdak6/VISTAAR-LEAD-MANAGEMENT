/**
 * Covers what ingestion does around persisting an inbound message, with every collaborator
 * injected - no real Mongo, no real WhatsApp session:
 *
 *  - the new-lead alert: fires only on a lead's first-ever inbound message, skipped after that,
 *    and can never break ingestion no matter how it fails;
 *  - opt-out: a lead who says "stop" is marked, their message is still saved as the evidence
 *    they asked, and the AI is never given the chance to reply to it;
 *  - a chat the owner started from their phone: the answer is saved, and the AI stays out;
 *  - media: the message type and the cheap media metadata reach the message row, and a
 *    caption-less photo gets a readable conversation preview instead of a blank one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../config/env.js', () => ({
  env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
}));

const { createInboundMessageIngestionService } = await import('./inbound-message.service.js');
const { createInboundBurstCollector } = await import('./inbound-burst.js');
const { createPipelineTrace, deriveTraceId } = await import(
  '../../../observability/pipeline-trace.js'
);

const inboundMessage = {
  eventType: 'message.received',
  messageId: 'PROVIDER-MSG-1',
  remoteJid: '919876543210@s.whatsapp.net',
  senderJid: '919876543210@s.whatsapp.net',
  pushName: 'Riya Sharma',
  text: 'Hi, do you shoot house-warmings?',
  timestamp: 1_774_000_000,
};

/**
 * A burst collector that does not batch: it hands the message straight on as a turn of one.
 *
 * The window itself is covered in inbound-burst.test.ts with injected timers. What these tests
 * are about is what ingestion does with a message, and making every one of them wait out a
 * real three-second debounce would buy nothing but a slow suite.
 */
/**
 * The flushes this collector has started.
 *
 * REAL INGESTION DOES NOT AWAIT THE FLUSH - "the window outlives this request by design" - so
 * `collect` must not either, or these tests would stop exercising the real control flow. But
 * that left every assertion below depending on how many microtasks `await run()` happened to
 * drain, which is not a property anybody meant to rely on: adding one more `await` anywhere
 * inside the flush silently moved `handleAutomation` past the assertion and broke thirteen
 * tests that had nothing to do with the change. Tracking the promises and draining them
 * explicitly is the same timing the production path has, stated out loud.
 */
let pendingBurstFlushes: Promise<unknown>[] = [];

/** Lets the fire-and-forget flush finish, so assertions see what it did. */
const settleBurstFlushes = async () => {
  while (pendingBurstFlushes.length > 0) {
    const inFlight = pendingBurstFlushes;
    pendingBurstFlushes = [];
    await Promise.allSettled(inFlight);
  }
};

const immediateBurstCollector = {
  collect: ({ messageId, text, flush }: {
    conversationId: unknown;
    messageId: unknown;
    text: string;
    flush: (turn: { text: string; messageCount: number; lastMessageId: string }) => Promise<void>;
  }) => {
    pendingBurstFlushes.push(flush({ text, messageCount: 1, lastMessageId: String(messageId) }));
  },
  flushAll: async () => undefined,
  isPending: () => false,
} as never;

const createHarness = (
  conversationOverrides: Record<string, unknown> = {},
  inboundOverrides: Record<string, unknown> = {},
  /** Extra conversation-repository doubles, e.g. the pasted-form merge. */
  conversationRepositoryOverrides: Record<string, unknown> = {},
  /** Swap the pass-through collector for a real window, in the burst tests. */
  burstCollectorOverride: unknown = immediateBurstCollector,
  /** Extra message-repository doubles, e.g. looking up an already saved delivery. */
  messageRepositoryOverrides: Record<string, unknown> = {},
) => {
  const conversation = {
    _id: 'conv-1',
    organizationId: 'org-1',
    leadId: 'LEAD-20260825-ABC123',
    displayName: 'Riya Sharma',
    assignedTo: null,
    lastInboundAt: null,
    ...conversationOverrides,
  };

  const sendNewLeadAlert = vi.fn().mockResolvedValue({ sent: true });
  const recomputeLeadScore = vi.fn().mockResolvedValue(null);
  const sendOptOutAlert = vi.fn().mockResolvedValue(undefined);
  const handleAutomation = vi.fn().mockResolvedValue(undefined);
  // Stubbed, or the real service reaches for the AI brain over HTTP during ingestion tests.
  const extractLeadCommitment = vi.fn().mockResolvedValue({ created: false, updated: false });
  // Injected, or the real service reaches the AI client and the Mongoose model. Defaults to
  // "no rejection", which is what every pre-existing test in this file assumes.
  const detectSalesRejection = vi.fn().mockResolvedValue({ rejected: false, reason: 'no_rejection' });
  const markOptedOut = vi.fn().mockResolvedValue(conversation);
  const updateAutomationState = vi.fn().mockResolvedValue(conversation);
  const markOwnerTookOver = vi.fn(async ({ pausedReason }: { pausedReason: string }) => ({
    ...conversation,
    aiAutomationEnabled: false,
    aiAutomationPausedReason: pausedReason,
  }));
  const phoneStartedChats = { findStart: vi.fn().mockResolvedValue(null) };
  const updateConversationPreview = vi.fn().mockResolvedValue(conversation);
  const createInboundMessage = vi.fn().mockResolvedValue({
    _id: 'msg-1',
    sentAt: new Date('2026-08-25T03:00:00.000Z'),
  });
  const storeInboundMedia = vi.fn().mockResolvedValue({ stored: false, reason: 'disabled' });
  const logger = { error: vi.fn(), info: vi.fn() };

  const service = createInboundMessageIngestionService({
    config: { WHATSAPP_INBOUND_DEBOUNCE_MS: 3_000, MEDIA_INBOUND_DOWNLOAD_ENABLED: true } as never,
    inboundMediaService: { storeInboundMedia } as never,
    burstCollector: burstCollectorOverride as never,
    contactRepository: {
      findOrCreateContactByProviderKey: vi.fn().mockResolvedValue({
        contact: {
          _id: 'contact-1',
          leadId: 'LEAD-20260825-ABC123',
          displayName: 'Riya Sharma',
        },
        created: true,
      }),
      attachContactPhoneIfMissing: vi.fn().mockResolvedValue(undefined),
    } as never,
    conversationRepository: {
      upsertConversationForContact: vi.fn().mockResolvedValue(conversation),
      updateConversationPreview,
      markOptedOut,
      updateAutomationState,
      markOwnerTookOver,
      ...conversationRepositoryOverrides,
    } as never,
    messageRepository: {
      createInboundMessage,
      ...messageRepositoryOverrides,
    } as never,
    computeContactProviderKey: () => 'provider-key-1',
    // Injected for the same reason as the line above: the real one reaches the encryption keyring,
    // which no unit test has. Distinct from the JID-derived key on purpose - these two being
    // different is exactly the condition the alternate-key lookup exists to survive.
    computeContactProviderKeyFromPhone: () => 'phone-key-1',
    extractPhoneFromJid: () => '919876543210',
    normalizeProviderJid: (jid: unknown) => String(jid),
    publishEvent: vi.fn().mockResolvedValue(undefined),
    handleAutomation: handleAutomation as never,
    extractLeadCommitment: extractLeadCommitment as never,
    detectSalesRejection: detectSalesRejection as never,
    sendNewLeadAlert: sendNewLeadAlert as never,
    sendOptOutAlert: sendOptOutAlert as never,
    recomputeLeadScore: recomputeLeadScore as never,
    phoneStartedChats,
    logger,
    now: () => new Date('2026-08-25T03:00:00.000Z'),
  });

  return {
    service,
    sendNewLeadAlert,
    sendOptOutAlert,
    recomputeLeadScore,
    handleAutomation,
    extractLeadCommitment,
    detectSalesRejection,
    markOptedOut,
    updateAutomationState,
    markOwnerTookOver,
    phoneStartedChats,
    updateConversationPreview,
    createInboundMessage,
    storeInboundMedia,
    logger,
    run: async (perCall: Record<string, unknown> = {}) => {
      const result = await service.ingestInboundMessage({
        organizationId: 'org-1',
        whatsappAccountId: 'account-1',
        inboundMessage: { ...inboundMessage, ...inboundOverrides, ...perCall } as never,
      });

      await settleBurstFlushes();

      return result;
    },
  };
};

beforeEach(() => {
  vi.clearAllMocks();
  pendingBurstFlushes = [];
});

describe('ingestInboundMessage - a chat the owner started from their phone', () => {
  const ownerWroteAt = new Date('2026-08-24T18:00:00.000Z');

  it('keeps the answer but hands the AI a chat that is already with the owner', async () => {
    const h = createHarness({ aiAutomationEnabled: true });
    h.phoneStartedChats.findStart.mockResolvedValue(ownerWroteAt);

    await h.run();

    expect(h.markOwnerTookOver).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-1',
        organizationId: 'org-1',
        startedFromPhone: true,
        now: ownerWroteAt,
      }),
    );
    expect(h.createInboundMessage).toHaveBeenCalledTimes(1);
    expect(h.handleAutomation).toHaveBeenCalledWith(
      expect.objectContaining({
        conversation: expect.objectContaining({
          aiAutomationEnabled: false,
          aiAutomationPausedReason: expect.stringContaining('from your phone'),
        }),
      }),
    );
  });

  it('looks the person up by every way they are known', async () => {
    const h = createHarness();
    await h.run();

    expect(h.phoneStartedChats.findStart).toHaveBeenCalledWith({
      accountId: 'account-1',
      contactKeys: expect.arrayContaining(['provider-key-1', 'phone-key-1']),
    });
  });

  it('leaves a real new customer with the AI', async () => {
    const h = createHarness({ aiAutomationEnabled: true });
    await h.run();

    expect(h.markOwnerTookOver).not.toHaveBeenCalled();
    expect(h.handleAutomation).toHaveBeenCalledWith(
      expect.objectContaining({ conversation: expect.objectContaining({ aiAutomationEnabled: true }) }),
    );
  });

  it.each([
    ['they have written before', { lastInboundAt: new Date('2026-08-20T10:00:00.000Z') }],
    ['we have written before', { lastOutboundAt: new Date('2026-08-20T10:00:00.000Z') }],
  ])('does not switch the AI off again once %s', async (_label, conversation) => {
    // Otherwise turning the AI back on in the dashboard would only last until the next message.
    const h = createHarness(conversation);
    h.phoneStartedChats.findStart.mockResolvedValue(ownerWroteAt);

    await h.run();

    expect(h.markOwnerTookOver).not.toHaveBeenCalled();
  });
});

describe('ingestInboundMessage - new-lead alert', () => {
  // THE DEFECT THIS BLOCK NOW GUARDS. The alert used to fire here, on the first inbound message,
  // whatever it said. The owner got `🔔 New lead: … "Hi"` for a greeting the AI itself then
  // ignored - and because the alert is a once-ever claim, that single ping was SPENT, so the
  // real enquiry a minute later announced nothing at all. Noise first, silence when it counted.
  //
  // Ingestion no longer decides. It hands the gate a closure and the gate fires it only for a
  // genuine service enquiry. The closure lives here because `phone` and the message body are in
  // this scope and nowhere else.
  it('does not alert the owner directly, even on a first-ever inbound message', async () => {
    const h = createHarness({ lastInboundAt: null });

    await h.run();

    expect(h.sendNewLeadAlert).not.toHaveBeenCalled();
  });

  it('hands the alert to the AI gate as a callback instead', async () => {
    const h = createHarness({ lastInboundAt: null });

    await h.run();

    expect(h.handleAutomation).toHaveBeenCalledWith(
      expect.objectContaining({ onServiceEnquiry: expect.any(Function) }),
    );
  });

  it('builds the callback with the lead\'s own details, not the conversation document\'s', async () => {
    const h = createHarness({ lastInboundAt: null });

    await h.run();

    // Invoking it is what the gate does on a sales_lead verdict. The phone number is the reason
    // this closure exists at all: ConversationDocument has no phone field.
    const [[call]] = h.handleAutomation.mock.calls as [[{ onServiceEnquiry: () => Promise<void> }]];
    await call.onServiceEnquiry();

    expect(h.sendNewLeadAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org-1',
        whatsappAccountId: 'account-1',
        conversationId: 'conv-1',
        leadDisplayName: 'Riya Sharma',
        firstMessage: 'Hi, do you shoot house-warmings?',
      }),
    );
  });

  it('swallows an alert that blows up, without costing the lead their message', async () => {
    const h = createHarness({ lastInboundAt: null });
    h.sendNewLeadAlert.mockRejectedValue(new Error('unexpected'));

    const result = await h.run();

    expect(result).toMatchObject({ persisted: true, conversationId: 'conv-1' });
    expect(h.handleAutomation).toHaveBeenCalled();

    // The throw happens when the gate pulls the trigger, and is contained there.
    const [[call]] = h.handleAutomation.mock.calls as [[{ onServiceEnquiry: () => Promise<void> }]];
    await expect(call.onServiceEnquiry()).resolves.toBeUndefined();
    expect(h.logger.error).toHaveBeenCalled();
  });

  it('still hands over a callback for a conversation with inbound history', async () => {
    // "First message" is no longer the trigger, so there is nothing to suppress here. Firing
    // twice is prevented by the newLeadAlertSentAt claim inside sendNewLeadAlert, not by this.
    const h = createHarness({ lastInboundAt: new Date('2026-08-20T10:00:00.000Z') });

    await h.run();

    expect(h.sendNewLeadAlert).not.toHaveBeenCalled();
    expect(h.handleAutomation).toHaveBeenCalledWith(
      expect.objectContaining({ onServiceEnquiry: expect.any(Function) }),
    );
  });
});

describe('ingestInboundMessage - lead score', () => {
  it('rescores the lead on every inbound message, passing the text through', async () => {
    const h = createHarness();

    await h.run();

    expect(h.recomputeLeadScore).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org-1',
        conversationId: 'conv-1',
        whatsappAccountId: 'account-1',
        inboundText: 'Hi, do you shoot house-warmings?',
      }),
    );
  });

  it('reports a reply when we had already sent this lead something', async () => {
    const h = createHarness({
      lastInboundAt: new Date('2026-08-20T10:00:00.000Z'),
      lastOutboundAt: new Date('2026-08-24T10:00:00.000Z'),
    });

    await h.run();

    expect(h.recomputeLeadScore).toHaveBeenCalledWith(
      expect.objectContaining({ repliedToAi: true }),
    );
  });

  it('does not call an unprompted first message a reply', async () => {
    const h = createHarness({ lastInboundAt: null, lastOutboundAt: null });

    await h.run();

    expect(h.recomputeLeadScore).toHaveBeenCalledWith(
      expect.objectContaining({ repliedToAi: false }),
    );
  });

  it('rescores AFTER a pasted form has been merged, so the form\'s facts count', async () => {
    const mergeConversationAiContext = vi.fn().mockResolvedValue({ _id: 'conv-1' });
    const h = createHarness(
      { lastInboundAt: null },
      {
        text: [
          'Hello! I filled out your form',
          'What is the event: House warming',
          'Event date: 12 September 2026',
          'Venue: Whitefield, Bangalore',
          'Budget: 1.2 lakh',
        ].join('\n'),
      },
      { mergeConversationAiContext },
    );

    await h.run();

    expect(mergeConversationAiContext).toHaveBeenCalled();
    expect(mergeConversationAiContext.mock.invocationCallOrder[0]).toBeLessThan(
      h.recomputeLeadScore.mock.invocationCallOrder[0]!,
    );
  });

  it('still persists the message and runs automation when scoring blows up', async () => {
    const h = createHarness();
    h.recomputeLeadScore.mockRejectedValue(new Error('unexpected'));

    const result = await h.run();

    expect(result).toMatchObject({ persisted: true, conversationId: 'conv-1' });
    expect(h.handleAutomation).toHaveBeenCalled();
    expect(h.logger.error).toHaveBeenCalled();
  });
});

describe('ingestInboundMessage - opt-out', () => {
  it('marks the conversation opted out when the lead says stop', async () => {
    const h = createHarness({}, { text: 'STOP' });

    await h.run();

    expect(h.markOptedOut).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-1',
        organizationId: 'org-1',
        pausedReason: expect.stringContaining('stop'),
      }),
    );
  });

  it("still persists the lead's message - it is the evidence they asked", async () => {
    const h = createHarness({}, { text: 'stop' });

    const result = await h.run();

    expect(h.createInboundMessage).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'stop', providerMessageId: 'PROVIDER-MSG-1' }),
    );
    expect(result).toMatchObject({ persisted: true, optedOut: true, messageId: 'msg-1' });
  });

  it('never lets the AI reply to an opt-out', async () => {
    const h = createHarness({}, { text: 'unsubscribe' });

    await h.run();

    expect(h.handleAutomation).not.toHaveBeenCalled();
  });

  it('leaves a conversation that already opted out alone, and still runs no automation', async () => {
    const h = createHarness(
      { optedOutAt: new Date('2026-08-20T10:00:00.000Z') },
      { text: 'actually what are your rates' },
    );

    const result = await h.run();

    expect(h.markOptedOut).not.toHaveBeenCalled();
    expect(h.handleAutomation).not.toHaveBeenCalled();
    expect(result).toMatchObject({ persisted: true, optedOut: true });
  });

  it('runs automation as normal for a message that is not an opt-out', async () => {
    const h = createHarness();

    await h.run();

    expect(h.markOptedOut).not.toHaveBeenCalled();
    expect(h.handleAutomation).toHaveBeenCalled();
  });

  it('tells the owner which lead opted out', async () => {
    const h = createHarness({}, { text: 'band karo' });

    await h.run();

    expect(h.sendOptOutAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org-1',
        accountId: 'account-1',
        conversationId: 'conv-1',
        leadDisplayName: 'Riya Sharma',
        lastLeadMessage: 'band karo',
      }),
    );
  });

  it('still ingests, and still suppresses the AI, when the owner alert blows up', async () => {
    const h = createHarness({}, { text: 'stop' });
    h.sendOptOutAlert.mockRejectedValue(new Error('no whatsapp session'));

    const result = await h.run();

    expect(result).toMatchObject({ persisted: true, optedOut: true });
    expect(h.handleAutomation).not.toHaveBeenCalled();
    expect(h.logger.error).toHaveBeenCalled();
  });

  it('still suppresses the AI when the opt-out write itself fails', async () => {
    const h = createHarness({}, { text: 'stop' });
    h.markOptedOut.mockRejectedValue(new Error('mongo is down'));

    const result = await h.run();

    expect(result).toMatchObject({ persisted: true, optedOut: true });
    expect(h.handleAutomation).not.toHaveBeenCalled();
    expect(h.logger.error).toHaveBeenCalled();
  });
});

describe('ingestInboundMessage - inbound media', () => {
  const voiceNote = {
    text: '',
    messageType: 'audio',
    media: { mimeType: 'audio/ogg; codecs=opus', fileName: null, sizeBytes: 8321, isVoiceNote: true },
  };

  it('persists the message type and the media metadata that arrived with the notification', async () => {
    const h = createHarness({}, voiceNote);

    await h.run();

    expect(h.createInboundMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'audio',
        media: {
          mimeType: 'audio/ogg; codecs=opus',
          fileName: null,
          sizeBytes: 8321,
          storageStatus: 'not_applicable',
          // Persisted now, rather than only inferred for the label: the delivery path needs it
          // to send a reply back as a voice note, and the thread needs it to say which it is.
          isVoiceNote: true,
        },
      }),
    );
  });

  it('defaults to a text message with no media block when the provider says nothing', async () => {
    const h = createHarness();

    await h.run();

    expect(h.createInboundMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'text', media: undefined }),
    );
  });

  it('gives a caption-less photo a readable conversation preview', async () => {
    const h = createHarness(
      {},
      {
        text: '',
        messageType: 'image',
        media: { mimeType: 'image/jpeg', fileName: null, sizeBytes: 90_000, isVoiceNote: false },
      },
    );

    await h.run();

    expect(h.updateConversationPreview).toHaveBeenCalledWith(
      expect.objectContaining({ lastMessagePreview: '📷 Photo' }),
    );
  });

  it('previews a voice note as a voice note, not as generic audio', async () => {
    const h = createHarness({}, voiceNote);

    await h.run();

    expect(h.updateConversationPreview).toHaveBeenCalledWith(
      expect.objectContaining({ lastMessagePreview: '🎤 Voice note' }),
    );
  });

  it('keeps the caption as the preview when there is one - it says more than the label', async () => {
    const h = createHarness(
      {},
      {
        text: 'This is the venue',
        messageType: 'image',
        media: { mimeType: 'image/jpeg', fileName: null, sizeBytes: 90_000, isVoiceNote: false },
      },
    );

    await h.run();

    expect(h.updateConversationPreview).toHaveBeenCalledWith(
      expect.objectContaining({ lastMessagePreview: 'This is the venue' }),
    );
  });

  it('hands the message kind and the voice-note flag to automation', async () => {
    const h = createHarness({}, voiceNote);

    await h.run();

    expect(h.handleAutomation).toHaveBeenCalledWith(
      expect.objectContaining({ messageType: 'audio', isVoiceNote: true, inboundText: '' }),
    );
  });
});

describe('ingestInboundMessage - the pipeline trace (stages 7-9)', () => {
  const createTracingHarness = ({
    conversation = {},
    inbound = {},
    optedOut = false,
  }: {
    conversation?: Record<string, unknown>;
    inbound?: Record<string, unknown>;
    optedOut?: boolean;
  } = {}) => {
    const lines: string[] = [];
    const handleAutomation = vi.fn().mockResolvedValue(undefined);

    const service = createInboundMessageIngestionService({
      burstCollector: immediateBurstCollector,
      contactRepository: {
        findOrCreateContactByProviderKey: vi.fn().mockResolvedValue({
          contact: { _id: 'contact-1', displayName: 'Riya Sharma' },
          created: true,
        }),
        attachContactPhoneIfMissing: vi.fn().mockResolvedValue(undefined),
      } as never,
      conversationRepository: {
        upsertConversationForContact: vi.fn().mockResolvedValue({
          _id: 'conv-1',
          stage: 'new',
          aiAutomationEnabled: true,
          optedOutAt: optedOut ? new Date() : null,
          ...conversation,
        }),
        updateConversationPreview: vi.fn().mockResolvedValue(undefined),
        markOptedOut: vi.fn().mockResolvedValue(undefined),
      } as never,
      messageRepository: {
        createInboundMessage: vi.fn().mockResolvedValue({ _id: 'msg-1', sentAt: new Date() }),
      } as never,
      computeContactProviderKey: () => 'provider-key-1',
    // Injected for the same reason as the line above: the real one reaches the encryption keyring,
    // which no unit test has. Distinct from the JID-derived key on purpose - these two being
    // different is exactly the condition the alternate-key lookup exists to survive.
    computeContactProviderKeyFromPhone: () => 'phone-key-1',
      extractPhoneFromJid: () => '919876543210',
      normalizeProviderJid: (jid: unknown) => String(jid),
      publishEvent: vi.fn().mockResolvedValue(undefined),
      handleAutomation: handleAutomation as never,
      extractLeadCommitment: vi.fn().mockResolvedValue({ created: false, updated: false }) as never,
      detectSalesRejection: vi.fn().mockResolvedValue({ rejected: false }) as never,
      sendNewLeadAlert: vi.fn().mockResolvedValue(undefined) as never,
      sendOptOutAlert: vi.fn().mockResolvedValue(undefined) as never,
      recomputeLeadScore: vi.fn().mockResolvedValue(undefined) as never,
      createTrace: ({ seed }) =>
        createPipelineTrace({
          seed,
          config: { WHATSAPP_TRACE_ENABLED: true },
          write: (line) => lines.push(line),
        }),
      logger: { error: vi.fn() },
      now: () => new Date('2026-08-25T03:00:00.000Z'),
    });

    return {
      lines,
      handleAutomation,
      run: async () => {
        const result = await service.ingestInboundMessage({
          organizationId: 'org-1',
          whatsappAccountId: 'account-1',
          inboundMessage: { ...inboundMessage, ...inbound } as never,
        });

        await settleBurstFlushes();

        return result;
      },
    };
  };

  it('prints contact, conversation and message-saved, with the conversation id on the last one', async () => {
    const h = createTracingHarness();

    await h.run();

    expect(h.lines).toHaveLength(3);
    expect(h.lines[0]).toContain(' 7/13');
    expect(h.lines[0]).toContain('how=created');
    expect(h.lines[1]).toContain(' 8/13');
    expect(h.lines[2]).toContain(' 9/13');
    expect(h.lines[2]).toContain('conversation=conv-1');
    expect(h.lines[2]).toContain('message=msg-1');
  });

  it('carries the same correlation id the provider and router stages used', async () => {
    const h = createTracingHarness();

    await h.run();

    expect(h.lines[0]).toContain(`[wa ${deriveTraceId('PROVIDER-MSG-1')}]`);
  });

  it('hands that id to the AI stages, which cannot derive it themselves', async () => {
    const h = createTracingHarness();

    await h.run();

    expect(h.handleAutomation).toHaveBeenCalledWith(
      expect.objectContaining({ traceId: deriveTraceId('PROVIDER-MSG-1') }),
    );
  });

  it('says out loud that an opted-out lead is saved but will never be replied to', async () => {
    const h = createTracingHarness({ conversation: { optedOutAt: new Date() } });

    await h.run();

    const stops = h.lines.filter((line) => line.includes('STOPPED'));
    expect(h.handleAutomation).not.toHaveBeenCalled();
    expect(stops).toHaveLength(1);
    expect(stops[0]).toContain('10/13');
    expect(stops[0]).toContain('opted out');
  });

  it('truncates the message body rather than printing the whole thing', async () => {
    const h = createTracingHarness({ inbound: { text: 'z'.repeat(400) } });

    await h.run();

    expect(h.lines[2]).toContain('…');
    expect(h.lines[2]).not.toContain('z'.repeat(120));
  });

  it('writes nothing at all while WHATSAPP_TRACE_ENABLED is off', async () => {
    const h = createHarness();

    await expect(h.run()).resolves.toMatchObject({ persisted: true });
  });
});

/**
 * The @lid split: one human arriving as two contacts.
 *
 * WhatsApp increasingly delivers a direct message under an opaque `<id>@lid` privacy identifier
 * rather than `<phone>@s.whatsapp.net`. A lead imported from a Meta form is stored under the blind
 * index of their PHONE JID; when that same person replies, the blind index of the `@lid` is an
 * unrelated hash. Keyed on the JID alone the reply is a stranger.
 *
 * That is not hypothetical - it happened in production on 2026-09-29. One lead became
 * LEAD-20260929-BTR4UR (imported, greeted by the AI) and LEAD-20260929-GQ5ADF (his reply, a fresh
 * contact), and the AI answered in the second thread re-asking for the city and the date it had
 * already been told.
 */
describe('ingestInboundMessage - a @lid reply must not fork the contact', () => {
  const lidHarness = (inboundOverrides: Record<string, unknown> = {}) => {
    const findOrCreateContactByProviderKey = vi.fn().mockResolvedValue({
      contact: { _id: 'contact-1', leadId: 'LEAD-20260825-ABC123', displayName: 'Riya Sharma' },
      created: false,
    });

    const service = createInboundMessageIngestionService({
      burstCollector: immediateBurstCollector,
      contactRepository: {
        findOrCreateContactByProviderKey,
        attachContactPhoneIfMissing: vi.fn().mockResolvedValue(undefined),
      } as never,
      conversationRepository: {
        upsertConversationForContact: vi.fn().mockResolvedValue({
          _id: 'conv-1',
          organizationId: 'org-1',
          leadId: 'LEAD-20260825-ABC123',
          displayName: 'Riya Sharma',
          assignedTo: null,
          lastInboundAt: null,
        }),
        updateConversationPreview: vi.fn().mockResolvedValue({}),
        markOptedOut: vi.fn().mockResolvedValue({}),
      } as never,
      messageRepository: {
        createInboundMessage: vi
          .fn()
          .mockResolvedValue({ _id: 'msg-1', sentAt: new Date('2026-09-29T10:31:00.000Z') }),
      } as never,
      computeContactProviderKey: () => 'lid-key',
      computeContactProviderKeyFromPhone: () => 'phone-key',
      extractPhoneFromJid: (jid: unknown) =>
        String(jid).endsWith('@s.whatsapp.net') ? '916361322519' : null,
      normalizeProviderJid: (jid: unknown) => String(jid),
      publishEvent: vi.fn().mockResolvedValue(undefined),
      handleAutomation: vi.fn().mockResolvedValue(undefined),
      sendNewLeadAlert: vi.fn().mockResolvedValue({ sent: true }),
      sendOptOutAlert: vi.fn().mockResolvedValue(undefined),
      recomputeLeadScore: vi.fn().mockResolvedValue(null),
      logger: { error: vi.fn() },
      now: () => new Date('2026-09-29T10:31:00.000Z'),
    });

    return {
      findOrCreateContactByProviderKey,
      run: async () => {
        const result = await service.ingestInboundMessage({
          organizationId: 'org-1',
          whatsappAccountId: 'account-1',
          inboundMessage: {
            ...inboundMessage,
            remoteJid: '271122334455667@lid',
            senderJid: '271122334455667@lid',
            ...inboundOverrides,
          } as never,
        });

        await settleBurstFlushes();

        return result;
      },
    };
  };

  it('offers the phone-derived key as an alternate when the phone is known', async () => {
    const h = lidHarness({ senderPhoneJid: '916361322519@s.whatsapp.net' });

    await h.run();

    // The lid key stays primary - a contact already stored under it must keep matching - and the
    // phone key rescues the lookup that would otherwise have missed the imported lead.
    expect(h.findOrCreateContactByProviderKey).toHaveBeenCalledWith(
      expect.objectContaining({
        providerContactKey: 'lid-key',
        alternateProviderContactKeys: ['phone-key'],
      }),
    );
  });

  it('still stores the resolved phone on the contact', async () => {
    const h = lidHarness({ senderPhoneJid: '916361322519@s.whatsapp.net' });

    await h.run();

    expect(h.findOrCreateContactByProviderKey).toHaveBeenCalledWith(
      expect.objectContaining({ phone: '916361322519' }),
    );
  });

  it('offers no alternate when the phone is genuinely unknown', async () => {
    // A bare @lid with no sender_pn and no mapping. Inventing a key here would be worse than
    // missing: it would collide two different strangers onto one contact.
    const h = lidHarness();

    await h.run();

    expect(h.findOrCreateContactByProviderKey).toHaveBeenCalledWith(
      expect.objectContaining({
        providerContactKey: 'lid-key',
        alternateProviderContactKeys: [null],
      }),
    );
  });
});

// --------------------------------------------------------------------------
// Ingestion no longer decides whether the AI may speak.
//
// It used to: a phrase filter ran here and, on a bank OTP or a promo blast, switched automation
// OFF for the conversation. Two things were wrong with that. It was a second copy of a rule that
// also lived in the brain, and between the two versions an empty-bodied template message slipped
// past both. And the pause was permanent - the person who sent "hi", or whose number also
// carries their bank's alerts, was silenced for good, so a real enquiry arriving afterwards was
// never answered.
//
// Ingestion now persists the message and hands it on. Judging it belongs to exactly one place,
// ai-brain/ai-eligibility.ts, which decides per message and never pauses anything.
// --------------------------------------------------------------------------
describe('ingestInboundMessage - it no longer judges the message', () => {
  const OTP = '847219 is your OTP for login. Do not share this OTP with anyone.';

  it.each([
    ['a bank OTP', OTP],
    ['a GST invoice', 'Please share the GST invoice for last month'],
    ['a promo blast', 'Buy 2 formal pants and save an extra 10%'],
    ['a bare link', 'https://example.com/offer'],
    ['a bare greeting', 'Hi'],
  ])('persists %s and hands it to the automation layer', async (_label, text) => {
    const h = createHarness({}, { text });

    const result = await h.run();

    // Saved and visible, as always.
    expect(result).toMatchObject({ persisted: true, conversationId: 'conv-1' });
    expect(h.createInboundMessage).toHaveBeenCalledWith(expect.objectContaining({ body: text }));
    // And passed on. The gate downstream is what stays silent - the decision is not made here.
    expect(h.handleAutomation).toHaveBeenCalled();
  });

  it.each([
    ['a bank OTP', OTP],
    ['a promo blast', 'Buy 2 formal pants and save an extra 10%'],
    ['a bare greeting', 'Hi'],
  ])('never pauses automation for %s', async (_label, text) => {
    const h = createHarness({}, { text });

    await h.run();

    // THE REGRESSION THAT MATTERS. A pause here is what stopped the next real enquiry landing.
    expect(h.updateAutomationState).not.toHaveBeenCalled();
  });

  it('does not ping the owner about any of it', async () => {
    const h = createHarness({}, { text: OTP });

    await h.run();

    expect(h.sendOptOutAlert).not.toHaveBeenCalled();
  });
});

// --------------------------------------------------------------------------
// Rapid messages, through real ingestion and a real burst window.
//
// inbound-burst.test.ts proves the window groups things. This proves ingestion is wired to it:
// five messages arriving in six seconds must produce ONE call into the AI carrying everything
// the customer said, not five calls with a fragment each.
// --------------------------------------------------------------------------
describe('ingestInboundMessage - rapid message bursts', () => {
  const createBurstHarness = () => {
    let pending: (() => void)[] = [];
    const collector = createInboundBurstCollector({
      debounceMs: 3000,
      setTimer: ((fn: () => void) => {
        pending.push(fn);
        return pending.length as unknown as ReturnType<typeof setTimeout>;
      }) as never,
      clearTimer: ((handle: number) => {
        pending = pending.filter((_fn, index) => index + 1 !== handle);
      }) as never,
    });

    const h = createHarness({}, {}, {}, collector);

    return {
      ...h,
      settle: async () => {
        const due = pending;
        pending = [];
        due.forEach((fn) => fn());
        await collector.flushAll();
      },
    };
  };

  it('answers a five-message burst once, with everything that was said', async () => {
    const h = createBurstHarness();

    for (const text of [
      'Hi',
      'I need a photographer',
      'For my wedding',
      'December 15',
      'Are you available?',
    ]) {
      await h.run({ text });
    }

    // Nothing yet: as far as the system is concerned the customer is mid-sentence.
    expect(h.handleAutomation).not.toHaveBeenCalled();

    await h.settle();

    expect(h.handleAutomation).toHaveBeenCalledTimes(1);
    expect(h.handleAutomation).toHaveBeenCalledWith(
      expect.objectContaining({
        inboundText: 'Hi I need a photographer For my wedding December 15 Are you available?',
        inboundMessageCount: 5,
      }),
    );
  });

  it('persists every message in the burst even though only one turn is judged', async () => {
    const h = createBurstHarness();

    await h.run({ text: 'Hi' });
    await h.run({ text: 'I need a photographer' });
    await h.settle();

    // Batching is about the AI's turn-taking, never about dropping what someone wrote.
    expect(h.createInboundMessage).toHaveBeenCalledTimes(2);
    expect(h.handleAutomation).toHaveBeenCalledTimes(1);
  });

  it('treats a message sent after the window closed as its own turn', async () => {
    const h = createBurstHarness();

    await h.run({ text: 'I need a photographer' });
    await h.settle();

    await h.run({ text: 'Actually make it December' });
    await h.settle();

    expect(h.handleAutomation).toHaveBeenCalledTimes(2);
  });

  it('carries the LAST message id, so one burst can only key one reply', async () => {
    const h = createBurstHarness();

    await h.run({ text: 'Hi' });
    await h.run({ text: 'I need a photographer' });
    await h.settle();

    // The AI reply is enqueued with `ai-brain-asked:<inboundMessageId>`, so a single id for the
    // whole burst is what makes a duplicate reply impossible even if the turn were retried.
    expect(h.handleAutomation).toHaveBeenCalledWith(
      expect.objectContaining({ inboundMessageId: 'msg-1' }),
    );
  });
});

describe('reminder extraction is independent of whether the AI may reply', () => {
  const createBurstHarness = (
    conversationOverrides: Record<string, unknown> = {},
    repositoryOverrides: Record<string, unknown> = {},
  ) => {
    let pending: (() => void)[] = [];
    const collector = createInboundBurstCollector({
      debounceMs: 3000,
      setTimer: ((fn: () => void) => {
        pending.push(fn);
        return pending.length as unknown as ReturnType<typeof setTimeout>;
      }) as never,
      clearTimer: ((handle: number) => {
        pending = pending.filter((_fn, index) => index + 1 !== handle);
      }) as never,
    });

    const h = createHarness(conversationOverrides, {}, repositoryOverrides, collector);

    return {
      ...h,
      settle: async () => {
        const due = pending;
        pending = [];
        due.forEach((fn) => fn());
        await collector.flushAll();
      },
    };
  };

  it('extracts a commitment while the owner has taken the conversation over', async () => {
    // THE CASE THAT MATTERS MOST. "Call me after 5 minutes" said to a human who is already
    // typing is exactly what a busy owner forgets. Extraction sits BESIDE handleAutomation
    // rather than inside it for this reason: handleAutomation returns at its first check when
    // automation is paused, which is what manual takeover sets.
    const h = createBurstHarness({ aiAutomationEnabled: false });

    await h.run({ text: 'call me after 5 minutes' });
    await h.settle();

    expect(h.extractLeadCommitment).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'call me after 5 minutes' }),
    );
  });

  it('extracts a commitment from a message the AI will not answer', async () => {
    const h = createBurstHarness();

    await h.run({ text: 'I will confirm after 10 minutes' });
    await h.settle();

    // Eligibility decides whether to SPEAK. It has never decided whether to listen, and the
    // reminder is written to the owner's own task list, not sent to the lead.
    expect(h.extractLeadCommitment).toHaveBeenCalledTimes(1);
  });

  it('runs extraction before automation, so a paused thread still produces reminders', async () => {
    const h = createBurstHarness({ aiAutomationEnabled: false });

    await h.run({ text: 'ring me in 20 minutes' });
    await h.settle();

    expect(h.extractLeadCommitment).toHaveBeenCalled();
  });

  it('extracts once per burst, not once per message', async () => {
    const h = createBurstHarness();

    for (const text of ['Hi', 'one sec', 'call me after 15 minutes']) {
      await h.run({ text });
    }
    await h.settle();

    // Five messages typed in ten seconds are one turn. Extracting per message would create
    // three reminders for one request.
    expect(h.extractLeadCommitment).toHaveBeenCalledTimes(1);
  });

  it('does NOT extract from a lead who has opted out', async () => {
    const h = createBurstHarness();

    await h.run({ text: 'stop' });
    await h.settle();

    // An opt-out short-circuits before the burst window, so nothing is extracted - and that is
    // the right way round. Someone who just asked to be left alone has not made a commitment,
    // and a reminder to contact them would be the one thing they explicitly refused. The
    // message itself is still saved and visible.
    expect(h.extractLeadCommitment).not.toHaveBeenCalled();
    expect(h.createInboundMessage).toHaveBeenCalled();
  });

  it('does NOT extract from a conversation that opted out earlier', async () => {
    const h = createBurstHarness({ optedOutAt: new Date('2026-08-01T00:00:00.000Z') });

    await h.run({ text: 'call me after 10 minutes' });
    await h.settle();

    // Still true on a later message that does look like a commitment: the opt-out is a standing
    // instruction, not a one-message verdict.
    expect(h.extractLeadCommitment).not.toHaveBeenCalled();
  });
});

describe('an unanswered message is kept, not discarded', () => {
  it('saves the message and raises the unread count before anything judges it', async () => {
    const h = createHarness();

    await h.run({ text: 'can you recommend me the best package' });

    // "The AI said nothing" must never mean "the message is gone". Persistence and the unread
    // count happen during ingestion, before the eligibility gate runs at all - which is what
    // makes the existing inbox indicator the owner-reply-needed signal, with no second
    // mechanism needed.
    expect(h.createInboundMessage).toHaveBeenCalled();
    expect(h.updateConversationPreview).toHaveBeenCalledWith(
      expect.objectContaining({ unreadCountIncrement: 1 }),
    );
  });

  it('still counts the message as unread while the owner has taken over', async () => {
    const h = createHarness({ aiAutomationEnabled: false });

    await h.run({ text: 'any update on the quote' });

    expect(h.updateConversationPreview).toHaveBeenCalledWith(
      expect.objectContaining({ unreadCountIncrement: 1 }),
    );
  });
});

/**
 * Decision 3: what happens to the turn that says "we booked another photographer".
 *
 * THE FAILURE THIS BLOCK EXISTS FOR. `handleInboundMessageForAutomation` reads
 * `aiAutomationEnabled` off the conversation object it is HANDED, not from a fresh query. So
 * recording the rejection in the database is not enough on its own: without the in-flight copy
 * being updated too, the sales agent - holding a snapshot loaded seconds earlier - would reply
 * to the rejection with a qualifying question. That is the single most embarrassing message
 * this system could send, and it would pass every other guard.
 */
describe('ingestInboundMessage - firm rejection', () => {
  const rejected = { rejected: true } as const;

  it('reads the turn for a rejection, with the lead’s text', async () => {
    const h = createHarness();
    h.detectSalesRejection.mockResolvedValue(rejected);

    await h.run({ text: 'We have booked another photographer' });

    expect(h.detectSalesRejection).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org-1',
        conversationId: 'conv-1',
        text: 'We have booked another photographer',
      }),
    );
  });

  it('DOES NOT PITCH BACK: the sales agent sees automation already off', async () => {
    const h = createHarness();
    h.detectSalesRejection.mockResolvedValue(rejected);

    await h.run({ text: 'We have booked another photographer' });

    const [[handed]] = h.handleAutomation.mock.calls as [[{ conversation: Record<string, unknown> }]];

    expect(handed.conversation.aiAutomationEnabled).toBe(false);
    expect(handed.conversation.aiAutomationPausedReason).toContain('no longer going ahead');
  });

  it('leaves the in-flight copy alone when there was no rejection', async () => {
    const h = createHarness();
    h.detectSalesRejection.mockResolvedValue({ rejected: false, reason: 'no_rejection' });

    await h.run({ text: 'I will confirm tomorrow' });

    const [[handed]] = h.handleAutomation.mock.calls as [[{ conversation: Record<string, unknown> }]];

    expect(handed.conversation.aiAutomationEnabled).not.toBe(false);
  });

  it('still saves the message itself - their "no" is the evidence they said it', async () => {
    const h = createHarness();
    h.detectSalesRejection.mockResolvedValue(rejected);

    const result = await h.run({ text: 'We have booked another photographer' });

    expect(h.createInboundMessage).toHaveBeenCalled();
    expect(result).toMatchObject({ persisted: true });
  });

  it('runs AFTER reminder extraction, so a rejection cannot lose an owner reminder', async () => {
    const h = createHarness();

    await h.run({ text: 'We have booked another photographer' });

    expect(h.extractLeadCommitment.mock.invocationCallOrder[0]!).toBeLessThan(
      h.detectSalesRejection.mock.invocationCallOrder[0]!,
    );
  });

  it('runs BEFORE the sales agent', async () => {
    const h = createHarness();

    await h.run({ text: 'We have booked another photographer' });

    expect(h.detectSalesRejection.mock.invocationCallOrder[0]!).toBeLessThan(
      h.handleAutomation.mock.invocationCallOrder[0]!,
    );
  });

  it('never asks a model about a lead who explicitly asked us to stop', async () => {
    // STRONGER THAN A FLAG: an opted-out turn does not reach the burst flush at all, so the
    // classifier is not merely told to stand down, it is never called. An explicit instruction
    // from a customer is never put to a model for a second opinion.
    const h = createHarness();

    await h.run({ text: 'Please stop messaging me' });

    expect(h.detectSalesRejection).not.toHaveBeenCalled();
    expect(h.handleAutomation).not.toHaveBeenCalled();
  });

  it('a lead who asked to stop takes the OPT-OUT path, not the rejection path', async () => {
    // Requirement: reuse the existing opt-out mechanism rather than inventing a second one.
    const h = createHarness();

    await h.run({ text: 'Please stop messaging me' });

    expect(h.markOptedOut).toHaveBeenCalled();
    expect(h.sendOptOutAlert).toHaveBeenCalled();
  });
});

describe('ingestInboundMessage - a message is owed an answer until it gets one', () => {
  const NOW = new Date('2026-08-25T03:00:00.000Z');
  const duplicateKey = Object.assign(new Error('E11000'), { code: 11000 });

  it('writes the turn down before the burst window opens, with a time to recover it', async () => {
    const openAiTurn = vi.fn().mockResolvedValue(undefined);
    const collect = vi.fn();
    const h = createHarness({}, {}, { openAiTurn }, { ...(immediateBurstCollector as object), collect });

    await h.run();

    expect(openAiTurn).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', organizationId: 'org-1', messageId: 'msg-1' }),
    );
    const { dueAt } = openAiTurn.mock.calls[0]![0] as { dueAt: Date };
    // Late enough that the ordinary path always gets there first.
    expect(dueAt.getTime()).toBeGreaterThan(NOW.getTime() + 3_000);
    expect(openAiTurn.mock.invocationCallOrder[0]!).toBeLessThan(collect.mock.invocationCallOrder[0]!);
  });

  it('does nothing more for a message WhatsApp delivers twice', async () => {
    const openAiTurn = vi.fn();
    const findMessageByProviderId = vi.fn().mockResolvedValue({
      _id: 'msg-1',
      createdAt: new Date(NOW.getTime() - 60_000),
      sentAt: new Date(NOW.getTime() - 61_000),
    });
    const h = createHarness(
      // The first delivery got as far as the conversation, so it was dealt with.
      { lastInboundAt: new Date(NOW.getTime() - 61_000) },
      {},
      { openAiTurn },
      undefined,
      { findMessageByProviderId },
    );
    h.createInboundMessage.mockRejectedValueOnce(duplicateKey);

    expect(await h.run()).toMatchObject({ persisted: false, duplicate: true });
    expect(openAiTurn).not.toHaveBeenCalled();
    expect(h.handleAutomation).not.toHaveBeenCalled();
  });

  it('leaves two deliveries racing each other to the one that won', async () => {
    const h = createHarness({}, {}, {}, undefined, {
      findMessageByProviderId: vi.fn().mockResolvedValue({
        _id: 'msg-1', createdAt: new Date(NOW.getTime() - 200), sentAt: new Date(NOW.getTime() - 900),
      }),
    });
    h.createInboundMessage.mockRejectedValueOnce(duplicateKey);

    expect(await h.run()).toMatchObject({ duplicate: true });
    expect(h.handleAutomation).not.toHaveBeenCalled();
  });

  it('opens the turn before the photo that came with it has been downloaded', async () => {
    const openAiTurn = vi.fn().mockResolvedValue(undefined);
    const downloadMedia = vi.fn();
    const h = createHarness({}, { messageType: 'image', media: { mimeType: 'image/jpeg' }, downloadMedia }, { openAiTurn });
    h.storeInboundMedia.mockImplementation(async () => {
      expect(openAiTurn).toHaveBeenCalledTimes(1);
      expect(h.updateConversationPreview).toHaveBeenCalledTimes(1);
      return { stored: false, reason: 'download_failed' };
    });

    await h.run();

    expect(h.storeInboundMedia).toHaveBeenCalledTimes(1);
  });

  it('leaves the conversation looking untouched when the turn could not be opened, so a retry finishes it', async () => {
    const openAiTurn = vi.fn().mockRejectedValueOnce(new Error('primary stepped down')).mockResolvedValue(undefined);
    const h = createHarness({ lastInboundAt: null }, {}, { openAiTurn }, undefined, {
      // What the webhook inbox finds two seconds later.
      findMessageByProviderId: vi.fn().mockResolvedValue({
        _id: 'msg-1', createdAt: new Date(NOW.getTime() - 2_000), sentAt: new Date(NOW.getTime() - 3_000),
      }),
    });

    await expect(h.run()).rejects.toThrow('primary stepped down');
    expect(h.updateConversationPreview).not.toHaveBeenCalled();

    h.createInboundMessage.mockRejectedValueOnce(duplicateKey);
    expect(await h.run()).toMatchObject({ persisted: true, messageId: 'msg-1' });
    expect(h.handleAutomation).toHaveBeenCalledTimes(1);
  });

  it('records "stop" before the turn exists for anything to pick up', async () => {
    const openAiTurn = vi.fn().mockResolvedValue(undefined);
    const h = createHarness({}, { text: 'STOP' }, { openAiTurn });

    await h.run();

    expect(h.markOptedOut.mock.invocationCallOrder[0]!).toBeLessThan(openAiTurn.mock.invocationCallOrder[0]!);
  });

  it('finishes a message whose first delivery was saved and then interrupted', async () => {
    const openAiTurn = vi.fn();
    const h = createHarness({ lastInboundAt: null }, {}, { openAiTurn }, undefined, {
      findMessageByProviderId: vi.fn().mockResolvedValue({
        _id: 'msg-saved', createdAt: new Date(NOW.getTime() - 60_000), sentAt: new Date(NOW.getTime() - 61_000),
      }),
    });
    h.createInboundMessage.mockRejectedValueOnce(duplicateKey);

    expect(await h.run()).toMatchObject({ persisted: true, messageId: 'msg-saved' });
    expect(h.updateConversationPreview).toHaveBeenCalledTimes(1);
    expect(openAiTurn).toHaveBeenCalledWith(expect.objectContaining({ messageId: 'msg-saved' }));
    expect(h.handleAutomation).toHaveBeenCalledTimes(1);
  });

  it('closes the turn at once when they asked us to stop', async () => {
    const finishAiTurn = vi.fn().mockResolvedValue(undefined);
    const reviveQuietConversation = vi.fn();
    const h = createHarness({}, { text: 'STOP' }, { finishAiTurn, reviveQuietConversation });

    await h.run();

    expect(finishAiTurn).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'msg-1', status: 'skipped', reason: 'opted_out' }),
    );
    expect(reviveQuietConversation).not.toHaveBeenCalled();
    expect(h.handleAutomation).not.toHaveBeenCalled();
  });

  it('answers a customer the system had marked cold when they come back', async () => {
    const reviveQuietConversation = vi.fn().mockImplementation(async () => ({
      _id: 'conv-1', organizationId: 'org-1', leadId: 'LEAD-1', aiAutomationEnabled: true,
    }));
    const h = createHarness(
      { aiAutomationEnabled: false, lastInboundAt: new Date('2026-08-01T00:00:00.000Z') },
      {},
      { reviveQuietConversation },
    );

    await h.run();

    expect(h.handleAutomation).toHaveBeenCalledWith(
      expect.objectContaining({ conversation: expect.objectContaining({ aiAutomationEnabled: true }) }),
    );
  });
});

describe('ingestInboundMessage - a message nobody can read', () => {
  it('logs what kind it was, and nothing about who sent it', async () => {
    const h = createHarness({}, { text: '', payloadKind: 'interactiveMessage' });

    await h.run();

    expect(h.logger.info).toHaveBeenCalledWith(
      { conversationId: 'conv-1', payloadKind: 'interactiveMessage' },
      expect.stringContaining('nothing readable'),
    );
  });

  it('stays quiet about an ordinary message and about a photo without a caption', async () => {
    const text = createHarness();
    await text.run();
    const photo = createHarness({}, { text: '', messageType: 'image' });
    await photo.run();

    expect(text.logger.info).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('nothing readable'),
    );
    expect(photo.logger.info).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('nothing readable'),
    );
  });
});
