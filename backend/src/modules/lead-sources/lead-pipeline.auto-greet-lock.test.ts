/**
 * Scheduling checkpoint for automatic greetings: an imported lead on a source with the greeting
 * switched on gets one booked only while the workspace has Follow-ups (`ai_followups`). A locked
 * workspace still imports the lead and alerts the owner; it just books nothing that could fire
 * later. Everything is injected, so nothing here touches a database.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../config/env.js', () => ({
  env: { NODE_ENV: 'test', LOG_LEVEL: 'silent', WHATSAPP_TEST_ALLOWED_NUMBERS: '' },
}));

const { createLeadPipeline } = await import('./lead-pipeline.service.js');

type LeadSourceArg = Parameters<ReturnType<typeof createLeadPipeline>['importLead']>[0]['leadSource'];
type LeadArg = Parameters<ReturnType<typeof createLeadPipeline>['importLead']>[0]['lead'];
type PipelineOptions = Parameters<typeof createLeadPipeline>[0];

const ORG_ID = '65b0f0f0f0f0f0f0f0f0f0f1';
const ACCOUNT_ID = '65b0f0f0f0f0f0f0f0f0f0f0';

const leadSource = {
  _id: '65b0f0f0f0f0f0f0f0f0f0f2',
  organizationId: ORG_ID,
  whatsappAccountId: ACCOUNT_ID,
  name: 'Wedding enquiries',
  defaultCountryCode: '91',
  aiContextEnabled: false,
  autoGreetEnabled: true,
  importFromTime: new Date(0),
} as unknown as LeadSourceArg;

const lead = {
  externalId: 'row-1',
  submittedAt: new Date('2026-01-01T00:00:00.000Z'),
  displayName: 'Riya',
  fullName: 'Riya',
  phone: '918183003081',
  email: null,
  customFields: [],
  canonicalFacts: {},
  category: 'unknown',
  raw: {},
} as unknown as LeadArg;

const buildHarness = (entitled: boolean) => {
  const scheduleAutoGreet = vi.fn(async () => null);
  const featureEnabled = vi.fn(async () => entitled);
  const sendNewLeadAlert = vi.fn(async () => undefined);

  const pipeline = createLeadPipeline({
    config: { WHATSAPP_TEST_ALLOWED_NUMBERS: '', LEAD_IMPORT_MAX_ROWS_PER_TICK: 200, LEAD_AUTO_GREET_DELAY_MS: 300000 },
    contactRepository: {
      findOrCreateContactByProviderKey: vi.fn(async () => ({
        contact: { _id: 'contact-1', leadId: 'L-0001', displayName: 'Riya' },
        created: true,
      })),
      attachContactPhoneIfMissing: vi.fn(async () => null),
      attachContactEmailIfMissing: vi.fn(async () => null),
    },
    conversationRepository: {
      upsertConversationForContact: vi.fn(async () => ({
        _id: 'conversation-1',
        whatsappAccountId: ACCOUNT_ID,
        displayName: 'Riya',
        assignedTo: null,
      })),
      touchConversation: vi.fn(async () => null),
      mergeConversationAiContext: vi.fn(async () => null),
    },
    leadSubmissionRepository: {
      createLeadSubmission: vi.fn(async () => ({})),
      findImportedExternalIds: vi.fn(async () => new Set<string>()),
      countLeadSubmissionsForConversation: vi.fn(async () => 0),
    },
    createActivity: vi.fn(async () => ({})),
    sendNewLeadAlert,
    scheduleAutoGreet,
    featureEnabled,
    recomputeLeadScore: vi.fn(async () => undefined),
    publishEvent: vi.fn(async () => undefined),
    computeContactProviderKeyFromPhone: vi.fn((phone: unknown) => `key:${String(phone)}`),
    normalizePhoneNumber: vi.fn((phone: unknown) => String(phone ?? '').replace(/\D/g, '') || null),
    logger: { warn: vi.fn(), error: vi.fn() },
  } as unknown as PipelineOptions);

  return { pipeline, scheduleAutoGreet, featureEnabled, sendNewLeadAlert };
};

describe('lead import: automatic greeting and the Follow-ups entitlement', () => {
  it('books the greeting while Follow-ups is on', async () => {
    const h = buildHarness(true);

    expect(await h.pipeline.importLead({ leadSource, lead })).toBe('imported');

    expect(h.featureEnabled).toHaveBeenCalledWith(ORG_ID, 'ai_followups');
    expect(h.scheduleAutoGreet).toHaveBeenCalledTimes(1);
  });

  it('imports and alerts, but books nothing, while Follow-ups is locked', async () => {
    const h = buildHarness(false);

    expect(await h.pipeline.importLead({ leadSource, lead })).toBe('imported');

    expect(h.sendNewLeadAlert).toHaveBeenCalledTimes(1);
    expect(h.scheduleAutoGreet).not.toHaveBeenCalled();
  });
});
