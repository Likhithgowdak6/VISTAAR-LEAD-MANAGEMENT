import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { asyncHandler } from '../../utils/async-handler.js';
import { createHttpError } from '../../utils/http-error.js';
import { parseWithSchema } from '../../utils/parse-with-schema.js';
import { findFollowUpTaskById } from '../followups/followup-task.repository.js';
import { workspaceFeatureEnabled } from '../organizations/feature-access.service.js';
import { getPushNotifyService, type PushNotifyResult, type ReminderPushTask } from '../push/push-notify.service.js';
import { findAccountById } from '../whatsapp-accounts/whatsapp-account.repository.js';
import { createOwnerNotifyService, type NotifyOwnerParams, type NotifyOwnerResult } from './automation/owner-notify.service.js';

const bodySchema = z.object({
  organizationId: z.string().regex(/^[a-f0-9]{24}$/i),
  accountId: z.string().regex(/^[a-f0-9]{24}$/i),
  text: z.string().min(1).max(12000),
  buttons: z.object({
    text: z.string().min(1).max(1024),
    buttons: z.array(z.object({
      id: z.string().min(1).max(64),
      text: z.string().min(1).max(25),
    }).strict()).min(1).max(3),
    // Never worth losing the message over: without them the text version goes out.
  }).strict().optional().catch(undefined),
}).strict();

const reminderPushSchema = z.object({
  organizationId: z.string().regex(/^[a-f0-9]{24}$/i),
  taskId: z.string().regex(/^[a-f0-9]{24}$/i),
  title: z.string().min(1).max(200),
}).strict();

interface GatewayOptions {
  serviceKey?: string;
  findAccount?: (params: { organizationId: string; accountId: string }) => Promise<unknown>;
  notifyOwner?: (params: NotifyOwnerParams) => Promise<NotifyOwnerResult>;
  featureEnabled?: (organizationId: string, key: 'whatsapp') => Promise<boolean>;
  findTask?: (params: { organizationId: string; taskId: string }) => Promise<ReminderPushTask | null>;
  pushReminder?: (task: ReminderPushTask) => Promise<PushNotifyResult>;
}

/** Internal only: never route this path through public ingress. Recipients come from tenant settings. */
export const createGatewayRouter = ({
  serviceKey = env.WHATSAPP_GATEWAY_SERVICE_KEY || env.AI_BRAIN_SERVICE_KEY || '',
  findAccount = findAccountById,
  notifyOwner = (params) => createOwnerNotifyService().notifyOwner(params),
  featureEnabled = workspaceFeatureEnabled,
  findTask = findFollowUpTaskById,
  pushReminder = (task) => getPushNotifyService().notifyReminderDueQuietly(task),
}: GatewayOptions = {}) => {
  const router = Router();
  router.use((req, _res, next) => {
    if (!serviceKey) throw createHttpError({ statusCode: 503, code: 'GATEWAY_NOT_CONFIGURED', message: 'Gateway authentication is not configured.' });
    const supplied = Buffer.from(req.get('X-Service-Key') ?? '');
    const expected = Buffer.from(serviceKey);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw createHttpError({ statusCode: 401, code: 'SERVICE_AUTH_REQUIRED', message: 'Invalid service key.' });
    }
    next();
  });
  // The reminder sweep runs in crm-worker; the Firebase credentials and the device list are here.
  router.post('/reminder-push', asyncHandler(async (req, res) => {
    const body = parseWithSchema({ schema: reminderPushSchema, value: req.body, source: 'Body' });
    const task = await findTask({ organizationId: body.organizationId, taskId: body.taskId });
    if (!task) throw createHttpError({ statusCode: 404, code: 'TASK_NOT_FOUND', message: 'Reminder not found.' });
    const { _id, organizationId, assignedTo, conversationId, pushNotifiedAt } = task;
    res.json({ data: await pushReminder({ _id, organizationId, assignedTo, conversationId, pushNotifiedAt, title: body.title }) });
  }));
  router.post('/owner-notify', asyncHandler(async (req, res) => {
    const body = parseWithSchema({ schema: bodySchema, value: req.body, source: 'Body' });
    const account = await findAccount({ organizationId: body.organizationId, accountId: body.accountId });
    if (!account) throw createHttpError({ statusCode: 404, code: 'ACCOUNT_NOT_FOUND', message: 'WhatsApp account not found.' });
    // WhatsApp locked: a 200 "blocked" result, not a 4xx. crm-api's OwnerNotifyService treats a
    // blocked result as handled; an error would make its callers retry on every tick.
    if (!(await featureEnabled(body.organizationId, 'whatsapp'))) {
      const blocked: NotifyOwnerResult = { providerMessageId: null, blocked: 'feature_locked:whatsapp' };
      res.json({ data: blocked });
      return;
    }
    const result = await notifyOwner(body);
    res.json({ data: result });
  }));
  return router;
};
