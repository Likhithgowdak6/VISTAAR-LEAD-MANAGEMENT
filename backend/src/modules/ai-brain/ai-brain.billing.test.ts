/**
 * With AI credits on, every brain request goes through crm-api's billing proxy, carrying the
 * workspace and the action key from the context the inbound pipeline opened. `fetch` is stubbed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config/env.js', () => ({
  env: {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    AI_BRAIN_ENABLED: true,
    AI_BRAIN_SERVICE_URL: 'http://ai-brain:8000',
    AI_BRAIN_SERVICE_KEY: 'brain-key',
    AI_BRAIN_REQUEST_TIMEOUT_MS: 5000,
    AI_BILLING_VIA_CRM_API: true,
    CRM_API_URL: 'http://127.0.0.1:5002/',
    WHATSAPP_GATEWAY_SERVICE_KEY: 'gateway-key',
  },
}));

vi.mock('../organizations/workspace-subscription.service.js', () => ({
  reserveWorkspaceAiRequest: vi.fn().mockResolvedValue(undefined),
}));

const { AiBrainRequestError, getSummary } = await import('./ai-brain.client.js');
const { reserveWorkspaceAiRequest } = await import('../organizations/workspace-subscription.service.js');
const { aiPauseCode, runWithAiAction } = await import('./ai-action-context.js');

const jsonResponse = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: () => Promise.resolve(JSON.stringify(body)),
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('brain requests through the billing proxy', () => {
  it('posts to crm-api with the workspace, action key and trigger from the action context', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ headline: 'ok' }));
    vi.stubGlobal('fetch', fetchMock);

    await runWithAiAction(
      { organizationId: '64b000000000000000000001', actionKey: 'inbound:c1:m1', trigger: 'automation' },
      () => getSummary('c1', { facts: {}, transcript: [] }),
    );

    const [url, init] = fetchMock.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(url).toBe('http://127.0.0.1:5002/internal/v1/ai-brain/v1/conversations/c1/summary');
    expect(init.headers).toMatchObject({
      'X-Service-Key': 'gateway-key',
      'X-AI-Organization': '64b000000000000000000001',
      'X-AI-Action-Key': 'inbound:c1:m1',
      'X-AI-Trigger': 'automation',
      'X-AI-Timeout-Ms': '5000',
    });
  });

  it('sends no action key outside an action, so crm-api treats it as its own action', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ headline: 'ok' }));
    vi.stubGlobal('fetch', fetchMock);

    await getSummary('c2', { facts: {}, transcript: [] });

    const [, init] = fetchMock.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(init.headers['X-AI-Action-Key']).toBeUndefined();
  });

  it('recognises a paused workspace from the proxy answer', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(
      { error: { code: 'AI_CREDITS_EXHAUSTED', message: 'out of credits' } }, 402,
    )));

    const failure = await getSummary('c3', { facts: {}, transcript: [] }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AiBrainRequestError);
    expect(aiPauseCode(failure)).toBe('AI_CREDITS_EXHAUSTED');
    expect(aiPauseCode(new AiBrainRequestError('boom', 500, { detail: 'x' }))).toBeNull();
  });

  it('leaves the monthly AI request to crm-api, which counts it only once credits or a key are confirmed', async () => {
    vi.mocked(reserveWorkspaceAiRequest).mockClear();
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(
      { error: { code: 'AI_CREDITS_EXHAUSTED', message: 'out of credits' } }, 402,
    ));
    vi.stubGlobal('fetch', fetchMock);

    await getSummary('c4', { facts: {}, transcript: [] }).catch(() => undefined);

    expect(reserveWorkspaceAiRequest).not.toHaveBeenCalled();
    const [, init] = fetchMock.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(init.headers['X-AI-Count-Request']).toBe('1');
  });
});
