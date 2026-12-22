/**
 * Pauses the SYSTEM set because a lead stopped answering - the follow-up sequence ran out, or the
 * event date went by. Nobody asked for silence, so the customer writing again ends them.
 *
 * Before this, a lead who came back after the last follow-up was met with nothing at all: the
 * sequence had switched the AI off and only a person could switch it on again.
 *
 * NEVER ADD A PAUSE A PERSON CAUSED. An owner taking over, an opt-out, a "we booked someone else"
 * and an escalation all mean a human decision is standing, and an inbound message must not
 * overrule one. Those stay paused until somebody switches the AI back on.
 *
 * crm-api/app/nurture_sweep.py writes these strings, and its tests read this file to check that
 * every one it writes is listed here.
 */
export const WENT_QUIET_PAUSED_REASONS: readonly string[] = Object.freeze([
  'No reply to the last follow-up, so the AI stopped following up. It will answer if they write again.',
  // Written by the sweeps before this list existed, and still on older conversations.
  'Gone quiet for 20+ days — marked cold.',
  'Banquet follow-up schedule completed.',
]);

/** "Their event on 14 Dec has passed — stopped following up." The date varies, so the opening is matched. */
export const EVENT_PASSED_PAUSED_PREFIX = 'Their event on ';
