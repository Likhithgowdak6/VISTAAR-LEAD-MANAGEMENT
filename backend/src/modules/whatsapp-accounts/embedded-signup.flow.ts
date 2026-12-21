/**
 * WhatsApp Embedded Signup through Meta's own login dialog and one fixed callback.
 *
 * 1. start     - an admin asks to connect account X; we mint a single-use state bound to
 *                (workspace, admin, account, attempt) and hand back Meta's dialog URL.
 * 2. callback  - Meta returns the browser to SIGNUP_CALLBACK_PATH. The state is consumed, the
 *                admin's authority is re-checked, the code is exchanged with the same redirect URI,
 *                and the assets granted by THIS authorization are discovered.
 * 3. finish    - one eligible number connects immediately; several wait for the admin to choose.
 *                Ownership, webhook subscription and registration are all confirmed by Meta before
 *                the account is saved, so "Connected" is never shown for a half-finished number.
 *
 * Codes, tokens, the app secret and the PIN never appear in a URL we return or in a log line.
 */
import { PERMISSIONS } from '../../constants/permissions.js';
import { ORGANIZATION_STATUSES } from '../../constants/organization-statuses.js';
import { USER_STATUSES } from '../../constants/user-statuses.js';
import { WHATSAPP_PROVIDER_KINDS } from '../../constants/whatsapp-providers.js';
import { logger } from '../../config/logger.js';
import { HttpError } from '../../utils/http-error.js';
import { userHasEveryPermission } from '../auth/permission.service.js';
import { userFeatureDecision } from '../organizations/feature-access.service.js';
import { findOrganizationById } from '../organizations/organization.repository.js';
import { authenticatedWorkspace } from '../organizations/workspace-subscription.service.js';
import { findUserById } from '../users/user.repository.js';
import {
  discoverSignupAssets, exchangeSignupCode, signupAppOrigin, type SignupCandidate,
} from '../whatsapp/cloud/embedded-signup.client.js';
import {
  embeddedSignupSessions, expired, type SignupAttempt, type SignupScope, type SignupStateRecord,
} from '../whatsapp/cloud/embedded-signup.service.js';
import { mapAccountError } from './whatsapp-account.controller.js';
import { findAccountById } from './whatsapp-account.repository.js';
import { connectCloudAccountForActor } from './whatsapp-account.service.js';

type Actor = Parameters<typeof connectCloudAccountForActor>[0]['actor'];
type Organization = NonNullable<Awaited<ReturnType<typeof findOrganizationById>>>;
const plain = (doc: unknown): Record<string, unknown> =>
  doc && typeof (doc as { toObject?: unknown }).toObject === 'function'
    ? (doc as { toObject: () => Record<string, unknown> }).toObject()
    : (doc as Record<string, unknown>);

/** Error -> the code and admin-facing sentence the dashboard shows. Never Meta's raw wording. */
export const describeFailure = (error: unknown): { code: string; message: string } => {
  const asMessage = (value: unknown) => value instanceof HttpError ? { code: value.code, message: value.message } : null;
  if (error && typeof error === 'object' && 'code' in error && error.code === 11000) {
    return { code: 'CLOUD_PHONE_ALREADY_CONNECTED', message: 'That phone number is already connected to another CRM account.' };
  }
  const direct = asMessage(error);
  if (direct) return direct;
  try {
    mapAccountError(error);
  } catch (mapped) {
    const described = asMessage(mapped);
    if (described && described.code !== 'INTERNAL_SERVER_ERROR') return described;
  }
  return { code: 'META_SIGNUP_FAILED', message: 'Unable to connect WhatsApp. Start Connect with Meta again.' };
};

export interface SignupFlowDeps {
  sessions: typeof embeddedSignupSessions;
  exchange: typeof exchangeSignupCode;
  discover: typeof discoverSignupAssets;
  connect: typeof connectCloudAccountForActor;
  /** Re-checks, at callback time, everything the authenticated routes check per request. */
  authorize: (scope: SignupScope) => Promise<{ organization: Organization; actor: Actor } | null>;
}

