/**
 * Exercises the branching logic in ai-brain.service.ts - what gets sent, what waits for a
 * human, what moves a stage - without a real Mongo connection or a real ai-brain-service.
 * Every collaborator (Mongo-backed repositories, the outbound-message service, the HTTP client
 * to ai-brain-service, transactions) is mocked; this test is only checking that this module
 * wires them together correctly for each result ai-brain-service can return.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AI_BRAIN_APPROVAL_RESOLUTIONS, AI_BRAIN_RESULT_STATUSES } from '../../constants/ai-brain-statuses.js';
import { ACTIVITY_EVENTS } from '../../constants/activity-events.js';
import { CONVERSATION_STAGES } from '../../constants/conversation-stages.js';
import { MESSAGE_AUTHORS } from '../../constants/message-authors.js';
import { deriveTraceId } from '../../observability/pipeline-trace.js';
import { REALTIME_REASONS } from '../realtime/realtime.events.js';
import type * as aiActionContext from './ai-action-context.js';

const mocks = vi.hoisted(() => ({
  loadVisibleConversationForActor: vi.fn(),
  mergeConversationAiContext: vi.fn(),
  findConversationById: vi.fn(),
  updateAutomationState: vi.fn(),
  // Defaults to null = "was not rejected", so an ordinary automation toggle is unchanged.
  clearSalesRejection: vi.fn().mockResolvedValue(null),
  updateStage: vi.fn(),
  findMessagesByConversationCursor: vi.fn(),
  enqueueOutboundMessage: vi.fn(),
  createActivity: vi.fn(),
  enqueueConversationChanged: vi.fn(),
  sendLeadMessage: vi.fn(),
  classifyIntent: vi.fn(),
  setAiIntent: vi.fn(),
  rejectLeadQualification: vi.fn(),
  confirmLeadQualification: vi.fn(),
  hasDeliveredAiReply: vi.fn(),
  getGreeting: vi.fn(),
  findOrganizationById: vi.fn(),
  sendOwnerDecision: vi.fn(),
  getOutcome: vi.fn(),
  generateProposal: vi.fn(),
  reviseProposal: vi.fn(),
  renderProposal: vi.fn(),
  buildAiBrainContext: vi.fn(),
  findPendingApprovalForConversation: vi.fn(),
  listPendingApprovals: vi.fn(),
  resolveApproval: vi.fn(),
  upsertPendingApproval: vi.fn(),
  getOrCreateAiSystemUser: vi.fn(),
  loadTemplateBase64ForCategory: vi.fn(),
  sendApprovalCard: vi.fn(),
  sendEscalationAlert: vi.fn(),
  recomputeLeadScore: vi.fn(),
}));

// Mutable so the pipeline-trace tests at the bottom can switch WHATSAPP_TRACE_ENABLED on for
// themselves; every other test in this file runs with it off, exactly like production default.
const envMock = vi.hoisted(() => ({ AI_BRAIN_ENABLED: true, WHATSAPP_TRACE_ENABLED: false }));

vi.mock('../../config/env.js', () => ({
  env: envMock,
}));

vi.mock('../../config/database.js', () => ({
  runInTransaction: (command: (session: undefined) => unknown) => command(undefined),
}));

vi.mock('../../config/logger.js', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// Entitled by default so every test written before the WhatsApp lock check still describes what
// it was written to describe; the lock itself is exercised in its own block at the bottom.
const featureAccessMock = vi.hoisted(() => ({ workspaceFeatureEnabled: vi.fn() }));
vi.mock('../organizations/feature-access.service.js', () => featureAccessMock);

// Passed through, only observed: the lock must return before any billable action opens.
vi.mock('./ai-action-context.js', async (importOriginal) => {
  const actual = await importOriginal<typeof aiActionContext>();
  return { ...actual, runWithAiAction: vi.fn(actual.runWithAiAction) };
});

vi.mock('../conversations/conversation.service.js', () => ({
  loadVisibleConversationForActor: mocks.loadVisibleConversationForActor,
}));

vi.mock('../conversations/conversation.repository.js', () => ({
  AI_FACTS_PRECEDENCE: { STORED: 'stored', NEW_ANSWERS: 'new_answers' },
  mergeConversationAiContext: mocks.mergeConversationAiContext,
  findConversationById: mocks.findConversationById,
  updateAutomationState: mocks.updateAutomationState,
  clearSalesRejection: mocks.clearSalesRejection,
  setAiIntent: mocks.setAiIntent,
  rejectLeadQualification: mocks.rejectLeadQualification,
  confirmLeadQualification: mocks.confirmLeadQualification,
  updateStage: mocks.updateStage,
}));

vi.mock('../organizations/organization.repository.js', () => ({
  findOrganizationById: mocks.findOrganizationById,
}));

vi.mock('../conversations/lead-score.service.js', () => ({
  recomputeLeadScore: mocks.recomputeLeadScore,
}));

vi.mock('../messages/message.repository.js', () => ({
  findMessagesByConversationCursor: mocks.findMessagesByConversationCursor,
  hasDeliveredAiReply: mocks.hasDeliveredAiReply,
}));

vi.mock('../messages/outbound-message.service.js', () => ({
  createOutboundMessageService: () => ({ enqueueOutboundMessage: mocks.enqueueOutboundMessage }),
}));

vi.mock('../activity/activity-log.repository.js', () => ({
  createActivity: mocks.createActivity,
}));

vi.mock('../realtime/realtime-outbox.repository.js', () => ({
  enqueueConversationChanged: mocks.enqueueConversationChanged,
}));

vi.mock('./ai-brain.client.js', () => ({
  sendLeadMessage: mocks.sendLeadMessage,
  classifyIntent: mocks.classifyIntent,
  getGreeting: mocks.getGreeting,
  sendOwnerDecision: mocks.sendOwnerDecision,
  getOutcome: mocks.getOutcome,
  generateProposal: mocks.generateProposal,
  reviseProposal: mocks.reviseProposal,
  renderProposal: mocks.renderProposal,
  AiBrainNotConfiguredError: class AiBrainNotConfiguredError extends Error {},
  AiBrainRequestError: class AiBrainRequestError extends Error {},
}));

vi.mock('./ai-brain-context.service.js', () => ({
  buildAiBrainContext: mocks.buildAiBrainContext,
}));

vi.mock('./ai-brain-approval.repository.js', () => ({
  findPendingApprovalForConversation: mocks.findPendingApprovalForConversation,
  listPendingApprovals: mocks.listPendingApprovals,
  resolveApproval: mocks.resolveApproval,
  upsertPendingApproval: mocks.upsertPendingApproval,
}));

vi.mock('./ai-brain-system-user.service.js', () => ({
  getOrCreateAiSystemUser: mocks.getOrCreateAiSystemUser,
}));

vi.mock('./proposal-templates.js', () => ({
  loadTemplateBase64ForCategory: mocks.loadTemplateBase64ForCategory,
}));

// The owner's WhatsApp cards are a real side effect of this module; mocked so the escalation
// tests below can assert the owner was actually told, without a running WhatsApp session.
vi.mock('./owner-approval-card.service.js', () => ({
  sendApprovalCard: mocks.sendApprovalCard,
  sendEscalationAlert: mocks.sendEscalationAlert,
}));

const {
  handleInboundMessageForAutomation,
  resolveApprovalForActor,
  setAutomationForActor,
  checkOutcomeForActor,
} = await import('./ai-brain.service.js');

const organizationId = 'org-1';
const conversationId = 'conv-1';

const baseConversation = () => ({
  _id: conversationId,
  organizationId,
  whatsappAccountId: 'account-1',
  assignedTo: 'user-1',
  displayName: 'Jane Lead',
  stage: CONVERSATION_STAGES.NEW,
  aiCategory: 'unknown',
  aiFacts: {},
});

const actor = { _id: 'user-1' } as never;

beforeEach(() => {
  vi.clearAllMocks();
  featureAccessMock.workspaceFeatureEnabled.mockResolvedValue(true);
  // Re-set every call: mockClear keeps implementations, so a test that makes one of these
  // reject would otherwise leak into the next.
  mocks.mergeConversationAiContext.mockResolvedValue(null);
  // The intent gate sits in front of every inbound now. Defaulted to "yes, a customer" so the
  // tests written before it exists still describe what they were written to describe; the gate's
  // own behaviour is exercised in its own block at the bottom of this file.
  mocks.classifyIntent.mockResolvedValue({ intent: 'sales_lead', confidence: 0.9, reason: 'asked a price' });
  mocks.setAiIntent.mockResolvedValue(null);
  mocks.rejectLeadQualification.mockResolvedValue(null);
  mocks.confirmLeadQualification.mockResolvedValue(null);
  // Legacy adoption is off unless a test asks for it: the default world is conversations that
  // already carry leadQualificationStatus.
  mocks.hasDeliveredAiReply.mockResolvedValue(false);
  mocks.findMessagesByConversationCursor.mockResolvedValue([]);
  mocks.findOrganizationById.mockResolvedValue({ name: 'Greenfield Interiors' });
  mocks.getGreeting.mockResolvedValue({ message: 'Hi! How can I help you today?' });
  mocks.buildAiBrainContext.mockResolvedValue({
    requiredFields: [],
    catalogText: '(none)',
    knowledgeText: '(none)',
    rulesText: '(none)',
    serviceBrief: '(none)',
    styleExamples: '(none)',
  });
});

describe('handleInboundMessageForAutomation', () => {
  it('does nothing when the conversation has automation turned off', async () => {
    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: false } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'hi',
    });

    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
  });

  it('does nothing when a draft is already pending for this conversation', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue({ _id: 'approval-1' });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'hi',
    });

    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['nothing', null],
    ['only an unanswered morning question', { _id: 'approval-1', kind: 'handover' }],
  ])('sends the qualifying question and moves stage to contacted when %s is open', async (_label, open) => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(open);
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'What city are you in?',
      facts: { city: null },
      escalation_reason: '',
    });
    mocks.getOrCreateAiSystemUser.mockResolvedValue({ _id: 'ai-system-user' });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'Hi, I need photos',
    });

    expect(mocks.enqueueOutboundMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        body: 'What city are you in?',
        idempotencyKey: 'ai-brain-asked:msg-1',
        actor: { _id: 'ai-system-user' },
        // Not cosmetic bookkeeping: `authoredBy` is the ONLY thing that puts this message
        // behind the send-time guard stack in outbound-delivery.service.ts - the opt-out
        // re-check, the automation re-check, the staleness drop and quiet hours all live
        // inside `if (message.authoredBy === MESSAGE_AUTHORS.AI)`. Enqueue a qualifying
        // question as HUMAN and it goes out at 3 AM with none of them applied.
        authoredBy: MESSAGE_AUTHORS.AI,
      }),
    );
    expect(mocks.updateStage).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: CONVERSATION_STAGES.CONTACTED,
        expectedStage: CONVERSATION_STAGES.NEW,
      }),
    );
    expect(mocks.createActivity).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: ACTIVITY_EVENTS.AI_BRAIN_MESSAGE_SENT }),
    );
  });

  it('writes everything the AI learned this turn onto the conversation', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'Great — and which venue?',
      facts: { event_type: 'Wedding', event_date: '12th September', city: 'Whitefield' },
      escalation_reason: '',
    });
    mocks.getOrCreateAiSystemUser.mockResolvedValue({ _id: 'ai-system-user' });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'The wedding is on 12th September in Whitefield',
    });

    // Not just the date: a venue given in chat used to be dropped on the floor, so the AI asked
    // for it again next turn. The merge also refreshes the typed `eventDate` column from the
    // merged blob, which is why nothing lifts the date out separately any more.
    expect(mocks.mergeConversationAiContext).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId,
        conversationId: 'conv-1',
        facts: { event_type: 'Wedding', event_date: '12th September', city: 'Whitefield' },
        factsPrecedence: 'new_answers',
      }),
    );
  });

  it('merges the learned facts before rescoring, so the score reads the stored blob', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'Which venue is it at?',
      facts: { city: 'Whitefield' },
      escalation_reason: '',
    });
    mocks.getOrCreateAiSystemUser.mockResolvedValue({ _id: 'ai-system-user' });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'Whitefield',
    });

    expect(mocks.mergeConversationAiContext.mock.invocationCallOrder[0]!).toBeLessThan(
      mocks.recomputeLeadScore.mock.invocationCallOrder[0]!,
    );
  });

  it('still sends the owner their approval card when the facts write fails', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.mergeConversationAiContext.mockRejectedValue(new Error('mongo is having a day'));
    mocks.upsertPendingApproval.mockResolvedValue({ _id: 'approval-9', code: 'A1B2' });
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.AWAITING_APPROVAL,
      message: 'Here are two options...',
      facts: { city: 'Whitefield' },
      escalation_reason: '',
    });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'What would it cost?',
    });

    // A lost fact comes back next turn; a lost approval card leaves a lead waiting on a person
    // who never learned they were needed.
    expect(mocks.sendApprovalCard).toHaveBeenCalledWith(
      expect.objectContaining({ approvalId: 'approval-9' }),
    );
  });

  it('opens a pending approval and pings realtime on "awaiting_approval"', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.AWAITING_APPROVAL,
      message: 'Here is a quote for you...',
      facts: { city: 'Pune' },
      escalation_reason: '',
    });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-2',
      inboundText: 'What is the price?',
    });

    expect(mocks.upsertPendingApproval).toHaveBeenCalledWith(
      expect.objectContaining({ draft: 'Here is a quote for you...', facts: { city: 'Pune' } }),
    );
    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
    expect(mocks.enqueueConversationChanged).toHaveBeenCalledWith(
      expect.objectContaining({ reason: REALTIME_REASONS.AI_PENDING }),
    );
  });

  it('turns automation off and logs why on "escalated"', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ESCALATED,
      message: '',
      facts: {},
      escalation_reason: 'Lead is angry, needs a human.',
    });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-3',
      inboundText: 'This is unacceptable!',
    });

    expect(mocks.updateAutomationState).toHaveBeenCalledWith(
      expect.objectContaining({
        aiAutomationEnabled: false,
        aiAutomationPausedReason: 'Lead is angry, needs a human.',
      }),
    );
  });

  it('rescores the lead with the facts the AI just learned', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'Which venue is it at?',
      facts: { event_date: '12 September 2026', city: 'Whitefield' },
    });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-4',
      inboundText: 'It is on 12 September in Whitefield',
    });

    // No second copy of the facts: they are on the conversation by now, and recomputeLeadScore
    // re-reads it. The `facts` workaround that used to be needed here is gone.
    expect(mocks.recomputeLeadScore).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId, conversationId: 'conv-1' }),
    );
    expect(mocks.recomputeLeadScore.mock.calls[0]![0]).not.toHaveProperty('facts');
  });

  it('alerts the owner as well as pausing on "escalated"', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ESCALATED,
      message: '',
      facts: {},
      escalation_reason: 'Lead is angry, needs a human.',
    });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-3',
      inboundText: 'This is unacceptable!',
    });

    expect(mocks.sendEscalationAlert).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'Lead is angry, needs a human.' }),
    );
  });

  it('never throws when ai-brain-service is unreachable', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.sendLeadMessage.mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(
      handleInboundMessageForAutomation({
        organizationId,
        conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
        inboundMessageId: 'msg-4',
        inboundText: 'how much for a sofa set?',
      }),
    ).resolves.toEqual({ status: 'retry', reason: 'ai_unavailable' });
  });

  it('never runs the brain on an Instagram thread, even with an owner instruction', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), channel: 'instagram', aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-ig',
      inboundText: 'price?',
      ownerInstruction: 'Offer the 10% discount.',
    });

    // Returned before any brain call, so no AI provider call and no credits.
    expect(mocks.classifyIntent).not.toHaveBeenCalled();
    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
    expect(mocks.findPendingApprovalForConversation).not.toHaveBeenCalled();
    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
  });
});

describe('handleInboundMessageForAutomation - media the AI cannot read', () => {
  const runWith = (params: Record<string, unknown>) =>
    handleInboundMessageForAutomation({
      organizationId,
      // aiIntent is what now gates the escalation: paging the owner is right for a thread that
      // has already asked about a shoot, and wrong for a stranger whose promo blast is images.
      conversation: { ...baseConversation(), aiAutomationEnabled: true, aiIntent: 'sales_lead' } as never,
      inboundMessageId: 'msg-media',
      ...params,
    } as never);

  beforeEach(() => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
  });

  it('escalates a voice note to the owner instead of asking the AI about an empty string', async () => {
    await runWith({ inboundText: '', messageType: 'audio', isVoiceNote: true });

    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
    expect(mocks.updateAutomationState).toHaveBeenCalledWith(
      expect.objectContaining({
        aiAutomationEnabled: false,
        aiAutomationPausedReason: expect.stringContaining('voice note'),
      }),
    );
    expect(mocks.sendEscalationAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        leadDisplayName: 'Jane Lead',
        reason: expect.stringContaining('voice note'),
      }),
    );
    expect(mocks.createActivity).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: ACTIVITY_EVENTS.AI_BRAIN_ESCALATED }),
    );
    expect(mocks.enqueueConversationChanged).toHaveBeenCalledWith(
      expect.objectContaining({ reason: REALTIME_REASONS.AI_PENDING }),
    );
  });

  it('escalates uncaptioned media, saying what kind arrived', async () => {
    await runWith({ inboundText: '', messageType: 'image', isVoiceNote: false });

    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
    expect(mocks.sendEscalationAlert).toHaveBeenCalledWith(
      expect.objectContaining({ reason: expect.stringContaining('📷 Photo') }),
    );
  });

  it('escalates an uncaptioned document too', async () => {
    await runWith({ inboundText: '   ', messageType: 'document', isVoiceNote: false });

    expect(mocks.sendEscalationAlert).toHaveBeenCalledWith(
      expect.objectContaining({ reason: expect.stringContaining('📎 Document') }),
    );
  });

  it('proceeds normally on a captioned image, using the caption', async () => {
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'Lovely venue! What date is the function?',
      facts: {},
      escalation_reason: '',
    });
    mocks.getOrCreateAiSystemUser.mockResolvedValue({ _id: 'ai-system-user' });

    await runWith({
      inboundText: 'This is the venue',
      messageType: 'image',
      isVoiceNote: false,
    });

    expect(mocks.sendLeadMessage).toHaveBeenCalledWith(
      conversationId,
      expect.objectContaining({ text: 'This is the venue' }),
    );
    expect(mocks.sendEscalationAlert).not.toHaveBeenCalled();
  });

  it('says nothing about an empty text message, and does not page the owner either', async () => {
    // THIS TEST USED TO ASSERT THE OPPOSITE, and that is how the production incident got
    // through code review: it required `sendLeadMessage` to be called for a TEXT message with
    // an empty body. The intent was benign - WhatsApp delivers protocol and reaction nodes that
    // resolve to TEXT with no body, and escalating those would page the owner about plumbing.
    // But a marketing `templateMessage` and a bot `listMessage` land in the same shape, because
    // the Baileys extractor cannot read their bodies either. So this assertion was a standing
    // instruction to hand the brain an empty string, which it answered with the studio's
    // introduction. Fifty times, after one reconnect replayed months of history.
    //
    // Both halves of the original intent still hold - no owner alert for invisible plumbing -
    // but the AI now says nothing at all.
    mocks.getOrCreateAiSystemUser.mockResolvedValue({ _id: 'ai-system-user' });

    await runWith({ inboundText: '', messageType: 'text', isVoiceNote: false });

    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
    expect(mocks.sendEscalationAlert).not.toHaveBeenCalled();
    expect(mocks.updateAutomationState).not.toHaveBeenCalled();
  });
});
describe('resolveApprovalForActor', () => {
  it('sends the message and resolves the approval on "sent"', async () => {
    mocks.loadVisibleConversationForActor.mockResolvedValue(baseConversation());
    mocks.findPendingApprovalForConversation.mockResolvedValue({ _id: 'approval-1' });
    mocks.sendOwnerDecision.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.SENT,
      message: 'Approved reply text',
      facts: {},
      escalation_reason: '',
    });
    mocks.resolveApproval.mockResolvedValue({ _id: 'approval-1', status: 'resolved' });

    const result = await resolveApprovalForActor({
      organizationId,
      conversationId,
      permissions: [],
      actor,
      verdict: AI_BRAIN_APPROVAL_RESOLUTIONS.APPROVE,
    });

    expect(mocks.enqueueOutboundMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        body: 'Approved reply text',
        idempotencyKey: 'ai-brain-approved:approval-1',
        // An owner-approved draft is still AI-authored, so it still waits for the quiet-hours
        // window to close rather than going out the moment the owner taps approve at 2 AM.
        authoredBy: MESSAGE_AUTHORS.AI,
      }),
    );
    expect(result.sent).toBe(true);
  });

  it('updates the same pending draft in place on an "edit"', async () => {
    mocks.loadVisibleConversationForActor.mockResolvedValue(baseConversation());
    mocks.findPendingApprovalForConversation.mockResolvedValue({ _id: 'approval-1' });
    mocks.sendOwnerDecision.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.AWAITING_APPROVAL,
      message: 'Revised reply text',
      facts: {},
      escalation_reason: '',
    });
    mocks.upsertPendingApproval.mockResolvedValue({ _id: 'approval-1', status: 'pending' });

    const result = await resolveApprovalForActor({
      organizationId,
      conversationId,
      permissions: [],
      actor,
      verdict: AI_BRAIN_APPROVAL_RESOLUTIONS.EDIT,
      instruction: 'make it shorter',
    });

    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
    expect(mocks.resolveApproval).not.toHaveBeenCalled();
    expect(result.sent).toBe(false);
  });

  it('throws AI_BRAIN_APPROVAL_NOT_FOUND when nothing is pending', async () => {
    mocks.loadVisibleConversationForActor.mockResolvedValue(baseConversation());
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);

    await expect(
      resolveApprovalForActor({
        organizationId,
        conversationId,
        permissions: [],
        actor,
        verdict: AI_BRAIN_APPROVAL_RESOLUTIONS.APPROVE,
      }),
    ).rejects.toThrow('AI_BRAIN_APPROVAL_NOT_FOUND');
  });
});

describe('setAutomationForActor', () => {
  /**
   * Decision 3: reopening a lead who said no.
   *
   * THIS IS THE ONLY PLACE A REJECTION IS EVER CLEARED, and the route that reaches it is behind
   * `ai.automation.manage` (see ai-brain.routes.ts). Everything else that turns automation back
   * on - an approval card resolved with resumeAutomation, an owner instruction typed in
   * self-chat, a later message from the lead - goes through different code and leaves the
   * sticky fact exactly where it was.
   */
  it('clears the rejection when a human turns automation back on', async () => {
    mocks.loadVisibleConversationForActor.mockResolvedValue(baseConversation());
    mocks.updateAutomationState.mockResolvedValue({ ...baseConversation(), aiAutomationEnabled: true });
    mocks.clearSalesRejection.mockResolvedValue({ ...baseConversation(), salesRejectedAt: null });

    await setAutomationForActor({
      organizationId,
      conversationId,
      permissions: [],
      actor,
      enabled: true,
    });

    expect(mocks.clearSalesRejection).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId, conversationId }),
    );
  });

  it('logs the reopen so there is a record of who did it', async () => {
    mocks.loadVisibleConversationForActor.mockResolvedValue(baseConversation());
    mocks.updateAutomationState.mockResolvedValue({ ...baseConversation(), aiAutomationEnabled: true });
    mocks.clearSalesRejection.mockResolvedValue({ ...baseConversation(), salesRejectedAt: null });

    await setAutomationForActor({
      organizationId,
      conversationId,
      permissions: [],
      actor,
      enabled: true,
    });

    expect(mocks.createActivity).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ai_brain.sales_rejection_cleared' }),
    );
  });

  it('TURNING AUTOMATION OFF NEVER CLEARS A REJECTION', async () => {
    // Otherwise off-then-on would be a way to launder a rejection away without anybody
    // deciding to reopen the lead.
    mocks.loadVisibleConversationForActor.mockResolvedValue(baseConversation());
    mocks.updateAutomationState.mockResolvedValue({ ...baseConversation(), aiAutomationEnabled: false });

    await setAutomationForActor({
      organizationId,
      conversationId,
      permissions: [],
      actor,
      enabled: false,
    });

    expect(mocks.clearSalesRejection).not.toHaveBeenCalled();
  });

  it('logs no reopen for an ordinary automation toggle', async () => {
    // clearSalesRejection returns null when the lead was not rejected - an ordinary toggle
    // must not produce a "lead reopened" row in the timeline.
    mocks.loadVisibleConversationForActor.mockResolvedValue(baseConversation());
    mocks.updateAutomationState.mockResolvedValue({ ...baseConversation(), aiAutomationEnabled: true });
    mocks.clearSalesRejection.mockResolvedValue(null);

    await setAutomationForActor({
      organizationId,
      conversationId,
      permissions: [],
      actor,
      enabled: true,
    });

    expect(mocks.createActivity).not.toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ai_brain.sales_rejection_cleared' }),
    );
  });

  it('does NOT clear the opt-out - reopening a deal is not consent to message them', async () => {
    // The existing precedence is left exactly as it was: opt-out outranks automation
    // everywhere. A lead who asked to stop being messaged made a request about contact, not a
    // sales decision.
    mocks.loadVisibleConversationForActor.mockResolvedValue(baseConversation());
    mocks.updateAutomationState.mockResolvedValue({ ...baseConversation(), aiAutomationEnabled: true });
    mocks.clearSalesRejection.mockResolvedValue({ ...baseConversation() });

    await setAutomationForActor({
      organizationId,
      conversationId,
      permissions: [],
      actor,
      enabled: true,
    });

    const written = mocks.updateAutomationState.mock.calls[0]?.[0] as Record<string, unknown>;

    expect(written).not.toHaveProperty('optedOutAt');
    const cleared = mocks.clearSalesRejection.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(cleared).not.toHaveProperty('optedOutAt');
  });

  it('flips the flag and logs it', async () => {
    mocks.loadVisibleConversationForActor.mockResolvedValue(baseConversation());
    mocks.updateAutomationState.mockResolvedValue({ ...baseConversation(), aiAutomationEnabled: true });

    await setAutomationForActor({
      organizationId,
      conversationId,
      permissions: [],
      actor,
      enabled: true,
    });

    expect(mocks.updateAutomationState).toHaveBeenCalledWith(
      expect.objectContaining({ aiAutomationEnabled: true, aiAutomationPausedReason: null }),
    );
    expect(mocks.createActivity).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: ACTIVITY_EVENTS.AI_BRAIN_AUTOMATION_TOGGLED }),
    );
  });
});

