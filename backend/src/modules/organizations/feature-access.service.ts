/**
 * Feature access, mirrored from crm-api/app/features.py. ONE DECISION IN BOTH SERVICES.
 *
 * Order: plan defaults -> workspace overrides (unlock / lock) -> dependencies -> user overrides
 * (permit / deny). A workspace lock always wins; a user override can only narrow. Workspaces on a
 * plan outside the catalog (beta, legacy, starter...) keep every feature until an operator applies
 * the migration. features.test.ts runs the same cases as the Python suite against this file.
 *
 * Entitlement is not permission: `requireFeature` sits beside `requirePermissions`, never instead.
 */
import { type RequestHandler } from 'express';
import mongoose, { Types } from 'mongoose';

import { CORE_FEATURES, FEATURE_CATALOG, FEATURE_KEYS, PLAN_KEYS, type FeatureKey } from '../../constants/features.js';
import { type ObjectIdLike } from '../../types/common.js';
import { createHttpError } from '../../utils/http-error.js';

export type FeatureReason =
  | 'core'
  | 'plan'
  | 'not_in_plan'
  | 'legacy'
  | 'workspace_unlock'
  | 'workspace_lock'
  | 'dependency'
  | 'user_permit'
  | 'user_deny';

export interface FeatureRow {
  enabled: boolean;
  reason: FeatureReason;
}

export type FeatureDecision = Record<FeatureKey, FeatureRow>;

interface PlanLike {
  key: string;
  features?: readonly string[];
}

interface WorkspaceLike {
  saasPlan?: string | null;
  featureOverrides?: unknown;
}

interface UserLike {
  featureOverrides?: unknown;
}

const BY_KEY = new Map<string, { requires: readonly string[]; label: string }>(
  FEATURE_CATALOG.features.map((feature) => [feature.key, { requires: feature.requires, label: feature.label }]),
);

const cleanOverrides = (raw: unknown, allowed: readonly string[]): Record<string, string> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (BY_KEY.has(key) && !CORE_FEATURES.has(key) && typeof value === 'string' && allowed.includes(value) && value !== 'inherit') {
      out[key] = value;
    }
  }
  return out;
};

export const isCatalogPlan = (plan: unknown): boolean => typeof plan === 'string' && (PLAN_KEYS as readonly string[]).includes(plan);

const applyDependencies = (result: FeatureDecision): void => {
  let changed = true;
  while (changed) {
    changed = false;
    const enabled = new Set<string>(FEATURE_KEYS.filter((key) => result[key].enabled));
    for (const key of FEATURE_KEYS) {
      if (!enabled.has(key)) continue;
      const missing = BY_KEY.get(key)?.requires.find((parent) => !enabled.has(parent));
      if (missing) {
        result[key] = { enabled: false, reason: 'dependency' };
        changed = true;
      }
    }
  }
};

export const resolveWorkspaceFeatures = (workspace: WorkspaceLike, plan: PlanLike | null): FeatureDecision => {
  const legacy = !isCatalogPlan(workspace.saasPlan) || !plan;
  const planFeatures = new Set<string>(legacy ? FEATURE_KEYS : (plan?.features ?? []));
  const overrides = cleanOverrides(workspace.featureOverrides, ['inherit', 'unlock', 'lock']);
  const result = {} as FeatureDecision;

  for (const key of FEATURE_KEYS) {
    if (CORE_FEATURES.has(key)) result[key] = { enabled: true, reason: 'core' };
    else if (overrides[key] === 'lock') result[key] = { enabled: false, reason: 'workspace_lock' };
    else if (overrides[key] === 'unlock') result[key] = { enabled: true, reason: 'workspace_unlock' };
    else if (planFeatures.has(key)) result[key] = { enabled: true, reason: legacy ? 'legacy' : 'plan' };
    else result[key] = { enabled: false, reason: 'not_in_plan' };
  }

  applyDependencies(result);
  return result;
};

