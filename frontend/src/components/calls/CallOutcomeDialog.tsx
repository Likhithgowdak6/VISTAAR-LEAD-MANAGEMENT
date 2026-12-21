import { useState } from 'react';

import { recordConversationCallOutcome } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { TAP } from '../../crm/lead-panel/tap';
import { InlineError } from '../../crm/lead-panel/ui';
import { cx } from '../../crm/ui/cx';
import { Button, Dialog, Input } from '../../crm/ui/primitives';
import { useMobileBackLayer } from '../../hooks/useMobileBackLayer';
import { type AuthValue, type CallOutcome, errorMessage } from '../types';

/**
 * What happened on the call, and what the AI is allowed to do about it.
 *
 * WHY A HUMAN HAS TO ANSWER THIS AT ALL. Vistaar opens the phone's dialler and Android tells it
 * nothing afterwards - not whether the green button was pressed, not whether the customer
 * answered, not how long they spoke. Reading that needs READ_PHONE_STATE plus a foreground
 * service, which is a permission and a Play-policy commitment this app deliberately does not
 * make. So the CRM asks instead of guessing.
 *
 * THE AI DECISION IS ON THIS SCREEN, NOT IN SETTINGS. The moment the owner knows how the call
 * went is the only moment they know whether the agent should pick the thread back up - "she is
 * thinking it over, leave her alone" is a fact that exists for about ten seconds. Burying that
 * behind a settings page means it is never answered, and an unanswered default is wrong in both
 * directions: on messages a customer the owner may have just promised to handle personally, off
 * silently strands a lead nobody is talking to. So it is asked here, and the server REFUSES an
 * outcome that should carry a decision and does not.
 *
 * THE EXPLANATION CHANGES WITH THE ANSWER on purpose. "Resume AI" means something different
 * after a booking than after "call me next week", and an owner who cannot tell those apart will
 * eventually let a sales agent loose on somebody who has already paid.
 *
 * NOT INTERESTED DOES NOT OFFER THE QUESTION. There is no version of "shall we keep messaging
 * them?" worth putting in front of somebody about a lead who just declined.
 */

type Props = {
  conversationId: string;
  /** The call being reported on, when the app's dialler placed it. */
  callId?: string | null;
  /** The reminder this answer came from, completed or moved by the server. */
  reminderTaskId?: string | null;
  /** Seconds the app spent backgrounded. Pre-fills the duration; never stored as one. */
  awaySeconds?: number | null;
  onClose: () => void;
  onRecorded: () => void;
};

interface OutcomeOption {
  value: CallOutcome;
  label: string;
  /** Whether to ask the AI question. Mirrors CALL_OUTCOME_RULES on the server. */
  offersAiResume: boolean;
  needsCallback: boolean;
  /** What saying yes will actually do, in the owner's terms. */
  resumeHint: string;
}

const OUTCOMES: readonly OutcomeOption[] = [
  {
    value: 'contacted',
    label: 'Contacted — customer answered',
    offersAiResume: true,
    needsCallback: false,
    resumeHint: 'the assistant picks the chat back up and carries on qualifying.',
  },
  {
    value: 'not_received',
    label: 'Call not received',
    offersAiResume: true,
    needsCallback: true,
    resumeHint: 'the assistant keeps the conversation warm while you try again.',
  },
  {
    value: 'call_later',
    label: 'Customer asked to call later',
    offersAiResume: true,
    needsCallback: true,
    resumeHint: 'the assistant stays in the chat until the callback.',
  },
  {
    value: 'interested',
    label: 'Interested — decision pending',
    offersAiResume: true,
    needsCallback: false,
    resumeHint: 'the assistant follows up helpfully, without pretending they have booked.',
  },
  {
    value: 'booking_confirmed',
    label: 'Booking confirmed',
    offersAiResume: true,
    needsCallback: false,
    // The one that is not "carry on selling", and the screen says so in as many words.
    resumeHint:
      'the assistant switches to post-booking messages only — thank-yous, confirming details, event reminders. It will not try to sell anything else.',
  },
  {
    value: 'not_interested',
    label: 'Not interested',
    offersAiResume: false,
    needsCallback: false,
    resumeHint: '',
  },
];

