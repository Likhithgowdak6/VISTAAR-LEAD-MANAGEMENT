/**
 * Node's old direct-provider "Draft a reply" route is retired: it must answer 410 without ever
 * reaching an AI provider, so calling Node's port directly cannot run AI outside crm-api's credit
 * and usage controls.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../middleware/auth.middleware.js', () => ({
  requireAuthContext: (req: { auth?: unknown }) => {
    if (!req.auth) throw Object.assign(new Error('Authentication is required.'), { statusCode: 401 });
    return req.auth;
  },
}));

const providerCall = vi.fn();
vi.mock('./ai-provider.instance.js', () => ({ getAiProvider: () => ({ generateReplyDraft: providerCall }) }));
vi.mock('./ai-draft.service.js', () => ({ recordDraftOutcomeForActor: vi.fn() }));

const { generateAiDraft } = await import('./ai-draft.controller.js');

const run = async (req: Record<string, unknown>) => {
  const next = vi.fn();
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  await generateAiDraft(req as never, res as never, next);
  return { next, res };
};

describe('retired Node ai-draft route', () => {
  it('answers 410 AI_DRAFT_ROUTE_RETIRED and never calls a provider', async () => {
    const { next, res } = await run({
      auth: { organization: { _id: 'o1' }, user: { _id: 'u1' }, permissions: [] },
      params: { conversationId: '64b000000000000000000001' },
    });

    const error = next.mock.calls[0]?.[0] as { statusCode: number; code: string };
    expect(error.statusCode).toBe(410);
    expect(error.code).toBe('AI_DRAFT_ROUTE_RETIRED');
    expect(res.status).not.toHaveBeenCalled();
    expect(providerCall).not.toHaveBeenCalled();
  });

  it('still requires a signed-in caller', async () => {
    const { next } = await run({ params: {} });

    expect((next.mock.calls[0]?.[0] as { statusCode: number }).statusCode).toBe(401);
    expect(providerCall).not.toHaveBeenCalled();
  });
});
