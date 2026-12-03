import { useState } from 'react';

import { setNurture } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import { useFeature } from '../../lib/features';
import { InlineError, SectionHeader, SwitchCheckbox } from '../../crm/lead-panel/ui';
import { Icon } from '../../crm/ui/icons';
import { Pill } from '../../crm/ui/primitives';
import { type AuthValue, errorMessage } from '../types';

/**
 * Whether the AI may chase THIS lead when they go quiet.
 *
 * A SEPARATE CONTROL FROM "AI ASSISTANT" ABOVE, and the distinction is the reason it exists.
 * That switch decides whether the agent may speak at all; turning it off to stop the chasing
 * would also stop it ANSWERING a lead who writes in. "Stop pestering them, but still reply if
 * they come back" is the thing an owner actually wants, and before this there was no way to
 * say it.
 *
 * TURNING IT OFF IS IMMEDIATE. The follow-up sequence is decided at sweep time against a
 * database query, and a disabled lead is excluded by that query - so there is no queue to
 * drain and nothing in flight to cancel.
 *
 * TURNING IT BACK ON RESTARTS RATHER THAN RESUMES, which the copy says out loud because the
 * alternative is alarming: the schedule is anchored to the customer's last message, so a lead
 * paused for a week would otherwise come back with every missed step owed at once. The server
 * re-anchors on the moment you switch it on.
 *
 * SITS UNDER THE GLOBAL SWITCH. With nurture disabled for the deployment this changes nothing
 * that happens today - it records the owner's intent for when it is enabled.
 */

type Props = {
  conversationId: string;
  nurtureEnabled: boolean;
  /** When this lead asked to stop being messaged. Nothing may chase them again. */
  optedOutAt?: string | null;
  onNurtureChange?: () => void;
};

const NurtureSection = ({
  conversationId,
  nurtureEnabled,
  optedOutAt,
  onNurtureChange,
}: Props) => {
  const { authedRequest, permissions } = useAuth() as AuthValue;
  const canManage = hasPermission(permissions, PERMISSIONS.AI_AUTOMATION_MANAGE);

  const [enabled, setEnabled] = useState(nurtureEnabled);
  const [toggling, setToggling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const optedOut = Boolean(optedOutAt);
  // AI follow-ups locked for this workspace or person: the switch disappears. The lead's own
  // setting is kept, so unlocking restores exactly what was chosen.
  const followUpsAllowed = useFeature('ai_followups');

  const handleToggle = async () => {
    const next = !enabled;
    setToggling(true);
    setError(null);

    try {
      const payload = await authedRequest((token) =>
        setNurture({ token, conversationId, enabled: next }),
      );

      // Trust the server's answer over the optimistic one: it owns the re-anchor and could in
      // principle refuse.
      setEnabled(payload?.data?.nurtureEnabled ?? next);
      onNurtureChange?.();
    } catch (toggleError: unknown) {
      setError(errorMessage(toggleError, 'Unable to change follow-ups.'));
    } finally {
      setToggling(false);
    }
  };

  if (!followUpsAllowed) return null;

  return (
    <div>
      <SectionHeader
        title="Follow-ups"
        actions={
          optedOut ? (
            // Not a toggle at all. An opted-out lead is never chased, and offering a switch that
            // cannot do anything would be a lie about what the system will do.
            <Pill tone="negative" icon="xCircle">Off — opted out</Pill>
          ) : canManage ? (
            <SwitchCheckbox
              checked={enabled}
              disabled={toggling}
              onChange={handleToggle}
              ariaLabel="Chase this lead when they go quiet"
              label="Chase when quiet"
            />
          ) : (
            <span className="text-meta font-medium text-fg-muted">{enabled ? 'On' : 'Off'}</span>
          )
        }
      />

      <p className="text-meta text-fg-subtle">
        {enabled
          ? 'The AI nudges this lead if they go quiet. It still replies either way.'
          : 'The AI won’t chase this lead. It still replies if they message you.'}
      </p>

      {!enabled && !optedOut ? (
        <p className="mt-1 flex items-start gap-1.5 text-meta text-fg-subtle">
          <Icon name="info" size={13} className="mt-[2px] shrink-0" />
          <span>
            Turning this back on starts the sequence again from two hours’ time — it won’t send
            the messages it skipped.
          </span>
        </p>
      ) : null}

      {error ? <InlineError>{error}</InlineError> : null}
    </div>
  );
};

export default NurtureSection;
