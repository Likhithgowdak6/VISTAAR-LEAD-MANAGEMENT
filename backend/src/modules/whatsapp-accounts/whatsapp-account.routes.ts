import { Router } from 'express';

import { requireFeature } from '../organizations/feature-access.service.js';
import {
  cancelEmbeddedSignup, completeEmbeddedSignup, getEmbeddedSignupAttempt, getEmbeddedSignupConfig, startEmbeddedSignup,
} from './embedded-signup.controller.js';

import {
  authenticateRequest,
  requirePasswordChanged,
  requireAccountsManage,
  requireAccountsRead,
  requireMessagesSend,
} from '../../middleware/auth.middleware.js';

import {
  connectAccount,
  connectCloudAccount,
  createAccount,
  disconnectAccount,
  disconnectCloudAccount,
  getAccount,
  getAccountQr,
  listAccounts,
  listAccountTemplates,
  listSendableAccounts,
  pauseAccount,
  removeAccount,
  resetAccount,
  resumeAccount,
  syncAccountTemplates,
  testCloudAccount,
} from './whatsapp-account.controller.js';

const whatsappAccountRouter = Router();

whatsappAccountRouter.use(authenticateRequest);
whatsappAccountRouter.use(requirePasswordChanged);

// WhatsApp is lockable. Reading the account list stays open so the inbox can still label old
// threads; connecting, pairing, sending-account lookups and every change need the feature.
const requireWhatsApp = requireFeature('whatsapp');
whatsappAccountRouter.use((req, res, next) => {
  if (req.method === 'GET' && (req.path === '/' || /^\/[0-9a-f]{24}$/i.test(req.path))) {
    next();
    return;
  }
  void requireWhatsApp(req, res, next);
});

whatsappAccountRouter.get('/', requireAccountsRead, listAccounts);
// Gated on messages.send, not accounts.read: staff hold no accounts permission at all, and
// they still need to choose which number a reply goes out from. Mounted before `/:accountId`
// so "sendable" is never parsed as an id.
whatsappAccountRouter.get('/sendable', requireMessagesSend, listSendableAccounts);
whatsappAccountRouter.post('/', requireAccountsManage, createAccount);
whatsappAccountRouter.get('/:accountId', requireAccountsRead, getAccount);
whatsappAccountRouter.get('/:accountId/qr', requireAccountsManage, getAccountQr);
whatsappAccountRouter.post('/:accountId/connect', requireAccountsManage, connectAccount);
// Cloud API connection management. Gated on accounts.manage like every other credential
// operation: pasting a token is how a number starts sending, and it is not a staff action.
whatsappAccountRouter.post('/:accountId/cloud', requireAccountsManage, connectCloudAccount);
whatsappAccountRouter.get('/:accountId/cloud/signup', requireAccountsManage, getEmbeddedSignupConfig);
whatsappAccountRouter.post('/:accountId/cloud/signup/start', requireAccountsManage, startEmbeddedSignup);
whatsappAccountRouter.get('/:accountId/cloud/signup/:attemptId', requireAccountsManage, getEmbeddedSignupAttempt);
whatsappAccountRouter.post('/:accountId/cloud/signup/:attemptId/complete', requireAccountsManage, completeEmbeddedSignup);
whatsappAccountRouter.post('/:accountId/cloud/signup/:attemptId/cancel', requireAccountsManage, cancelEmbeddedSignup);
whatsappAccountRouter.post('/:accountId/cloud/test', requireAccountsManage, testCloudAccount);
whatsappAccountRouter.delete('/:accountId/cloud', requireAccountsManage, disconnectCloudAccount);
// Reading templates is gated on messages.send, not accounts.manage: staff hold no accounts
// permission at all, and outside the 24-hour window a template is the ONLY way they can reply.
// Syncing stays on accounts.manage because it spends a Meta API call.
whatsappAccountRouter.get('/:accountId/templates', requireMessagesSend, listAccountTemplates);
whatsappAccountRouter.post(
  '/:accountId/templates/sync',
  requireAccountsManage,
  syncAccountTemplates,
);
whatsappAccountRouter.post('/:accountId/pause', requireAccountsManage, pauseAccount);
whatsappAccountRouter.post('/:accountId/resume', requireAccountsManage, resumeAccount);
whatsappAccountRouter.post('/:accountId/reset', requireAccountsManage, resetAccount);
whatsappAccountRouter.post('/:accountId/disconnect', requireAccountsManage, disconnectAccount);
whatsappAccountRouter.delete('/:accountId', requireAccountsManage, removeAccount);

export default whatsappAccountRouter;
