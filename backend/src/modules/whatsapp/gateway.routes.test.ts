import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../config/env.js', () => ({ env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' } }));
const { createGatewayRouter } = await import('./gateway.routes.js');
const { errorHandler } = await import('../../middleware/error.middleware.js');
const body = { organizationId: '507f1f77bcf86cd799439011', accountId: '507f1f77bcf86cd799439012', text: 'Approval needed' };
const findAccount = vi.fn();
const notifyOwner = vi.fn();
// Injected: the default resolver reads Mongo, which these tests never reach.
const featureEnabled = vi.fn();
const findTask = vi.fn();
const pushReminder = vi.fn();
const app = (serviceKey = 'test-service-key') => {
  const server = express();
  server.use(express.json());
  server.use('/internal/v1/whatsapp', createGatewayRouter({ serviceKey, findAccount, notifyOwner, featureEnabled, findTask, pushReminder }));
  server.use(errorHandler);
  return server;
};
beforeEach(() => {
  vi.clearAllMocks();
  findAccount.mockResolvedValue({ _id: body.accountId, organizationId: body.organizationId });
  notifyOwner.mockResolvedValue({ providerMessageId: 'sent-by-baileys' });
  featureEnabled.mockResolvedValue(true);
});
describe('internal Baileys owner-notification gateway', () => {
  it('requires a configured, correct service key', async () => {
    expect((await request(app('')).post('/internal/v1/whatsapp/owner-notify').send(body)).status).toBe(503);
    expect((await request(app()).post('/internal/v1/whatsapp/owner-notify').send(body)).status).toBe(401);
    expect((await request(app()).post('/internal/v1/whatsapp/owner-notify').set('X-Service-Key', 'wrong').send(body)).status).toBe(401);
    expect(notifyOwner).not.toHaveBeenCalled();
  });
  it('refuses an account belonging to another organization', async () => {
    findAccount.mockResolvedValue(null);
    const response = await request(app()).post('/internal/v1/whatsapp/owner-notify')
      .set('X-Service-Key', 'test-service-key').send(body);
    expect(response.status).toBe(404);
    expect(findAccount).toHaveBeenCalledWith({ organizationId: body.organizationId, accountId: body.accountId });
    expect(notifyOwner).not.toHaveBeenCalled();
  });
  it('delivers through the tenant-aware Baileys notifier', async () => {
    const response = await request(app()).post('/internal/v1/whatsapp/owner-notify')
      .set('X-Service-Key', 'test-service-key').send(body);
    expect(response.status).toBe(200);
    expect(response.body.data.providerMessageId).toBe('sent-by-baileys');
    expect(notifyOwner).toHaveBeenCalledWith(body);
  });
  it.each([
    ['passes the buttons on', [{ id: '1', text: 'Yes' }], true],
    ['drops buttons WhatsApp would not show, but still delivers the text', [{ id: '1', text: 'x'.repeat(60) }], false],
  ])('%s', async (_label, list, kept) => {
    const buttons = { text: 'Still active?', buttons: list };
    const response = await request(app()).post('/internal/v1/whatsapp/owner-notify')
      .set('X-Service-Key', 'test-service-key').send({ ...body, buttons });
    expect(response.status).toBe(200);
    expect(notifyOwner).toHaveBeenCalledWith(kept ? { ...body, buttons } : body);
  });
  it('does not accept an arbitrary recipient from the caller', async () => {
    const response = await request(app()).post('/internal/v1/whatsapp/owner-notify')
      .set('X-Service-Key', 'test-service-key').send({ ...body, to: 'foreign-number' });
    expect(response.status).toBe(400);
    expect(notifyOwner).not.toHaveBeenCalled();
  });
  it('answers a WhatsApp-locked workspace with a handled 200 "blocked", and sends nothing', async () => {
    featureEnabled.mockResolvedValue(false);
    const response = await request(app()).post('/internal/v1/whatsapp/owner-notify')
      .set('X-Service-Key', 'test-service-key').send(body);
    // Not a 4xx: crm-api treats a blocked result as handled, and an error as "retry next tick".
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ providerMessageId: null, blocked: 'feature_locked:whatsapp' });
    expect(featureEnabled).toHaveBeenCalledWith(body.organizationId, 'whatsapp');
    expect(notifyOwner).not.toHaveBeenCalled();
  });
  it('checks the account before the entitlement, so a foreign account is still a 404', async () => {
    featureEnabled.mockResolvedValue(false);
    findAccount.mockResolvedValue(null);
    const response = await request(app()).post('/internal/v1/whatsapp/owner-notify')
      .set('X-Service-Key', 'test-service-key').send(body);
    expect(response.status).toBe(404);
    expect(featureEnabled).not.toHaveBeenCalled();
  });
});

describe('internal reminder push', () => {
  const push = { organizationId: body.organizationId, taskId: '507f1f77bcf86cd799439013', title: 'Rahul: Call back' };
  const send = (payload: object, key = 'test-service-key') =>
    request(app()).post('/internal/v1/whatsapp/reminder-push').set('X-Service-Key', key).send(payload);

  it('refuses a caller without the service key', async () => {
    expect((await send(push, 'wrong')).status).toBe(401);
    expect(findTask).not.toHaveBeenCalled();
  });
  it('answers 404 for a reminder that is not in the named workspace', async () => {
    findTask.mockResolvedValue(null);
    expect((await send(push)).status).toBe(404);
    expect(findTask).toHaveBeenCalledWith({ organizationId: push.organizationId, taskId: push.taskId });
    expect(pushReminder).not.toHaveBeenCalled();
  });
  it('pushes to the person the stored reminder is assigned to, with the title it was given', async () => {
    const task = { _id: push.taskId, organizationId: push.organizationId, assignedTo: 'user-1', conversationId: 'conv-1', pushNotifiedAt: null };
    findTask.mockResolvedValue({ ...task, title: 'Call back', sourceQuote: 'private words' });
    pushReminder.mockResolvedValue({ sent: 1, failed: 0, disabled: 0 });
    const response = await send(push);
    expect(response.status).toBe(200);
    expect(response.body.data.sent).toBe(1);
    expect(pushReminder).toHaveBeenCalledWith({ ...task, title: 'Rahul: Call back' });
  });
});
