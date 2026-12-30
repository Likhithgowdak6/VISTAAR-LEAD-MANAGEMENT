/**
 * Sends a message to the owner - the WhatsApp-side half of the approval channel (see
 * ../../ai-brain/owner-approval-card.service.ts).
 *
 * Two shapes, chosen by whether an owner number is configured - in the organization's own
 * settings (../../organizations/organization-settings.service.ts) or, failing that, the
 * WHATSAPP_OWNER_NUMBER env default:
 *
 *  - set   -> the owner is a separate phone. The agent messages them like any other chat. This
 *             is the normal setup: the agent number talks to leads, the owner watches from their
 *             own phone and answers there.
 *  - empty -> the older single-phone fallback, where the agent writes into its own "message
 *             yourself" chat and the owner reads it on the agent's device.
 *
 * Either way this is a direct, immediate send to a person on the business's own side, never a
 * lead-facing message, so it deliberately skips the allowlist/quiet-hours/human-delay guard
 * stack in ../delivery/outbound-delivery.service.ts. Those guards exist to protect leads from
 * over-automated outreach; throttling the owner's own alerts would only make them late.
 */
import { env, type Env } from '../../../config/env.js';
import { logger } from '../../../config/logger.js';
import { getOrganizationSettingsService } from '../../organizations/organization-settings.service.js';
import { workspaceFeatureEnabled } from '../../organizations/feature-access.service.js';
import { type ObjectIdLike } from '../../../types/common.js';
import { getSessionManager } from '../sessions/session-manager.instance.js';
import { type ReplyButton } from '../providers/whatsapp-provider.interface.js';
import { WhatsAppProviderError } from '../whatsapp.errors.js';
import { createNumberAllowlist } from './allowlist.js';
import {
  createEchoGuardService as defaultCreateEchoGuardService,
  type EchoGuardService,
} from './echo-guard.service.js';

/** The same question as `text`, asked with buttons. `text` stays the version that needs none. */
export interface OwnerButtons {
  text: string;
  buttons: ReplyButton[];
}

export interface NotifyOwnerParams {
  accountId?: ObjectIdLike;
  /**
   * Whose owner number to use. When absent (a caller with no organization in scope) this falls
   * back to the WHATSAPP_OWNER_NUMBER env default exactly as it did before settings existed.
   */
  organizationId?: ObjectIdLike;
  text?: string;
  buttons?: OwnerButtons;
}

export interface NotifyOwnerResult {
  providerMessageId: string | null;
  /**
   * Set when test mode refused the send. Callers already handle a null id (no session, no owner
   * number); this says which of those it was, for the log and for tests.
   */
  blocked?: 'not_on_test_allowlist' | 'feature_locked:whatsapp';
}

/**
 * The slice of the session manager this needs - deliberately NOT the real
 * `WhatsAppSessionManager` type from session-manager.service.ts. That type transitively depends
 * (through session-manager.service -> inbound-router.service -> owner-reply.service ->
 * owner-approval-card.service, which itself uses this module) on this module's own exported
 * types, which would make the two files' types circularly reference each other. A structurally
 * equivalent, standalone interface breaks that cycle; `getSessionManager()`'s real return value
 * satisfies it as-is.
 */
export interface OwnerNotifySessionManager {
  getOwnJid: (accountId: ObjectIdLike | undefined) => string | null;
  sendTextMessage: (options?: {
    accountId?: ObjectIdLike;
    to?: string;
    text?: string;
    buttons?: ReplyButton[];
  }) => Promise<{ providerMessageId?: string | null } | null | undefined>;
}

/**
 * The slice of the organization-settings service this needs. A standalone structural interface
 * for the same reason `OwnerNotifySessionManager` above is one: it keeps this module's types
 * independent of anything that might import back into it.
 */
export interface OwnerNotifySettingsService {
  getOwnerNumber: (params?: { organizationId?: ObjectIdLike }) => Promise<string>;
}

export interface CreateOwnerNotifyServiceOptions {
  sessionManager?: OwnerNotifySessionManager;
  echoGuardService?: EchoGuardService;
  organizationSettingsService?: OwnerNotifySettingsService;
  config?: Env;
  /** Entitlement check, injectable for tests. Defaults to the real resolver. */
  featureEnabled?: (organizationId: ObjectIdLike, key: 'whatsapp') => Promise<boolean>;
}

/**
 * The owner's phone as a WhatsApp JID, or null when no separate owner number is configured (in
 * which case the caller falls back to the account's own self-chat).
 */
export const ownerJidFromConfig = (rawNumber: unknown): string | null => {
  const digits = String(rawNumber ?? '').replace(/\D/g, '');

  return digits === '' ? null : `${digits}@s.whatsapp.net`;
};

/**
 * Explicit (not inferred) on purpose: `createOwnerNotifyService`'s own default `sessionManager`
 * value comes from `getSessionManager()`, whose real type transitively depends - through
 * session-manager.service -> inbound-router.service -> owner-reply.service ->
 * owner-approval-card.service - back on this file's own exported types. Without an explicit
 * annotation here TS cannot infer this function's return type without first resolving that
 * whole cycle, which needs this function's type to resolve it. Declaring the shape up front
 * breaks that regress; every other file in the cycle carries the same annotation for the same
 * reason (search "self-referential" in this codebase's Phase 2 files).
 */
