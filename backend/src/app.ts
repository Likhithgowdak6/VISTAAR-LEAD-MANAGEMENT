import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';

import { env } from './config/env.js';
import { notFoundHandler, errorHandler } from './middleware/error.middleware.js';
import { rateLimitMiddleware } from './middleware/rate-limit.middleware.js';
import { requestContextMiddleware } from './middleware/request-context.middleware.js';
import aiBrainRouter from './modules/ai-brain/ai-brain.routes.js';
import aiKnowledgeRouter from './modules/ai-knowledge/ai-knowledge.routes.js';
import authRouter from './modules/auth/auth.routes.js';
import contactRouter from './modules/contacts/contact.routes.js';
import analyticsRouter from './modules/analytics/analytics.routes.js';
import conversationRouter from './modules/conversations/conversation.routes.js';
import messageRouter from './modules/media/media.routes.js';
import testDataRouter from './modules/dev-tools/test-data.routes.js';
import callRouter from './modules/calls/call-record.routes.js';
import followUpRouter from './modules/followups/followup.routes.js';
import pushRouter from './modules/push/push.routes.js';
import healthRouter from './modules/health/health.routes.js';
import leadSourceRouter from './modules/lead-sources/lead-source.routes.js';
import metaPublicRouter from './modules/lead-sources/meta-public.routes.js';
import cloudPublicRouter from './modules/whatsapp/cloud/cloud-public.routes.js';
import instagramPublicRouter from './modules/instagram/instagram-public.routes.js';
import instagramRouter from './modules/instagram/instagram.routes.js';
import messageTemplateRouter from './modules/message-templates/message-template.routes.js';
import starredMessageRouter from './modules/starred-messages/starred-message.routes.js';
import organizationSettingsRouter from './modules/organizations/organization-settings.routes.js';
import realtimeRouter from './modules/realtime/realtime.routes.js';
import stageRouter from './modules/stages/stage.routes.js';
import tagRouter from './modules/tags/tag.routes.js';
import userRouter from './modules/users/user.routes.js';
import whatsappAccountRouter from './modules/whatsapp-accounts/whatsapp-account.routes.js';
import { embeddedSignupCallback } from './modules/whatsapp-accounts/embedded-signup.controller.js';

import { createGatewayRouter } from './modules/whatsapp/gateway.routes.js';
import { createInstagramGatewayRouter } from './modules/instagram/instagram-gateway.routes.js';

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', env.TRUST_PROXY_HOPS);

app.use(
  helmet({
    // The SPA is served from a different origin than the API, so helmet's
    // same-origin default would be wrong here.
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  }),
);

app.use((req: Request, res: Response, next: NextFunction) => {
  // Credentialed CORS forbids a wildcard, so echo back the request origin only when it is on
  // the allowlist. Falls back to the first configured origin for non-browser callers.
  const requestOrigin = req.headers.origin;
  const allowedOrigin =
    requestOrigin !== undefined && env.FRONTEND_ORIGIN.includes(requestOrigin)
      ? requestOrigin
      : env.FRONTEND_ORIGIN[0];

  res.header('Access-Control-Allow-Origin', allowedOrigin);
  res.header('Vary', 'Origin');
  res.header('Access-Control-Allow-Credentials', 'true');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Request-Id');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');

  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }

  next();
});

app.use(
  express.json({
    limit: '3mb',
    /**
     * Keeps the raw bytes alongside the parsed body, for Meta's webhook signature.
     *
     * The signature is an HMAC over exactly what was sent. Re-serializing `req.body` produces
     * different key order and whitespace, so the digest never matches - and the only way to
     * "fix" that without the raw body is to stop verifying, which would leave the webhook open
     * to anyone who learns its URL.
     *
     * Attached for every request rather than only the webhook because the parser is mounted once
     * here; a 1mb body is already the ceiling, so the extra reference costs nothing meaningful.
     */
    verify: (req, _res, buffer) => {
      (req as unknown as { rawBody?: Buffer }).rawBody = buffer;
    },
  }),
);
app.use(requestContextMiddleware);
app.use(rateLimitMiddleware);

app.use('/internal/v1/whatsapp', createGatewayRouter());
// Python's composer calls this to spend the Instagram Page token, which lives here. Internal
// only, same service-key compare as above - keep /internal/* off public ingress.
app.use('/internal/v1/instagram', createInstagramGatewayRouter());

app.use('/api/v1/health', healthRouter);
app.use('/api/v1/auth', authRouter);
app.use('/api/v1/users', userRouter);
app.use('/api/v1/conversations', conversationRouter);
app.use('/api/v1/analytics', analyticsRouter);
app.use('/api/v1/messages', messageRouter);
app.use('/api/v1/contacts', contactRouter);
app.use('/api/v1/tags', tagRouter);
app.use('/api/v1/stages', stageRouter);
app.use('/api/v1/ai/knowledge', aiKnowledgeRouter);
app.use('/api/v1/templates', messageTemplateRouter);
app.use('/api/v1/starred-messages', starredMessageRouter);
app.use('/api/v1/ai-brain', aiBrainRouter);
app.use('/api/v1/follow-ups', followUpRouter);
app.use('/api/v1/calls', callRouter);
app.use('/api/v1/push', pushRouter);
app.use('/api/v1/lead-sources', leadSourceRouter);
// Meta calls these two itself, so they carry no session and cannot sit behind authenticateRequest.
// Mounted on their own path rather than inside the router above, so the separation survives
// somebody reordering that file. Each proves its own authenticity - see meta-public.routes.ts.
app.use('/api/v1/meta', metaPublicRouter);
// The same arrangement for WhatsApp, on its own path and its own verify token - see
// whatsapp/cloud/cloud-public.routes.ts for why it is not folded into the router above.
app.use('/api/v1/whatsapp/cloud', cloudPublicRouter);
// And the same again for Instagram DMs, on its own path, its own verify token and its own
// app secret - so rotating any one of the three cannot silence the other two.
app.use('/api/v1/instagram', instagramPublicRouter);
// The authenticated settings routes share the path but not the file, so the webhook above can
// never end up behind authenticateRequest. Express matches in order, and the public router
// only claims /webhook.
app.use('/api/v1/instagram', instagramRouter);
// Meta's fixed Embedded Signup redirect. Mounted ahead of the authenticated router: the browser
// arrives from facebook.com with no CRM session, and the single-use state is its credential.
app.get('/api/v1/whatsapp-accounts/signup/callback', embeddedSignupCallback);
app.use('/api/v1/whatsapp-accounts', whatsappAccountRouter);
app.use('/api/v1/realtime', realtimeRouter);
app.use('/api/v1/settings', organizationSettingsRouter);
// NEVER in production. This router can wipe every conversation, contact and message in the
// organization in one request, and it can place real phone calls. It is genuinely useful while
// testing, so it is gated rather than deleted - but the gate is here, at the mount, so that in
// production the path does not exist at all and there is no permission check left to get wrong.
//
// Checked against NODE_ENV rather than a dedicated flag on purpose: an extra DEV_TOOLS_ENABLED
// variable is one more thing to copy to the server and forget to turn off, and "forgot to turn it
// off" is exactly the failure this is preventing.
if (env.NODE_ENV !== 'production') {
  app.use('/api/v1/dev-tools', testDataRouter);
}

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
