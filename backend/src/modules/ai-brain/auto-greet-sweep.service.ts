/**
 * Sends the opening message to imported leads whose pause has elapsed.
 *
 * The import books the moment (`autoGreetDueAt`); this decides that the moment has come and
 * actually speaks. Split that way because the import poll runs on a ten-minute tick: greeting
 * inline would message someone thirty seconds after they filled the form if the timing landed
 * that way, which reads as being watched rather than being served, and a pause held only in
 * memory would be lost on the next restart along with the greeting.
 *
 * This is the one place the system speaks first, so the pacing lives here:
 *
 *   - A hard budget per sweep, far below anything the importer does. Importing two hundred rows
 *     is free; messaging two hundred strangers is the shape of a spam run, and on an unofficial
 *     WhatsApp connection that is how the number - and every conversation on it - is lost.
 *   - A pause between sends, because five messages in five seconds reads as a bot to WhatsApp's
 *     own heuristics as much as to the people receiving them.
 *   - A backlog stays a backlog. Everything is still imported and the owner is still alerted about
 *     all of it; the greetings simply continue on later sweeps.
 *
 * A failed send hands the claim back, so this is at-least-once. That is the right way round here:
 * a duplicate greeting is embarrassing, but an unsent one is a lead who heard nothing while the
 * owner was told the AI had it.
 *
 * Gated on the workspace's Follow-ups entitlement (`ai_followups`) when the sweep RUNS. A locked
 * workspace's due greetings are left exactly as they are - not claimed, no timeline row - so the
 * normal schedule resumes on unlock; anything that went stale meanwhile is closed out by
 * LEAD_AUTO_GREET_MAX_LATENESS_MS instead of arriving as a burst.
 */
import { env, type Env } from '../../config/env.js';
import { logger as defaultLogger } from '../../config/logger.js';
import { ACTIVITY_EVENTS } from '../../constants/activity-events.js';
import { type ObjectIdLike } from '../../types/common.js';
import { createActivity as defaultCreateActivity } from '../activity/activity-log.repository.js';
import {
  claimAutoGreet as defaultClaimAutoGreet,
  findConversationsDueForAutoGreet as defaultFindConversationsDueForAutoGreet,
  markAutoGreetSkipped as defaultMarkAutoGreetSkipped,
  releaseAutoGreetClaim as defaultReleaseAutoGreetClaim,
} from '../conversations/conversation.repository.js';
import { LEAD_SOURCE_KINDS } from '../../constants/lead-source-kinds.js';
import { findLeadSourceById as defaultFindLeadSourceById } from '../lead-sources/lead-source.repository.js';
import { createImportedLeadGreetingService } from './imported-lead-greeting.service.js';

type Logger = { info?: (...args: unknown[]) => void; error?: (...args: unknown[]) => void };

/**
 * How late an opening message may be and still go out. Same rule, same reason as
 * PROMISE_MAX_LATENESS_MS: a sweep that was down, or a workspace that was locked, must not wake
 * up and greet a day's backlog at once - "thanks for your enquiry" a day later reads as broken
 * automation, and a burst of first messages is the shape WhatsApp bans numbers for.
 */
export const LEAD_AUTO_GREET_MAX_LATENESS_MS = 12 * 60 * 60 * 1000;

/** Re-queries per sweep, as in crm-api: close-outs no longer use the budget, so bound the loop. */
const MAX_QUERIES_PER_SWEEP = 20;

export interface CreateAutoGreetSweepOptions {
  config?: Env;
  /** Entitlement check at execution time. The runner passes the real one; tests may omit it. */
  featureEnabled?: (organizationId: ObjectIdLike, key: 'ai_followups') => Promise<boolean>;
  findConversationsDueForAutoGreet?: typeof defaultFindConversationsDueForAutoGreet;
  claimAutoGreet?: typeof defaultClaimAutoGreet;
  releaseAutoGreetClaim?: typeof defaultReleaseAutoGreetClaim;
  markAutoGreetSkipped?: typeof defaultMarkAutoGreetSkipped;
  createActivity?: typeof defaultCreateActivity;
  findLeadSourceById?: typeof defaultFindLeadSourceById;
  greetImportedLead?: ReturnType<typeof createImportedLeadGreetingService>['greetImportedLead'];
  /** Injectable so tests do not wait out the real spacing. */
  delay?: (ms: number) => Promise<void>;
  logger?: Logger;
  now?: () => Date;
}