describe('checkOutcomeForActor', () => {
  it('moves the conversation to won and pings realtime', async () => {
    mocks.loadVisibleConversationForActor.mockResolvedValue(baseConversation());
    mocks.findMessagesByConversationCursor.mockResolvedValue([]);
    mocks.getOutcome.mockResolvedValue({ decision: 'won', message: '', reasoning: 'client confirmed booking' });

    const outcome = await checkOutcomeForActor({
      organizationId,
      conversationId,
      permissions: [],
      actor,
    });

    expect(outcome.decision).toBe('won');
    expect(mocks.updateStage).toHaveBeenCalledWith(
      expect.objectContaining({ stage: CONVERSATION_STAGES.WON }),
    );
    expect(mocks.enqueueConversationChanged).toHaveBeenCalledWith(
      expect.objectContaining({ reason: REALTIME_REASONS.STAGE }),
    );
  });
});

describe('handleInboundMessageForAutomation - the pipeline trace (stages 10-12)', () => {
  let lines: string[];
  let consoleLog: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    lines = [];
    envMock.WHATSAPP_TRACE_ENABLED = true;
    consoleLog = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      lines.push(String(line));
    });
  });

  afterEach(() => {
    envMock.WHATSAPP_TRACE_ENABLED = false;
    consoleLog.mockRestore();
  });

  const run = (conversation: Record<string, unknown> = {}) =>
    handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true, ...conversation } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'do you shoot house-warmings?',
      traceId: 'abcd1234',
    });

  it('names AI_BRAIN_ENABLED as the thing that stopped the message', async () => {
    envMock.AI_BRAIN_ENABLED = false;

    await run();

    envMock.AI_BRAIN_ENABLED = true;
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('10/13');
    expect(lines[0]).toContain('STOPPED');
    expect(lines[0]).toContain('AI_BRAIN_ENABLED is false');
  });

  it('quotes the pause reason when automation is off for this one conversation', async () => {
    await run({
      aiAutomationEnabled: false,
      aiAutomationPausedReason: 'You replied here, so the AI stepped back.',
    });

    expect(lines[0]).toContain('STOPPED');
    expect(lines[0]).toContain('You replied here');
  });

  it('says a draft is already waiting rather than going quiet', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue({ _id: 'approval-1' });

    await run();

    expect(lines.at(-1)).toContain('STOPPED');
    expect(lines.at(-1)).toContain('already waiting for your approval');
  });

  it('says the AI cannot hear a voice note, on the same line that pauses the conversation', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.updateAutomationState.mockResolvedValue(null);

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true, aiIntent: 'sales_lead' } as never,
      inboundMessageId: 'msg-1',
      inboundText: '',
      messageType: 'audio' as never,
      isVoiceNote: true,
      traceId: 'abcd1234',
    });

    expect(lines[0]).toContain('STOPPED');
    expect(lines[0]).toContain("can't listen to it");
  });

  it('reports the context it assembled and the decision the brain returned, with a latency', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.buildAiBrainContext.mockResolvedValue({
      requiredFields: ['event_date', 'city'],
      catalogText: '(none)',
      knowledgeText: '- Company: we shoot weddings',
      rulesText: '(none)',
      serviceBrief: '(none)',
      styleExamples: '(none)',
    });
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.AWAITING_APPROVAL,
      message: 'Happy to help - what date is it?',
      facts: {},
      escalation_reason: '',
    });
    mocks.upsertPendingApproval.mockResolvedValue(null);

    await run({ aiCategory: 'wedding', aiFacts: { city: 'Bangalore' } });

    const context = lines.find((line) => line.includes('11/13'));
    const decision = lines.find((line) => line.includes('12/13'));

    expect(context).toContain('category=wedding');
    expect(context).toContain('playbook=wedding');
    expect(context).toContain('facts=1');
    expect(context).toContain('knowledgeBase=found');
    expect(decision).toContain('decision=awaiting_approval');
    expect(decision).toMatch(/ms=\d+/);
  });

  it('prints the outbound correlation id on an "asked" decision, so the two halves join up', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'What city are you in?',
      facts: {},
      escalation_reason: '',
    });
    mocks.getOrCreateAiSystemUser.mockResolvedValue({ _id: 'ai-system-user' });

    await run();

    expect(lines.find((line) => line.includes('12/13'))).toContain(
      `outbound=${deriveTraceId('ai-brain-asked:msg-1')}`,
    );
  });

  it('reports a brain call that threw, with how long it burned first', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.sendLeadMessage.mockRejectedValue(new Error('brain unreachable'));

    await run();

    const failure = lines.find((line) => line.includes('FAILED'));
    expect(failure).toContain('12/13');
    expect(failure).toContain('brain unreachable');
    expect(failure).toMatch(/ms=\d+/);
  });

  it('uses the correlation id ingestion handed over, not one of its own', async () => {
    await run({ aiAutomationEnabled: false });

    expect(lines[0]).toContain('[wa abcd1234]');
  });

  it('writes nothing at all while WHATSAPP_TRACE_ENABLED is off', async () => {
    envMock.WHATSAPP_TRACE_ENABLED = false;

    await run({ aiAutomationEnabled: false });

    expect(lines).toHaveLength(0);
  });
});

