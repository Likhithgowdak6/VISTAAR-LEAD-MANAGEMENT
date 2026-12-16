import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../../config/env.js', () => ({ env: {
  WHATSAPP_CLOUD_ENABLED: true, META_APP_ID: '12345678', META_APP_SECRET: 'platform-secret',
  WHATSAPP_CLOUD_WEBHOOK_VERIFY_TOKEN: 'verify', WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID: '87654321',
  WHATSAPP_EMBEDDED_SIGNUP_CALLBACK_URL: '',
  FRONTEND_ORIGIN: ['https://localhost', 'http://localhost:5173', 'https://crm.example.test'],
} }));
vi.mock('../../../config/redis.js', () => ({ getRedisClient: vi.fn() }));
vi.mock('../../../config/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock('./cloud-credentials.service.js', () => ({
  encryptCloudAccessTokenForStorage: vi.fn(), decryptCloudAccessTokenFromStorage: vi.fn(),
}));
import { env } from '../../../config/env.js';
import { logger } from '../../../config/logger.js';
import { createEmbeddedSignupSessions } from './embedded-signup.service.js';
import {
  buildSignupAuthorizeUrl, discoverSignupAssets, exchangeSignupCode, registerSignupPhone,
  signupCallbackUrl, signupConfiguration,
} from './embedded-signup.client.js';

const scope = { organizationId: 'tenant-1', actorId: 'admin-1', accountId: 'account-1' };
const token = 'business-token-at-least-twenty-characters';

const memoryStore = () => {
  const values = new Map<string, string>();
  const store = {
    set: vi.fn(async (key: string, value: string, options: { EX: number; NX?: true }) => {
      if (options.NX && values.has(key)) return null;
      values.set(key, value); return 'OK';
    }),
    get: vi.fn(async (key: string) => values.get(key) ?? null),
    getDel: vi.fn(async (key: string) => { const value = values.get(key); values.delete(key); return value ?? null; }),
    del: vi.fn(async (key: string) => values.delete(key)),
  };
  return { values, store };
};
const seal = (value: string) => ({ ciphertext: Buffer.from(value).toString('base64').split('').reverse().join('') });
const unseal = (envelope: { ciphertext: string }) => Buffer.from(envelope.ciphertext.split('').reverse().join(''), 'base64').toString();
const harness = () => {
  const { values, store } = memoryStore();
  const encrypt = vi.fn(seal);
  const sessions = createEmbeddedSignupSessions({ store: () => store, encrypt: encrypt as never, decrypt: unseal as never });
  return { sessions, values, store, encrypt };
};

