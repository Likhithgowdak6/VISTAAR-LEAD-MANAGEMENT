import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../config/env.js', () => ({ env: {
  NODE_ENV: 'test', LOG_LEVEL: 'silent', WHATSAPP_CLOUD_ENABLED: true, META_APP_ID: '12345678',
  META_APP_SECRET: 'platform-secret', WHATSAPP_CLOUD_WEBHOOK_VERIFY_TOKEN: 'verify',
  WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID: '87654321', WHATSAPP_EMBEDDED_SIGNUP_CALLBACK_URL: '',
  FRONTEND_ORIGIN: ['https://crm.example.test'],
} }));
vi.mock('../../config/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock('../../config/redis.js', () => ({ getRedisClient: vi.fn() }));
vi.mock('./whatsapp-account.controller.js', () => ({ mapAccountError: (error: unknown) => { throw error; } }));
vi.mock('./whatsapp-account.service.js', () => ({ connectCloudAccountForActor: vi.fn() }));
vi.mock('./whatsapp-account.repository.js', () => ({ findAccountById: vi.fn() }));
vi.mock('../users/user.repository.js', () => ({ findUserById: vi.fn() }));
vi.mock('../organizations/organization.repository.js', () => ({ findOrganizationById: vi.fn() }));
vi.mock('../whatsapp/cloud/cloud-credentials.service.js', () => ({
  encryptCloudAccessTokenForStorage: (value: string) => ({ ciphertext: Buffer.from(value).toString('base64').split('').reverse().join('') }),
  decryptCloudAccessTokenFromStorage: (envelope: { ciphertext: string }) =>
    Buffer.from(envelope.ciphertext.split('').reverse().join(''), 'base64').toString(),
}));
import { createHttpError } from '../../utils/http-error.js';
import { createEmbeddedSignupSessions } from '../whatsapp/cloud/embedded-signup.service.js';
import { createSignupFlow, type SignupFlowDeps } from './embedded-signup.flow.js';

const scope = { organizationId: 'org-1', actorId: 'admin-1', accountId: 'acc-1' };
const token = 'business-token-at-least-twenty-characters';
const first = { wabaId: '111111111', phoneNumberId: '222222222', displayPhoneNumber: '+91 98000 00001', verifiedName: 'Saffron Gardens' };
const second = { wabaId: '111111111', phoneNumberId: '333333333', displayPhoneNumber: '+91 98000 00002', verifiedName: 'Saffron Gardens' };
const actor = { _id: 'admin-1' } as never;

const setup = (overrides: Partial<SignupFlowDeps> = {}) => {
  const values = new Map<string, string>();
  const store = {
    set: vi.fn(async (key: string, value: string, options: { NX?: true }) => {
      if (options.NX && values.has(key)) return null; values.set(key, value); return 'OK';
    }),
    get: vi.fn(async (key: string) => values.get(key) ?? null),
    getDel: vi.fn(async (key: string) => { const value = values.get(key); values.delete(key); return value ?? null; }),
    del: vi.fn(async (key: string) => values.delete(key)),
  };
  const sessions = createEmbeddedSignupSessions({ store: () => store });
  const deps = {
    sessions,
    exchange: vi.fn(async () => token),
    discover: vi.fn(async () => [first]),
    connect: vi.fn(async () => ({ id: 'acc-1', cloud: { displayPhoneNumber: first.displayPhoneNumber, verifiedName: first.verifiedName } })),
    authorize: vi.fn(async () => ({ organization: { _id: 'org-1' }, actor })),
    ...overrides,
  };
  const flow = createSignupFlow(deps as unknown as SignupFlowDeps);
  const begin = (platform: 'web' | 'android' = 'web') => sessions.start(scope, { pin: '123456', platform });
  return { flow, deps, values, begin };
};

describe('callback: one eligible number connects', () => {
  it('exchanges, verifies, subscribes, registers and reports Connected', async () => {
    const s = setup();
    const { state, attemptId } = await s.begin();
    const outcome = await s.flow.handleCallback({ state, code: 'meta-code' });
    expect(outcome).toEqual({ platform: 'web', attemptId, accountId: 'acc-1', origin: 'https://crm.example.test' });
    expect(s.deps.exchange).toHaveBeenCalledWith('meta-code');
    expect(s.deps.connect).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: 'org-1', accountId: 'acc-1', accessToken: token,
      phoneNumberId: first.phoneNumberId, wabaId: first.wabaId, registrationPin: '123456',
    }));
    expect(await s.flow.status(scope, attemptId)).toEqual({ status: 'connected', candidates: [first] });
    expect(JSON.stringify([...s.values])).not.toContain(token);
    expect(JSON.stringify([...s.values])).not.toContain('123456');
  });

  it('reports the Android platform so the browser gets a return-to-app page', async () => {
    const s = setup();
    const { state } = await s.begin('android');
    expect((await s.flow.handleCallback({ state, code: 'meta-code' })).platform).toBe('android');
  });
});