// --------------------------------------------------------------------------
// The service-enquiry gate, as the brain applies it.
//
// ai-eligibility.test.ts covers the decision itself. What these cover is the consequence, and
// the consequence changed: a non-enquiry used to pause automation and ring the owner's phone.
// It must now do NEITHER, because a conversation that has been paused cannot answer the real
// enquiry that follows a minute later - which is exactly what happened in production when a
// "hi" and a bank alert silenced threads for good.
// --------------------------------------------------------------------------
describe('handleInboundMessageForAutomation - the service-enquiry gate', () => {
  const runWith = (inboundText: string) =>
    handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-gate',
      inboundText,
    } as never);

  beforeEach(() => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
  });

  it.each(['non_lead', 'unclear'])('says nothing at all when the verdict is %s', async (intent) => {
    mocks.classifyIntent.mockResolvedValue({ intent, confidence: 0.9, reason: 'because' });

    await runWith('Your membership has been renewed for October');

    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
  });

  it.each(['non_lead', 'unclear'])('leaves automation ON after a %s verdict', async (intent) => {
    mocks.classifyIntent.mockResolvedValue({ intent, confidence: 0.9, reason: 'because' });

    await runWith('Buy 2 formal pants and save 10%');

    // THE REGRESSION THAT MATTERS. Pausing here is what stopped the next real enquiry landing.
    expect(mocks.updateAutomationState).not.toHaveBeenCalled();
  });

  it('does not alert the owner about an ordinary non-lead', async () => {
    mocks.classifyIntent.mockResolvedValue({ intent: 'non_lead', confidence: 0.9, reason: '' });

    await runWith('Your OTP is 123456');

    // One of these per promo blast would train the owner to ignore the alerts that matter.
    expect(mocks.sendEscalationAlert).not.toHaveBeenCalled();
    expect(mocks.createActivity).not.toHaveBeenCalled();
  });

  it('creates no draft, no approval and no follow-up', async () => {
    mocks.classifyIntent.mockResolvedValue({ intent: 'non_lead', confidence: 0.9, reason: '' });

    await runWith('Join our webinar at 11 AM');

    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
  });

  it('still records the verdict, so the dashboard can show what it made of the thread', async () => {
    mocks.classifyIntent.mockResolvedValue({ intent: 'non_lead', confidence: 0.9, reason: '' });

    await runWith('Your invoice is ready');

    expect(mocks.setAiIntent).toHaveBeenCalledWith(
      expect.objectContaining({ intent: 'non_lead' }),
    );
  });

  it('answers a genuine enquiry', async () => {
    mocks.classifyIntent.mockResolvedValue({ intent: 'sales_lead', confidence: 0.95, reason: '' });
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'What date is the wedding?',
      facts: {},
      escalation_reason: '',
    });
    mocks.getOrCreateAiSystemUser.mockResolvedValue({ _id: 'ai-system-user' });

    await runWith('How much for wedding photography?');

    expect(mocks.sendLeadMessage).toHaveBeenCalled();
    expect(mocks.enqueueOutboundMessage).toHaveBeenCalled();
  });
});

