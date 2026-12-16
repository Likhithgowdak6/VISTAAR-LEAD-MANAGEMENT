import express, { type ErrorRequestHandler } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../config/env.js', () => ({ env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' } }));
vi.mock('./whatsapp-account.repository.js', () => ({ findAccountById: vi.fn() }));
vi.mock('../whatsapp/cloud/embedded-signup.client.js', () => ({
  signupConfiguration: vi.fn(), buildSignupAuthorizeUrl: vi.fn((state: string) => `https://www.facebook.com/v27.0/dialog/oauth?state=${state}`),
}));
vi.mock('../whatsapp/cloud/embedded-signup.service.js', () => ({ embeddedSignupSessions: { start: vi.fn() } }));
vi.mock('./embedded-signup.flow.js', () => ({
  signupFlow: { status: vi.fn(), complete: vi.fn(), cancel: vi.fn(), handleCallback: vi.fn() },
}));
import { requireAccountsManage, requirePasswordChanged } from '../../middleware/auth.middleware.js';
import { findAccountById } from './whatsapp-account.repository.js';
import { buildSignupAuthorizeUrl, signupConfiguration } from '../whatsapp/cloud/embedded-signup.client.js';
import { embeddedSignupSessions } from '../whatsapp/cloud/embedded-signup.service.js';
import { signupFlow } from './embedded-signup.flow.js';
import {
  cancelEmbeddedSignup, completeEmbeddedSignup, embeddedSignupCallback, getEmbeddedSignupAttempt,
  getEmbeddedSignupConfig, startEmbeddedSignup,
} from './embedded-signup.controller.js';

const accountId = 'a'.repeat(24);
const attemptId = 'Abcdefghijklmnopqrstu_';
const base = `/accounts/${accountId}/cloud/signup`;
const state = 'b'.repeat(64);
const configured = { available: true, appId: '123456', configId: '654321', appSecret: 'never-return-this', callbackUrl: 'https://crm.example.test/api/v1/whatsapp-accounts/signup/callback' };
const scope = { organizationId: 'tenant-1', actorId: 'user-1', accountId };

const application = (role: 'admin' | 'staff' | 'anonymous' = 'admin', mustChangePassword = false) => {
  const app = express(); app.use(express.json());
  app.get('/callback', embeddedSignupCallback);
  app.use((req, _res, next) => {
    if (role !== 'anonymous') req.auth = { organization: { _id: 'tenant-1' }, user: { _id: 'user-1', role, mustChangePassword } } as unknown as Express.AuthContext;
    next();
  });
  const guards = [requirePasswordChanged, requireAccountsManage];
  app.get('/accounts/:accountId/cloud/signup', ...guards, getEmbeddedSignupConfig);
  app.post('/accounts/:accountId/cloud/signup/start', ...guards, startEmbeddedSignup);
  app.get('/accounts/:accountId/cloud/signup/:attemptId', ...guards, getEmbeddedSignupAttempt);
  app.post('/accounts/:accountId/cloud/signup/:attemptId/complete', ...guards, completeEmbeddedSignup);
  app.post('/accounts/:accountId/cloud/signup/:attemptId/cancel', ...guards, cancelEmbeddedSignup);
  const errors: ErrorRequestHandler = (err, _req, res, _next) => {
    res.status(err.statusCode ?? 500).json({ error: { code: err.code, message: err.message } });
  };
  app.use(errors); return app;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(findAccountById).mockResolvedValue({ provider: 'cloud', status: 'disconnected' } as never);
  vi.mocked(signupConfiguration).mockReturnValue(configured);
  vi.mocked(embeddedSignupSessions.start).mockResolvedValue({ state, attemptId });
  vi.mocked(signupFlow.status).mockResolvedValue({ status: 'waiting' });
});

describe('authenticated signup routes', () => {
  it.each([
    ['get', ''], ['post', '/start'], ['get', `/${attemptId}`], ['post', `/${attemptId}/complete`], ['post', `/${attemptId}/cancel`],
  ] as const)('require management permission for %s %s', async (method, suffix) => {
    const result = await request(application('staff'))[method](base + suffix).send({});
    expect(result.status).toBe(403);
    expect(findAccountById).not.toHaveBeenCalled();
  });

  it('require sign-in and completed password setup', async () => {
    expect((await request(application('anonymous')).get(base)).status).toBe(401);
    expect((await request(application('admin', true)).get(base)).status).toBe(403);
  });

  it('expose availability only, never app ids or secrets', async () => {
    const result = await request(application()).get(base);
    expect(result.body.data).toEqual({ available: true });
    expect(result.text).not.toContain('never-return-this');
    expect(result.headers['cache-control']).toBe('no-store');
  });

  it('look up the account inside the signed-in workspace and refuse removed or QR accounts', async () => {
    for (const [account, status] of [[null, 404], [{ provider: 'cloud', status: 'removed' }, 404], [{ provider: 'baileys' }, 409]] as const) {
      vi.mocked(findAccountById).mockResolvedValue(account as never);
      expect((await request(application()).post(base + '/start').send({ pin: '123456' })).status).toBe(status);
    }
    expect(findAccountById).toHaveBeenCalledWith({ accountId, organizationId: 'tenant-1' });
    expect(embeddedSignupSessions.start).not.toHaveBeenCalled();
  });
});

