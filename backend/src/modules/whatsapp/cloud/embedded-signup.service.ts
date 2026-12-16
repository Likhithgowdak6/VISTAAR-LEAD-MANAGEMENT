import { createHash, randomBytes } from 'node:crypto';
import { getRedisClient } from '../../../config/redis.js';
import { createHttpError } from '../../../utils/http-error.js';
import { decryptCloudAccessTokenFromStorage, encryptCloudAccessTokenForStorage } from './cloud-credentials.service.js';
import { type SignupCandidate } from './embedded-signup.client.js';

/** Meta's dialog plus the business steps rarely take long; an abandoned attempt expires. */
export const STATE_TTL_SECONDS = 600;
const ATTEMPT_TTL_SECONDS = 900;
const SECRET_TTL_SECONDS = 600;

export interface SignupScope { organizationId: string; actorId: string; accountId: string }
export type SignupPlatform = 'web' | 'android';
export type SignupStatus = 'waiting' | 'connecting' | 'choose' | 'connected' | 'cancelled' | 'failed';
export interface SignupAttempt {
  status: SignupStatus;
  code?: string;
  message?: string;
  candidates?: SignupCandidate[];
}
export interface SignupStateRecord extends SignupScope { attemptId: string; platform: SignupPlatform; pin: unknown }

interface Store {
  set(key: string, value: string, options: { EX: number; NX?: true }): Promise<unknown>;
  get(key: string): Promise<string | null>;
  getDel(key: string): Promise<string | null>;
  del(key: string): Promise<unknown>;
}

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const ATTEMPT_ID = /^[A-Za-z0-9_-]{22}$/;
const STATE = /^[a-f0-9]{64}$/;
// Attempt keys are bound to the tenant, administrator AND target account, so knowing an attempt
// id is useless from another workspace, user or account. The raw state never appears in a key.
const attemptKey = (scope: SignupScope, attemptId: string, kind: 'attempt' | 'secret') => {
  if (!ATTEMPT_ID.test(attemptId)) throw expired();
  return `whatsapp:signup:${kind}:${sha(JSON.stringify([scope.organizationId, scope.actorId, scope.accountId, attemptId]))}`;
};
const stateKey = (state: string) => `whatsapp:signup:state:${sha(state)}`;
export const expired = () => createHttpError({ statusCode: 409, code: 'META_SIGNUP_SESSION_EXPIRED',
  message: 'This connection attempt expired or was already used. Start Connect with Meta again.' });

export const createEmbeddedSignupSessions = ({
  store = () => getRedisClient() as unknown as Store,
  encrypt = encryptCloudAccessTokenForStorage,
  decrypt = decryptCloudAccessTokenFromStorage,
} = {}) => {
  const seal = (value: string) => {
    const envelope = encrypt(value);
    if (!envelope) throw new Error('Unable to encrypt a Meta signup secret.');
    return envelope;
  };
  const open = (envelope: unknown) => {
    const value = decrypt(envelope as Parameters<typeof decrypt>[0]);
    if (!value) throw expired();
    return value;
  };
  const parse = <T>(raw: string | null): T | null => {
    if (!raw) return null;
    try { return JSON.parse(raw) as T; } catch { return null; }
  };

  return {
    /** Redis outages fail closed: there is no in-memory fallback for any of this. */
    async start(scope: SignupScope, { pin, platform }: { pin: string; platform: SignupPlatform }) {
      const state = randomBytes(32).toString('hex');
      const attemptId = randomBytes(16).toString('base64url');
      const record: SignupStateRecord = { ...scope, attemptId, platform, pin: seal(pin) };
      await store().set(attemptKey(scope, attemptId, 'attempt'), JSON.stringify({ status: 'waiting' }), { EX: ATTEMPT_TTL_SECONDS });
      await store().set(stateKey(state), JSON.stringify(record), { EX: STATE_TTL_SECONDS, NX: true });
      return { state, attemptId };
    },

    /** GETDEL: a replayed or duplicate callback finds nothing and changes nothing. */
    async takeState(state: unknown): Promise<SignupStateRecord | null> {
      if (typeof state !== 'string' || !STATE.test(state)) return null;
      const record = parse<SignupStateRecord>(await store().getDel(stateKey(state)));
      return record && ATTEMPT_ID.test(record.attemptId) ? record : null;
    },

    openPin(record: SignupStateRecord) { return open(record.pin); },

    async getAttempt(scope: SignupScope, attemptId: string): Promise<SignupAttempt | null> {
      return parse<SignupAttempt>(await store().get(attemptKey(scope, attemptId, 'attempt')));
    },

    async setAttempt(scope: SignupScope, attemptId: string, attempt: SignupAttempt) {
      await store().set(attemptKey(scope, attemptId, 'attempt'), JSON.stringify(attempt), { EX: ATTEMPT_TTL_SECONDS });
    },

    /** The token and PIN only ever rest encrypted, and only until a number is chosen. */
    async saveSecret(scope: SignupScope, attemptId: string,
      secret: { token: string; pin: string; candidates: SignupCandidate[] }) {
      await store().set(attemptKey(scope, attemptId, 'secret'), JSON.stringify({
        token: seal(secret.token), pin: seal(secret.pin), candidates: secret.candidates,
      }), { EX: SECRET_TTL_SECONDS });
    },

    /** Claimed with GETDEL so two simultaneous completions cannot both run. */
    async takeSecret(scope: SignupScope, attemptId: string) {
      const raw = parse<{ token: unknown; pin: unknown; candidates: SignupCandidate[] }>(
        await store().getDel(attemptKey(scope, attemptId, 'secret')));
      if (!raw) return null;
      return { token: open(raw.token), pin: open(raw.pin), candidates: Array.isArray(raw.candidates) ? raw.candidates : [] };
    },

    async dropSecret(scope: SignupScope, attemptId: string) {
      await store().del(attemptKey(scope, attemptId, 'secret'));
    },
  };
};

export const embeddedSignupSessions = createEmbeddedSignupSessions();
