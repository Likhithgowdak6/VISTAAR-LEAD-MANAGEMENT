import { AsyncLocalStorage } from 'node:async_hooks';
import mongoose, { Types } from 'mongoose';

import { type ObjectIdLike } from '../../types/common.js';
import { createHttpError } from '../../utils/http-error.js';
import { type OrganizationDocument } from './organization.model.js';
import { isCatalogPlan } from './feature-access.service.js';

type QuotaWorkspace = Pick<OrganizationDocument, '_id' | 'saasSubscription' | 'saasLimits' | 'saasPlan'>;

export const authenticatedWorkspace = new AsyncLocalStorage<QuotaWorkspace>();

export const subscriptionExpired = (workspace: QuotaWorkspace, now = new Date()): boolean => {
  const subscription = workspace.saasSubscription;
  if (!subscription) return false;
  return !(subscription.paidUntil instanceof Date && subscription.paidUntil > now);
};

async function quotaWorkspace(
  organizationId?: ObjectIdLike,
  conversationId?: string,
): Promise<QuotaWorkspace | null> {
  const current = authenticatedWorkspace.getStore();
  if (current && (!organizationId || String(current._id) === String(organizationId))) {
    return current;
  }

  const database = mongoose.connection.db;
  if (!database) return null;

  let id = organizationId && String(organizationId);
  if (!id && conversationId && /^[0-9a-f]{24}$/i.test(conversationId)) {
    const conversation = await database.collection('conversations').findOne(
      { _id: new Types.ObjectId(conversationId) },
      { projection: { organizationId: 1 } },
    );
    id = conversation?.organizationId && String(conversation.organizationId);
  }
  if (!id || !/^[0-9a-f]{24}$/i.test(id)) return null;

  return database.collection<QuotaWorkspace>('organizations').findOne(
    { _id: new Types.ObjectId(id) },
    { projection: { saasSubscription: 1, saasLimits: 1, saasPlan: 1 } },
  );
}

export async function reserveWorkspaceAiRequest(
  options: { organizationId?: ObjectIdLike; conversationId?: string } = {},
): Promise<void> {
  const workspace = await quotaWorkspace(options.organizationId, options.conversationId);
  if (!workspace || (!workspace.saasSubscription && !isCatalogPlan(workspace.saasPlan))) return;

  const now = new Date();
  if (subscriptionExpired(workspace, now)) {
    throw createHttpError({
      statusCode: 403,
      code: 'WORKSPACE_SUBSCRIPTION_EXPIRED',
      message: 'Renew the workspace subscription to use AI.',
    });
  }

  const limit = workspace.saasLimits?.aiRequests;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) {
    throw createHttpError({
      statusCode: 403,
      code: 'WORKSPACE_AI_LIMIT_REACHED',
      message: 'This plan has no AI requests available.',
    });
  }

  const usage = mongoose.connection.db!.collection<{ _id: string; requests: number }>('saas_ai_usage');
  const query = { _id: `${workspace._id}:${now.toISOString().slice(0, 7)}`, requests: { $lt: limit } };
  const increment = { $inc: { requests: 1 } };
  let admitted: boolean;
  try {
    const result = await usage.updateOne(query, increment, { upsert: true });
    admitted = result.matchedCount > 0 || result.upsertedCount > 0;
  } catch (error) {
    // With the same _id, upserts at the cap and first-use races both collide.
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 11000)) throw error;
    admitted = (await usage.updateOne(query, increment)).matchedCount > 0;
  }
  if (!admitted) {
    throw createHttpError({
      statusCode: 429,
      code: 'WORKSPACE_AI_LIMIT_REACHED',
      message: 'This workspace has used its monthly AI request allowance.',
    });
  }
}