export const createAutoGreetSweepService = ({
  config = env,
  featureEnabled,
  findConversationsDueForAutoGreet = defaultFindConversationsDueForAutoGreet,
  claimAutoGreet = defaultClaimAutoGreet,
  releaseAutoGreetClaim = defaultReleaseAutoGreetClaim,
  markAutoGreetSkipped = defaultMarkAutoGreetSkipped,
  createActivity = defaultCreateActivity,
  findLeadSourceById = defaultFindLeadSourceById,
  greetImportedLead = createImportedLeadGreetingService().greetImportedLead,
  delay = (ms: number) =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    }),
  logger = defaultLogger,
  now = () => new Date(),
}: CreateAutoGreetSweepOptions = {}) => {
  const maxPerSweep = Number(config.LEAD_AUTO_GREET_MAX_PER_TICK ?? 5);
  const spacingMs = Number(config.LEAD_AUTO_GREET_SPACING_MS ?? 20000);

  type DueConversation = Awaited<ReturnType<typeof defaultFindConversationsDueForAutoGreet>>[number];

  const run = async (): Promise<void> => {
    const reference = now();
    // Memoised per sweep: one entitlement read per workspace, not one per due row.
    const entitled = new Map<string, boolean>();
    const lockedOrganizationIds: ObjectIdLike[] = [];
    const seen = new Set<string>();
    let sent = 0;

    const markLocked = (organizationId: ObjectIdLike) => {
      const key = String(organizationId);
      if (entitled.get(key) !== false) {
        lockedOrganizationIds.push(organizationId);
      }
      entitled.set(key, false);
    };

    const isEntitled = async (organizationId: ObjectIdLike): Promise<boolean> => {
      if (!featureEnabled) {
        return true;
      }
      const key = String(organizationId);
      if (!entitled.has(key)) {
        if (await featureEnabled(organizationId, 'ai_followups')) {
          entitled.set(key, true);
        } else {
          markLocked(organizationId);
        }
      }
      return entitled.get(key) === true;
    };

    /**
     * What became of one due row. Only `too_late` stays off the per-sweep budget (as in
     * crm-api): nothing is sent, and a stale backlog left by a long lock must not hold fresh
     * leads behind it.
     */
    type GreetOutcome = 'sent' | 'too_late' | 'claim_lost' | 'not_approved' | 'locked' | 'failed';

    const greetOne = async (conversation: DueConversation): Promise<GreetOutcome> => {
      const claimed = await claimAutoGreet({
        conversationId: conversation._id,
        organizationId: conversation.organizationId,
      });

      if (!claimed) {
        return 'claim_lost';
      }

      try {
        // Re-read the source at send time, not at import time. The owner may have switched the
        // greeting off, or paused the form entirely, in the minutes since - and the whole point
        // of a pause is that it is a window in which he can still change his mind.
        const leadSource = conversation.leadSourceId
          ? await findLeadSourceById({
              leadSourceId: conversation.leadSourceId,
              organizationId: conversation.organizationId,
            })
          : null;

        // Written as "what says we may message first", not "what says we may not". The earlier
        // shape - `if (leadSource && leadSource.autoGreetEnabled !== true) continue` - was a
        // refusal that needed a lead source to exist in order to refuse anything, so a
        // conversation with no source (a hand-typed lead, or one whose form was since deleted)
        // fell straight through the gate and got cold-messaged unconditionally. A consent check
        // must fail closed: no evidence of consent is not consent.
        const approvedToMessageFirst = conversation.leadSourceId
          ? leadSource?.autoGreetEnabled === true
          : Boolean(conversation.manualOutreachApprovedAt);

        if (!approvedToMessageFirst) {
          logger.info?.(
            { conversationId: conversation._id.toString() },
            'Auto-greet skipped: nothing on this lead currently approves messaging them first.',
          );
          return 'not_approved';
        }

        // Too late to be worth sending - see LEAD_AUTO_GREET_MAX_LATENESS_MS. Closed out without
        // any AI call, so no credits; the claim stays, so it is never picked up again.
        const dueAt = conversation.autoGreetDueAt ?? null;
        if (dueAt && reference.getTime() - dueAt.getTime() > LEAD_AUTO_GREET_MAX_LATENESS_MS) {
          await markAutoGreetSkipped({
            conversationId: conversation._id,
            organizationId: conversation.organizationId,
            reason: 'too_late',
          });
          await createActivity({
            organizationId: conversation.organizationId,
            whatsappAccountId: conversation.whatsappAccountId,
            conversationId: conversation._id,
            eventType: ACTIVITY_EVENTS.AI_BRAIN_AUTO_GREET_SKIPPED,
            summary: 'An automatic greeting came due but was not sent.',
            metadata: { reason: 'too_late', dueAt: dueAt.toISOString() },
          });
          return 'too_late';
        }

        // Spacing between sends, never after the last one. Before the entitlement re-read, so a
        // lock that lands during the pause is still seen.
        if (sent > 0) {
          await delay(spacingMs);
        }

        // Fresh, not memoised: the last moment before the AI is called and credits are spent. A
        // lock that landed since the sweep began hands the claim back, so the greeting resumes
        // on unlock instead of being lost.
        if (featureEnabled && !(await featureEnabled(conversation.organizationId, 'ai_followups'))) {
          markLocked(conversation.organizationId);
          await releaseAutoGreetClaim({
            conversationId: conversation._id,
            organizationId: conversation.organizationId,
          });
          return 'locked';
        }

        await greetImportedLead({
          organizationId: conversation.organizationId,
          conversation,
          sourceLabel: leadSource?.name ?? 'our enquiry form',
          category: conversation.aiCategory,
          // Three variants, narrowing as the evidence allows:
          //   - no lead source at all: nobody filled in a form, so the opening may not claim one;
          //   - a form, with the call-scheduling workflow switched on for THIS Meta source:
          //     ask for a call time, and the one-hour chase begins once it is delivered;
          //   - any other form: the ordinary opening.
          // `kind` is checked as well as the flag because the chase keys on a verified Meta
          // submission id, which a spreadsheet row cannot give us.
          origin: !conversation.leadSourceId
            ? 'manual'
            : leadSource?.kind === LEAD_SOURCE_KINDS.META_LEAD_ADS &&
                leadSource?.callSchedulingEnabled === true
              ? 'form_call_scheduling'
              : 'form',
          originNote: conversation.manualOriginNote,
        });

        return 'sent';
      } catch (error: unknown) {
        await releaseAutoGreetClaim({
          conversationId: conversation._id,
          organizationId: conversation.organizationId,
        }).catch(() => {});

        const err = error as { name?: unknown; message?: unknown };
        logger.error?.(
          { conversationId: conversation._id.toString(), name: err?.name, message: err?.message },
          'Auto-greet failed; claim released so the next sweep retries.',
        );
        return 'failed';
      }
    };

    // Rows handled this sweep (claimed, or claim lost). Locked rows and too-late close-outs do
    // not count, so neither a locked workspace nor a stale backlog can use up the budget.
    let processed = 0;
    let queries = 0;

    while (processed < maxPerSweep && queries < MAX_QUERIES_PER_SWEEP) {
      queries += 1;
      const lockedBefore = lockedOrganizationIds.length;
      const limit = maxPerSweep - processed + seen.size;
      const batch = await findConversationsDueForAutoGreet({
        dueBefore: reference,
        limit,
        ...(lockedOrganizationIds.length > 0 ? { excludeOrganizationIds: [...lockedOrganizationIds] } : {}),
      });
      // A row whose send failed has its claim handed back and would come straight back here; it
      // waits for the next sweep rather than being retried in a tight loop.
      const fresh = batch.filter((conversation) => !seen.has(conversation._id.toString()));

      if (fresh.length === 0) {
        break;
      }

      for (const conversation of fresh) {
        if (processed >= maxPerSweep) {
          break;
        }
        seen.add(conversation._id.toString());

        // Checked BEFORE the claim: a locked workspace's greeting stays due, untouched and with
        // no timeline row (this runs every minute), and goes out on the normal schedule on unlock.
        if (!(await isEntitled(conversation.organizationId))) {
          continue;
        }

        const outcome = await greetOne(conversation);

        if (outcome === 'sent') {
          sent += 1;
        }
        if (outcome !== 'too_late') {
          processed += 1;
        }
      }

      // Look again only when this batch could have hidden more work: it came back full, or a
      // workspace newly found locked can now be excluded so the rows queued behind it come through.
      if (batch.length < limit && lockedOrganizationIds.length === lockedBefore) {
        break;
      }
    }

    if (sent > 0) {
      logger.info?.({ sent }, 'Auto-greet sweep opened conversations with imported leads.');
    }
  };

  return { run };
};

export type AutoGreetSweepService = ReturnType<typeof createAutoGreetSweepService>;