const CallOutcomeDialog = ({
  conversationId,
  callId = null,
  reminderTaskId = null,
  awaySeconds = null,
  onClose,
  onRecorded,
}: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  useMobileBackLayer({ active: true, onBack: onClose });

  const [outcome, setOutcome] = useState<CallOutcome | null>(null);
  const [resumeAi, setResumeAi] = useState<boolean | null>(null);
  const [callbackAt, setCallbackAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selected = OUTCOMES.find((option) => option.value === outcome) ?? null;

  // Mirrors the server's own refusal rather than relying on it: a disabled Save explains itself
  // better than a 422 does, and the server still refuses if this ever drifts.
  const canSave =
    selected !== null &&
    (!selected.offersAiResume || resumeAi !== null) &&
    (!selected.needsCallback || callbackAt !== '');

  const chooseOutcome = (next: CallOutcome) => {
    setOutcome(next);
    // Cleared, never carried over. An owner who picks "booking confirmed", answers yes, then
    // corrects themselves to "not interested" must not silently leave a yes behind it.
    setResumeAi(null);
    setCallbackAt('');
    setError(null);
  };

  const save = async () => {
    if (!selected || busy || !canSave) {
      return;
    }

    setBusy(true);
    setError(null);

    try {
      await authedRequest((token) =>
        recordConversationCallOutcome({
          token,
          conversationId,
          outcome: selected.value,
          resumeAi: selected.offersAiResume ? resumeAi === true : undefined,
          callbackAt: selected.needsCallback ? new Date(callbackAt).toISOString() : undefined,
          callId: callId ?? undefined,
          reminderTaskId: reminderTaskId ?? undefined,
          awaySeconds: awaySeconds ?? undefined,
        }),
      );

      onRecorded();
      onClose();
    } catch (saveError: unknown) {
      setError(errorMessage(saveError, 'Unable to save the call outcome.'));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="How did the call go?"
      description="Aiware Os can’t tell what happened after the dialler opened, so this is the only record."
      width={460}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose} className={TAP}>
            Skip for now
          </Button>
          <Button variant="primary" disabled={busy || !canSave} onClick={() => void save()} className={TAP}>
            {busy ? 'Saving…' : 'Save outcome'}
          </Button>
        </>
      }
    >
      <fieldset>
        <legend className="text-meta font-medium text-fg-muted">Outcome</legend>

        <div className="mt-2 grid gap-1.5">
          {OUTCOMES.map((option) => (
            <label
              key={option.value}
              className={cx(
                'flex min-h-10 cursor-pointer items-center gap-2.5 rounded-ctl border px-3 py-2 text-dense transition-colors duration-100',
                outcome === option.value
                  ? 'border-brand bg-brand-soft font-medium text-fg'
                  : 'border-line text-fg hover:bg-surface-hover',
              )}
            >
              <input
                type="radio"
                name="call-outcome"
                value={option.value}
                checked={outcome === option.value}
                onChange={() => chooseOutcome(option.value)}
                className="h-4 w-4 shrink-0 accent-brand-solid"
              />
              {option.label}
            </label>
          ))}
        </div>
      </fieldset>

      {/* Appears the moment an outcome needing a time is picked, rather than after saving. */}
      {selected?.needsCallback ? (
        <label className="mt-4 grid gap-1.5">
          <span className="text-meta font-medium text-fg-muted">When should we try again?</span>
          <Input
            type="datetime-local"
            aria-label="When should we try again?"
            value={callbackAt}
            onChange={(event) => setCallbackAt(event.target.value)}
            className={TAP}
          />
          <span className="text-meta text-fg-subtle">
            Moves the existing reminder — you won’t get two.
          </span>
        </label>
      ) : null}

      {selected?.offersAiResume ? (
        <fieldset className="mt-4 rounded-card border border-line bg-surface-sunken px-3 pb-3 pt-1">
          <legend className="px-1 text-dense font-medium text-fg">
            Should AI messaging be enabled again?
          </legend>

          <div className="mt-1 grid grid-cols-2 gap-1.5">
            <label
              className={cx(
                'flex min-h-10 cursor-pointer items-center gap-2 rounded-ctl border bg-surface px-3 text-dense text-fg',
                resumeAi === true ? 'border-brand' : 'border-line hover:bg-surface-hover',
              )}
            >
              <input
                type="radio"
                name="resume-ai"
                checked={resumeAi === true}
                onChange={() => setResumeAi(true)}
                className="h-4 w-4 shrink-0 accent-brand-solid"
              />
              Yes
            </label>
            <label
              className={cx(
                'flex min-h-10 cursor-pointer items-center gap-2 rounded-ctl border bg-surface px-3 text-dense text-fg',
                resumeAi === false ? 'border-brand' : 'border-line hover:bg-surface-hover',
              )}
            >
              <input
                type="radio"
                name="resume-ai"
                checked={resumeAi === false}
                onChange={() => setResumeAi(false)}
                className="h-4 w-4 shrink-0 accent-brand-solid"
              />
              No
            </label>
          </div>

          {/* The explanation is the point of this block: "resume" means something different
              after a booking than after a missed call. */}
          <p className="mt-2 text-meta leading-snug text-fg-muted">
            {resumeAi === true
              ? `Yes — ${selected.resumeHint}`
              : resumeAi === false
                ? 'No — the assistant stays quiet and you handle this conversation yourself.'
                : 'Pick one. Aiware Os won’t decide this for you.'}
          </p>
        </fieldset>
      ) : null}

      {selected?.value === 'not_interested' ? (
        <p className="mt-4 rounded-card bg-surface-sunken px-3 py-2.5 text-meta leading-snug text-fg-muted">
          The assistant stops messaging this lead and won’t restart on its own. You can still
          message them yourself.
        </p>
      ) : null}

      {error ? <InlineError>{error}</InlineError> : null}
    </Dialog>
  );
};

export default CallOutcomeDialog;
