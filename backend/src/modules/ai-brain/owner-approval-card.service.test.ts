/**
 * Exercises owner-approval-card.service.ts's two halves:
 *  - the pure reply parser/classifier (splitIntoCodeSegments, classifyApprovalReplyText,
 *    resolveApprovalTarget) against the reference behavior spec: explicit codes, the
 *    approve/skip word lists (including the Hindi terms), implicit single-pending targeting,
 *    ambiguous multi-pending-no-code, bulk multi-code replies, and unknown codes;
 *  - sendApprovalCard's failure isolation and handleOwnerApprovalReply's end-to-end wiring,
 *    with every collaborator injected - no real Mongo/Redis/WhatsApp session.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config/env.js', () => ({
  env: {
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://localhost:27017/test',
    REDIS_URL: 'redis://localhost:6379',
    JWT_ACCESS_SECRET: 'test-secret-at-least-32-characters-long',
    LOG_LEVEL: 'silent',
  },
}));

vi.mock('../../config/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('../../config/database.js', () => ({
  runInTransaction: (command: (session: undefined) => unknown) => command(undefined),
}));

// The default entitlement resolver reads Mongo. Entitled unless a test says otherwise.
const featureAccessMock = vi.hoisted(() => ({ workspaceFeatureEnabled: vi.fn() }));
vi.mock('../organizations/feature-access.service.js', () => featureAccessMock);

import { AI_BRAIN_APPROVAL_RESOLUTIONS } from '../../constants/ai-brain-statuses.js';
import { CONVERSATION_STAGES } from '../../constants/conversation-stages.js';
import {
  applyHandoverDecision,
  buildHandoverCardButtons,
  buildHandoverCardText,
  buildHandoverSummaryBlock,
  classifyApprovalReplyText,
  handleOwnerApprovalReply,
  resolveApprovalTarget,
  resolveHandoverChoice,
  sendApprovalCard,
  sendEscalationAlert,
  buildEscalationAlertText,
  sendOptOutAlert,
  buildOptOutAlertText,
  sendHandoverCard,
  splitIntoCodeSegments,
} from './owner-approval-card.service.js';
import { OWNER_BUTTON_IDS } from '../../constants/owner-buttons.js';

beforeEach(() => {
  vi.clearAllMocks();
  featureAccessMock.workspaceFeatureEnabled.mockResolvedValue(true);
});

// --------------------------------------------------------------------------
// splitIntoCodeSegments
// --------------------------------------------------------------------------
describe('splitIntoCodeSegments', () => {
  it('returns a single null-code segment when there is no code anywhere', () => {
    expect(splitIntoCodeSegments('yes please')).toEqual([{ code: null, remainder: 'yes please' }]);
  });

  it('extracts a single leading code and its remainder', () => {
    expect(splitIntoCodeSegments('A7 1')).toEqual([{ code: 'A7', remainder: '1' }]);
  });

  it('is case-insensitive for the code letter', () => {
    expect(splitIntoCodeSegments('a7 1')).toEqual([{ code: 'A7', remainder: '1' }]);
  });

  it('does not treat a letter+digit inside a word as a code', () => {
    expect(splitIntoCodeSegments('hi5 there')).toEqual([{ code: null, remainder: 'hi5 there' }]);
  });

  it('splits a bulk multi-code reply into independent segments', () => {
    expect(splitIntoCodeSegments('A7 1  B3 3')).toEqual([
      { code: 'A7', remainder: '1' },
      { code: 'B3', remainder: '3' },
    ]);
  });

  it('gives each segment a free-text instruction remainder when present', () => {
    expect(splitIntoCodeSegments('A7 change it to mention the discount')).toEqual([
      { code: 'A7', remainder: 'change it to mention the discount' },
    ]);
  });
});

// --------------------------------------------------------------------------
// classifyApprovalReplyText
// --------------------------------------------------------------------------
describe('classifyApprovalReplyText', () => {
  it.each(['1', 'yes', 'y', 'send', 'ok', 'okay', 'sure', 'go', 'haan', 'theek hai', 'theek'])(
    'classifies "%s" as approve',
    (word) => {
      expect(classifyApprovalReplyText(word)).toEqual({
        verdict: AI_BRAIN_APPROVAL_RESOLUTIONS.APPROVE,
        instruction: '',
      });
    },
  );

  it.each(['3', 'skip', 'no', 'cancel', 'nah', 'nahi'])('classifies "%s" as skip', (word) => {
    expect(classifyApprovalReplyText(word)).toEqual({
      verdict: AI_BRAIN_APPROVAL_RESOLUTIONS.SKIP,
      instruction: '',
    });
  });

  it('is case-insensitive', () => {
    expect(classifyApprovalReplyText('YES').verdict).toBe(AI_BRAIN_APPROVAL_RESOLUTIONS.APPROVE);
    expect(classifyApprovalReplyText('Skip').verdict).toBe(AI_BRAIN_APPROVAL_RESOLUTIONS.SKIP);
  });

  it('treats a bare "2" as an edit', () => {
    expect(classifyApprovalReplyText('2')).toEqual({
      verdict: AI_BRAIN_APPROVAL_RESOLUTIONS.EDIT,
      instruction: '2',
    });
  });

  it('treats any other free text as an edit, using the text itself as the instruction', () => {
    expect(classifyApprovalReplyText('change it to mention the discount')).toEqual({
      verdict: AI_BRAIN_APPROVAL_RESOLUTIONS.EDIT,
      instruction: 'change it to mention the discount',
    });
    expect(classifyApprovalReplyText('revise').verdict).toBe(AI_BRAIN_APPROVAL_RESOLUTIONS.EDIT);
  });
});

// --------------------------------------------------------------------------
// resolveApprovalTarget
// --------------------------------------------------------------------------
describe('resolveApprovalTarget', () => {
  const approvalA = { _id: 'appr-a', conversationId: 'conv-a', code: 'A7' };
  const approvalB = { _id: 'appr-b', conversationId: 'conv-b', code: 'B3' };

  it('matches an explicit code', () => {
    expect(resolveApprovalTarget({ code: 'A7', pendingApprovals: [approvalA, approvalB] })).toEqual({
      approval: approvalA,
    });
  });

  it('reports not-found for an unknown code, even with exactly one pending', () => {
    expect(resolveApprovalTarget({ code: 'Z9', pendingApprovals: [approvalA] })).toEqual({
      notFound: true,
    });
  });

  it('implicitly targets the sole pending approval when no code is given', () => {
    expect(resolveApprovalTarget({ code: null, pendingApprovals: [approvalA] })).toEqual({
      approval: approvalA,
    });
  });

  it('is ambiguous when 2+ are pending and no code is given, and lists their codes', () => {
    expect(resolveApprovalTarget({ code: null, pendingApprovals: [approvalA, approvalB] })).toEqual({
      ambiguous: true,
      pendingCodes: ['A7', 'B3'],
    });
  });
});

// --------------------------------------------------------------------------
// sendEscalationAlert - the AI stopped and the owner has to hear about it
// --------------------------------------------------------------------------
describe('buildEscalationAlertText', () => {
  it('leads with who it is about, why, and what the owner should do', () => {
    const text = buildEscalationAlertText({
      leadDisplayName: 'Riya Sharma',
      reason: 'The lead has pushed on price more than once.',
      lastLeadMessage: 'Noo i need within 40k only',
    });

    expect(text).toContain('Needs you');
    expect(text).toContain('Riya Sharma');
    expect(text).toContain('pushed on price more than once');
    expect(text).toContain('Noo i need within 40k only');
    expect(text).toContain('Automation is paused');
  });

  it('omits the quote block entirely when there is no last message', () => {
    const text = buildEscalationAlertText({
      leadDisplayName: 'Riya Sharma',
      reason: 'Needs a human.',
      lastLeadMessage: '   ',
    });

    expect(text).not.toContain('Last message:');
  });

  it('truncates a very long quote rather than sending a wall of text', () => {
    const text = buildEscalationAlertText({
      leadDisplayName: 'Riya Sharma',
      reason: 'Needs a human.',
      lastLeadMessage: 'x'.repeat(500),
    });

    expect(text).toContain('\u2026');
    expect(text.length).toBeLessThan(500);
  });

  it('still says something useful when the AI gave no reason', () => {
    const text = buildEscalationAlertText({
      leadDisplayName: 'Riya Sharma',
      reason: '',
      lastLeadMessage: null,
    });

    expect(text).toContain('Needs you');
    expect(text).toContain('needs a person');
  });
});

describe('sendEscalationAlert', () => {
  it('sends the alert to the owner through notifyOwner', async () => {
    const notifyOwner = vi.fn().mockResolvedValue({ providerMessageId: 'MSG-9' });

    await sendEscalationAlert({
      organizationId: 'org-1',
      accountId: 'account-1',
      conversationId: 'conv-1',
      leadDisplayName: 'Riya Sharma',
      reason: 'Discount requested.',
      lastLeadMessage: 'can you reduce it',
      notifyOwner,
    });

    expect(notifyOwner).toHaveBeenCalledWith({
      accountId: 'account-1',
      organizationId: 'org-1',
      text: expect.stringContaining('Riya Sharma'),
    });
  });

  it('is failure-isolated: the pause stands even when the alert cannot be delivered', async () => {
    const notifyOwner = vi.fn().mockRejectedValue(new Error('WHATSAPP_SESSION_NOT_RUNNING'));
    const logger = { error: vi.fn() };

    await expect(
      sendEscalationAlert({
        organizationId: 'org-1',
        accountId: 'account-1',
        conversationId: 'conv-1',
        leadDisplayName: 'Riya Sharma',
        reason: 'Discount requested.',
        notifyOwner,
        logger,
      }),
    ).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalled();
  });
});

// --------------------------------------------------------------------------
// sendApprovalCard
// --------------------------------------------------------------------------
describe('sendApprovalCard', () => {
  it('sends the name, the draft and how to answer, with no code, and remembers the message', async () => {
    const recordCardMessage = vi.fn().mockResolvedValue(undefined);
    const notifyOwner = vi.fn().mockResolvedValue({ providerMessageId: 'MSG-1' });

    await sendApprovalCard({
      organizationId: 'org-1',
      accountId: 'account-1',
      conversationId: 'conv-1',
      approvalId: 'appr-1',
      draft: 'Yes, we do house-warming shoots.',
      leadDisplayName: 'Riya Sharma',
      recordCardMessage,
      notifyOwner,
    });

    expect(notifyOwner).toHaveBeenCalledWith({
      accountId: 'account-1',
      organizationId: 'org-1',
      text:
        '*Riya Sharma*: a reply is ready\n"Yes, we do house-warming shoots."\n\n' +
        'Swipe to reply to this message with *send* or *skip*, or type what to change.',
      buttons: {
        text:
          '*Riya Sharma*: a reply is ready\n"Yes, we do house-warming shoots."\n\n' +
          'To change it, swipe to reply and type what you want.',
        buttons: [
          { id: 'send', text: 'Send' },
          { id: 'skip', text: 'Skip' },
        ],
      },
    });
    expect(recordCardMessage).toHaveBeenCalledWith({
      approvalId: 'appr-1',
      organizationId: 'org-1',
      providerMessageId: 'MSG-1',
    });
  });

  it('is failure-isolated: a notifyOwner throw never propagates out of sendApprovalCard', async () => {
    const notifyOwner = vi.fn().mockRejectedValue(new Error('WHATSAPP_SESSION_NOT_RUNNING'));
    const logger = { error: vi.fn() };

    await expect(
      sendApprovalCard({
        organizationId: 'org-1',
        accountId: 'account-1',
        conversationId: 'conv-1',
        approvalId: 'appr-1',
        draft: 'Draft text',
        leadDisplayName: 'Riya Sharma',
        notifyOwner,
        logger,
      }),
    ).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalled();
  });
});

// --------------------------------------------------------------------------
// handleOwnerApprovalReply
// --------------------------------------------------------------------------
describe('handleOwnerApprovalReply', () => {
  const organizationId = 'org-1';
  const whatsappAccountId = 'account-1';

  const createHarness = (
    pendingApprovals: Array<{
      _id: string;
      conversationId: string;
      code: string;
      cardMessageIds?: string[];
    }>,
    escalatedConversation: { _id: string; displayName: string } | null = null,
    // What the assistant's dispatcher decides this message was. Defaults to answering it, which
    // is what happens to anything that is not an order about a parked lead.
    assistantOutcome: { kind: 'answered' | 'instruction' | 'ignored'; message?: string } = {
      kind: 'answered',
      message: 'You have 3 birthday bookings.',
    },
  ) => {
    const listPendingApprovals = vi.fn().mockResolvedValue(pendingApprovals);
    const resolveApprovalForActor = vi.fn().mockResolvedValue({ approval: {}, sent: true });
    const ownerActor = { actor: { _id: 'owner-1' }, permissions: ['messages.send'] };
    const getOwnerActorForOrganization = vi.fn().mockResolvedValue(ownerActor);
    const notifyOwner = vi.fn().mockResolvedValue({ providerMessageId: 'MSG-1' });
    const findMostRecentlyEscalatedConversation = vi.fn().mockResolvedValue(escalatedConversation);
    const resumeEscalatedConversationWithInstruction = vi.fn().mockResolvedValue(undefined);
    const findConversationById = vi.fn(async ({ conversationId }: { conversationId?: unknown }) => ({
      displayName: `Lead ${String(conversationId)}`,
    }));
    const handleOwnerQuestion = vi.fn().mockResolvedValue(assistantOutcome);
    // Not a payment answer by default, so every existing case flows down the normal path.
    const handleOwnerPaymentReply = vi.fn().mockResolvedValue(false);

    return {
      listPendingApprovals,
      resolveApprovalForActor,
      getOwnerActorForOrganization,
      notifyOwner,
      findMostRecentlyEscalatedConversation,
      resumeEscalatedConversationWithInstruction,
      handleOwnerQuestion,
      handleOwnerPaymentReply,
      ownerActor,
      run: (text: string, arrivedLate = false, quotedMessageId: string | null = null) =>
        handleOwnerApprovalReply({
          quotedMessageId,
          organizationId,
          whatsappAccountId,
          text,
          messageId: 'owner-msg-1',
          arrivedLate,
          listPendingApprovals,
          resolveApprovalForActor,
          getOwnerActorForOrganization,
          findMostRecentlyEscalatedConversation,
          findConversationById: findConversationById as never,
          resumeEscalatedConversationWithInstruction,
          handleOwnerQuestion,
          handleOwnerPaymentReply,
          notifyOwner,
          logger: { error: vi.fn() },
        }),
    };
  };

  describe('the owner simply talking', () => {
    const draft = { _id: 'appr-1', conversationId: 'conv-1', code: 'A7' };
    const other = { _id: 'appr-2', conversationId: 'conv-2', code: 'B3' };

    it.each([
      ['nothing is open', [], null],
      ['a lead is waiting on the owner', [], { _id: 'conv-9', displayName: 'Rahul' }],
      ['one draft is open', [draft], null],
      ['two drafts are open', [draft, other], null],
    ])('gets no answer and changes nothing when %s', async (_label, pending, escalated) => {
      const h = createHarness(pending, escalated, { kind: 'ignored' });

      await h.run('On prepaid orders save 47. Meet me at gate C2');

      expect(h.handleOwnerQuestion).toHaveBeenCalledTimes(1);
      expect(h.notifyOwner).not.toHaveBeenCalled();
      expect(h.resolveApprovalForActor).not.toHaveBeenCalled();
      expect(h.resumeEscalatedConversationWithInstruction).not.toHaveBeenCalled();
    });

    it('changes the open draft when it reads as an order, naming the customer it is about', async () => {
      const h = createHarness([draft], null, { kind: 'instruction' });

      await h.run('offer them hall B2 instead');

      expect(h.handleOwnerQuestion).toHaveBeenCalledWith(
        expect.objectContaining({ parkedLeadName: 'Lead conv-1' }),
      );
      expect(h.resolveApprovalForActor).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: 'conv-1',
          verdict: AI_BRAIN_APPROVAL_RESOLUTIONS.EDIT,
          instruction: 'offer them hall B2 instead',
        }),
      );
    });

    it('asks which draft an order is for when two are open', async () => {
      const h = createHarness([draft, other], null, { kind: 'instruction' });

      await h.run('make it warmer');

      expect(h.resolveApprovalForActor).not.toHaveBeenCalled();
      expect(h.notifyOwner.mock.calls[0]![0].text).toContain('• Lead conv-1\n• Lead conv-2');
    });

    it('answers a question about the business without touching the open draft', async () => {
      const h = createHarness([draft]);

      await h.run('how many birthday bookings do we have');

      expect(h.resolveApprovalForActor).not.toHaveBeenCalled();
      expect(h.notifyOwner.mock.calls[0]![0].text).toBe('You have 3 birthday bookings.');
    });

    it.each(['A7 1', 'A7 make it warmer', 'yes', 'send'])(
      'never asks the assistant about a plain answer to a card: %s',
      async (text) => {
        const h = createHarness([draft]);
        await h.run(text);

        expect(h.handleOwnerQuestion).not.toHaveBeenCalled();
        expect(h.resolveApprovalForActor).toHaveBeenCalledTimes(1);
      },
    );

    it('asks what to change when an old-style "2" answers a draft', async () => {
      const h = createHarness([draft]);
      await h.run('2');

      expect(h.resolveApprovalForActor).not.toHaveBeenCalled();
      expect(h.notifyOwner.mock.calls[0]![0].text).toContain('what should I change?');
    });

    it('says so when an approval names a draft that is no longer open', async () => {
      const h = createHarness([]);
      await h.run('A7 1');

      expect(h.handleOwnerQuestion).not.toHaveBeenCalled();
      expect(h.notifyOwner.mock.calls[0]![0].text).toContain('already answered');
    });
  });

  describe('a message that reached us hours after it was written', () => {
    const draft = { _id: 'appr-1', conversationId: 'conv-1', code: 'A7' };

    it.each([
      ['no draft is open', []],
      ['a draft is open', [draft]],
    ])('gets no answer when %s', async (_label, pending) => {
      const h = createHarness(pending, { _id: 'conv-9', displayName: 'Rahul' });
      await h.run('On prepaid orders save 47. Where can we mention this?', true);

      expect(h.handleOwnerQuestion).not.toHaveBeenCalled();
      expect(h.resumeEscalatedConversationWithInstruction).not.toHaveBeenCalled();
      expect(h.resolveApprovalForActor).not.toHaveBeenCalled();
      expect(h.notifyOwner).not.toHaveBeenCalled();
    });

    it.each(['A7 1', 'A7 make it warmer', 'yes'])(
      'does not act on a draft, but says so when the owner decided: %s',
      async (text) => {
        const h = createHarness([draft]);
        await h.run(text, true);

        expect(h.resolveApprovalForActor).not.toHaveBeenCalled();
        expect(h.notifyOwner).toHaveBeenCalledTimes(1);
        expect(h.notifyOwner.mock.calls[0]![0].text).toContain('reached me late');
      },
    );

    it('still records a payment', async () => {
      const h = createHarness([]);
      h.handleOwnerPaymentReply.mockResolvedValue(true);
      await h.run('B4 collected', true);

      expect(h.handleOwnerPaymentReply).toHaveBeenCalledTimes(1);
      expect(h.notifyOwner).not.toHaveBeenCalled();
    });
  });

  it('reads a payment answer before anything else looks at the text', async () => {
    const h = createHarness([{ _id: 'appr-1', conversationId: 'conv-1', code: 'B4' }]);
    h.handleOwnerPaymentReply.mockResolvedValue(true);

    await h.run('B4 collected');

    // "B4 collected" and the approval reply "B4 1" share a code space. If the approval parser saw
    // this first it would consume it as an unknown choice - losing the answer AND telling him his
    // code was wrong.
    expect(h.handleOwnerPaymentReply).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'B4 collected' }),
    );
    expect(h.listPendingApprovals).not.toHaveBeenCalled();
    expect(h.resolveApprovalForActor).not.toHaveBeenCalled();
  });

  it('carries on down the normal path for anything that is not a payment answer', async () => {
    const h = createHarness([{ _id: 'appr-1', conversationId: 'conv-1', code: 'A7' }]);

    await h.run('A7 1');

    expect(h.handleOwnerPaymentReply).toHaveBeenCalled();
    expect(h.resolveApprovalForActor).toHaveBeenCalled();
  });

  it('still handles the message when payment routing throws', async () => {
    const h = createHarness([{ _id: 'appr-1', conversationId: 'conv-1', code: 'A7' }]);
    h.handleOwnerPaymentReply.mockRejectedValue(new Error('mongo down'));

    await h.run('A7 1');

    // A failure deciding "is this about money" must not swallow an approval.
    expect(h.resolveApprovalForActor).toHaveBeenCalled();
  });

  it('answers as the assistant when nothing is pending and nothing is escalated', async () => {
    const h = createHarness([]);

    await h.run('how many birthday bookings do we have');

    // This used to fall through and do nothing at all. Nothing about a lead is touched.
    expect(h.resolveApprovalForActor).not.toHaveBeenCalled();
    expect(h.resumeEscalatedConversationWithInstruction).not.toHaveBeenCalled();
    expect(h.notifyOwner).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'You have 3 birthday bookings.' }),
    );
  });

  it('tells the assistant which lead is parked, so an instruction is a possible reading', async () => {
    const h = createHarness([], { _id: 'conv-escalated', displayName: 'Likhith' });

    await h.run('how many birthday bookings do we have');

    expect(h.handleOwnerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({ parkedLeadName: 'Likhith' }),
    );
  });

  it('treats free text as an instruction when the assistant reads it as one', async () => {
    const h = createHarness([], { _id: 'conv-escalated', displayName: 'Likhith' }, {
      kind: 'instruction',
    });

    await h.run('ask them the budget and try to handle');

    expect(h.resumeEscalatedConversationWithInstruction).toHaveBeenCalledWith({
      organizationId,
      conversation: { _id: 'conv-escalated', displayName: 'Likhith' },
      instruction: 'ask them the budget and try to handle',
      ownerMessageId: 'owner-msg-1',
    });
    expect(h.notifyOwner).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('Likhith') }),
    );
  });

  it('opens no AI action for a question while WhatsApp is locked', async () => {
    const h = createHarness([], { _id: 'conv-escalated', displayName: 'Likhith' });
    featureAccessMock.workspaceFeatureEnabled.mockResolvedValue(false);

    await h.run('how many birthday bookings do we have');

    expect(featureAccessMock.workspaceFeatureEnabled).toHaveBeenCalledWith(organizationId, 'whatsapp');
    expect(h.handleOwnerQuestion).not.toHaveBeenCalled();
    expect(h.resumeEscalatedConversationWithInstruction).not.toHaveBeenCalled();
    expect(h.findMostRecentlyEscalatedConversation).not.toHaveBeenCalled();
    expect(h.notifyOwner).not.toHaveBeenCalled();
  });

  it('does not resume an escalated lead on an instruction while WhatsApp is locked', async () => {
    const h = createHarness([], { _id: 'conv-escalated', displayName: 'Likhith' }, { kind: 'instruction' });
    featureAccessMock.workspaceFeatureEnabled.mockResolvedValue(false);

    await h.run('ask them the budget and try to handle');

    expect(h.handleOwnerQuestion).not.toHaveBeenCalled();
    expect(h.resumeEscalatedConversationWithInstruction).not.toHaveBeenCalled();
  });

  it('opens no AI action when the WhatsApp entitlement read fails', async () => {
    const h = createHarness([], { _id: 'conv-escalated', displayName: 'Likhith' }, { kind: 'instruction' });
    featureAccessMock.workspaceFeatureEnabled.mockRejectedValue(new Error('mongo down'));

    await h.run('ask them the budget and try to handle');

    expect(h.handleOwnerQuestion).not.toHaveBeenCalled();
    expect(h.resumeEscalatedConversationWithInstruction).not.toHaveBeenCalled();
  });

  it('still records a payment the owner says was collected while WhatsApp is locked', async () => {
    const h = createHarness([]);
    featureAccessMock.workspaceFeatureEnabled.mockResolvedValue(false);
    h.handleOwnerPaymentReply.mockResolvedValue(true);

    await h.run('B4 collected');

    // Reconciling money already in flight is never blocked by a lock.
    expect(h.handleOwnerPaymentReply).toHaveBeenCalledWith(expect.objectContaining({ text: 'B4 collected' }));
    expect(h.handleOwnerQuestion).not.toHaveBeenCalled();
  });

  it('does not touch a lead when the assistant answered instead', async () => {
    const h = createHarness([], { _id: 'conv-escalated', displayName: 'Likhith' });

    await h.run('how many weddings are booked');

    // The dangerous direction: a question misread as an instruction would send something to a
    // real customer.
    expect(h.resumeEscalatedConversationWithInstruction).not.toHaveBeenCalled();
  });

  it('resolves an explicit-code approve and confirms it was sent', async () => {
    const h = createHarness([{ _id: 'appr-1', conversationId: 'conv-1', code: 'A7' }]);

    await h.run('A7 1');

    expect(h.resolveApprovalForActor).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId,
        conversationId: 'conv-1',
        actor: h.ownerActor.actor,
        permissions: h.ownerActor.permissions,
        verdict: AI_BRAIN_APPROVAL_RESOLUTIONS.APPROVE,
        instruction: '',
      }),
    );
    expect(h.notifyOwner).toHaveBeenCalledWith({
      accountId: whatsappAccountId,
      organizationId,
      text: 'Lead conv-1: Sent ✅',
    });
  });

  it('implicitly targets the sole pending draft when the reply has no code', async () => {
    const h = createHarness([{ _id: 'appr-1', conversationId: 'conv-1', code: 'A7' }]);

    await h.run('1');

    expect(h.resolveApprovalForActor).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', verdict: AI_BRAIN_APPROVAL_RESOLUTIONS.APPROVE }),
    );
  });

  it('resolves a skip and confirms it was skipped', async () => {
    const h = createHarness([{ _id: 'appr-1', conversationId: 'conv-1', code: 'A7' }]);

    await h.run('A7 skip');

    expect(h.resolveApprovalForActor).toHaveBeenCalledWith(
      expect.objectContaining({ verdict: AI_BRAIN_APPROVAL_RESOLUTIONS.SKIP }),
    );
    expect(h.notifyOwner).toHaveBeenCalledWith({
      accountId: whatsappAccountId,
      organizationId,
      text: 'Lead conv-1: Skipped.',
    });
  });

  it('resolves an edit with the free text as the instruction, and sends no generic confirmation', async () => {
    const h = createHarness([{ _id: 'appr-1', conversationId: 'conv-1', code: 'A7' }]);

    await h.run('A7 change it to mention the discount');

    expect(h.resolveApprovalForActor).toHaveBeenCalledWith(
      expect.objectContaining({
        verdict: AI_BRAIN_APPROVAL_RESOLUTIONS.EDIT,
        instruction: 'change it to mention the discount',
      }),
    );
    // No approve/skip confirmation for an edit - sendApprovalCard (from ai-brain.service.ts's
    // own edit-path hook) is what shows the owner the revised draft.
    expect(h.notifyOwner).not.toHaveBeenCalled();
  });

  it('asks which customer when several drafts are open and the reply names none', async () => {
    const h = createHarness([
      { _id: 'appr-1', conversationId: 'conv-1', code: 'A7' },
      { _id: 'appr-2', conversationId: 'conv-2', code: 'B3' },
    ]);

    await h.run('1');

    expect(h.resolveApprovalForActor).not.toHaveBeenCalled();
    expect(h.notifyOwner).toHaveBeenCalledWith({
      accountId: whatsappAccountId,
      organizationId,
      text: expect.stringContaining('• Lead conv-1\n• Lead conv-2'),
    });
  });

  it('says it is closed when an old code is unknown, rather than guessing', async () => {
    const h = createHarness([{ _id: 'appr-1', conversationId: 'conv-1', code: 'A7' }]);

    await h.run('Z9 1');

    expect(h.resolveApprovalForActor).not.toHaveBeenCalled();
    expect(h.notifyOwner).toHaveBeenCalledWith({
      accountId: whatsappAccountId,
      organizationId,
      text: expect.stringContaining('already answered'),
    });
  });

  it('resolves a bulk multi-code reply independently per segment', async () => {
    const h = createHarness([
      { _id: 'appr-1', conversationId: 'conv-1', code: 'A7' },
      { _id: 'appr-2', conversationId: 'conv-2', code: 'B3' },
    ]);

    await h.run('A7 1  B3 3');

    expect(h.resolveApprovalForActor).toHaveBeenCalledTimes(2);
    expect(h.resolveApprovalForActor).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', verdict: AI_BRAIN_APPROVAL_RESOLUTIONS.APPROVE }),
    );
    expect(h.resolveApprovalForActor).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-2', verdict: AI_BRAIN_APPROVAL_RESOLUTIONS.SKIP }),
    );
  });

  describe('swiping on a card, or typing the name', () => {
    const drafts = [
      { _id: 'appr-1', conversationId: 'conv-1', code: 'A7', cardMessageIds: ['CARD-1'] },
      { _id: 'appr-2', conversationId: 'conv-2', code: 'B3', cardMessageIds: ['CARD-2'] },
    ];

    it.each([
      ['send', AI_BRAIN_APPROVAL_RESOLUTIONS.APPROVE, ''],
      ['skip', AI_BRAIN_APPROVAL_RESOLUTIONS.SKIP, ''],
      ['say the hall is free', AI_BRAIN_APPROVAL_RESOLUTIONS.EDIT, 'say the hall is free'],
    ])('"%s" swiped on a card is about that customer only', async (text, verdict, instruction) => {
      const h = createHarness(drafts);
      await h.run(text, false, 'CARD-2');

      expect(h.handleOwnerQuestion).not.toHaveBeenCalled();
      expect(h.resolveApprovalForActor).toHaveBeenCalledTimes(1);
      expect(h.resolveApprovalForActor).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: 'conv-2', verdict, instruction }),
      );
    });

    it.each(['send', 'yes', '2'])('never guesses when "%s" is swiped on another message', async (text) => {
      const h = createHarness([drafts[0]!]);
      await h.run(text, false, 'SOME-OLD-MESSAGE');

      expect(h.resolveApprovalForActor).not.toHaveBeenCalled();
      expect(h.notifyOwner.mock.calls[0]![0].text).toContain('Which customer is this for?');
    });

    it('takes the typed name', async () => {
      const h = createHarness(drafts);
      await h.run('Lead conv-2 send');

      expect(h.resolveApprovalForActor).toHaveBeenCalledTimes(1);
      expect(h.resolveApprovalForActor).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: 'conv-2', verdict: 'approve' }),
      );
    });

    it('asks which one when the typed name fits several', async () => {
      const h = createHarness(drafts);
      await h.run('Lead send');

      expect(h.resolveApprovalForActor).not.toHaveBeenCalled();
      expect(h.notifyOwner.mock.calls[0]![0].text).toContain('• Lead conv-1\n• Lead conv-2');
    });

    it('passes the swiped message on, for a payment question', async () => {
      const h = createHarness([]);
      h.handleOwnerPaymentReply.mockResolvedValue(true);
      await h.run('received', false, 'PAY-1');

      expect(h.handleOwnerPaymentReply).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'received', quotedMessageId: 'PAY-1' }),
      );
    });
  });

  it('never throws, even when resolving one segment fails', async () => {
    const h = createHarness([{ _id: 'appr-1', conversationId: 'conv-1', code: 'A7' }]);
    h.resolveApprovalForActor.mockRejectedValue(new Error('boom'));

    await expect(h.run('A7 1')).resolves.toBeUndefined();
  });
});

// --------------------------------------------------------------------------
// Handover cards (Phase 5): the card text, the 1/2/3 mapping, and what each answer applies.
// --------------------------------------------------------------------------
describe('buildHandoverCardButtons', () => {
  it.each([
    ['unclear', 'Is this chat still active?', "Yes, I'm handling it", 'Finished, close it'],
    ['won', 'This looks *Won*. Is that right?', 'Yes, mark it Won', 'Leave it with me'],
    ['lost', 'This looks *Lost*. Is that right?', 'Yes, mark it Lost', 'Leave it with me'],
  ])('asks about a "%s" chat with nothing to type', (verdict, question, first, third) => {
    const card = buildHandoverCardButtons({
      leadDisplayName: 'Riya Sharma',
      verdict,
      summary: { headline: 'Wants the hall on 14 Feb.', suggestedNextStep: '' },
    });

    expect(card.text).toBe(`*Riya Sharma*\nWants the hall on 14 Feb.\n\n${question}`);
    expect(card.buttons).toEqual([
      { id: '1', text: first },
      { id: '2', text: 'Let the AI continue' },
      { id: '3', text: third },
    ]);
    // WhatsApp cuts longer labels off, and every id has to be one we read back.
    expect(card.buttons.every(({ id, text }) => text.length <= 25 && OWNER_BUTTON_IDS.has(id))).toBe(true);
  });
});

describe('buildHandoverCardText', () => {
  const summary = {
    headline: 'Riya wants candid wedding photography in Pune on 14 Feb.',
    suggestedNextStep: 'Confirm the date and send the two-photographer option.',
  };
  const active =
    'Is this chat still active? Swipe to reply to this message with:\n' +
    "1 = Yes, I'm handling it\n2 = Let the AI continue\n3 = Finished, close it";

  it('names the customer, says where the chat stands, and explains every answer', () => {
    expect(
      buildHandoverCardText({ leadDisplayName: 'Riya Sharma', verdict: 'unclear', summary }),
    ).toBe(
      '*Riya Sharma*\nRiya wants candid wedding photography in Pune on 14 Feb.\n' +
        `Next: Confirm the date and send the two-photographer option.\n\n${active}`,
    );
  });

  it.each([
    ['won', 'Won'],
    ['lost', 'Lost'],
  ])('asks the owner to confirm a "%s" reading rather than announcing it', (verdict, label) => {
    expect(buildHandoverCardText({ leadDisplayName: 'Riya Sharma', verdict })).toBe(
      `*Riya Sharma*\n\nThis looks *${label}*. Swipe to reply to this message with:\n` +
        `1 = Yes, mark it ${label}\n2 = Still open, let the AI continue\n3 = Leave it with me`,
    );
  });

  it('is only the name and the question when there is no summary', () => {
    const bare = `*Riya Sharma*\n\n${active}`;

    expect(buildHandoverCardText({ leadDisplayName: 'Riya Sharma', verdict: 'unclear' })).toBe(bare);
    expect(
      buildHandoverCardText({
        leadDisplayName: 'Riya Sharma',
        verdict: 'unclear',
        summary: { headline: '   ', suggestedNextStep: '' },
      }),
    ).toBe(bare);
  });

  it('says out loud that the read predates the latest messages', () => {
    expect(buildHandoverSummaryBlock({ ...summary, stale: true })).toContain(
      '(Read before the latest messages.)',
    );
  });

  it('drops a half-empty summary to the half that exists rather than printing a blank label', () => {
    expect(buildHandoverSummaryBlock({ headline: '', suggestedNextStep: 'Call her.' })).toBe(
      'Next: Call her.',
    );
    expect(buildHandoverSummaryBlock(null)).toBe('');
  });

  it('keeps the card readable on a phone: long lines are collapsed and cut at a word', () => {
    const [headlineLine, nextLine] = buildHandoverSummaryBlock({
      headline: 'wedding '.repeat(60),
      suggestedNextStep: 'Call\n  her.',
    }).split('\n');

    expect(headlineLine!.length).toBeLessThanOrEqual(241);
    expect(headlineLine).toMatch(/wedding…$/);
    expect(nextLine).toBe('Next: Call her.');
  });
});

describe('sendHandoverCard', () => {
  it('is failure-isolated: a notifyOwner throw never propagates', async () => {
    const notifyOwner = vi.fn().mockRejectedValue(new Error('WHATSAPP_SESSION_NOT_RUNNING'));
    const logger = { error: vi.fn() };

    await expect(
      sendHandoverCard({
        organizationId: 'org-1',
        accountId: 'account-1',
        conversationId: 'conv-1',
        approvalId: 'appr-1',
        leadDisplayName: 'Riya Sharma',
        verdict: 'won',
        notifyOwner,
        logger,
      }),
    ).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalled();
  });
});

describe('resolveHandoverChoice', () => {
  it('maps the shared parser\'s approve/skip verdicts onto options 1 and 3', () => {
    expect(resolveHandoverChoice(classifyApprovalReplyText('1'))).toBe(1);
    expect(resolveHandoverChoice(classifyApprovalReplyText('yes'))).toBe(1);
    expect(resolveHandoverChoice(classifyApprovalReplyText('3'))).toBe(3);
    expect(resolveHandoverChoice(classifyApprovalReplyText('skip'))).toBe(3);
  });

  it('maps a bare "2" onto option 2', () => {
    expect(resolveHandoverChoice(classifyApprovalReplyText('2'))).toBe(2);
  });

  it('refuses to read arbitrary free text as option 2 - a mis-read would re-open a closed deal', () => {
    expect(resolveHandoverChoice(classifyApprovalReplyText('they went with someone else'))).toBeNull();
  });
});

describe('applyHandoverDecision', () => {
  const organizationId = 'org-1';
  const resolvedBy = 'owner-1';

  const createHarness = () => {
    const conversationRepository = {
      findConversationById: vi.fn().mockResolvedValue({
        _id: 'conv-1',
        whatsappAccountId: 'account-1',
      }),
      updateStage: vi.fn().mockResolvedValue(undefined),
      updateAutomationState: vi.fn().mockResolvedValue(undefined),
      bumpNurtureStep: vi.fn().mockResolvedValue(undefined),
    };
    const resolveApproval = vi.fn().mockResolvedValue({ _id: 'appr-1', status: 'resolved' });
    const createActivity = vi.fn().mockResolvedValue(undefined);
    const enqueueConversationChanged = vi.fn().mockResolvedValue(undefined);

    return {
      conversationRepository,
      resolveApproval,
      createActivity,
      enqueueConversationChanged,
      run: (handoverVerdict: string, choice: 1 | 2 | 3) =>
        applyHandoverDecision({
          organizationId,
          approval: {
            _id: 'appr-1',
            conversationId: 'conv-1',
            code: 'H4',
            kind: 'handover',
            handoverVerdict,
          },
          choice,
          resolvedBy,
          conversationRepository: conversationRepository as never,
          resolveApproval: resolveApproval as never,
          createActivity: createActivity as never,
          enqueueConversationChanged: enqueueConversationChanged as never,
        }),
    };
  };

  it.each([
    ['won', CONVERSATION_STAGES.WON, 'Marked Won.'],
    ['lost', CONVERSATION_STAGES.LOST, 'Marked Lost.'],
  ])('%s card + 1 sets the stage and resolves the card', async (verdict, stage, confirmation) => {
    const h = createHarness();

    await expect(h.run(verdict, 1)).resolves.toBe(confirmation);

    expect(h.conversationRepository.updateStage).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', stage }),
    );
    expect(h.conversationRepository.updateAutomationState).not.toHaveBeenCalled();
    expect(h.resolveApproval).toHaveBeenCalledWith(
      expect.objectContaining({ approvalId: 'appr-1', resolution: AI_BRAIN_APPROVAL_RESOLUTIONS.APPROVE }),
    );
    expect(h.createActivity).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ai_brain.handover_resolved' }),
    );
    expect(h.enqueueConversationChanged).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', reason: 'stage' }),
    );
  });

  it.each(['won', 'lost'])(
    '%s card + 2 turns automation back on and leaves the stage alone',
    async (verdict) => {
      const h = createHarness();

      await expect(h.run(verdict, 2)).resolves.toBe('The AI will carry on.');

      expect(h.conversationRepository.updateStage).not.toHaveBeenCalled();
      expect(h.conversationRepository.updateAutomationState).toHaveBeenCalledWith(
        expect.objectContaining({ aiAutomationEnabled: true, aiAutomationPausedReason: null }),
      );
      expect(h.conversationRepository.bumpNurtureStep).not.toHaveBeenCalled();
    },
  );

  it.each(['won', 'lost'])('%s card + 3 leaves it owner-handled and quiet', async (verdict) => {
    const h = createHarness();

    await expect(h.run(verdict, 3)).resolves.toBe('Left with you.');

    expect(h.conversationRepository.updateStage).not.toHaveBeenCalled();
    expect(h.conversationRepository.updateAutomationState).not.toHaveBeenCalled();
    expect(h.resolveApproval).toHaveBeenCalledWith(
      expect.objectContaining({ resolution: AI_BRAIN_APPROVAL_RESOLUTIONS.SKIP }),
    );
  });

  it('unclear card + 1 ("I\'m on it") changes nothing but resolves the card', async () => {
    const h = createHarness();

    await expect(h.run('unclear', 1)).resolves.toBe('Left with you.');

    expect(h.conversationRepository.updateStage).not.toHaveBeenCalled();
    expect(h.conversationRepository.updateAutomationState).not.toHaveBeenCalled();
    expect(h.conversationRepository.bumpNurtureStep).not.toHaveBeenCalled();
    expect(h.resolveApproval).toHaveBeenCalledWith(
      expect.objectContaining({ resolution: AI_BRAIN_APPROVAL_RESOLUTIONS.SKIP }),
    );
  });

  it('unclear card + 2 ("you follow up") re-enables automation AND restarts the nurture cadence', async () => {
    const h = createHarness();

    await expect(h.run('unclear', 2)).resolves.toBe('The AI will carry on.');

    expect(h.conversationRepository.updateAutomationState).toHaveBeenCalledWith(
      expect.objectContaining({ aiAutomationEnabled: true, aiAutomationPausedReason: null }),
    );
    expect(h.conversationRepository.bumpNurtureStep).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-1', step: 0 }),
    );
  });

  it('unclear card + 3 ("it\'s finished") closes the conversation', async () => {
    const h = createHarness();

    await expect(h.run('unclear', 3)).resolves.toBe('Finished and closed.');

    expect(h.conversationRepository.updateStage).toHaveBeenCalledWith(
      expect.objectContaining({ stage: CONVERSATION_STAGES.CLOSED }),
    );
  });

  it('does nothing for a verdict it has no table for', async () => {
    const h = createHarness();

    await expect(h.run('wait', 1)).resolves.toBeNull();
    expect(h.resolveApproval).not.toHaveBeenCalled();
  });
});

describe('handleOwnerApprovalReply - handover cards', () => {
  const organizationId = 'org-1';
  const whatsappAccountId = 'account-1';

  const createHarness = (
    pendingApprovals: Array<Record<string, unknown>>,
    applyResult: string | null = 'Marked Won.',
  ) => {
    const listPendingApprovals = vi.fn().mockResolvedValue(pendingApprovals);
    const resolveApprovalForActor = vi.fn().mockResolvedValue({ approval: {}, sent: true });
    const applyHandoverDecisionMock = vi.fn().mockResolvedValue(applyResult);
    const ownerActor = { actor: { _id: 'owner-1' }, permissions: ['messages.send'] };
    const getOwnerActorForOrganization = vi.fn().mockResolvedValue(ownerActor);
    const notifyOwner = vi.fn().mockResolvedValue({ providerMessageId: 'MSG-1' });
    const handleOwnerQuestion = vi.fn().mockResolvedValue({ kind: 'ignored' });
    const findMostRecentlyEscalatedConversation = vi.fn().mockResolvedValue(null);
    const resumeEscalatedConversationWithInstruction = vi.fn().mockResolvedValue(undefined);
    const findConversationById = vi.fn(async ({ conversationId }: { conversationId?: unknown }) => ({
      displayName: conversationId === 'conv-1' ? 'Riya Sharma' : 'Shiva Prakash',
    }));

    return {
      listPendingApprovals,
      resolveApprovalForActor,
      applyHandoverDecision: applyHandoverDecisionMock,
      getOwnerActorForOrganization,
      handleOwnerQuestion,
      findMostRecentlyEscalatedConversation,
      resumeEscalatedConversationWithInstruction,
      notifyOwner,
      ownerActor,
      run: (text: string, quotedMessageId: string | null = null, tapped = false) =>
        handleOwnerApprovalReply({
          tapped,
          organizationId,
          whatsappAccountId,
          text,
          quotedMessageId,
          findConversationById: findConversationById as never,
          listPendingApprovals,
          resolveApprovalForActor,
          applyHandoverDecision: applyHandoverDecisionMock as never,
          getOwnerActorForOrganization,
          handleOwnerQuestion: handleOwnerQuestion as never,
          findMostRecentlyEscalatedConversation: findMostRecentlyEscalatedConversation as never,
          resumeEscalatedConversationWithInstruction:
            resumeEscalatedConversationWithInstruction as never,
          handleOwnerPaymentReply: vi.fn().mockResolvedValue(false),
          featureEnabled: vi.fn().mockResolvedValue(true),
          notifyOwner,
          logger: { error: vi.fn() },
        }),
    };
  };

  const handoverCard = (handoverVerdict: string) => ({
    _id: 'appr-1',
    conversationId: 'conv-1',
    code: 'H4',
    kind: 'handover',
    handoverVerdict,
  });

  it('never routes a handover card through resolveApprovalForActor (there is no interrupt to resume)', async () => {
    const h = createHarness([handoverCard('won')]);

    await h.run('H4 1');

    expect(h.resolveApprovalForActor).not.toHaveBeenCalled();
    expect(h.applyHandoverDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId,
        choice: 1,
        resolvedBy: 'owner-1',
        approval: expect.objectContaining({ handoverVerdict: 'won' }),
      }),
    );
    expect(h.notifyOwner).toHaveBeenCalledWith({
      accountId: whatsappAccountId,
      organizationId,
      text: 'Riya Sharma: Marked Won.',
    });
  });

  it.each([
    ['H4 1', 1],
    ['H4 2', 2],
    ['H4 3', 3],
  ])('maps the reply "%s" onto option %i', async (text, choice) => {
    const h = createHarness([handoverCard('unclear')], 'Back on it.');

    await h.run(text);

    expect(h.applyHandoverDecision).toHaveBeenCalledWith(expect.objectContaining({ choice }));
  });

  it('asks for a number when the reply is unrecognizable free text', async () => {
    const h = createHarness([handoverCard('won')]);

    await h.run('H4 they are still deciding honestly');

    expect(h.applyHandoverDecision).not.toHaveBeenCalled();
    expect(h.notifyOwner).toHaveBeenCalledWith({
      accountId: whatsappAccountId,
      organizationId,
      text: expect.stringMatching(/^Riya Sharma: please answer with a number\./),
    });
  });

  it.each(['ok', 'yes', 'no', 'haan', 'reached home'])(
    'does not take the owner simply saying "%s" as an answer to a morning question',
    async (text) => {
      const h = createHarness([handoverCard('won')]);

      await h.run(text);

      expect(h.applyHandoverDecision).not.toHaveBeenCalled();
      expect(h.resolveApprovalForActor).not.toHaveBeenCalled();
      expect(h.notifyOwner).not.toHaveBeenCalled();
    },
  );

  it('takes a bare number as the answer when one question is open', async () => {
    const h = createHarness([handoverCard('unclear')]);

    await h.run('2');

    expect(h.applyHandoverDecision).toHaveBeenCalledWith(expect.objectContaining({ choice: 2 }));
  });

  it('asks which one a bare number is for when several are open', async () => {
    const h = createHarness([
      handoverCard('won'),
      { ...handoverCard('unclear'), _id: 'appr-2', conversationId: 'conv-2', code: 'B3' },
    ]);

    await h.run('3');

    expect(h.applyHandoverDecision).not.toHaveBeenCalled();
    expect(h.notifyOwner.mock.calls[0]![0].text).toContain(
      '• Riya Sharma\n• Shiva Prakash',
    );
  });

  describe('with several questions open', () => {
    const cards = [
      { ...handoverCard('unclear'), cardMessageIds: ['CARD-1'] },
      {
        ...handoverCard('unclear'),
        _id: 'appr-2',
        conversationId: 'conv-2',
        code: 'B3',
        cardMessageIds: ['CARD-2'],
      },
    ];

    it.each([
      ['3', 'CARD-2'],
      ['Shiva Prakash 3', null],
      ['shiva 3', null],
      ['3 Shiva', null],
      ['B3 3', null],
    ])('"%s" (swiped on %s) closes only that customer', async (text, quoted) => {
      const h = createHarness(cards, 'Finished and closed.');
      await h.run(text, quoted);

      expect(h.applyHandoverDecision).toHaveBeenCalledTimes(1);
      expect(h.applyHandoverDecision).toHaveBeenCalledWith(
        expect.objectContaining({ choice: 3, approval: expect.objectContaining({ _id: 'appr-2' }) }),
      );
      expect(h.notifyOwner.mock.calls[0]![0].text).toBe('Shiva Prakash: Finished and closed.');
    });

    it('takes a tapped button as the answer for the card it was on', async () => {
      const h = createHarness(cards, 'Finished and closed.');
      await h.run('3', 'CARD-2', true);

      expect(h.applyHandoverDecision).toHaveBeenCalledTimes(1);
      expect(h.applyHandoverDecision).toHaveBeenCalledWith(
        expect.objectContaining({ choice: 3, approval: expect.objectContaining({ _id: 'appr-2' }) }),
      );
    });

    it.each([
      ['an answered card, with others open', cards, 'OLD-CARD'],
      ['an answered card, with one other open', cards.slice(0, 1), 'OLD-CARD'],
      ['an answered card, with nothing open', [], 'OLD-CARD'],
      ['a tap that does not say which card', cards.slice(0, 1), null],
    ])('changes nothing on %s', async (_label, open, quoted) => {
      const h = createHarness(open);
      await h.run('3', quoted, true);

      expect(h.applyHandoverDecision).not.toHaveBeenCalled();
      expect(h.handleOwnerQuestion).not.toHaveBeenCalled();
      expect(h.notifyOwner).toHaveBeenCalledTimes(1);
      expect(h.notifyOwner.mock.calls[0]![0].text).toContain('already answered');
    });

    it('does not take "skip" as "finished"', async () => {
      const h = createHarness(cards);
      await h.run('skip', 'CARD-2');

      expect(h.applyHandoverDecision).not.toHaveBeenCalled();
      expect(h.notifyOwner.mock.calls[0]![0].text).toContain('please answer with a number');
    });
  });

  it('sends "yes" to the open draft, not to the question beside it', async () => {
    const h = createHarness([
      handoverCard('won'),
      { _id: 'appr-2', conversationId: 'conv-2', code: 'A7', kind: 'reply', handoverVerdict: null },
    ]);

    await h.run('yes');

    expect(h.applyHandoverDecision).not.toHaveBeenCalled();
    expect(h.resolveApprovalForActor).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-2', verdict: 'approve' }),
    );
  });

  it('still passes on an order about a waiting lead while questions are open', async () => {
    const h = createHarness([handoverCard('unclear')]);
    h.findMostRecentlyEscalatedConversation.mockResolvedValue({ _id: 'conv-9', displayName: 'Rahul' });
    h.handleOwnerQuestion.mockResolvedValue({ kind: 'instruction' });

    await h.run('ask them for their budget');

    expect(h.resumeEscalatedConversationWithInstruction).toHaveBeenCalledWith(
      expect.objectContaining({ instruction: 'ask them for their budget' }),
    );
    expect(h.applyHandoverDecision).not.toHaveBeenCalled();
  });

  it('still routes a reply card through resolveApprovalForActor when both kinds are in play', async () => {
    const h = createHarness([
      handoverCard('won'),
      { _id: 'appr-2', conversationId: 'conv-2', code: 'A7', kind: 'reply', handoverVerdict: null },
    ]);

    await h.run('H4 1  A7 1');

    expect(h.applyHandoverDecision).toHaveBeenCalledTimes(1);
    expect(h.resolveApprovalForActor).toHaveBeenCalledTimes(1);
    expect(h.resolveApprovalForActor).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'conv-2' }),
    );
  });

  it('treats a record with no kind at all as the reply card it is', async () => {
    const h = createHarness([{ _id: 'appr-1', conversationId: 'conv-1', code: 'A7' }]);

    await h.run('A7 1');

    expect(h.applyHandoverDecision).not.toHaveBeenCalled();
    expect(h.resolveApprovalForActor).toHaveBeenCalled();
  });
});

// --------------------------------------------------------------------------
// sendOptOutAlert - the lead asked to stop, and the owner needs to know they now own this chat
// --------------------------------------------------------------------------
describe('buildOptOutAlertText', () => {
  it('names the lead, quotes what they said, and says automation is off for good', () => {
    const text = buildOptOutAlertText({
      leadDisplayName: 'Riya Sharma',
      lastLeadMessage: 'band karo',
    });

    expect(text).toContain('Opted out');
    expect(text).toContain('Riya Sharma');
    expect(text).toContain('band karo');
    expect(text).toContain('Automation is off');
  });

  it('omits the quote when the opt-out message is empty', () => {
    const text = buildOptOutAlertText({ leadDisplayName: 'Riya Sharma', lastLeadMessage: '  ' });

    expect(text).toContain('Riya Sharma');
    expect(text).not.toContain('""');
  });

  it('truncates a very long message rather than sending a wall of text', () => {
    const text = buildOptOutAlertText({
      leadDisplayName: 'Riya Sharma',
      lastLeadMessage: `stop ${'x'.repeat(500)}`,
    });

    expect(text).toContain('\u2026');
    expect(text.length).toBeLessThan(400);
  });
});

describe('sendOptOutAlert', () => {
  it('sends the alert to the owner through notifyOwner', async () => {
    const notifyOwner = vi.fn().mockResolvedValue({ providerMessageId: 'MSG-11' });

    await sendOptOutAlert({
      organizationId: 'org-1',
      accountId: 'account-1',
      conversationId: 'conv-1',
      leadDisplayName: 'Riya Sharma',
      lastLeadMessage: 'stop',
      notifyOwner,
    });

    expect(notifyOwner).toHaveBeenCalledWith({
      accountId: 'account-1',
      organizationId: 'org-1',
      text: expect.stringContaining('Riya Sharma'),
    });
  });

  it('is failure-isolated: the opt-out stands even when the alert cannot be delivered', async () => {
    const notifyOwner = vi.fn().mockRejectedValue(new Error('WHATSAPP_SESSION_NOT_RUNNING'));
    const logger = { error: vi.fn() };

    await expect(
      sendOptOutAlert({
        organizationId: 'org-1',
        accountId: 'account-1',
        conversationId: 'conv-1',
        leadDisplayName: 'Riya Sharma',
        lastLeadMessage: 'stop',
        notifyOwner,
        logger,
      }),
    ).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalled();
  });
});
