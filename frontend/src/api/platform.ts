/**
 * The platform admin API. Every call except `operatorAccess` answers 403 OPERATOR_REQUIRED unless
 * the signed-in user is on the deployment's operator allowlist.
 */
import { apiFetch } from './client';
import { type ApiSuccessResponse } from '../types';

export type PlanKey = 'basic' | 'mid' | 'max';
export type Interval = 'monthly' | 'yearly';
export type SubscriptionStatus = 'active' | 'expired' | 'not_configured';
export type WorkspaceOverride = 'inherit' | 'unlock' | 'lock';
export type UserOverride = 'inherit' | 'permit' | 'deny';
export type PaymentMode = 'bank_transfer' | 'upi' | 'cash' | 'cheque' | 'card' | 'other';
export type LimitKey = 'users' | 'whatsappAccounts' | 'aiRequests';
export type Limits = Partial<Record<LimitKey, number | null>>;

type Res<T> = Promise<ApiSuccessResponse<T>>;

export interface WorkspaceRow {
  id: string;
  name: string;
  slug: string;
  workspaceStatus: string;
  plan: string;
  planName: string;
  legacyPlan: boolean;
  subscriptionStatus: SubscriptionStatus;
  expiringSoon: boolean;
  daysLeft: number | null;
  paidThrough: string | null;
  interval: Interval | null;
  amountPaise: number | null;
  limits: Limits;
  seatsUsed: number;
  seatPct: number | null;
  disabledUsers: number;
  whatsappAccounts: number;
  aiUsed: number;
  aiPct: number | null;
  channels: { health: 'ok' | 'attention' | 'none'; whatsappAttention: number; instagramAttention: number; total: number };
  lastActivityAt: string | null;
  inactive: boolean;
  overrideCount: number;
  request: { plan: string; interval: Interval; requestedAt: string | null } | null;
  attention: string[];
  createdAt: string | null;
}

export interface Overview {
  workspaces: number;
  seats: number;
  users: { total: number; enabled: number; disabled: number };
  active30: number;
  activeDefinition: string;
  newSignups: number;
  planMix: { plan: string; count: number }[];
  expiringSoon: number;
  expiringDefinition: string;
  expired: number;
  needsAttention: number;
  pendingRequests: number;
  channelAttention: number;
  revenue: {
    totalPaise: number;
    payments: number;
    definition: string;
    series: { month: string; amountPaise: number; signups: number }[];
  };
  attentionList: WorkspaceRow[];
  range: { from: string; to: string };
}

export interface FeatureRow {
  key: string;
  label: string;
  group: string;
  core: boolean;
  requires: string[];
  inPlan: boolean;
  workspaceOverride: WorkspaceOverride;
  workspaceEnabled: boolean;
  workspaceReason: string;
  workspaceReasonLabel: string;
  parent: string | null;
  enabled: boolean;
  reason: string;
  reasonLabel: string;
  userOverride?: UserOverride;
  roleAllows?: boolean;
  roleNeeds?: string[];
}

export interface UserRow {
  id: string;
  name: string | null;
  email: string | null;
  role: string;
  status: string;
  lastLoginAt: string | null;
  createdAt: string | null;
  accountAccessMode: string;
  overrideCount: number;
  workspace: { id: string; name: string; slug: string } | null;
}

export interface AuditEntry {
  id: string;
  action: string;
  targetType: string;
  targetId: string;
  actor: string | null;
  summary: string;
  before: unknown;
  after: unknown;
  at: string | null;
}

export interface PaymentRow {
  id: string;
  receiptNumber: string | null;
  plan: string;
  interval: Interval;
  amountPaise: number;
  mode: PaymentMode;
  reference: string | null;
  paidThrough: string;
  previousPaidThrough: string | null;
  recordedAt: string | null;
  recordedBy: string | null;
  workspace?: { id: string; name: string | null };
}

export interface WorkspaceDetail {
  workspace: WorkspaceRow;
  industry: string | null;
  timezone: string;
  planLimits: Limits | null;
  limitOverrides: Limits;
  features: FeatureRow[];
  team: UserRow[];
  channels: {
    whatsapp: { id: string; name: string | null; status: string; provider: string | null; updatedAt: string | null }[];
    instagram: { id: string; username: string | null; status: string; updatedAt: string | null }[];
  };
  payments: PaymentRow[];
  planRequest: { plan: string; interval: Interval; requestedAt: string | null } | null;
  activity: AuditEntry[];
  supportAccess: { resource: string; reason: string; actor: string | null; at: string | null }[];
}

