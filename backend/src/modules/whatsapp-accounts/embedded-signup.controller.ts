import { type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuthContext } from '../../middleware/auth.middleware.js';
import { asyncHandler } from '../../utils/async-handler.js';
import { createHttpError } from '../../utils/http-error.js';
import { parseWithSchema } from '../../utils/parse-with-schema.js';
import { buildSignupAuthorizeUrl, signupConfiguration } from '../whatsapp/cloud/embedded-signup.client.js';
import { embeddedSignupSessions } from '../whatsapp/cloud/embedded-signup.service.js';
import { signupFlow } from './embedded-signup.flow.js';
import { findAccountById } from './whatsapp-account.repository.js';
import { accountIdParamsSchema } from './whatsapp-account.validation.js';

export const ANDROID_PACKAGE = 'com.vistaarverse.leadmanagement';
const attemptParamsSchema = accountIdParamsSchema.extend({ attemptId: z.string().regex(/^[A-Za-z0-9_-]{22}$/) });
const startSchema = z.object({
  pin: z.string().regex(/^\d{6}$/),
  platform: z.enum(['web', 'android']).default('web'),
});
const completeSchema = z.object({
  phoneNumberId: z.string().regex(/^\d{5,32}$/),
  wabaId: z.string().regex(/^\d{5,32}$/),
});

const scopeFor = async (req: Request) => {
  const auth = requireAuthContext(req);
  const { accountId } = parseWithSchema({ schema: accountIdParamsSchema, value: req.params, source: 'Params' });
  const account = await findAccountById({ accountId, organizationId: auth.organization._id });
  if (!account || account.status === 'removed') {
    throw createHttpError({ statusCode: 404, code: 'ACCOUNT_NOT_FOUND', message: 'WhatsApp account not found.' });
  }
  if (account.provider !== 'cloud') {
    throw createHttpError({ statusCode: 409, code: 'ACCOUNT_NOT_CLOUD', message: 'Choose an Official WhatsApp API account.' });
  }
  return { organizationId: String(auth.organization._id), actorId: String(auth.user._id), accountId };
};
const attemptFor = (req: Request) =>
  parseWithSchema({ schema: attemptParamsSchema, value: req.params, source: 'Params' }).attemptId;
const assertConfigured = () => {
  if (!signupConfiguration().available) {
    throw createHttpError({ statusCode: 503, code: 'META_SIGNUP_NOT_CONFIGURED',
      message: 'Connect with Meta is not enabled yet. Ask your platform administrator to complete Meta setup.' });
  }
};
const noStore = (res: Response) => res.setHeader('Cache-Control', 'no-store');

export const getEmbeddedSignupConfig = asyncHandler(async (req, res) => {
  await scopeFor(req);
  noStore(res);
  res.json({ data: { available: signupConfiguration().available } });
});

export const startEmbeddedSignup = asyncHandler(async (req, res) => {
  const scope = await scopeFor(req);
  assertConfigured();
  const body = parseWithSchema({ schema: startSchema, value: req.body ?? {}, source: 'Body' });
  const { state, attemptId } = await embeddedSignupSessions.start(scope, body);
  noStore(res);
  res.json({ data: { attemptId, authorizeUrl: buildSignupAuthorizeUrl(state) } });
});

export const getEmbeddedSignupAttempt = asyncHandler(async (req, res) => {
  const scope = await scopeFor(req);
  const attempt = await signupFlow.status(scope, attemptFor(req));
  noStore(res);
  res.json({ data: attempt });
});

export const completeEmbeddedSignup = asyncHandler(async (req, res) => {
  const scope = await scopeFor(req);
  assertConfigured();
  const attemptId = attemptFor(req);
  const body = parseWithSchema({ schema: completeSchema, value: req.body ?? {}, source: 'Body' });
  const attempt = await signupFlow.complete(scope, requireAuthContext(req).user, attemptId, body);
  noStore(res);
  res.json({ data: attempt });
});

export const cancelEmbeddedSignup = asyncHandler(async (req, res) => {
  const scope = await scopeFor(req);
  const attempt = await signupFlow.cancel(scope, attemptFor(req));
  noStore(res);
  res.json({ data: attempt });
});

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] as string));

/** A page for the phone's browser. It holds nothing secret: an attempt id is useless without a session. */
export const androidReturnPage = ({ origin, attemptId, accountId }: { origin: string; attemptId: string | null; accountId: string | null }) => {
  const host = origin ? new URL(origin).host : '';
  const query = attemptId && accountId ? `?${new URLSearchParams({ attempt: attemptId, account: accountId })}` : '';
  const intent = `intent://${host}/app/whatsapp-signup${query}#Intent;scheme=https;package=${ANDROID_PACKAGE};end`;
  const title = attemptId ? 'Return to Aiware Os' : 'This link has expired';
  const body = attemptId
    ? 'Meta sign-in is complete. Return to the Aiware Os app to see whether your WhatsApp number connected.'
    : 'This sign-in link expired or was already used. Return to the Aiware Os app to see the result or start again.';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>${escapeHtml(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;display:grid;min-height:100vh;place-items:center;background:#f6f7f9;color:#14181f}
main{max-width:22rem;padding:2rem 1.5rem;text-align:center}a{display:block;margin-top:1.5rem;padding:.9rem 1rem;border-radius:.6rem;background:#1f6f4a;color:#fff;text-decoration:none;font-weight:600}
p.small{font-size:.875rem;color:#5b6472}</style></head><body><main><h1 style="font-size:1.25rem">${escapeHtml(title)}</h1>
<p>${escapeHtml(body)}</p><a href="${escapeHtml(intent)}">Open the Aiware Os app</a>
<p class="small">If the app does not open, switch back to it yourself. It checks the connection when you return.</p></main></body></html>`;
};

/**
 * Meta's fixed redirect URI. Public by necessity (Meta's redirect carries no CRM session): the
 * single-use state is the credential, and authority is re-checked inside the flow.
 */
export const embeddedSignupCallback = asyncHandler(async (req, res) => {
  const outcome = await signupFlow.handleCallback(req.query as Record<string, unknown>);
  noStore(res);
  // The callback URL holds Meta's code; never let it leak into the next page's Referer.
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (!outcome.origin) {
    res.status(503).type('text/plain').send('WhatsApp signup is not configured.');
    return;
  }
  if (outcome.platform === 'android') {
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
    res.status(200).type('html').send(androidReturnPage(outcome));
    return;
  }
  const target = new URL('/', outcome.origin);
  if (outcome.attemptId && outcome.accountId) {
    target.searchParams.set('whatsappSignup', outcome.attemptId);
    target.searchParams.set('whatsappAccount', outcome.accountId);
  } else {
    target.searchParams.set('whatsappSignup', 'expired');
  }
  res.redirect(303, target.toString());
});