describe('start', () => {
  it('binds the attempt to workspace, admin and account and returns only the dialog URL and attempt id', async () => {
    const result = await request(application()).post(base + '/start').send({ pin: '123456', platform: 'android' });
    expect(result.status).toBe(200);
    expect(embeddedSignupSessions.start).toHaveBeenCalledWith(scope, { pin: '123456', platform: 'android' });
    expect(buildSignupAuthorizeUrl).toHaveBeenCalledWith(state);
    expect(result.body.data).toEqual({ attemptId, authorizeUrl: `https://www.facebook.com/v27.0/dialog/oauth?state=${state}` });
    expect(result.text).not.toContain('123456');
    expect(result.headers['cache-control']).toBe('no-store');
  });

  it('defaults to web and rejects a missing or malformed PIN', async () => {
    await request(application()).post(base + '/start').send({ pin: '123456' });
    expect(embeddedSignupSessions.start).toHaveBeenCalledWith(scope, { pin: '123456', platform: 'web' });
    for (const body of [{}, { pin: '12345' }, { pin: '12a456' }, { pin: '123456', platform: 'ios' }]) {
      expect((await request(application()).post(base + '/start').send(body)).status).toBe(400);
    }
  });

  it('refuses to start before Meta setup is complete', async () => {
    vi.mocked(signupConfiguration).mockReturnValue({ ...configured, available: false });
    const result = await request(application()).post(base + '/start').send({ pin: '123456' });
    expect(result.status).toBe(503);
    expect(embeddedSignupSessions.start).not.toHaveBeenCalled();
  });
});

describe('attempt status, completion and cancellation', () => {
  it('reads the attempt for the signed-in scope', async () => {
    const result = await request(application()).get(`${base}/${attemptId}`);
    expect(result.body.data).toEqual({ status: 'waiting' });
    expect(signupFlow.status).toHaveBeenCalledWith(scope, attemptId);
  });

  it('rejects malformed attempt ids before touching storage', async () => {
    expect((await request(application()).get(`${base}/short`)).status).toBe(400);
    expect(signupFlow.status).not.toHaveBeenCalled();
  });

  it('passes a well-formed selection through and rejects malformed ones', async () => {
    vi.mocked(signupFlow.complete).mockResolvedValue({ status: 'connected' });
    const selection = { phoneNumberId: '222222222', wabaId: '111111111' };
    const result = await request(application()).post(`${base}/${attemptId}/complete`).send(selection);
    expect(result.body.data).toEqual({ status: 'connected' });
    expect(signupFlow.complete).toHaveBeenCalledWith(scope, expect.objectContaining({ _id: 'user-1' }), attemptId, selection);
    expect((await request(application()).post(`${base}/${attemptId}/complete`).send({ phoneNumberId: 'x', wabaId: '1' })).status).toBe(400);
  });

  it('cancels for the signed-in scope', async () => {
    vi.mocked(signupFlow.cancel).mockResolvedValue({ status: 'cancelled' });
    expect((await request(application()).post(`${base}/${attemptId}/cancel`)).body.data).toEqual({ status: 'cancelled' });
    expect(signupFlow.cancel).toHaveBeenCalledWith(scope, attemptId);
  });
});

describe('Meta callback', () => {
  const callbackQuery = `/callback?code=secret-meta-code&state=${state}`;

  it('sends the web browser back to the dashboard with the attempt id only', async () => {
    vi.mocked(signupFlow.handleCallback).mockResolvedValue({ platform: 'web', attemptId, accountId, origin: 'https://crm.example.test' });
    const result = await request(application('anonymous')).get(callbackQuery);
    expect(result.status).toBe(303);
    expect(result.headers.location).toBe(`https://crm.example.test/?whatsappSignup=${attemptId}&whatsappAccount=${accountId}`);
    expect(result.headers.location).not.toContain('secret-meta-code');
    expect(result.headers.location).not.toContain(state);
    expect(result.headers['referrer-policy']).toBe('no-referrer');
    expect(result.headers['cache-control']).toBe('no-store');
    expect(signupFlow.handleCallback).toHaveBeenCalledWith(expect.objectContaining({ code: 'secret-meta-code', state }));
  });

  it('reports an expired or replayed state without details', async () => {
    vi.mocked(signupFlow.handleCallback).mockResolvedValue({ platform: 'web', attemptId: null, accountId: null, origin: 'https://crm.example.test' });
    const result = await request(application('anonymous')).get(callbackQuery);
    expect(result.headers.location).toBe('https://crm.example.test/?whatsappSignup=expired');
  });

  it('shows Android a return-to-app page that opens only the Vistaar package', async () => {
    vi.mocked(signupFlow.handleCallback).mockResolvedValue({ platform: 'android', attemptId, accountId, origin: 'https://crm.example.test' });
    const result = await request(application('anonymous')).get(callbackQuery);
    expect(result.status).toBe(200);
    expect(result.headers['content-security-policy']).toContain("default-src 'none'");
    expect(result.text).toContain(`intent://crm.example.test/app/whatsapp-signup?attempt=${attemptId}&amp;account=${accountId}#Intent;scheme=https;package=com.vistaarverse.leadmanagement;end`);
    expect(result.text).not.toContain('secret-meta-code');
    expect(result.text).not.toContain(state);
  });

  it('fails closed when no public origin is configured', async () => {
    vi.mocked(signupFlow.handleCallback).mockResolvedValue({ platform: 'web', attemptId, accountId, origin: '' });
    expect((await request(application('anonymous')).get(callbackQuery)).status).toBe(503);
  });
});
