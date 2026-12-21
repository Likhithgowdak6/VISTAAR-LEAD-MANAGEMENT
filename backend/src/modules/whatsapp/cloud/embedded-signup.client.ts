import { env } from '../../../config/env.js';
import { logger } from '../../../config/logger.js';
import { createHttpError } from '../../../utils/http-error.js';

export const SIGNUP_GRAPH_VERSION = 'v27.0';
export const SIGNUP_CALLBACK_PATH = '/api/v1/whatsapp-accounts/signup/callback';

/**
 * The one redirect URI used for BOTH the Meta dialog and the code exchange.
 *
 * FB.login() hands Meta its own per-session xd_arbiter redirect, which the server can never
 * repeat exactly, so the exchange failed with Graph 100/36008. Building the Facebook Login for
 * Business dialog ourselves with a fixed callback makes the two values identical by construction.
 */
export const signupCallbackUrl = (): string => {
  if (env.WHATSAPP_EMBEDDED_SIGNUP_CALLBACK_URL) return env.WHATSAPP_EMBEDDED_SIGNUP_CALLBACK_URL;
  const origins: string[] = Array.isArray(env.FRONTEND_ORIGIN) ? env.FRONTEND_ORIGIN : [];
  const origin = origins.find((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1';
    } catch {
      return false;
    }
  });
  return origin ? `${new URL(origin).origin}${SIGNUP_CALLBACK_PATH}` : '';
};

/** Where the browser lands in the dashboard afterwards: the callback's own origin. */
export const signupAppOrigin = (): string => {
  const callback = signupCallbackUrl();
  return callback ? new URL(callback).origin : '';
};

export const signupConfiguration = () => {
  const appId = env.WHATSAPP_EMBEDDED_SIGNUP_APP_ID || env.META_APP_ID;
  const configId = env.WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID;
  const appSecret = env.WHATSAPP_CLOUD_APP_SECRET || env.META_APP_SECRET;
  const callbackUrl = signupCallbackUrl();
  return {
    available: Boolean(env.WHATSAPP_CLOUD_ENABLED && /^\d+$/.test(appId) &&
      /^\d+$/.test(configId) && appSecret && env.WHATSAPP_CLOUD_WEBHOOK_VERIFY_TOKEN && callbackUrl),
    appId, configId, appSecret, callbackUrl,
  };
};

/** The Facebook Login for Business dialog, launched with the Embedded Signup configuration. */
export const buildSignupAuthorizeUrl = (state: string): string => {
  const { appId, configId, callbackUrl } = signupConfiguration();
  const url = new URL(`https://www.facebook.com/${SIGNUP_GRAPH_VERSION}/dialog/oauth`);
  url.search = new URLSearchParams({
    client_id: appId,
    redirect_uri: callbackUrl,
    state,
    config_id: configId,
    response_type: 'code',
    override_default_response_type: 'true',
    extras: JSON.stringify({ setup: {} }),
  }).toString();
  return url.toString();
};

const graphFailureReason = (message: unknown) => {
  if (typeof message !== 'string') return undefined;
  if (/redirect[ _-]?uri/i.test(message)) return 'redirect_uri';
  if (/code.*(?:redeemed|already used)/i.test(message)) return 'code_used';
  if (/code.*(?:expired|invalid)|(?:invalid|expired).*code/i.test(message)) return 'code_invalid';
  if (/app secret|client secret/i.test(message)) return 'app_secret';
  if (/inactive|development mode|app.*disabled/i.test(message)) return 'app_access';
  if (/permission|not authorized/i.test(message)) return 'permission';
  return undefined;
};

const graphTraceId = (value: unknown) =>
  typeof value === 'string' && /^[A-Za-z0-9_/+=-]{8,64}$/.test(value) ? value : undefined;

type SignupStage = 'exchange' | 'debug_token' | 'phone_numbers' | 'register';