describe('handleInboundMessageForAutomation - the gate fails closed', () => {
  const runWith = (inboundText: string) =>
    handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-closed',
      inboundText,
    } as never);

  beforeEach(() => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
  });

  it.each([
    ['the request times out', () => mocks.classifyIntent.mockRejectedValue(new Error('ETIMEDOUT'))],
    ['the service returns 500', () => mocks.classifyIntent.mockRejectedValue(new Error('AI_BRAIN_REQUEST_FAILED'))],
    ['the verdict is invented', () => mocks.classifyIntent.mockResolvedValue({ intent: 'probably' })],
    ['there is no verdict at all', () => mocks.classifyIntent.mockResolvedValue({})],
    ['the response is null', () => mocks.classifyIntent.mockResolvedValue(null)],
  ])('stays silent when %s', async (_label, arrange) => {
    arrange();

    await runWith('How much?');

    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
    // Silent, but still not paused: the next message deserves a working classifier.
    expect(mocks.updateAutomationState).not.toHaveBeenCalled();
  });

  it('does not brand the conversation when the classifier was simply unreachable', async () => {
    mocks.classifyIntent.mockRejectedValue(new Error('ETIMEDOUT'));

    await runWith('How much?');

    expect(mocks.setAiIntent).not.toHaveBeenCalled();
  });
});

// --------------------------------------------------------------------------
// The two bypasses that used to exist, and why only one of them survives.
// --------------------------------------------------------------------------
describe('handleInboundMessageForAutomation - what may skip the gate', () => {
  beforeEach(() => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
  });

  const runWith = (conversation: Record<string, unknown>, inboundText: string, ownerInstruction = '') =>
    handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true, ...conversation } as never,
      inboundMessageId: 'msg-bypass',
      inboundText,
      ownerInstruction,
    } as never);

  it('classifies a lead-source conversation like any other', async () => {
    // A lead source means the PERSON may be a customer. It says nothing about THIS message, and
    // a Meta lead whose number also carries their bank's alerts must not be answered for one.
    mocks.classifyIntent.mockResolvedValue({ intent: 'non_lead', confidence: 0.9, reason: '' });

    await runWith({ leadSourceId: 'src-1' }, 'Your subscription renewal is due');

    expect(mocks.classifyIntent).toHaveBeenCalled();
    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
  });

  it('classifies a human-added lead like any other', async () => {
    mocks.classifyIntent.mockResolvedValue({ intent: 'non_lead', confidence: 0.9, reason: '' });

    await runWith({ manualOutreachApprovedAt: new Date() }, 'Payment successful');

    expect(mocks.classifyIntent).toHaveBeenCalled();
    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
  });

  it('re-classifies a thread already known to be a sales lead', async () => {
    // Yesterday's enquiry is not a licence for today's invoice.
    mocks.classifyIntent.mockResolvedValue({ intent: 'non_lead', confidence: 0.9, reason: '' });

    await runWith({ aiIntent: 'sales_lead' }, 'Please share the renewal documents by Friday');

    expect(mocks.classifyIntent).toHaveBeenCalled();
    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
  });

  it('obeys an owner instruction without consulting the classifier', async () => {
    // The surviving bypass: a human, or the imported-lead greeting job, directing the AI. This
    // is what keeps auto-greet and "resume with an instruction" working - both arrive with an
    // empty inboundText and an instruction, and neither is a customer message.
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'Hi! Thanks for enquiring about the wedding package.',
      facts: {},
      escalation_reason: '',
    });
    mocks.getOrCreateAiSystemUser.mockResolvedValue({ _id: 'ai-system-user' });

    await runWith({ leadSourceId: 'src-1' }, '', 'Greet this imported lead from the wedding form.');

    expect(mocks.classifyIntent).not.toHaveBeenCalled();
    expect(mocks.sendLeadMessage).toHaveBeenCalled();
  });
});