describe('single-use, tenant-bound signup sessions', () => {
  it('binds a state to one attempt and consumes it exactly once', async () => {
    const h = harness();
    const { state, attemptId } = await h.sessions.start(scope, { pin: '123456', platform: 'web' });
    expect(state).toMatch(/^[a-f0-9]{64}$/);
    expect(attemptId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    for (const key of h.values.keys()) expect(key).not.toContain(state);
    expect(JSON.stringify([...h.values])).not.toContain('123456');
    const record = await h.sessions.takeState(state);
    expect(record).toMatchObject({ ...scope, attemptId, platform: 'web' });
    expect(h.sessions.openPin(record!)).toBe('123456');
    expect(await h.sessions.takeState(state)).toBeNull();
    expect(await h.sessions.getAttempt(scope, attemptId)).toEqual({ status: 'waiting' });
  });

  it('ignores malformed or unknown states without touching the store', async () => {
    const h = harness();
    expect(await h.sessions.takeState('not-a-state')).toBeNull();
    expect(await h.sessions.takeState(['a'.repeat(64)])).toBeNull();
    expect(h.store.getDel).not.toHaveBeenCalled();
    expect(await h.sessions.takeState('c'.repeat(64))).toBeNull();
  });

  it.each(['organizationId', 'actorId', 'accountId'] as const)('hides an attempt from a different %s', async (field) => {
    const h = harness();
    const { attemptId } = await h.sessions.start(scope, { pin: '123456', platform: 'web' });
    expect(await h.sessions.getAttempt({ ...scope, [field]: 'other' }, attemptId)).toBeNull();
    await h.sessions.saveSecret(scope, attemptId, { token, pin: '123456', candidates: [] });
    expect(await h.sessions.takeSecret({ ...scope, [field]: 'other' }, attemptId)).toBeNull();
    expect(await h.sessions.takeSecret(scope, attemptId)).toMatchObject({ token, pin: '123456' });
  });

  it('keeps the token and PIN encrypted and lets only one completion claim them', async () => {
    const h = harness();
    const { attemptId } = await h.sessions.start(scope, { pin: '654321', platform: 'android' });
    await h.sessions.saveSecret(scope, attemptId, { token, pin: '654321', candidates: [] });
    expect(JSON.stringify([...h.values])).not.toContain(token);
    expect(JSON.stringify([...h.values])).not.toContain('654321');
    const results = await Promise.all([h.sessions.takeSecret(scope, attemptId), h.sessions.takeSecret(scope, attemptId)]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('rejects malformed attempt ids and never falls back to process memory', async () => {
    const h = harness();
    await expect(h.sessions.getAttempt(scope, '../../etc')).rejects.toMatchObject({ code: 'META_SIGNUP_SESSION_EXPIRED' });
    h.store.set.mockRejectedValueOnce(new Error('Redis unavailable'));
    await expect(h.sessions.start(scope, { pin: '123456', platform: 'web' })).rejects.toThrow('Redis unavailable');
  });

  it('stores nothing when encryption fails', async () => {
    const h = harness();
    h.encrypt.mockReturnValueOnce(null as never);
    await expect(h.sessions.start(scope, { pin: '123456', platform: 'web' })).rejects.toThrow('encrypt');
    expect(h.values.size).toBe(0);
  });
});

describe('the fixed redirect URI', () => {
  it('derives the callback from the first public HTTPS origin, and an explicit value wins', () => {
    expect(signupCallbackUrl()).toBe('https://crm.example.test/api/v1/whatsapp-accounts/signup/callback');
    const previous = env.WHATSAPP_EMBEDDED_SIGNUP_CALLBACK_URL;
    env.WHATSAPP_EMBEDDED_SIGNUP_CALLBACK_URL = 'https://app.example.test/api/v1/whatsapp-accounts/signup/callback';
    try {
      expect(signupCallbackUrl()).toBe('https://app.example.test/api/v1/whatsapp-accounts/signup/callback');
    } finally { env.WHATSAPP_EMBEDDED_SIGNUP_CALLBACK_URL = previous; }
  });

  it('is unavailable without a public callback', () => {
    const previous = env.FRONTEND_ORIGIN;
    (env as { FRONTEND_ORIGIN: string[] }).FRONTEND_ORIGIN = ['https://localhost'];
    try { expect(signupConfiguration().available).toBe(false); } finally { (env as { FRONTEND_ORIGIN: string[] }).FRONTEND_ORIGIN = previous; }
  });

  it('launches the Login for Business dialog with the Embedded Signup configuration and no secret', () => {
    const url = new URL(buildSignupAuthorizeUrl('d'.repeat(64)));
    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v27.0/dialog/oauth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: '12345678', redirect_uri: 'https://crm.example.test/api/v1/whatsapp-accounts/signup/callback',
      state: 'd'.repeat(64), config_id: '87654321', response_type: 'code',
      override_default_response_type: 'true', extras: '{"setup":{}}',
    });
    expect(url.toString()).not.toContain('platform-secret');
  });

  it('exchanges with exactly the same redirect URI', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => Response.json({ access_token: token }));
    expect(await exchangeSignupCode('short-lived-code', fetchFn)).toBe(token);
    const exchange = new URL(fetchFn.mock.calls[0]![0] as string);
    const dialog = new URL(buildSignupAuthorizeUrl('d'.repeat(64)));
    expect(exchange.searchParams.get('redirect_uri')).toBe(dialog.searchParams.get('redirect_uri'));
    expect(exchange.searchParams.get('code')).toBe('short-lived-code');
    expect(fetchFn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) }));
  });
});