export interface UserDetail {
  user: UserRow;
  permissions: string[];
  features: FeatureRow[];
  activity: { event: string; outcome: string; at: string | null }[];
  changes: AuditEntry[];
}

export interface PlanRow {
  key: PlanKey;
  name: string;
  tagline: string;
  order: number;
  features: string[];
  limits: Record<LimitKey, number>;
  prices: { monthlyPaise: number | null; yearlyPaise: number | null };
  revision: number;
  updatedAt: string | null;
  workspaces: number;
}

export interface CatalogFeature {
  key: string;
  label: string;
  group: string;
  description: string;
  core: boolean;
  requires: string[];
}

export interface PlanImpact {
  plan: string;
  workspaces: number;
  revision: number;
  features: {
    key: string;
    label: string;
    inPlanBefore: boolean;
    inPlanAfter: boolean;
    gain: { id: string; name: string }[];
    lose: { id: string; name: string }[];
    keptByOverride: { id: string; name: string }[];
    blockedByOverride: { id: string; name: string }[];
  }[];
  limits: {
    key: LimitKey;
    before: number | null;
    after: number | null;
    changed: { id: string; name: string }[];
    keptByOverride: { id: string; name: string }[];
    overLimit: { id: string; name: string; usage: number }[];
  }[];
}

export interface OverrideImpact {
  people: number;
  changes: {
    key: string;
    label: string;
    before: boolean;
    after: boolean;
    beforeReason: string;
    afterReason: string;
    afterReasonLabel: string;
    usersAffected: number;
    denied: number;
  }[];
}

export interface UserOverrideImpact {
  changes: {
    key: string;
    label: string;
    before: boolean;
    after: boolean;
    beforeOverride: UserOverride;
    afterOverride: UserOverride;
    reasonLabel: string;
    workspaceEnabled: boolean;
  }[];
}

export interface PlanInput {
  name: string;
  tagline: string;
  features: string[];
  limits: Record<LimitKey, number>;
  prices: { monthlyPaise: number | null; yearlyPaise: number | null };
  expectedRevision: number;
}

export interface PaymentInput {
  idempotencyKey: string;
  plan: PlanKey;
  interval: Interval;
  paidThrough: string;
  amount: string;
  mode: PaymentMode;
  reference: string;
}

export interface MigrationPlan {
  entries: {
    id: string;
    name: string;
    slug: string;
    from: string;
    to: PlanKey;
    toName: string;
    limitsEnforced: boolean;
    paidThrough: string | null;
    featuresOutsidePlan: string[];
    losesAccess: string[];
    overrides: Record<string, string>;
    limitOverrides: Limits;
  }[];
  preserveAccess: boolean;
  count: number;
  losingAccess: number;
  token: string;
  note: string;
}

const query = (params: Record<string, string | number | boolean | null | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '' && value !== false) search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
};

export const operatorAccess = (token: string | null): Res<{ allowed: boolean }> =>
  apiFetch('/platform/access', { token });

export const getOverview = (token: string | null, range: { from?: string; to?: string }): Res<Overview> =>
  apiFetch(`/platform/overview${query(range)}`, { token });

export const listWorkspaces = (
  token: string | null,
  filters: Record<string, string | number | boolean | null | undefined>,
): Res<{ workspaces: WorkspaceRow[]; total: number; hasMore: boolean; usageMonth: string }> =>
  apiFetch(`/platform/workspaces${query(filters)}`, { token });

export const getWorkspace = (token: string | null, id: string): Res<WorkspaceDetail> =>
  apiFetch(`/platform/workspaces/${encodeURIComponent(id)}`, { token });

export const changeWorkspacePlan = (token: string | null, id: string, plan: PlanKey): Res<{ plan: string; features: string[] }> =>
  apiFetch(`/platform/workspaces/${encodeURIComponent(id)}/plan`, { token, method: 'PUT', body: { plan } });

