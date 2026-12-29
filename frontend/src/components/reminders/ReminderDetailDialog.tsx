import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { ApiError } from '../../api/client';

import {
  cancelFollowUp,
  completeFollowUp,
  deleteFollowUp,
  getConversation,
  getFollowUp,
  rescheduleFollowUp,
} from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Button, Dialog, ErrorState, Pill, Skeleton, type Tone } from '../../crm/ui/primitives';
import { useMobileBackLayer } from '../../hooks/useMobileBackLayer';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import RelativeTime from '../RelativeTime';
import ConfirmDialog from '../ConfirmDialog';
import {
  type AuthValue,
  type AuthedRequest,
  errorMessage,
  type FollowUpTask,
} from '../types';
import CallAction from '../lead/CallAction';
import RevealPhone from '../lead/RevealPhone';
import CallOutcomeDialog from '../calls/CallOutcomeDialog';
import RescheduleReminderDialog from './RescheduleReminderDialog';

/**
 * The reminder a WhatsApp notification was actually about.
 *
 * WHY THIS EXISTS. `View reminder:` links carry `?conversation=<id>&reminder=<id>`, and until
 * now the second id was decoration: the app opened the lead and left the owner to find which of
 * five reminders had just rung, in a section that is collapsed behind a disclosure on a phone.
 * This answers the question the notification asked.
 *
 * OVER THE LEAD, NOT INSTEAD OF IT. The conversation opens behind this dialog exactly as it did
 * before, so closing this lands on the thread rather than on nothing - the old behaviour is the
 * floor, and this is added on top of it.
 *
 * NO NEW ENDPOINT, DELIBERATELY. There is no `GET /follow-ups/:id`, and adding one would be a
 * new authorisation surface to get right for a view that already has a correct, org-scoped way
 * in: `GET /conversations/:id/follow-ups`, which the lead panel has always used. Reading the
 * lead's own list and picking one out of it has a property a by-id lookup would have to be
 * written to enforce - a reminder that belongs to a DIFFERENT conversation than the link claims
 * simply is not in the list, so it cannot be opened by pairing somebody else's reminder id with
 * a conversation you can see.
 *
 * NOT FOUND IS A REAL ANSWER. Completed-and-purged, cancelled, belonging to another
 * organisation, or an id that was never ours: all of them land on the same short message rather
 * than an error screen, because from the owner's side they are the same event - that reminder
 * is not here any more.
 */

const STATUS_LABELS: Record<string, string> = {
  pending: 'Still open',
  completed: 'Completed',
  cancelled: 'Cancelled',
  missed: 'Missed',
};

/** The colour each status reads in, beside its word: open work, done, called off, or let slip. */
const STATUS_TONES: Record<string, Tone> = {
  pending: 'brand',
  completed: 'positive',
  cancelled: 'neutral',
  missed: 'caution',
};

/** Where a reminder came from, in the same words the lead panel uses. */
const SOURCE_LABELS: Record<string, string> = {
  manual: 'Added by hand',
  lead_commitment: 'From what the lead said',
  owner_command: 'Asked for on WhatsApp',
};

type Props = {
  reminderId: string;
  /** The lead the link named. Scopes the lookup, and names the thread this reminder is about. */
  conversationId: string | null;
  onClose: () => void;
  /** Re-arms device alarms and refreshes the lead panel's list after a change made here. */
  onChanged?: () => void;
};