// --------------------------------------------------------------------------
// The exact production sequence. Both halves have to hold or the fix is worthless: the first
// message must be ignored, and the second must still be answered.
// --------------------------------------------------------------------------
describe('handleInboundMessageForAutomation - ignored now, served later', () => {
  beforeEach(() => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.getOrCreateAiSystemUser.mockResolvedValue({ _id: 'ai-system-user' });
  });

  const run = (inboundText: string, id: string) =>
    handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: id,
      inboundText,
    } as never);

  it('ignores "Hi" and then answers "I need a wedding photographer for December"', async () => {
    mocks.classifyIntent.mockResolvedValue({ intent: 'unclear', confidence: 0.4, reason: '' });

    await run('Hi', 'msg-1');

    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
    expect(mocks.updateAutomationState).not.toHaveBeenCalled();

    mocks.classifyIntent.mockResolvedValue({ intent: 'sales_lead', confidence: 0.95, reason: '' });
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'Congratulations! Which date in December?',
      facts: {},
      escalation_reason: '',
    });

    await run('I need a wedding photographer for December', 'msg-2');

    expect(mocks.sendLeadMessage).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueOutboundMessage).toHaveBeenCalled();
  });

  it('ignores a renewal notice and then answers the enquiry that follows it', async () => {
    mocks.classifyIntent.mockResolvedValue({ intent: 'non_lead', confidence: 0.95, reason: '' });

    await run('Your subscription has been renewed', 'msg-3');

    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
    expect(mocks.updateAutomationState).not.toHaveBeenCalled();

    mocks.classifyIntent.mockResolvedValue({ intent: 'sales_lead', confidence: 0.95, reason: '' });
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'Happy to help - what date?',
      facts: {},
      escalation_reason: '',
    });

    await run('Actually I need a photographer for my wedding', 'msg-4');

    expect(mocks.sendLeadMessage).toHaveBeenCalledTimes(1);
  });
});

// --------------------------------------------------------------------------
// The owner's "new lead" ping now hangs off the verdict, not off arrival.
//
// Before: it fired in ingestion on the first inbound message, so the owner was told about
// `"Hi"` and - because the alert is a once-ever claim - heard nothing when the same person
// asked for a photographer a minute later. The ping was spent on the greeting.
//
// The trap in the fix is `respond` vs `reason`. Auto-greet and owner-resume both arrive with
// `respond: true` and reason OWNER_DIRECTED; alerting on `respond` would ping the owner about
// their own instruction, quoting an empty message.
// --------------------------------------------------------------------------
describe('handleInboundMessageForAutomation - the new-lead owner alert', () => {
  const runWith = (inboundText: string, extra: Record<string, unknown> = {}) => {
    const onServiceEnquiry = vi.fn(async () => undefined);

    return {
      onServiceEnquiry,
      run: () =>
        handleInboundMessageForAutomation({
          organizationId,
          conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
          inboundMessageId: 'msg-alert',
          inboundText,
          onServiceEnquiry,
          ...extra,
        } as never),
    };
  };

  beforeEach(() => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.getOrCreateAiSystemUser.mockResolvedValue({ _id: 'ai-system-user' });
  });

  it('alerts the owner when the turn is a genuine enquiry', async () => {
    mocks.classifyIntent.mockResolvedValue({ intent: 'sales_lead', confidence: 0.95, reason: '' });
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'What date?',
      facts: {},
      escalation_reason: '',
    });
    const h = runWith('we need a website for our company');

    await h.run();

    expect(h.onServiceEnquiry).toHaveBeenCalledTimes(1);
  });

  it('answers using the recent inbox transcript even when notifying the owner fails', async () => {
    mocks.classifyIntent.mockResolvedValue({ intent: 'sales_lead', confidence: 0.95, reason: '' });
    mocks.findMessagesByConversationCursor.mockResolvedValueOnce([
      { direction: 'in', body: 'Yes, that works' },
      { direction: 'out', body: 'Is Saturday at 2 pm suitable?' },
    ]);
    mocks.sendLeadMessage.mockResolvedValueOnce({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'Which venue should we use?',
      facts: {},
      escalation_reason: '',
    });
    await runWith('Yes, that works', {
      onServiceEnquiry: async () => { throw new Error('Notification unavailable'); },
    }).run();

    expect(mocks.sendLeadMessage).toHaveBeenCalledWith('conv-1', expect.objectContaining({
      recentTranscript: [
        { role: 'us', text: 'Is Saturday at 2 pm suitable?' },
        { role: 'lead', text: 'Yes, that works' },
      ],
    }));
    expect(mocks.enqueueOutboundMessage).toHaveBeenCalledWith(expect.objectContaining({
      body: 'Which venue should we use?',
    }));
  });

  it.each([
    ['a bare greeting', 'Hi', 'deterministic'],
    ['an invoice', 'Your invoice is ready', 'non_lead'],
    ['an ambiguous line', 'How much?', 'unclear'],
  ])('stays quiet about %s', async (_label, text, kind) => {
    if (kind !== 'deterministic') {
      mocks.classifyIntent.mockResolvedValue({ intent: kind, confidence: 0.9, reason: '' });
    }
    const h = runWith(text);

    await h.run();

    // The exact complaint: no `🔔 New lead: … "Hi"` for something the AI itself ignored.
    expect(h.onServiceEnquiry).not.toHaveBeenCalled();
  });

  it('stays quiet when there is no readable text at all', async () => {
    const h = runWith('');

    await h.run();

    expect(h.onServiceEnquiry).not.toHaveBeenCalled();
    expect(mocks.classifyIntent).not.toHaveBeenCalled();
  });

  it('stays quiet when the classifier is unreachable', async () => {
    mocks.classifyIntent.mockRejectedValue(new Error('ETIMEDOUT'));
    const h = runWith('we need a website');

    await h.run();

    expect(h.onServiceEnquiry).not.toHaveBeenCalled();
  });

  it('does NOT alert on an owner-directed turn, even though it responds', async () => {
    // Auto-greet for an imported lead, and the owner resuming a paused conversation, both land
    // here. respond is true and the intent reads sales_lead - but nobody new has arrived, and
    // the message body is empty, so the owner would get `🔔 New lead: … "(no text)"`.
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'Hi! Thanks for enquiring.',
      facts: {},
      escalation_reason: '',
    });
    const h = runWith('', { ownerInstruction: 'Greet this imported lead from the wedding form.' });

    await h.run();

    expect(mocks.sendLeadMessage).toHaveBeenCalled();
    expect(h.onServiceEnquiry).not.toHaveBeenCalled();
  });

  it('survives a caller that did not supply a callback', async () => {
    // Auto-greet and owner-resume call handleInboundMessageForAutomation directly.
    mocks.classifyIntent.mockResolvedValue({ intent: 'sales_lead', confidence: 0.95, reason: '' });
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'What date?',
      facts: {},
      escalation_reason: '',
    });

    await expect(
      handleInboundMessageForAutomation({
        organizationId,
        conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
        inboundMessageId: 'msg-no-cb',
        inboundText: 'we need a video for our brand',
      } as never),
    ).resolves.toEqual({ status: 'replied', reason: 'replied' });
  });

  it('alerts once for a whole burst, not once per message', async () => {
    mocks.classifyIntent.mockResolvedValue({ intent: 'sales_lead', confidence: 0.95, reason: '' });
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'What date?',
      facts: {},
      escalation_reason: '',
    });
    const h = runWith('hi we need a website for our company can you help?', {
      inboundMessageCount: 4,
    });

    await h.run();

    // The burst is one turn, so it is one gate call and therefore one ping.
    expect(h.onServiceEnquiry).toHaveBeenCalledTimes(1);
  });
});

describe('THE SCENARIO: a lead conversation is not re-interviewed on every message', () => {
  /**
   * The thread this is modelled on, from production:
   *
   *   1. lead  - "I'm looking for a wedding shoot, are you available on 15 and 16 Oct?"
   *   2. AI    - "Yes, we do wedding shoots... photography, or videography as well?"
   *   3. lead  - "Message be after 5 min so I can get back to you"   <- silence
   *
   * Message 3 is not a service enquiry when read on its own, so the classifier returned
   * something other than sales_lead and the AI said nothing in the middle of its own
   * qualification. The customer sees a business that asked a question and then stopped
   * listening.
   */
  const confirmed = () => ({
    ...baseConversation(),
    aiAutomationEnabled: true,
    leadQualificationStatus: 'confirmed',
  });

  // vi.clearAllMocks() resets call records but NOT implementations, so a resolved value set by
  // an earlier test in this file leaks into this block. Pinned explicitly: an unresolved
  // approval makes the service return before it reaches anything asserted here.
  beforeEach(() => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
  });


  it('answers a follow-up the classifier would have called unclear', async () => {
    mocks.classifyIntent.mockResolvedValue({ intent: 'unclear', confidence: 0.3, reason: '' });
    mocks.sendLeadMessage.mockResolvedValue({
      status: 'asked',
      message: 'No problem - I will wait to hear from you.',
      facts: {},
    });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: confirmed() as never,
      inboundMessageId: 'msg-3',
      inboundText: 'I will confirm the details tomorrow',
    });

    expect(mocks.sendLeadMessage).toHaveBeenCalled();
  });

  it('does not spend an LLM call re-classifying a confirmed lead', async () => {
    mocks.sendLeadMessage.mockResolvedValue({ status: 'asked', message: 'Sure.', facts: {} });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: confirmed() as never,
      inboundMessageId: 'msg-4',
      inboundText: 'can you recommend me the best package',
    });

    expect(mocks.classifyIntent).not.toHaveBeenCalled();
  });

  it('still classifies a conversation that has never been qualified', async () => {
    mocks.classifyIntent.mockResolvedValue({ intent: 'unclear', confidence: 0.3, reason: '' });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'I will confirm the details tomorrow',
    });

    // A stranger saying this is still a stranger. The gate must not have loosened for them.
    expect(mocks.classifyIntent).toHaveBeenCalledTimes(1);
    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
  });

  it('treats a legacy conversation with no qualification field as unknown', async () => {
    mocks.classifyIntent.mockResolvedValue({ intent: 'unclear', confidence: 0.3, reason: '' });

    // Every conversation that predates this field loads without it. The safe reading is
    // "not established" - gated exactly as it was before the field existed - rather than
    // treating a long history of messages as proof of anything.
    const legacy = { ...baseConversation(), aiAutomationEnabled: true };
    expect('leadQualificationStatus' in legacy).toBe(false);

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: legacy as never,
      inboundMessageId: 'msg-1',
      inboundText: 'not sure yet, will see',
    });

    expect(mocks.classifyIntent).toHaveBeenCalledTimes(1);
    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
  });

  it('confirmation does not override manual takeover', async () => {
    await handleInboundMessageForAutomation({
      organizationId,
      conversation: {
        ...confirmed(),
        aiAutomationEnabled: false,
        aiAutomationPausedReason: 'owner took over',
      } as never,
      inboundMessageId: 'msg-5',
      inboundText: 'can you recommend me the best package',
    });

    // "Confirmed" means this is a known lead, NOT that the AI must speak. The owner holding the
    // conversation outranks it, and nothing here resets that.
    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
    expect(mocks.classifyIntent).not.toHaveBeenCalled();
  });

  it('confirmation does not override a pending approval', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue({ _id: 'approval-1' });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: confirmed() as never,
      inboundMessageId: 'msg-6',
      inboundText: 'any update',
    });

    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
  });

  it('confirmation does not make an empty message answerable', async () => {
    await handleInboundMessageForAutomation({
      organizationId,
      conversation: confirmed() as never,
      inboundMessageId: 'msg-7',
      inboundText: '',
    });

    // The incident guard. A template or list message in a confirmed thread still has no body,
    // and handing the brain an empty string is what produced fifty cold introductions.
    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
  });
});