export const setWorkspaceLimits = (token: string | null, id: string, limits: Limits): Res<{ limits: Limits; overrides: Limits }> =>
  apiFetch(`/platform/workspaces/${encodeURIComponent(id)}/limits`, { token, method: 'PUT', body: limits });

export const previewWorkspaceFeatures = (token: string | null, id: string, overrides: Record<string, WorkspaceOverride>): Res<OverrideImpact> =>
  apiFetch(`/platform/workspaces/${encodeURIComponent(id)}/features/preview`, { token, method: 'POST', body: { overrides } });

export const saveWorkspaceFeatures = (token: string | null, id: string, overrides: Record<string, WorkspaceOverride>): Res<{ features: FeatureRow[]; changed: boolean }> =>
  apiFetch(`/platform/workspaces/${encodeURIComponent(id)}/features`, { token, method: 'PUT', body: { overrides } });

export const recordPayment = (token: string | null, id: string, body: PaymentInput): Res<{ payment: PaymentRow; replayed: boolean }> =>
  apiFetch(`/platform/workspaces/${encodeURIComponent(id)}/payments`, { token, method: 'POST', body });

export const supportView = (token: string | null, id: string, resource: 'leads' | 'conversations' | 'billing', reason: string) =>
  apiFetch<ApiSuccessResponse<{
    workspace: { id: string; name: string; slug: string };
    resource: string;
    readOnly: true;
    items: Record<string, string | number | null>[];
  }>>(`/platform/workspaces/${encodeURIComponent(id)}/support/${resource}${query({ reason })}`, { token });

export const listUsers = (
  token: string | null,
  filters: Record<string, string | number | boolean | null | undefined>,
): Res<{ users: UserRow[]; total: number; hasMore: boolean }> => apiFetch(`/platform/users${query(filters)}`, { token });

export const getUser = (token: string | null, id: string): Res<UserDetail> =>
  apiFetch(`/platform/users/${encodeURIComponent(id)}`, { token });

export const previewUserFeatures = (token: string | null, id: string, overrides: Record<string, UserOverride>): Res<UserOverrideImpact> =>
  apiFetch(`/platform/users/${encodeURIComponent(id)}/features/preview`, { token, method: 'POST', body: { overrides } });

export const saveUserFeatures = (token: string | null, id: string, overrides: Record<string, UserOverride>): Res<{ features: FeatureRow[]; changed: boolean }> =>
  apiFetch(`/platform/users/${encodeURIComponent(id)}/features`, { token, method: 'PUT', body: { overrides } });

export const listPlans = (token: string | null): Res<{ plans: PlanRow[]; legacyWorkspaces: number; catalog: CatalogFeature[] }> =>
  apiFetch('/platform/plans', { token });

export const previewPlan = (token: string | null, key: PlanKey, body: PlanInput): Res<PlanImpact> =>
  apiFetch(`/platform/plans/${key}/preview`, { token, method: 'POST', body });

export const savePlan = (token: string | null, key: PlanKey, body: PlanInput): Res<{ plan: PlanRow; workspacesWithNewLimits: number }> =>
  apiFetch(`/platform/plans/${key}`, { token, method: 'PUT', body });

export const listRenewals = (token: string | null, view: 'requests' | 'expiring' | 'expired' | 'payments', skip = 0) =>
  apiFetch<ApiSuccessResponse<{ workspaces?: WorkspaceRow[]; payments?: PaymentRow[]; total?: number; hasMore: boolean }>>(
    `/platform/renewals${query({ view, skip })}`, { token });

export const listAudit = (token: string | null, skip = 0, workspace?: string): Res<{ entries: AuditEntry[]; hasMore: boolean }> =>
  apiFetch(`/platform/audit${query({ skip, workspace })}`, { token });

export const getMigration = (token: string | null, preserve = true): Res<MigrationPlan> =>
  apiFetch(`/platform/migration${query({ preserve: preserve ? 'true' : 'false' })}`, { token });

export const applyMigration = (token: string | null, migrationToken: string, preserve = true): Res<{ applied: number; planned: number }> =>
  apiFetch('/platform/migration/apply', { token, method: 'POST', body: { token: migrationToken, preserve } });

/** One key per ATTEMPT: kept while the form is unchanged so a retry or double click is the same payment. */
export const newIdempotencyKey = () => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return 'pay_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};