const ReminderDetailDialog = ({ reminderId, conversationId, onClose, onChanged }: Props) => {
  const { authedRequest, permissions } = useAuth() as AuthValue;
  const canManage = hasPermission(permissions, PERMISSIONS.CRM_TASKS_MANAGE);
  useMobileBackLayer({ active: true, onBack: onClose });

  const [task, setTask] = useState<FollowUpTask | null>(null);
  const [contactId, setContactId] = useState<string | null>(null);
  const [leadName, setLeadName] = useState<string | null>(null);
  const [leadId, setLeadId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rescheduling, setRescheduling] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /**
   * The outcome sheet, opened from a CALL reminder.
   *
   * Offered here because this is where the owner lands after the reminder fires and they ring
   * the lead - and because "Complete" alone throws away everything they just learned on the
   * phone. Saving an outcome completes the reminder itself, so the two are not competing
   * actions: this is Complete, with the answer attached.
   */
  const [recordingOutcome, setRecordingOutcome] = useState(false);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) =>
        getFollowUp({ token, taskId: reminderId }),
      );
      // `?? null` rather than `undefined`: "we looked and it is not here" is the not-found
      // branch below, and it has to be distinguishable from "we have not looked yet".
      setTask(payload.data?.id === reminderId && (!conversationId || payload.data.conversationId === conversationId)
        ? payload.data : null);
      setError(null);
    } catch (loadError: unknown) {
      setTask(null);
      setError(loadError instanceof ApiError && loadError.status === 404
        ? null : errorMessage(loadError, 'Unable to load this reminder.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest, conversationId, reminderId]);

  useEffect(() => {
    if (!canManage) {
      return;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load, canManage]);

  useEffect(() => {
    if (!canManage) {
      return;
    }

    const threadId = task?.conversationId ?? conversationId;
    if (!threadId) return;

    // Who the reminder is about. Fetched separately and allowed to fail quietly: a missing name
    // costs one line of context, and must not stop the reminder itself from being shown or
    // acted on.
    authedRequest((token) => getConversation({ token, conversationId: threadId }))
      .then((payload) => {
        setContactId(payload.data?.contact?.id ?? null);
        setLeadName(payload.data?.conversation?.displayName ?? null);
        setLeadId(payload.data?.conversation?.leadId ?? null);
      })
      .catch(() => {});
  }, [authedRequest, conversationId, task?.conversationId, canManage]);

  /**
   * Runs one of the three state changes and closes.
   *
   * CLOSES ON SUCCESS rather than re-rendering this dialog around a completed reminder: the
   * owner came here from a notification to deal with one thing, and once it is dealt with the
   * useful place to be is the conversation underneath.
   */
  const transition = async (makeRequest: Parameters<AuthedRequest>[0]) => {
    if (busy) {
      return;
    }

    setBusy(true);
    setError(null);

    try {
      await authedRequest(makeRequest);
      onChanged?.();
      onClose();
    } catch (transitionError: unknown) {
      setError(errorMessage(transitionError, 'Unable to update this reminder.'));
      setBusy(false);
    }
  };

  const handleCancel = () => {
    // Same confirmation the lead panel asks for, because it is the same irreversible action.
    if (!window.confirm('Cancel this reminder? It will not ring.')) {
      return;
    }

    void transition((token) => cancelFollowUp({ token, taskId: reminderId }));
  };

  // Reminders are a permissioned section, and the list endpoint behind this would refuse
  // anyway. Rendering nothing leaves the link doing what it did before: opening the lead.
  if (!canManage) {
    return null;
  }

  const title = task?.title?.trim() || (task ? `${task.type} reminder` : 'Reminder');
  const status = task ? (STATUS_LABELS[task.status] ?? task.status) : null;
  const source = task?.source ? SOURCE_LABELS[task.source] : null;

  /**
   * Escape and the backdrop close this dialog - except while the reschedule dialog is open on
   * top of it, where that same Escape belongs to the dialog in front and must not also take the
   * reminder away from under it.
   */
  const dismiss = () => {
    if (!rescheduling && !confirmDelete) {
      onClose();
    }
  };

  const threadId = task?.conversationId ?? conversationId;
  const pending = task?.status === 'pending';

  return createPortal(
    <>
      {/* Hidden, not unmounted, while the call outcome sheet is up: that sheet stacks at its
          own level, and closing it without saving brings this reminder straight back. */}
      <Dialog
        open={!recordingOutcome}
        onClose={dismiss}
        title="Reminder"
        width={480}
        footer={
          task ? (
            <div className="flex w-full flex-wrap items-center justify-end gap-2">
              <Button
                variant="ghost"
                icon="trash"
                disabled={busy}
                onClick={() => setConfirmDelete(true)}
                className="mr-auto hover:bg-negative-soft hover:text-negative max-sm:h-10"
              >
                Delete
              </Button>
              {conversationId ? <Button variant="ghost" disabled={busy} onClick={dismiss}>Open chat</Button> : null}
              {pending ? (
                <>
                  <Button variant="ghost" disabled={busy} onClick={handleCancel}
                    className="hover:bg-negative-soft hover:text-negative max-sm:h-10">
                    Cancel
                  </Button>
                  <Button variant="secondary" disabled={busy} onClick={() => void transition((token) =>
                    rescheduleFollowUp({ token, taskId: reminderId, dueAt: new Date(Date.now() + 10 * 60_000).toISOString() }),
                  )}>Snooze 10 min</Button>
                  <Button variant="secondary" icon="clock" disabled={busy}
                    onClick={() => setRescheduling(true)} className="max-sm:h-10">
                    Reschedule
                  </Button>
                  <Button variant="primary" icon="check" disabled={busy}
                    onClick={() => void transition((token) => completeFollowUp({ token, taskId: reminderId }))}
                    className="max-sm:h-10">
                    Complete
                  </Button>
                </>
              ) : null}
            </div>
          ) : undefined
        }
      >
        <div className="grid gap-4">
          {loading ? (
            <div role="status" aria-label="Loading reminder" className="grid gap-2.5">
              <Skeleton className="h-4 w-2/3 rounded" />
              <Skeleton className="h-3 w-1/3 rounded" />
              <Skeleton className="mt-2 h-3 w-1/2 rounded" />
              <Skeleton className="h-3 w-2/5 rounded" />
            </div>
          ) : null}

          {error ? <ErrorState message={error} /> : null}

          {!loading && !task && !error ? (
            <p className="text-dense text-fg-muted">
              This reminder is no longer here. It may have been deleted, or it belongs to a
              different lead.
            </p>
          ) : null}

          {task ? (
            <>
              <div>
                <p className="text-body font-semibold capitalize text-fg">{title}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  {status ? <Pill tone={STATUS_TONES[task.status] ?? 'neutral'}>{status}</Pill> : null}
                  {source ? <span className="text-meta text-fg-muted">{source}</span> : null}
                </div>
              </div>

              <dl className="grid gap-3 text-dense">
                <div className="grid gap-0.5 sm:grid-cols-[88px_minmax(0,1fr)] sm:gap-3">
                  <dt className="text-meta text-fg-subtle sm:leading-5">Due</dt>
                  {/* A reminder with no due time is a real row in this schema, so it says so
                      rather than rendering "Invalid Date". */}
                  <dd className="tnum text-fg">
                    {task.dueAt ? (
                      <>
                        {new Date(task.dueAt).toLocaleString()}{' '}
                        <span className="text-fg-muted">
                          (<RelativeTime value={task.dueAt} />)
                        </span>
                      </>
                    ) : (
                      'No due time recorded'
                    )}
                  </dd>
                </div>

                <div className="grid gap-0.5 sm:grid-cols-[88px_minmax(0,1fr)] sm:gap-3">
                  <dt className="text-meta text-fg-subtle sm:leading-5">{threadId ? 'Lead' : 'Type'}</dt>
                  <dd className="min-w-0 text-fg">
                    {threadId ? (leadName ?? 'This conversation') : 'Personal reminder'}
                    {leadId ? <span className="text-fg-muted"> · {leadId}</span> : null}
                  </dd>
                </div>

                {threadId && contactId && hasPermission(permissions, PERMISSIONS.CLIENT_PII_REVEAL) ? (
                  <div>
                    <dt className="text-meta text-fg-subtle">Phone</dt>
                    <dd className="flex flex-wrap items-center gap-2">
                      <RevealPhone key={contactId} contactId={contactId} />
                      <CallAction conversationId={threadId} contactId={contactId} />
                    </dd>
                  </div>
                ) : null}
                {task.note ? (
                  <div className="grid gap-0.5 sm:grid-cols-[88px_minmax(0,1fr)] sm:gap-3">
                    <dt className="text-meta text-fg-subtle sm:leading-5">Notes</dt>
                    <dd className="whitespace-pre-wrap text-fg">{task.note}</dd>
                  </div>
                ) : null}

                {/* What the customer actually said, when that is what produced this reminder.
                    This is the reason the notification quoted, and the answer to "why am I
                    looking at this?" a day later. */}
                {task.sourceQuote ? (
                  <div className="grid gap-0.5 sm:grid-cols-[88px_minmax(0,1fr)] sm:gap-3">
                    <dt className="text-meta text-fg-subtle sm:leading-5">Reason</dt>
                    <dd className="rounded-card bg-surface-sunken px-3 py-2 italic text-fg-muted">
                      “{task.sourceQuote}”
                    </dd>
                  </div>
                ) : null}
              </dl>

              {threadId && pending && task.type === 'call' ? (
                <Button
                  variant="secondary"
                  icon="phone"
                  disabled={busy}
                  onClick={() => setRecordingOutcome(true)}
                  className="w-full max-sm:h-10"
                >
                  Record call outcome
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
      </Dialog>

      {confirmDelete ? (
        <ConfirmDialog
          title="Delete this reminder?"
          message="The reminder will disappear from the lead and the task list. A pending alarm will be cancelled."
          confirmLabel="Delete reminder"
          tone="danger"
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => {
            setConfirmDelete(false);
            void transition((token) => deleteFollowUp({ token, taskId: reminderId }));
          }}
        />
      ) : null}

      {/* The same dialog the lead panel opens, so rescheduling behaves identically wherever it
          is reached from - including its past-time validation. */}
      {rescheduling && task ? (
        <RescheduleReminderDialog
          title={title}
          dueAt={task.dueAt ?? ''}
          busy={busy}
          error={error}
          onCancel={() => setRescheduling(false)}
          onSave={(dueAtIso: string) => {
            setRescheduling(false);
            void transition((token) =>
              rescheduleFollowUp({ token, taskId: reminderId, dueAt: dueAtIso }),
            );
          }}
        />
      ) : null}

      {/* Saving an outcome completes this reminder server-side, so the dialog closes and the
          caller refreshes exactly as it would after Complete. */}
      {recordingOutcome && threadId ? (
        <CallOutcomeDialog
          conversationId={threadId}
          reminderTaskId={reminderId}
          onClose={() => setRecordingOutcome(false)}
          onRecorded={() => {
            setRecordingOutcome(false);
            onChanged?.();
            onClose();
          }}
        />
      ) : null}
    </>,
    document.body,
  );
};

export default ReminderDetailDialog;