describe('callback: replay and duplicates', () => {
  it('processes a state once; a replayed callback does nothing', async () => {
    const s = setup();
    const { state } = await s.begin();
    await s.flow.handleCallback({ state, code: 'meta-code' });
    const replay = await s.flow.handleCallback({ state, code: 'meta-code' });
    expect(replay.attemptId).toBeNull();
    expect(s.deps.exchange).toHaveBeenCalledTimes(1);
    expect(s.deps.connect).toHaveBeenCalledTimes(1);
  });

  it('runs one exchange when two callbacks arrive together', async () => {
    const s = setup();
    const { state } = await s.begin();
    await Promise.all([s.flow.handleCallback({ state, code: 'a' }), s.flow.handleCallback({ state, code: 'a' })]);
    expect(s.deps.exchange).toHaveBeenCalledTimes(1);
  });

  it('treats an unknown or expired state as expired without calling Meta', async () => {
    const s = setup();
    expect(await s.flow.handleCallback({ state: 'e'.repeat(64), code: 'x' })).toMatchObject({ attemptId: null });
    expect(await s.flow.handleCallback({ code: 'x' })).toMatchObject({ attemptId: null });
    expect(s.deps.exchange).not.toHaveBeenCalled();
  });
});

describe('callback: authorization and cancellation', () => {
  it('re-checks authority and stops before exchanging when it was revoked', async () => {
    const s = setup({ authorize: vi.fn(async () => null) });
    const { state, attemptId } = await s.begin();
    await s.flow.handleCallback({ state, code: 'meta-code' });
    expect(s.deps.exchange).not.toHaveBeenCalled();
    expect(await s.flow.status(scope, attemptId)).toMatchObject({ status: 'failed', code: 'META_SIGNUP_NOT_AUTHORIZED' });
  });

  it('records a Meta cancellation', async () => {
    const s = setup();
    const { state, attemptId } = await s.begin();
    await s.flow.handleCallback({ state, error: 'access_denied', error_reason: 'user_denied' });
    expect(await s.flow.status(scope, attemptId)).toMatchObject({ status: 'cancelled', code: 'META_SIGNUP_CANCELLED' });
    expect(s.deps.exchange).not.toHaveBeenCalled();
  });

  it('ignores a late callback for an attempt the admin cancelled in the app', async () => {
    const s = setup();
    const { state, attemptId } = await s.begin();
    await s.flow.cancel(scope, attemptId);
    await s.flow.handleCallback({ state, code: 'meta-code' });
    expect(s.deps.exchange).not.toHaveBeenCalled();
    expect(await s.flow.status(scope, attemptId)).toMatchObject({ status: 'cancelled' });
  });

  it('keeps attempts private to the workspace, admin and account that started them', async () => {
    const s = setup();
    const { attemptId } = await s.begin();
    await expect(s.flow.status({ ...scope, organizationId: 'org-2' }, attemptId)).rejects.toMatchObject({ statusCode: 409 });
    await expect(s.flow.complete({ ...scope, actorId: 'admin-2' }, actor, attemptId, first)).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('callback: Meta failures', () => {
  it('surfaces a redirect mismatch with its code', async () => {
    const s = setup({ exchange: vi.fn(async () => { throw createHttpError({ statusCode: 502, code: 'META_SIGNUP_REDIRECT_MISMATCH', message: 'Meta rejected the WhatsApp sign-in redirect. Contact Aiware Os support.' }); }) });
    const { state, attemptId } = await s.begin();
    await s.flow.handleCallback({ state, code: 'meta-code' });
    expect(await s.flow.status(scope, attemptId)).toMatchObject({ status: 'failed', code: 'META_SIGNUP_REDIRECT_MISMATCH' });
  });

  it('fails clearly when Meta shared no number', async () => {
    const s = setup({ discover: vi.fn(async () => []) });
    const { state, attemptId } = await s.begin();
    await s.flow.handleCallback({ state, code: 'meta-code' });
    expect(await s.flow.status(scope, attemptId)).toMatchObject({ status: 'failed', code: 'META_SIGNUP_NO_NUMBERS' });
    expect(s.deps.connect).not.toHaveBeenCalled();
  });
});

describe('several numbers: the admin chooses, from granted numbers only', () => {
  it('waits for a choice, refuses an ungranted number, then connects the chosen one once', async () => {
    const s = setup({ discover: vi.fn(async () => [first, second]) });
    const { state, attemptId } = await s.begin();
    await s.flow.handleCallback({ state, code: 'meta-code' });
    expect(await s.flow.status(scope, attemptId)).toEqual({ status: 'choose', candidates: [first, second] });
    expect(s.deps.connect).not.toHaveBeenCalled();

    const refused = await s.flow.complete(scope, actor, attemptId, { phoneNumberId: '999999999', wabaId: first.wabaId });
    expect(refused).toMatchObject({ status: 'choose', code: 'META_SIGNUP_NUMBER_NOT_GRANTED' });
    expect(s.deps.connect).not.toHaveBeenCalled();

    expect(await s.flow.complete(scope, actor, attemptId, second)).toMatchObject({ status: 'connected' });
    expect(s.deps.connect).toHaveBeenCalledWith(expect.objectContaining({ phoneNumberId: second.phoneNumberId, registrationPin: '123456' }));
    await expect(s.flow.complete(scope, actor, attemptId, second)).rejects.toMatchObject({ code: 'META_SIGNUP_SESSION_EXPIRED' });
  });
});

describe('webhook subscription failure and retry', () => {
  it('does not report Connected, keeps the authorization, and a retry succeeds', async () => {
    const connect = vi.fn()
      .mockRejectedValueOnce(createHttpError({ statusCode: 409, code: 'WHATSAPP_CLOUD_SUBSCRIPTION_FAILED',
        message: 'Meta did not confirm the webhook subscription. Check the app and token permissions, then connect again.' }))
      .mockResolvedValueOnce({ id: 'acc-1', cloud: { displayPhoneNumber: first.displayPhoneNumber, verifiedName: first.verifiedName } });
    const s = setup({ connect: connect as never });
    const { state, attemptId } = await s.begin();
    await s.flow.handleCallback({ state, code: 'meta-code' });
    expect(await s.flow.status(scope, attemptId)).toMatchObject({ status: 'choose', code: 'WHATSAPP_CLOUD_SUBSCRIPTION_FAILED', candidates: [first] });
    expect(await s.flow.complete(scope, actor, attemptId, first)).toMatchObject({ status: 'connected' });
    expect(connect).toHaveBeenCalledTimes(2);
    expect(s.deps.exchange).toHaveBeenCalledTimes(1);
  });

  it('maps a number already connected elsewhere', async () => {
    const s = setup({ connect: vi.fn(async () => { throw Object.assign(new Error('dup'), { code: 11000 }); }) as never });
    const { state, attemptId } = await s.begin();
    await s.flow.handleCallback({ state, code: 'meta-code' });
    expect(await s.flow.status(scope, attemptId)).toMatchObject({ code: 'CLOUD_PHONE_ALREADY_CONNECTED' });
  });
});

beforeEach(() => vi.clearAllMocks());