const authorizeScope: SignupFlowDeps['authorize'] = async (scope) => {
  const organization = await findOrganizationById(scope.organizationId);
  if (!organization || organization.status !== ORGANIZATION_STATUSES.ACTIVE) return null;
  const user = await findUserById({ userId: scope.actorId, organizationId: scope.organizationId });
  if (!user || user.status !== USER_STATUSES.ACTIVE) return null;
  if (!userHasEveryPermission({ user, permissions: [PERMISSIONS.ACCOUNTS_MANAGE] })) return null;
  const features = await userFeatureDecision(plain(organization) as never, plain(user) as never);
  if (!features.whatsapp?.enabled) return null;
  const account = await findAccountById({ accountId: scope.accountId, organizationId: scope.organizationId });
  if (!account || account.status === 'removed' || account.provider !== WHATSAPP_PROVIDER_KINDS.CLOUD) return null;
  return { organization, actor: user as unknown as Actor };
};

export const createSignupFlow = (overrides: Partial<SignupFlowDeps> = {}) => {
  const deps: SignupFlowDeps = {
    sessions: embeddedSignupSessions, exchange: exchangeSignupCode, discover: discoverSignupAssets,
    connect: connectCloudAccountForActor, authorize: authorizeScope, ...overrides,
  };

  /** Connect one chosen number. Anything Meta refuses leaves the account exactly as it was. */
  const finish = async (scope: SignupScope, actor: Actor, token: string, pin: string, candidate: SignupCandidate) => {
    const result = await deps.connect({
      organizationId: scope.organizationId, accountId: scope.accountId, actor, accessToken: token,
      phoneNumberId: candidate.phoneNumberId, wabaId: candidate.wabaId, registrationPin: pin,
    }) as { id?: unknown; cloud?: { displayPhoneNumber?: unknown; verifiedName?: unknown } };
    return {
      displayPhoneNumber: typeof result?.cloud?.displayPhoneNumber === 'string' ? result.cloud.displayPhoneNumber : candidate.displayPhoneNumber,
      verifiedName: typeof result?.cloud?.verifiedName === 'string' ? result.cloud.verifiedName : candidate.verifiedName,
    };
  };

  /**
   * A failed finish keeps the authorization for a few minutes, so "Try again" can retry the same
   * number (or another granted one) without sending the admin back through Meta.
   */
  const failAndKeep = async (scope: SignupScope, attemptId: string, token: string, pin: string,
    candidates: SignupCandidate[], error: unknown): Promise<SignupAttempt> => {
    const failure = describeFailure(error);
    await deps.sessions.saveSecret(scope, attemptId, { token, pin, candidates });
    const attempt: SignupAttempt = { status: 'choose', candidates, ...failure };
    await deps.sessions.setAttempt(scope, attemptId, attempt);
    return attempt;
  };

  const processCallback = async (record: SignupStateRecord, query: Record<string, unknown>): Promise<void> => {
    const scope: SignupScope = { organizationId: record.organizationId, actorId: record.actorId, accountId: record.accountId };
    const { attemptId } = record;
    const set = (attempt: SignupAttempt) => deps.sessions.setAttempt(scope, attemptId, attempt);
    const current = await deps.sessions.getAttempt(scope, attemptId);
    if (current?.status !== 'waiting') return; // cancelled from the app, or already handled

    if (typeof query.error === 'string' || typeof query.error_reason === 'string') {
      const denied = query.error === 'access_denied' || query.error_reason === 'user_denied';
      logger.info({ stage: 'authorize', outcome: denied ? 'cancelled' : 'error' }, 'WhatsApp Embedded Signup returned without a code.');
      await set(denied
        ? { status: 'cancelled', code: 'META_SIGNUP_CANCELLED', message: 'Meta sign-in was cancelled. You can try again.' }
        : { status: 'failed', code: 'META_SIGNUP_DENIED', message: 'Meta did not grant access. Start Connect with Meta again.' });
      return;
    }
    const code = typeof query.code === 'string' && query.code.length <= 4096 ? query.code : '';
    if (!code) {
      await set({ status: 'failed', code: 'META_SIGNUP_CODE_MISSING', message: 'Meta did not return an authorization. Start Connect with Meta again.' });
      return;
    }

    const authorized = await deps.authorize(scope);
    if (!authorized) {
      await set({ status: 'failed', code: 'META_SIGNUP_NOT_AUTHORIZED', message: 'You no longer have permission to connect this WhatsApp account.' });
      return;
    }
    await set({ status: 'connecting' });

    let token: string;
    let candidates: SignupCandidate[];
    try {
      token = await deps.exchange(code);
      candidates = await deps.discover(token);
    } catch (error) {
      await set({ status: 'failed', ...describeFailure(error) });
      return;
    }
    if (candidates.length === 0) {
      await set({ status: 'failed', code: 'META_SIGNUP_NO_NUMBERS',
        message: 'Meta did not share a WhatsApp number with Aiware Os. Start again and select your business and phone number in Meta.' });
      return;
    }
    const pin = deps.sessions.openPin(record);
    if (candidates.length > 1) {
      await deps.sessions.saveSecret(scope, attemptId, { token, pin, candidates });
      await set({ status: 'choose', candidates });
      return;
    }
    try {
      const connected = await authenticatedWorkspace.run(authorized.organization as never,
        () => finish(scope, authorized.actor, token, pin, candidates[0]!));
      await set({ status: 'connected', candidates: [{ ...candidates[0]!, ...connected }] });
    } catch (error) {
      await failAndKeep(scope, attemptId, token, pin, candidates, error);
    }
  };

  return {
    /**
     * Meta's redirect. Returns where to send the browser; never throws, because there is nobody
     * on the other end to read an API error - the dashboard reads the attempt status instead.
     */
    async handleCallback(query: Record<string, unknown>) {
      const origin = signupAppOrigin();
      let record: SignupStateRecord | null = null;
      try {
        record = await deps.sessions.takeState(query.state);
        if (record) await processCallback(record, query);
      } catch (error) {
        logger.warn({ stage: 'callback', failure: describeFailure(error).code }, 'WhatsApp Embedded Signup callback failed.');
        if (record) {
          const scope = { organizationId: record.organizationId, actorId: record.actorId, accountId: record.accountId };
          await deps.sessions.setAttempt(scope, record.attemptId, { status: 'failed', ...describeFailure(error) }).catch(() => undefined);
        }
      }
      if (!record) logger.info({ stage: 'callback', outcome: 'state_unknown' }, 'WhatsApp Embedded Signup callback had no live state.');
      return {
        platform: record?.platform ?? 'web',
        attemptId: record?.attemptId ?? null,
        accountId: record?.accountId ?? null,
        origin,
      };
    },

    async complete(scope: SignupScope, actor: Actor, attemptId: string, selection: { phoneNumberId: string; wabaId: string }) {
      const secret = await deps.sessions.takeSecret(scope, attemptId);
      if (!secret) throw expired();
      // Only numbers granted by THIS authorization are accepted; anything else is refused.
      const candidate = secret.candidates.find((c) => c.phoneNumberId === selection.phoneNumberId && c.wabaId === selection.wabaId);
      if (!candidate) {
        await deps.sessions.saveSecret(scope, attemptId, secret);
        return { status: 'choose', candidates: secret.candidates, code: 'META_SIGNUP_NUMBER_NOT_GRANTED',
          message: 'Choose one of the numbers you shared with Aiware Os in Meta.' } satisfies SignupAttempt;
      }
      await deps.sessions.setAttempt(scope, attemptId, { status: 'connecting' });
      try {
        const connected = await finish(scope, actor, secret.token, secret.pin, candidate);
        const attempt: SignupAttempt = { status: 'connected', candidates: [{ ...candidate, ...connected }] };
        await deps.sessions.setAttempt(scope, attemptId, attempt);
        return attempt;
      } catch (error) {
        return failAndKeep(scope, attemptId, secret.token, secret.pin, secret.candidates, error);
      }
    },

    async status(scope: SignupScope, attemptId: string) {
      const attempt = await deps.sessions.getAttempt(scope, attemptId);
      if (!attempt) throw expired();
      return attempt;
    },

    async cancel(scope: SignupScope, attemptId: string) {
      const attempt = await deps.sessions.getAttempt(scope, attemptId);
      if (!attempt) return { status: 'cancelled' } satisfies SignupAttempt;
      if (attempt.status === 'connected' || attempt.status === 'connecting') return attempt;
      await deps.sessions.dropSecret(scope, attemptId);
      const cancelled: SignupAttempt = { status: 'cancelled', code: 'META_SIGNUP_CANCELLED', message: 'Connection cancelled.' };
      await deps.sessions.setAttempt(scope, attemptId, cancelled);
      return cancelled;
    },
  };
};

export const signupFlow = createSignupFlow();
