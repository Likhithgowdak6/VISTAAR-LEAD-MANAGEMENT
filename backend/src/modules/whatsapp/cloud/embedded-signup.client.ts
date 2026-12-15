import { env } from '../../../config/env.js';
import { logger } from '../../../config/logger.js';
import { createHttpError } from '../../../utils/http-error.js';

export const SIGNUP_GRAPH_VERSION = 'v27.0';

export const signupConfiguration = () => {
  const appId = env.WHATSAPP_EMBEDDED_SIGNUP_APP_ID || env.META_APP_ID;
  const configId = env.WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID;
  const appSecret = env.WHATSAPP_CLOUD_APP_SECRET || env.META_APP_SECRET;
  return {
    available: Boolean(env.WHATSAPP_CLOUD_ENABLED && /^\d+$/.test(appId) &&
      /^\d+$/.test(configId) && appSecret && env.WHATSAPP_CLOUD_WEBHOOK_VERIFY_TOKEN),
    appId, configId, appSecret,
  };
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
  typeof value === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(value) ? value : undefined;

// Never log raw fetch errors, Graph bodies, or URLs because they can contain secrets.
const signupGraphRequest = async (
  stage: 'exchange' | 'register', path: string, init: RequestInit = {}, fetchFn: typeof fetch = fetch,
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
      ...(stage === 'exchange' ? { explicitRedirect: Boolean(env.WHATSAPP_EMBEDDED_SIGNUP_REDIRECT_URI) } : {}),
      graphTraceId: graphTraceId(traceHeader) ?? graphTraceId(graphError?.fbtrace_id),
    }, 'WhatsApp Embedded Signup Graph request failed.');
    throw createHttpError({
      statusCode: 502,
      code: redirectMismatch ? 'META_SIGNUP_REDIRECT_MISMATCH' : 'META_SIGNUP_REQUEST_FAILED',
      message: redirectMismatch
        ? 'Meta rejected the WhatsApp sign-in redirect. Contact Vistaar support.'
        : 'Meta could not finish the connection. Check your Meta setup and try Connect with Meta again.',
    });
  }
};

export const exchangeSignupCode = async (code: string, fetchFn: typeof fetch = fetch) => {
  const { appId, appSecret } = signupConfiguration();
  const query = new URLSearchParams({ client_id: appId, client_secret: appSecret, code });
  if (env.WHATSAPP_EMBEDDED_SIGNUP_REDIRECT_URI) {
    query.set('redirect_uri', env.WHATSAPP_EMBEDDED_SIGNUP_REDIRECT_URI);
  }
  const body = await signupGraphRequest('exchange', `oauth/access_token?${query}`, {}, fetchFn);
  if (typeof body.access_token !== 'string' || body.access_token.length < 20) {
    throw createHttpError({ statusCode: 502, code: 'META_SIGNUP_TOKEN_MISSING',
      message: 'Meta did not return a business token. Start Connect with Meta again.' });
  }
  return body.access_token;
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