describe('recording a definite non-lead on the conversation', () => {
  // vi.clearAllMocks() resets call records but NOT implementations, so a resolved value set by
  // an earlier test in this file leaks into this block. Pinned explicitly: an unresolved
  // approval makes the service return before it reaches anything asserted here.
  beforeEach(() => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
  });

  it('records a rejection when the classifier is sure', async () => {
    mocks.classifyIntent.mockResolvedValue({ intent: 'non_lead', confidence: 0.95, reason: '' });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-1',
      // Plain text that reaches the MODEL. A bill or an OTP would be caught by the
      // deterministic filter first, which returns before any classifier verdict exists - so
      // there would be nothing to record, and this test would be asserting the wrong layer.
      inboundText: 'is this the right number for raju',
    });

    expect(mocks.rejectLeadQualification).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId }),
    );
  });

  it('does NOT record a rejection on an unclear verdict', async () => {
    mocks.classifyIntent.mockResolvedValue({ intent: 'unclear', confidence: 0.3, reason: '' });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'hmm',
    });

    // `unclear` is the answer the classifier is TOLD to prefer. One of them must never brand a
    // conversation, or the safe answer becomes the permanent one.
    expect(mocks.rejectLeadQualification).not.toHaveBeenCalled();
  });

  it('does not let a failed rejection write stop the silence standing', async () => {
    mocks.classifyIntent.mockResolvedValue({ intent: 'non_lead', confidence: 0.95, reason: '' });
    mocks.rejectLeadQualification.mockRejectedValue(new Error('mongo down'));

    await expect(
      handleInboundMessageForAutomation({
        organizationId,
        conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
        inboundMessageId: 'msg-1',
        inboundText: 'Your OTP is 123456',
      }),
    ).resolves.toEqual({ status: 'skipped', reason: 'deterministic_non_lead' });

    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
  });
});

describe('conversations older than the qualification field', () => {
  beforeEach(() => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.sendLeadMessage.mockResolvedValue({ status: 'asked', message: 'Sure.', facts: {} });
  });

  /** A thread from before `leadQualificationStatus` existed: no such field on the document. */
  const legacy = (overrides: Record<string, unknown> = {}) => ({
    ...baseConversation(),
    aiAutomationEnabled: true,
    aiIntent: 'sales_lead',
    ...overrides,
  });

  it('adopts a legacy thread that already had an AI reply delivered', async () => {
    mocks.hasDeliveredAiReply.mockResolvedValue(true);

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: legacy() as never,
      inboundMessageId: 'msg-1',
      inboundText: 'yes',
    });

    expect(mocks.confirmLeadQualification).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'legacy_delivered_reply' }),
    );
    // And it is treated as established immediately, on this same message - otherwise the fix
    // would always be one message late.
    expect(mocks.classifyIntent).not.toHaveBeenCalled();
    expect(mocks.sendLeadMessage).toHaveBeenCalled();
  });

  it('does NOT adopt a thread that only has messages', async () => {
    mocks.hasDeliveredAiReply.mockResolvedValue(false);
    mocks.classifyIntent.mockResolvedValue({ intent: 'unclear', confidence: 0.3, reason: '' });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: legacy() as never,
      inboundMessageId: 'msg-1',
      inboundText: 'not sure yet, will see',
    });

    // Having a history proves somebody talked. It does not prove the BUSINESS engaged them as a
    // lead, which is the only thing that qualifies a conversation.
    expect(mocks.confirmLeadQualification).not.toHaveBeenCalled();
    expect(mocks.classifyIntent).toHaveBeenCalledTimes(1);
  });

  it('does not even look when the thread was never classified as a lead', async () => {
    await handleInboundMessageForAutomation({
      organizationId,
      conversation: legacy({ aiIntent: 'unknown' }) as never,
      inboundMessageId: 'msg-1',
      inboundText: 'hello',
    });

    // Keeps the query off the hot path. aiIntent is already in memory; the lookup is not.
    expect(mocks.hasDeliveredAiReply).not.toHaveBeenCalled();
  });

  it('never revives a REJECTED conversation', async () => {
    mocks.hasDeliveredAiReply.mockResolvedValue(true);
    mocks.classifyIntent.mockResolvedValue({ intent: 'non_lead', confidence: 0.9, reason: '' });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: legacy({ leadQualificationStatus: 'rejected' }) as never,
      inboundMessageId: 'msg-1',
      inboundText: 'ok',
    });

    // Adoption is for `unknown` only. A rejected thread adopting itself would be the one way an
    // old non-lead could let itself back in through the side door.
    expect(mocks.hasDeliveredAiReply).not.toHaveBeenCalled();
    expect(mocks.confirmLeadQualification).not.toHaveBeenCalled();
  });

  it('is not consulted again once the thread is confirmed', async () => {
    await handleInboundMessageForAutomation({
      organizationId,
      conversation: legacy({ leadQualificationStatus: 'confirmed' }) as never,
      inboundMessageId: 'msg-1',
      inboundText: 'yes',
    });

    expect(mocks.hasDeliveredAiReply).not.toHaveBeenCalled();
  });

  it('fails CLOSED when the lookup throws', async () => {
    mocks.hasDeliveredAiReply.mockRejectedValue(new Error('mongo down'));
    mocks.classifyIntent.mockResolvedValue({ intent: 'unclear', confidence: 0.3, reason: '' });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: legacy() as never,
      inboundMessageId: 'msg-1',
      inboundText: 'I will confirm the details tomorrow',
    });

    // A query that did not run is not evidence. Costs one classifier call on one message; the
    // next inbound tries again. (It is still answered: the enquiry on this thread was already open.)
    expect(mocks.confirmLeadQualification).not.toHaveBeenCalled();
    expect(mocks.classifyIntent).toHaveBeenCalledTimes(1);
  });
});

describe('THE SEVEN-MESSAGE SCENARIO, end to end', () => {
  beforeEach(() => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.sendLeadMessage.mockResolvedValue({
      status: 'asked',
      message: 'Happy to help - photography, or videography as well?',
      facts: {},
    });
  });

  it('qualifies once, then handles every later message in context', async () => {
    // 1. The opening enquiry, on a conversation nobody has classified yet.
    mocks.classifyIntent.mockResolvedValue({ intent: 'sales_lead', confidence: 0.9, reason: '' });

    const fresh = { ...baseConversation(), aiAutomationEnabled: true };

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: fresh as never,
      inboundMessageId: 'msg-1',
      inboundText: 'Hi, I am looking for wedding shoots. Are you available?',
    });

    expect(mocks.classifyIntent).toHaveBeenCalledTimes(1);
    expect(mocks.sendLeadMessage).toHaveBeenCalledTimes(1);

    // 2. The reply is DELIVERED, and that is what confirms the conversation - proven in
    //    outbound-delivery.service.test.ts, which owns that transition. From here the thread
    //    carries the confirmed status.
    //
    // 3. The owner then answers by hand. Nothing about that changes the qualification.
    const confirmed = {
      ...baseConversation(),
      aiAutomationEnabled: true,
      leadQualificationStatus: 'confirmed',
      stage: CONVERSATION_STAGES.CONTACTED,
    };

    // The classifier is now set to the WORST case: it would reject every one of the messages
    // below if it were asked. The point of the rest of this test is that it never is.
    mocks.classifyIntent.mockResolvedValue({ intent: 'non_lead', confidence: 0.9, reason: '' });
    mocks.classifyIntent.mockClear();
    mocks.sendLeadMessage.mockClear();

    // 4-7. The follow-ups, including the two bare acknowledgements that used to end the thread.
    const followUps = [
      'I will confirm the details tomorrow',
      'Can you recommend me the best?',
      'Yes.',
      'Okay, please do.',
    ];

    for (const [index, text] of followUps.entries()) {
      await handleInboundMessageForAutomation({
        organizationId,
        conversation: confirmed as never,
        inboundMessageId: `msg-${index + 4}`,
        inboundText: text,
      });
    }

    // Every one reached the AI pipeline, which has the transcript and can read them in context.
    expect(mocks.sendLeadMessage).toHaveBeenCalledTimes(followUps.length);
    // And not one of them cost a qualification call.
    expect(mocks.classifyIntent).not.toHaveBeenCalled();
    // The thread was never re-qualified or written off along the way.
    expect(mocks.rejectLeadQualification).not.toHaveBeenCalled();
  });

  it('protects the same confirmed thread from a forwarded OTP', async () => {
    const confirmed = {
      ...baseConversation(),
      aiAutomationEnabled: true,
      leadQualificationStatus: 'confirmed',
    };

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: confirmed as never,
      inboundMessageId: 'msg-8',
      inboundText: 'Your OTP is 445566. Do not share it with anyone.',
    });

    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
  });
});