export const resolveUserFeatures = (workspace: FeatureDecision, user: UserLike | null | undefined): FeatureDecision => {
  const overrides = cleanOverrides(user?.featureOverrides, ['inherit', 'permit', 'deny']);
  const result = {} as FeatureDecision;
  for (const key of FEATURE_KEYS) {
    const base = workspace[key];
    if (!base.enabled || CORE_FEATURES.has(key)) result[key] = { ...base };
    else if (overrides[key] === 'deny') result[key] = { enabled: false, reason: 'user_deny' };
    else if (overrides[key] === 'permit') result[key] = { enabled: true, reason: 'user_permit' };
    else result[key] = { ...base };
  }
  applyDependencies(result);
  return result;
};

export const enabledFeatureKeys = (decision: FeatureDecision): FeatureKey[] =>
  FEATURE_KEYS.filter((key) => decision[key].enabled);

const defaultPlan = (key: string): PlanLike | null => {
  const plan = FEATURE_CATALOG.defaultPlans.find((entry) => entry.key === key);
  return plan ? { key: plan.key, features: plan.features } : null;
};

/** The stored plan row (an operator may have edited it), or the catalog default. */
export const loadPlan = async (planKey: unknown): Promise<PlanLike | null> => {
  if (!isCatalogPlan(planKey)) return null;
  const database = mongoose.connection.db;
  const stored = database
    ? await database.collection<PlanLike>('saas_plans').findOne({ key: planKey as string }, { projection: { key: 1, features: 1 } })
    : null;
  return stored ?? defaultPlan(planKey as string);
};

export const userFeatureDecision = async (workspace: WorkspaceLike, user: UserLike | null | undefined) =>
  resolveUserFeatures(resolveWorkspaceFeatures(workspace, await loadPlan(workspace.saasPlan)), user);

/**
 * The check a background job makes at EXECUTION time, re-reading the workspace. Work queued
 * before a lock does not run after it. An unknown workspace counts as locked.
 */
export const workspaceFeatureEnabled = async (
  organizationId: ObjectIdLike | null | undefined,
  key: FeatureKey,
  { userId }: { userId?: ObjectIdLike | null } = {},
): Promise<boolean> => {
  if (CORE_FEATURES.has(key)) return true;
  const id = organizationId ? String(organizationId) : '';
  const database = mongoose.connection.db;
  if (!database || !/^[0-9a-f]{24}$/i.test(id)) return false;
  const workspace = await database
    .collection<WorkspaceLike>('organizations')
    .findOne({ _id: new Types.ObjectId(id) } as never, { projection: { saasPlan: 1, featureOverrides: 1 } });
  if (!workspace) return false;
  const decision = resolveWorkspaceFeatures(workspace, await loadPlan(workspace.saasPlan));
  if (!decision[key].enabled) return false;
  const uid = userId ? String(userId) : '';
  if (!/^[0-9a-f]{24}$/i.test(uid)) return true;
  const user = await database
    .collection<UserLike>('users')
    .findOne({ _id: new Types.ObjectId(uid) } as never, { projection: { featureOverrides: 1 } });
  return resolveUserFeatures(decision, user)[key].enabled;
};

/**
 * Rejects the request when `key` is not available to this person. Reads the organisation row
 * `authenticateRequest` just loaded, so a lock applies on the very next request.
 */
export const requireFeature =
  (key: FeatureKey): RequestHandler =>
  async (req, _res, next) => {
    try {
      const auth = req.auth;
      if (!auth?.organization) {
        next(createHttpError({ statusCode: 401, code: 'AUTH_TOKEN_MISSING', message: 'Authentication token is required.' }));
        return;
      }
      const raw = (doc: unknown): Record<string, unknown> =>
        doc && typeof (doc as { toObject?: unknown }).toObject === 'function'
          ? ((doc as { toObject: () => Record<string, unknown> }).toObject())
          : (doc as Record<string, unknown>);
      const row = (await userFeatureDecision(raw(auth.organization) as WorkspaceLike, raw(auth.user) as UserLike))[key];
      if (!row.enabled) {
        const label = BY_KEY.get(key)?.label ?? key;
        next(
          createHttpError({
            statusCode: 403,
            code: 'FEATURE_LOCKED',
            message: row.reason === 'user_deny'
              ? `${label} is not enabled for your account.`
              : `${label} is not available on this workspace.`,
            details: { feature: key, reason: row.reason },
          }),
        );
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
  };