const userOf = (jid: string | null | undefined): string => (jid ?? '').split('@')[0]!.split(':')[0]!;

/** `all`, `off`, or the ids of the workspaces that get buttons. */
const buttonsAllowed = (setting: string, organizationId: ObjectIdLike | undefined): boolean =>
  setting === 'all' ||
  (organizationId !== undefined &&
    setting.split(',').some((id) => id.trim() === organizationId.toString()));

export interface OwnerNotifyServiceHandle {
  notifyOwner: (params?: NotifyOwnerParams) => Promise<NotifyOwnerResult>;
}

export const createOwnerNotifyService = ({
  sessionManager = getSessionManager(),
  echoGuardService = defaultCreateEchoGuardService(),
  organizationSettingsService = getOrganizationSettingsService(),
  config = env,
  featureEnabled = workspaceFeatureEnabled,
}: CreateOwnerNotifyServiceOptions = {}): OwnerNotifyServiceHandle => {
  const allowlist = createNumberAllowlist(String(config?.WHATSAPP_TEST_ALLOWED_NUMBERS ?? ''));

  const notifyOwner = async ({
    accountId,
    organizationId,
    text,
    buttons,
  }: NotifyOwnerParams = {}): Promise<NotifyOwnerResult> => {
    // WhatsApp locked: nothing goes out on the number, owner alerts included. Answered like the
    // test-mode block (handled, not an error), so callers do not retry it every tick. A failed
    // read throws, which sends nothing. Without an organization there is nothing to check.
    if (organizationId && !(await featureEnabled(organizationId, 'whatsapp'))) {
      return { providerMessageId: null, blocked: 'feature_locked:whatsapp' };
    }

    // The organization's own setting wins, then the env default (both resolved by the settings
    // service, off a short-lived cache); without an organization there is only the env default.
    const ownerNumber = organizationId
      ? await organizationSettingsService.getOwnerNumber({ organizationId })
      : config?.WHATSAPP_OWNER_NUMBER;

    // A configured owner number wins; otherwise fall back to the account's own self-chat.
    const ownerJid = ownerJidFromConfig(ownerNumber);
    const destination = ownerJid ?? sessionManager.getOwnJid(accountId);

    if (!destination) {
      // No running session (or the socket hasn't authenticated yet, so its own JID isn't known)
      // - the caller needs to know the card never went out, not have this swallowed.
      throw new WhatsAppProviderError(
        "No running WhatsApp session for this account - can't reach the owner.",
        { code: 'WHATSAPP_SESSION_NOT_RUNNING' },
      );
    }

    // THE ONE CASE WHERE TEST MODE DOES APPLY TO AN OWNER ALERT.
    //
    // The guards above are skipped deliberately (see the file header): throttling the owner's
    // own alerts would only make them late. But WHATSAPP_TEST_ALLOWED_NUMBERS is not a throttle,
    // it is "this machine may only talk to these phones" - and nine services funnel in here,
    // several of them firing automatically on inbound traffic. On a developer's laptop, with a
    // real owner number left in the organization's settings, a single test message to the test
    // account fires a new-lead alert at whoever that number belongs to.
    //
    // Only a CONFIGURED owner number is checked. The self-chat fallback is the paired device
    // itself - whoever is running the test scanned that QR, so it is theirs by definition.
    //
    // Production is unaffected: an empty allowlist makes `permits` always true, and this whole
    // branch is dead.
    if (ownerJid && !allowlist.permits(ownerJid, ownerNumber)) {
      return { providerMessageId: null, blocked: 'not_on_test_allowlist' };
    }

    const sendText = () => sessionManager.sendTextMessage({ accountId, to: destination, text });
    // You cannot tap a button on a message you sent yourself, so an owner who is alerted in their
    // own "message yourself" chat gets the text version.
    const useButtons =
      buttons !== undefined &&
      ownerJid !== null &&
      userOf(ownerJid) !== userOf(sessionManager.getOwnJid(accountId)) &&
      buttonsAllowed(String(config?.WHATSAPP_OWNER_BUTTONS ?? 'all'), organizationId);
    const result = useButtons
      ? await sessionManager
          .sendTextMessage({
            accountId,
            to: destination,
            text: buttons.text,
            buttons: buttons.buttons,
          })
          .catch((error: unknown) => {
            logger.warn(
              { name: (error as Error)?.name },
              'Owner message with buttons could not be sent; sending the text version.',
            );
            return sendText();
          })
      : await sendText();

    // Remembered so the echo-guard doesn't mistake this send reflecting back (Baileys delivers
    // every message we send in a chat we're a participant of, including our own self-chat, as a
    // `fromMe` inbound event) for the owner manually typing a fresh approval reply.
    await echoGuardService.remember({
      accountId,
      providerMessageId: result?.providerMessageId ?? null,
    });

    return { providerMessageId: result?.providerMessageId ?? null };
  };

  return { notifyOwner };
};

export type OwnerNotifyService = OwnerNotifyServiceHandle;