describe('acknowledging a commitment takes the ordinary path, not a shortcut', () => {
  /**
   * The reply to "I'll confirm tomorrow" is written by the sales agent like any other reply.
   * What these pin is that nothing about it is special-cased on the way out - because the
   * tempting shortcut, sending a canned "sure, take your time" straight to WhatsApp, would
   * bypass approval, quiet hours, the allowlist, the outbound queue and the retry logic in one
   * go. The prompt change that produces the wording lives in ai-brain-service and is covered by
   * tests/test_commitment_acknowledgement.py.
   */
  const confirmed = () => ({
    ...baseConversation(),
    aiAutomationEnabled: true,
    leadQualificationStatus: 'confirmed',
  });

  const acknowledgement = 'Sure, take your time. We will look out for it tomorrow.';

  beforeEach(() => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.sendLeadMessage.mockResolvedValue({
      status: 'asked',
      message: acknowledgement,
      facts: {},
    });
  });

  it.each([
    ['a timed confirmation', 'I will confirm the details tomorrow at 10 AM'],
    ['a promise to send something', 'I will send you the details tonight'],
    ['a family discussion', 'Let me discuss this with my family and get back to you'],
    ['a partner check', 'I will check with my partner and let you know'],
    ['a date confirmation', 'I will confirm the date tomorrow'],
  ])('QUEUES the reply to %s rather than sending it', async (_label, text) => {
    await handleInboundMessageForAutomation({
      organizationId,
      conversation: confirmed() as never,
      inboundMessageId: 'msg-ack',
      inboundText: text,
    });

    // Queued, with the AI recorded as its author. Everything downstream - quiet hours, the
    // allowlist, retries, and the lead-qualification confirmation itself - keys off that.
    expect(mocks.enqueueOutboundMessage).toHaveBeenCalledWith(
      expect.objectContaining({ body: acknowledgement, authoredBy: 'ai' }),
    );
  });

  it('carries an idempotency key derived from the inbound message', async () => {
    await handleInboundMessageForAutomation({
      organizationId,
      conversation: confirmed() as never,
      inboundMessageId: 'msg-ack-7',
      inboundText: 'I will confirm the details tomorrow at 10 AM',
    });

    // Duplicate protection. A webhook replay of the same inbound message produces the same key,
    // so the second one cannot become a second acknowledgement.
    expect(mocks.enqueueOutboundMessage).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'ai-brain-asked:msg-ack-7' }),
    );
  });

  it('does not acknowledge while the owner has taken over', async () => {
    await handleInboundMessageForAutomation({
      organizationId,
      conversation: {
        ...confirmed(),
        aiAutomationEnabled: false,
        aiAutomationPausedReason: 'owner took over',
      } as never,
      inboundMessageId: 'msg-ack',
      inboundText: 'I will confirm the details tomorrow at 10 AM',
    });

    // The owner is already typing to this person. A cheerful "take your time" landing underneath
    // their message is worse than silence.
    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
  });

  it('does not acknowledge a second time while a draft is awaiting approval', async () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue({ _id: 'approval-1' });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: confirmed() as never,
      inboundMessageId: 'msg-ack-2',
      inboundText: 'I will confirm the details tomorrow at 10 AM',
    });

    // An existing reply already addresses this thread and is waiting on a human. Drafting a
    // second one underneath it is how a lead gets two answers to one message.
    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
  });

  it('still answers an ordinary service question normally', async () => {
    mocks.sendLeadMessage.mockResolvedValue({
      status: 'asked',
      message: 'We do - which date is the wedding?',
      facts: {},
    });

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: confirmed() as never,
      inboundMessageId: 'msg-q',
      inboundText: 'Do you cover destination weddings?',
    });

    // The acknowledgement work must not have made every reply an acknowledgement.
    expect(mocks.enqueueOutboundMessage).toHaveBeenCalledWith(
      expect.objectContaining({ body: 'We do - which date is the wedding?' }),
    );
  });

  it('queueing is not delivery - nothing is confirmed by drafting alone', async () => {
    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-ack-3',
      inboundText: 'I will confirm the details tomorrow at 10 AM',
    });

    // The generation/queue/deliver distinction, asserted from this side too: the only thing that
    // may mark a conversation confirmed is a successful send, which happens in
    // outbound-delivery.service.ts and is tested there.
    expect(mocks.confirmLeadQualification).not.toHaveBeenCalled();
  });
});

/**
 * What the agent is FOR, as distinct from whether it may speak.
 *
 * `aiAutomationEnabled` is the existing switch and already carries escalation, handover, the
 * owner typing from their own handset and opt-outs. `aiMode` answers a different question, and
 * the ORDER of the two gates is the safety property worth pinning: a conversation has to pass
 * both, so adding modes can only ever make the agent quieter than it is today. If a mode could
 * ever let a message through that `aiAutomationEnabled: false` had blocked, every existing
 * pause in the system would have quietly become advisory.
 *
 * The post-booking directive is rebuilt EVERY turn rather than stored, which is what makes it
 * safe to carry on a channel the prompt documents as applying to one reply. A test that only
 * checked the first message would pass against an implementation that silences itself on the
 * second - and the second message after a booking is exactly where a stray sales pitch lands.
 */
describe('aiMode', () => {
  const ready = () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.getOrCreateAiSystemUser.mockResolvedValue({ _id: 'ai-system-user' });
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'Thanks for booking!',
      facts: {},
      escalation_reason: '',
    });
  };

  it('SENDS NOTHING when the mode is off', async () => {
    ready();

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: {
        ...baseConversation(),
        aiAutomationEnabled: true,
        aiMode: 'off',
      } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'hi',
    });

    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
  });

  it('STILL RESPECTS the existing pause even in post-booking mode', async () => {
    // The ordering property. A mode must never be able to override a pause.
    ready();

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: {
        ...baseConversation(),
        aiAutomationEnabled: false,
        aiMode: 'post_booking',
      } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'hi',
    });

    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
  });

  it('carries the post-booking directive, which FORBIDS SELLING', async () => {
    ready();

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: {
        ...baseConversation(),
        aiAutomationEnabled: true,
        aiMode: 'post_booking',
      } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'what time are you arriving?',
    });

    const instruction = mocks.sendLeadMessage.mock.calls[0]?.[1]?.ownerInstruction ?? '';

    expect(instruction).toMatch(/ALREADY BOOKED/);
    expect(instruction).toMatch(/not selling anything/);
    expect(instruction).toMatch(/INVENT NOTHING/);
  });

  it('REBUILDS THE DIRECTIVE ON A LATER TURN, not just the first', async () => {
    ready();

    const conversation = {
      ...baseConversation(),
      aiAutomationEnabled: true,
      aiMode: 'post_booking',
    } as never;

    await handleInboundMessageForAutomation({
      organizationId,
      conversation,
      inboundMessageId: 'msg-1',
      inboundText: 'first',
    });
    await handleInboundMessageForAutomation({
      organizationId,
      conversation,
      inboundMessageId: 'msg-2',
      inboundText: 'second',
    });

    const second = mocks.sendLeadMessage.mock.calls[1]?.[1]?.ownerInstruction ?? '';

    expect(second).toMatch(/ALREADY BOOKED/);
  });

  it('sends NO post-booking directive on an ordinary qualifying conversation', async () => {
    ready();

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: {
        ...baseConversation(),
        aiAutomationEnabled: true,
        aiMode: 'qualifying',
      } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'hi',
    });

    const instruction = mocks.sendLeadMessage.mock.calls[0]?.[1]?.ownerInstruction ?? '';

    expect(instruction).not.toMatch(/ALREADY BOOKED/);
  });
});

describe('handleInboundMessageForAutomation - WhatsApp locked', () => {
  const ready = () => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.getOrCreateAiSystemUser.mockResolvedValue({ _id: 'ai-system-user' });
    mocks.sendLeadMessage.mockResolvedValue({
      status: AI_BRAIN_RESULT_STATUSES.ASKED,
      message: 'What city are you in?',
      facts: {},
      escalation_reason: '',
    });
  };

  it('returns before any AI action opens when WhatsApp is locked', async () => {
    ready();
    const { runWithAiAction } = await import('./ai-action-context.js');
    const featureEnabled = vi.fn().mockResolvedValue(false);

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'Hi, I need photos',
      featureEnabled,
    });

    expect(featureEnabled).toHaveBeenCalledWith(organizationId, 'whatsapp');
    expect(runWithAiAction).not.toHaveBeenCalled();
    expect(mocks.classifyIntent).not.toHaveBeenCalled();
    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
  });

  it('uses the real resolver by default, and fails closed when it throws', async () => {
    ready();
    featureAccessMock.workspaceFeatureEnabled.mockRejectedValue(new Error('mongo down'));

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'Hi',
    });

    expect(featureAccessMock.workspaceFeatureEnabled).toHaveBeenCalledWith(organizationId, 'whatsapp');
    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
  });

  it('also holds an owner-instruction resume while WhatsApp is locked', async () => {
    ready();

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'owner-msg-1',
      inboundText: '',
      ownerInstruction: 'Offer the 10% discount.',
      featureEnabled: vi.fn().mockResolvedValue(false),
    });

    expect(mocks.sendLeadMessage).not.toHaveBeenCalled();
  });

  it('still answers when WhatsApp is on', async () => {
    ready();
    const { runWithAiAction } = await import('./ai-action-context.js');

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'Hi, I need photos',
      featureEnabled: vi.fn().mockResolvedValue(true),
    });

    expect(runWithAiAction).toHaveBeenCalledTimes(1);
    expect(mocks.sendLeadMessage).toHaveBeenCalledTimes(1);
  });

  it('treats a FEATURE_LOCKED refusal from the brain proxy as a pause, not a fault', async () => {
    ready();
    const { logger } = await import('../../config/logger.js');
    mocks.sendLeadMessage.mockRejectedValue(
      Object.assign(new Error('ai-brain-service returned 403'), {
        status: 403,
        body: { error: { code: 'FEATURE_LOCKED', message: 'locked' } },
      }),
    );

    await handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-1',
      inboundText: 'Hi, I need photos',
    });

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'FEATURE_LOCKED' }),
      expect.any(String),
    );
    expect(logger.error).not.toHaveBeenCalled();
    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// SAYING HELLO BACK, and how a turn reports what became of it.