describe('Graph failures are logged by stage, code, subcode and trace only', () => {
  beforeEach(() => vi.clearAllMocks());
  it('records a 36008 redirect mismatch without the code, token or secret', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => Response.json({ error: {
      message: 'Error validating verification code. Please make sure your redirect_uri is identical', code: 100,
      error_subcode: 36008, fbtrace_id: 'Atrace_123456', } }, { status: 400, headers: { 'x-fb-trace-id': 'Hdr/Trace+1=' } }));
    await expect(exchangeSignupCode('secret-code-value', fetchFn)).rejects.toMatchObject({ code: 'META_SIGNUP_REDIRECT_MISMATCH', statusCode: 502 });
    expect(logger.warn).toHaveBeenCalledWith({ stage: 'exchange', graphStatus: 400, graphCode: 100, graphSubcode: 36008,
      graphFailure: 'redirect_uri', graphTraceId: 'Hdr/Trace+1=' }, expect.any(String));
    const logged = JSON.stringify(vi.mocked(logger.warn).mock.calls);
    for (const secret of ['secret-code-value', 'platform-secret', token]) expect(logged).not.toContain(secret);
  });
  it('falls back to the body trace id and ignores malformed ones', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => Response.json({ error: { message: 'Invalid OAuth access token', code: 190, fbtrace_id: 'bad trace!' } }, { status: 400 }));
    await expect(registerSignupPhone('123456789', token, '123456', fetchFn)).rejects.toMatchObject({ code: 'META_SIGNUP_REQUEST_FAILED' });
    expect(vi.mocked(logger.warn).mock.calls[0]![0]).toMatchObject({ stage: 'register', graphCode: 190, graphTraceId: undefined });
  });
});

describe('asset discovery is limited to what this authorization granted', () => {
  const debugBody = (data: Record<string, unknown>) => Response.json({ data: { is_valid: true, app_id: '12345678', ...data } });
  it('reads granted Business Accounts from debug_token and lists their numbers with the new token', async () => {
    const fetchFn = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(debugBody({ granular_scopes: [
        { scope: 'whatsapp_business_messaging', target_ids: ['555555555'] },
        { scope: 'whatsapp_business_management', target_ids: ['111111111', '111111111', 'junk'] },
      ] }))
      .mockResolvedValueOnce(Response.json({ data: [
        { id: '222222222', display_phone_number: '+91 98000 00001', verified_name: 'Saffron Gardens' },
        { id: 'not-an-id' },
      ] }));
    expect(await discoverSignupAssets(token, fetchFn)).toEqual([
      { wabaId: '111111111', phoneNumberId: '222222222', displayPhoneNumber: '+91 98000 00001', verifiedName: 'Saffron Gardens' },
    ]);
    const [debugUrl, debugInit] = fetchFn.mock.calls[0]!;
    expect(String(debugUrl)).not.toContain('platform-secret');
    expect((debugInit?.headers as Record<string, string>).Authorization).toBe('Bearer 12345678|platform-secret');
    expect(String(fetchFn.mock.calls[1]![0])).toContain('/111111111/phone_numbers');
    expect((fetchFn.mock.calls[1]![1]?.headers as Record<string, string>).Authorization).toBe(`Bearer ${token}`);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
  it.each([
    ['an invalid token', { is_valid: false }],
    ['a token for another app', { app_id: '999' }],
  ])('refuses %s', async (_label, data) => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(debugBody({ ...data, granular_scopes: [] }));
    await expect(discoverSignupAssets(token, fetchFn)).rejects.toMatchObject({ code: 'META_SIGNUP_TOKEN_INVALID' });
  });
  it('returns nothing when no Business Account was granted', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(debugBody({ granular_scopes: [{ scope: 'business_management' }] }));
    expect(await discoverSignupAssets(token, fetchFn)).toEqual([]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe('number registration', () => {
  it('posts the PIN in the body, never the URL, and requires Meta to confirm', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => Response.json({ success: true }));
    await registerSignupPhone('123456789', token, '123456', fetchFn);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(String(url)).toBe('https://graph.facebook.com/v27.0/123456789/register');
    expect(JSON.parse(String(init?.body))).toEqual({ messaging_product: 'whatsapp', pin: '123456' });
    const refused = vi.fn<typeof fetch>(async () => Response.json({ success: false }));
    await expect(registerSignupPhone('123456789', token, '123456', refused)).rejects.toMatchObject({ code: 'META_SIGNUP_REGISTRATION_FAILED' });
    await expect(registerSignupPhone('123456789', token, '12345', fetchFn)).rejects.toMatchObject({ statusCode: 400 });
  });
});