// Never log raw fetch errors, Graph bodies, or URLs because they can contain secrets.
const signupGraphRequest = async (
  stage: SignupStage, path: string, init: RequestInit = {}, fetchFn: typeof fetch = fetch,
): Promise<Record<string, unknown>> => {
  let graphStatus: number | undefined;
  let graphError: Record<string, unknown> | null = null;
  let traceHeader: string | null = null;
  try {
    const response = await fetchFn(`https://graph.facebook.com/${SIGNUP_GRAPH_VERSION}/${path}`, {
      ...init, redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    graphStatus = response.status;
    traceHeader = response.headers.get('x-fb-trace-id');
    const body: unknown = await response.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    if (!response.ok || 'error' in body) {
      if ('error' in body && body.error && typeof body.error === 'object') {
        graphError = body.error as Record<string, unknown>;
      }
      throw new Error();
    }
    return body as Record<string, unknown>;
  } catch {
    const redirectMismatch = stage === 'exchange' && graphError?.code === 100 && graphError.error_subcode === 36008;
    logger.warn({
      stage, graphStatus,
      graphCode: Number.isInteger(graphError?.code) ? graphError?.code : undefined,
      graphSubcode: Number.isInteger(graphError?.error_subcode) ? graphError?.error_subcode : undefined,
      graphFailure: redirectMismatch ? 'redirect_uri' : graphFailureReason(graphError?.message),
      graphTraceId: graphTraceId(traceHeader) ?? graphTraceId(graphError?.fbtrace_id),
    }, 'WhatsApp Embedded Signup Graph request failed.');
    throw createHttpError({
      statusCode: 502,
      code: redirectMismatch ? 'META_SIGNUP_REDIRECT_MISMATCH' : 'META_SIGNUP_REQUEST_FAILED',
      message: redirectMismatch
        ? 'Meta rejected the WhatsApp sign-in redirect. Contact Aiware Os support.'
        : 'Meta could not finish the connection. Check your Meta setup and try Connect with Meta again.',
    });
  }
};

export const exchangeSignupCode = async (code: string, fetchFn: typeof fetch = fetch) => {
  const { appId, appSecret, callbackUrl } = signupConfiguration();
  // redirect_uri is required and must be identical to the dialog's (manual login flow docs).
  const query = new URLSearchParams({ client_id: appId, client_secret: appSecret, redirect_uri: callbackUrl, code });
  const body = await signupGraphRequest('exchange', `oauth/access_token?${query}`, {}, fetchFn);
  if (typeof body.access_token !== 'string' || body.access_token.length < 20) {
    throw createHttpError({ statusCode: 502, code: 'META_SIGNUP_TOKEN_MISSING',
      message: 'Meta did not return a business token. Start Connect with Meta again.' });
  }
  return body.access_token;
};

export interface SignupCandidate {
  wabaId: string;
  phoneNumberId: string;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
}

const MAX_WABAS = 10;
const MAX_NUMBERS = 25;
const metaId = (value: unknown) => (typeof value === 'string' || typeof value === 'number') &&
  /^\d{5,32}$/.test(String(value)) ? String(value) : null;
const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 120) : null);

/**
 * The WhatsApp assets THIS authorization granted, and nothing else.
 *
 * Without the SDK popup there is no WA_EMBEDDED_SIGNUP message carrying waba_id/phone_number_id.
 * Meta documents reading them from debug_token: granular_scopes lists the Business Accounts that
 * granted whatsapp_business_management, newest first. Numbers are then listed with the new token.
 */
export const discoverSignupAssets = async (
  accessToken: string, fetchFn: typeof fetch = fetch,
): Promise<SignupCandidate[]> => {
  const { appId, appSecret } = signupConfiguration();
  const debug = await signupGraphRequest('debug_token', `debug_token?${new URLSearchParams({ input_token: accessToken })}`, {
    headers: { Authorization: `Bearer ${appId}|${appSecret}` },
  }, fetchFn);
  const data = (debug.data && typeof debug.data === 'object' ? debug.data : {}) as Record<string, unknown>;
  if (data.is_valid !== true || String(data.app_id ?? '') !== appId) {
    throw createHttpError({ statusCode: 502, code: 'META_SIGNUP_TOKEN_INVALID',
      message: 'Meta did not confirm this authorization for Aiware Os. Start Connect with Meta again.' });
  }
  const scopes = Array.isArray(data.granular_scopes) ? data.granular_scopes as Array<Record<string, unknown>> : [];
  const management = scopes.find((entry) => entry?.scope === 'whatsapp_business_management');
  const wabaIds = [...new Set((Array.isArray(management?.target_ids) ? management.target_ids : [])
    .map(metaId).filter((id): id is string => Boolean(id)))].slice(0, MAX_WABAS);

  const candidates: SignupCandidate[] = [];
  for (const wabaId of wabaIds) {
    const page = await signupGraphRequest('phone_numbers', `${wabaId}/phone_numbers?${new URLSearchParams({
      fields: 'id,display_phone_number,verified_name', limit: String(MAX_NUMBERS),
    })}`, { headers: { Authorization: `Bearer ${accessToken}` } }, fetchFn);
    for (const number of Array.isArray(page.data) ? page.data as Array<Record<string, unknown>> : []) {
      const phoneNumberId = metaId(number?.id);
      if (!phoneNumberId || candidates.some((c) => c.phoneNumberId === phoneNumberId)) continue;
      candidates.push({ wabaId, phoneNumberId,
        displayPhoneNumber: text(number.display_phone_number), verifiedName: text(number.verified_name) });
    }
  }
  return candidates;
};

export const registerSignupPhone = async (
  phoneNumberId: string, accessToken: string, pin: string, fetchFn: typeof fetch = fetch,
) => {
  if (!/^\d{5,32}$/.test(phoneNumberId) || !/^\d{6}$/.test(pin)) {
    throw createHttpError({ statusCode: 400, code: 'META_SIGNUP_INVALID_REGISTRATION',
      message: 'A valid phone number and six-digit verification PIN are required.' });
  }
  const result = await signupGraphRequest('register', `${phoneNumberId}/register`, {
    method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', pin }),
  }, fetchFn);
  if (result.success !== true) {
    throw createHttpError({ statusCode: 502, code: 'META_SIGNUP_REGISTRATION_FAILED',
      message: 'Meta did not confirm number registration. The account has not been connected.' });
  }
};