// ---------------------------------------------------------------------------

describe('answering a greeting', () => {
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  const customerSaid = (body: string, minutes = 0, _id = 'msg-1') => ({
    _id,
    direction: 'in',
    body,
    status: 'received',
    sentAt: minutesAgo(minutes),
  });
  const weSaid = (body: string, minutes: number, overrides: Record<string, unknown> = {}) => ({
    _id: `ours-${minutes}`,
    direction: 'out',
    body,
    status: 'delivered',
    authoredBy: 'ai',
    idempotencyKey: `ai-brain-asked:${minutes}`,
    sentAt: minutesAgo(minutes),
    ...overrides,
  });
  const say = (inboundText: string, overrides: Record<string, unknown> = {}, extra = {}) =>
    handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true, ...overrides } as never,
      inboundMessageId: 'msg-1',
      inboundText,
      ...extra,
    });

  beforeEach(() => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.enqueueOutboundMessage.mockResolvedValue({ created: true });
    mocks.getOrCreateAiSystemUser.mockResolvedValue({ _id: 'ai-system-user' });
  });

  it('welcomes a new customer in the name of THIS business, from its own knowledge', async () => {
    mocks.buildAiBrainContext.mockResolvedValue({
      requiredFields: [],
      knowledgeText: 'We fit modular kitchens in Mysuru.',
      rulesText: 'Always be formal.',
      styleExamples: 'Namaskara!',
    });
    mocks.findMessagesByConversationCursor.mockResolvedValue([customerSaid('Hi')]);

    await expect(say('Hi')).resolves.toEqual({ status: 'replied', reason: 'greeted' });

    expect(mocks.getGreeting).toHaveBeenCalledWith(
      'conv-1',
      expect.objectContaining({
        text: 'Hi',
        returning: false,
        businessName: 'Greenfield Interiors',
        knowledgeText: 'We fit modular kitchens in Mysuru.',
        rulesText: 'Always be formal.',
        styleExamples: 'Namaskara!',
      }),
    );
    expect(mocks.enqueueOutboundMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        body: 'Hi! How can I help you today?',
        idempotencyKey: 'ai-greeting:msg-1',
        authoredBy: MESSAGE_AUTHORS.AI,
      }),
    );
  });

  it('leaves them unqualified: no stage move, no lead alert, no facts, no classifier', async () => {
    const onServiceEnquiry = vi.fn();
    await say('👋', {}, { onServiceEnquiry });

    expect(mocks.getGreeting).toHaveBeenCalled();
    expect(mocks.classifyIntent).not.toHaveBeenCalled();
    expect(mocks.updateStage).not.toHaveBeenCalled();
    expect(mocks.setAiIntent).not.toHaveBeenCalled();
    expect(mocks.confirmLeadQualification).not.toHaveBeenCalled();
    expect(mocks.mergeConversationAiContext).not.toHaveBeenCalled();
    expect(onServiceEnquiry).not.toHaveBeenCalled();
  });

  it('greets a returning customer as one, with the conversation to continue from', async () => {
    mocks.findMessagesByConversationCursor.mockResolvedValue([
      customerSaid('Hi'),
      weSaid('We are open on Sunday.', 60 * 24 * 10),
      customerSaid('Are you open on Sunday?', 60 * 24 * 10 + 5, 'msg-0'),
    ]);

    await say('Hi');

    expect(mocks.getGreeting).toHaveBeenCalledWith(
      'conv-1',
      expect.objectContaining({
        returning: true,
        transcript: [
          { role: 'lead', text: 'Are you open on Sunday?' },
          { role: 'us', text: 'We are open on Sunday.' },
          { role: 'lead', text: 'Hi' },
        ],
      }),
    );
  });

  it('picks the earlier enquiry back up instead of welcoming a known lead', async () => {
    mocks.sendLeadMessage.mockResolvedValue({ status: 'asked', message: 'Have you fixed the venue?', facts: {} });

    await expect(
      say('Hi', { leadQualificationStatus: 'confirmed', aiFacts: { event_type: 'Wedding' } }),
    ).resolves.toEqual({ status: 'replied', reason: 'replied' });

    expect(mocks.getGreeting).not.toHaveBeenCalled();
    expect(mocks.sendLeadMessage).toHaveBeenCalledWith(
      'conv-1',
      expect.objectContaining({ facts: { event_type: 'Wedding' } }),
    );
  });

  it('does not welcome them twice', async () => {
    mocks.findMessagesByConversationCursor.mockResolvedValue([
      customerSaid('Hello'),
      weSaid('Hi! How can I help you today?', 5, { idempotencyKey: 'ai-greeting:msg-0' }),
    ]);

    await expect(say('Hello')).resolves.toEqual({
      status: 'skipped',
      reason: 'greeting_already_answered',
    });
    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
  });

  it('says it again when the first welcome never reached them', async () => {
    mocks.findMessagesByConversationCursor.mockResolvedValue([
      customerSaid('Hello'),
      weSaid('Hi! How can I help you today?', 1, {
        idempotencyKey: 'ai-greeting:msg-0',
        status: 'failed_permanent',
      }),
    ]);

    await expect(say('Hello')).resolves.toEqual({ status: 'replied', reason: 'greeted' });
  });

  it('drops the welcome when a colleague has said hello by the time it is ready', async () => {
    await expect(say('Hi', {}, { hasStaffReplied: async () => true })).resolves.toEqual({
      status: 'skipped',
      reason: 'answered_by_staff',
    });
    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
  });

  it('drops the welcome when they have written more by the time it is ready', async () => {
    await expect(say('Hi', {}, { isStillLatest: async () => false })).resolves.toEqual({
      status: 'skipped',
      reason: 'overtaken',
    });
    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['the AI is switched off here', { aiAutomationEnabled: false }, { status: 'waiting', reason: 'automation_off' }],
    ['a colleague marked it theirs', { aiMode: 'off' }, { status: 'waiting', reason: 'ai_mode_off' }],
  ])('says nothing when %s', async (_label, overrides, outcome) => {
    await expect(say('Hi', overrides)).resolves.toEqual(outcome);
    expect(mocks.getGreeting).not.toHaveBeenCalled();
  });

  it('says nothing, and charges nothing, when the plan has no WhatsApp', async () => {
    featureAccessMock.workspaceFeatureEnabled.mockResolvedValue(false);

    await expect(say('Hi')).resolves.toEqual({ status: 'skipped', reason: 'whatsapp_locked' });
    expect(mocks.getGreeting).not.toHaveBeenCalled();
  });
});

describe('a turn the AI could not finish', () => {
  const ask = (inboundText = 'How much for a sofa set?', extra = {}) =>
    handleInboundMessageForAutomation({
      organizationId,
      conversation: { ...baseConversation(), aiAutomationEnabled: true } as never,
      inboundMessageId: 'msg-1',
      inboundText,
      ...extra,
    });

  beforeEach(() => {
    mocks.findPendingApprovalForConversation.mockResolvedValue(null);
    mocks.enqueueOutboundMessage.mockResolvedValue({ created: true });
  });

  it.each([
    ['a timeout', new Error('aborted'), 'retry'],
    ['a 503', Object.assign(new Error(), { statusCode: 503 }), 'retry'],
    ['a rate limit', Object.assign(new Error(), { statusCode: 429 }), 'retry'],
    ['an AI service still on the last release', Object.assign(new Error(), { statusCode: 404 }), 'retry'],
    ['a request the service rejects', Object.assign(new Error(), { statusCode: 422 }), 'failed'],
  ])('asks for another attempt only when one could help: %s', async (_label, error, status) => {
    mocks.sendLeadMessage.mockRejectedValue(error);
    await expect(ask()).resolves.toMatchObject({ status });

    mocks.classifyIntent.mockRejectedValue(error);
    await expect(ask()).resolves.toEqual({ status, reason: 'classifier_unavailable' });
    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
  });

  it('writes nothing when a newer message arrived while the reply was being drafted', async () => {
    mocks.sendLeadMessage.mockResolvedValue({ status: 'asked', message: 'Which size?', facts: { room: 'hall' } });

    await expect(ask(undefined, { isStillLatest: async () => false })).resolves.toEqual({
      status: 'skipped',
      reason: 'overtaken',
    });
    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
    expect(mocks.updateStage).not.toHaveBeenCalled();
  });

  it('writes nothing when a colleague answered while the reply was being drafted', async () => {
    mocks.sendLeadMessage.mockResolvedValue({ status: 'asked', message: 'Which size?', facts: { room: 'hall' } });

    await expect(ask(undefined, { hasStaffReplied: async () => true })).resolves.toEqual({
      status: 'skipped',
      reason: 'answered_by_staff',
    });
    expect(mocks.enqueueOutboundMessage).not.toHaveBeenCalled();
    expect(mocks.updateStage).not.toHaveBeenCalled();
  });
});
