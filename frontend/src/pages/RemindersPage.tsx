import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  cancelFollowUp,
  completeFollowUp,
  createPersonalReminder,
  rescheduleFollowUp,
  syncReminders,
  type DeviceReminderPayload,
} from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import NotificationPermissionNotice from '../components/reminders/NotificationPermissionNotice';
import RescheduleReminderDialog from '../components/reminders/RescheduleReminderDialog';
import { cx } from '../crm/ui/cx';
import { Icon } from '../crm/ui/icons';
import { Button, EmptyState, Field, Input, Section, Skeleton } from '../crm/ui/primitives';
import { type ReminderPermission } from '../lib/reminder-alarms';
import { bucketOf, formatDue, type ReminderBucket } from '../lib/reminder-display';
import { type AuthValue } from '../components/types';

/**
 * Everything the owner has been asked to remember.
 *
 * READS THROUGH THE SYNC ENDPOINT, deliberately. `GET /follow-ups` returns only what is
 * pending, and this screen has to show completed and cancelled history too - while
 * `POST /follow-ups/sync` already returns every status, already scopes to the signed-in owner,
 * and already carries exactly the fields a row needs. Adding a third listing endpoint to say
 * the same thing would be a parallel CRUD surface for no gain. Nothing is stamped as
 * device-synced because the acknowledged list is left empty; only a real handset sends ids.
 */

type Bucket = ReminderBucket;

const BUCKETS: { key: Bucket; label: string }[] = [
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'completed', label: 'Completed' },
  { key: 'cancelled', label: 'Cancelled' },
];

/** What an empty bucket says, in the bucket's own words. */
const EMPTY_TITLES: Record<Bucket, string> = {
  upcoming: 'No upcoming reminders',
  overdue: 'Nothing overdue',
  completed: 'No completed reminders',
  cancelled: 'No cancelled reminders',
};

interface Props {
  /** Opens the lead a reminder belongs to. */
  onOpenConversation?: (conversationId: string) => void;
  /**
   * Android scheduling state, from the single mounted useReminderAlarms. Passed in rather than
   * read here because the hook is mounted once in the shell - a second copy in this screen
   * would be a second sync loop.
   */
  alarmStatus?: {
    permission: ReminderPermission;
    exactAlarm: ReminderPermission;
    armedCount: number;
    lastSkip: 'unsupported-platform' | 'permission-denied' | null;
    lastSyncFailed: boolean;
    clockAlarmCount: number;
    clockAlarmsPending: number;
    clockAlarmUnavailable: boolean;
  };
  onRequestNotificationPermission?: () => Promise<ReminderPermission>;
  /** Opens Android's "Alarms & reminders" screen, so reminders ring on the minute. */
  onRequestExactAlarm?: () => Promise<ReminderPermission>;
  /**
   * Re-arms this handset's alarms. Called after EVERY mutation on this screen.
   *
   * Without it a reminder created here never rings. Alarms are armed by the sync pass, and the
   * only two things that triggered a sync were app startup and returning to the foreground -
   * neither of which happens when someone is already looking at this screen and types a new
   * reminder into it. The list refreshed, the server knew, the WhatsApp message went out, and
   * the one thing the owner was actually waiting for was never scheduled with the OS.
   */
  onSyncAlarms?: () => Promise<void>;
}

const RemindersPage = ({
  onOpenConversation,
  alarmStatus,
  onRequestNotificationPermission,
  onRequestExactAlarm,
  onSyncAlarms,
}: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [reminders, setReminders] = useState<DeviceReminderPayload[] | null>(null);
  const [bucket, setBucket] = useState<Bucket>('upcoming');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [rescheduling, setRescheduling] = useState<DeviceReminderPayload | null>(null);
  const [title, setTitle] = useState('');
  const [dueLocal, setDueLocal] = useState('');

  const load = useCallback(async () => {
    try {
      // No acknowledged ids: this is a browser reading the list, not a handset reporting that
      // it armed alarms. Sending them would falsely stamp androidDelivery.syncedAt.
      const payload = await authedRequest((token) => syncReminders({ token, acknowledgedIds: [] }));
      setReminders(payload?.data?.reminders ?? []);
      setError(null);
    } catch (loadError: unknown) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load reminders.');
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const grouped = useMemo(() => {
    // Read once per regroup rather than held in state: "overdue" is a question about the
    // clock at the moment the list is built, and a stale `now` would strand a reminder in
    // Upcoming after its time had passed.
    const now = new Date();

    const buckets: Record<Bucket, DeviceReminderPayload[]> = {
      upcoming: [],
      overdue: [],
      completed: [],
      cancelled: [],
    };

    (reminders ?? []).forEach((reminder) => buckets[bucketOf(reminder, now)].push(reminder));

    // Soonest first for things still to do; most recent first for history.
    buckets.upcoming.sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    buckets.overdue.sort((a, b) => b.dueAt.localeCompare(a.dueAt));
    buckets.completed.sort((a, b) => b.dueAt.localeCompare(a.dueAt));
    buckets.cancelled.sort((a, b) => b.dueAt.localeCompare(a.dueAt));

    return buckets;
  }, [reminders]);

  const act = async (id: string, run: (token: string | null) => Promise<unknown>, done: string) => {
    setBusyId(id);
    setError(null);

    try {
      await authedRequest(run);
      setNotice(done);
      await load();
      // Completing or cancelling has to CANCEL the alarm, and rescheduling has to move it.
      // Leaving this out is how a reminder you already dealt with still goes off.
      await onSyncAlarms?.();
    } catch (actionError: unknown) {
      setError(actionError instanceof Error ? actionError.message : 'That did not work.');
    } finally {
      setBusyId(null);
    }
  };

  const submitNew = async (event: React.FormEvent) => {
    event.preventDefault();

    if (title.trim() === '' || dueLocal === '') {
      setError('A reminder needs a title and a time.');
      return;
    }

    const dueAt = new Date(dueLocal);

    if (Number.isNaN(dueAt.getTime()) || dueAt.getTime() <= Date.now()) {
      setError('Pick a time in the future.');
      return;
    }

    setCreating(true);
    setError(null);

    try {
      await authedRequest((token) =>
        createPersonalReminder({
          token,
          title: title.trim(),
          dueAt: dueAt.toISOString(),
          // The browser's own zone, so "6 PM" means 6 PM where the person typed it.
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      );
      setTitle('');
      setDueLocal('');
      setNotice('Reminder created.');
      await load();
      // Arms the alarm for what was just created. The sync pass is the ONLY thing that talks to
      // the OS scheduler, and nothing else on this screen triggers one.
      await onSyncAlarms?.();
    } catch (createError: unknown) {
      setError(createError instanceof Error ? createError.message : 'Could not create it.');
    } finally {
      setCreating(false);
    }
  };

  const rows = grouped[bucket];

  return (
    <div className="mx-auto w-full max-w-3xl px-4 xl:max-w-4xl py-5 sm:px-6 sm:py-6 lg:px-8">
      <header>
        <h1 className="text-title font-semibold tracking-[-0.01em] text-fg">Reminders</h1>
        <p className="mt-1 max-w-2xl text-dense text-fg-muted">
          Follow-ups the AI picked out of your conversations, and anything you asked it to
          remember. You are told on WhatsApp; the phone app also rings if it has synced.
        </p>
      </header>

      <div className="mt-5 grid gap-4">
        {alarmStatus && onRequestNotificationPermission ? (
          <NotificationPermissionNotice
            permission={alarmStatus.permission}
            exactAlarm={alarmStatus.exactAlarm}
            onRequestExactAlarm={onRequestExactAlarm}
            clockAlarmCount={alarmStatus.clockAlarmCount}
            clockAlarmsPending={alarmStatus.clockAlarmsPending}
            clockAlarmUnavailable={alarmStatus.clockAlarmUnavailable}
            lastSkip={alarmStatus.lastSkip}
            lastSyncFailed={alarmStatus.lastSyncFailed}
            armedCount={alarmStatus.armedCount}
            onRequest={onRequestNotificationPermission}
          />
        ) : null}

        <Section title="New reminder">
          <form
            onSubmit={submitNew}
            className="grid gap-3 p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,calc(var(--spacing)*55))_auto] sm:items-end"
            aria-label="Create a reminder"
          >
            <Field label="What" htmlFor="reminder-title">
              <Input
                id="reminder-title"
                type="text"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Call the venue back"
                maxLength={200}
                className="max-sm:h-10"
              />
            </Field>
            <Field label="When" htmlFor="reminder-due">
              <Input
                id="reminder-due"
                type="datetime-local"
                value={dueLocal}
                onChange={(event) => setDueLocal(event.target.value)}
                className="max-sm:h-10"
              />
            </Field>
            <Button
              type="submit"
              variant="primary"
              icon="plus"
              disabled={creating}
              loading={creating}
              className="max-sm:h-10"
            >
              {creating ? 'Adding…' : 'Add reminder'}
            </Button>
          </form>
        </Section>

        {notice ? (
          <p
            role="status"
            className="flex items-center gap-2 rounded-card border border-line bg-positive-soft px-3.5 py-2.5 text-dense text-fg"
          >
            <Icon name="checkCircle" size={16} className="shrink-0 text-positive" />
            {notice}
          </p>
        ) : null}
        {error ? (
          <p
            role="alert"
            className="flex items-center gap-2 rounded-card border border-line bg-negative-soft px-3.5 py-2.5 text-dense text-fg"
          >
            <Icon name="alertCircle" size={16} className="shrink-0 text-negative" />
            {error}
          </p>
        ) : null}

        <div>
          {/* Wraps below sm instead of overflowing. The four buckets need ~374px of strip and a
              360px phone clipped "Cancelled" off the right edge entirely - not scrolled to, lost,
              because the document cannot scroll sideways. A second line costs 32px and makes every
              bucket tappable. From sm it is the single row it always was. */}
          <div
            className="flex flex-wrap gap-x-1 border-b border-line sm:flex-nowrap"
            role="tablist"
            aria-label="Reminders by status"
          >
            {BUCKETS.map((entry) => {
              const on = bucket === entry.key;

              return (
                <button
                  key={entry.key}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  // The name it has always had, "Upcoming (3)", though the count is drawn bare.
                  aria-label={`${entry.label} (${grouped[entry.key].length})`}
                  onClick={() => setBucket(entry.key)}
                  className={cx(
                    '-mb-px inline-flex h-10 items-center gap-1.5 border-b-2 px-2.5 text-dense font-medium transition-colors duration-100 sm:h-9',
                    on ? 'border-brand text-fg' : 'border-transparent text-fg-muted hover:text-fg',
                  )}
                >
                  {entry.label}{' '}
                  <span
                    className={cx(
                      'tnum font-normal',
                      entry.key === 'overdue' && grouped.overdue.length > 0 ? 'text-negative' : 'text-fg-subtle',
                    )}
                  >
                    {grouped[entry.key].length}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-3">
            {reminders === null ? (
              <div
                role="status"
                className="overflow-hidden rounded-panel border border-line bg-surface"
              >
                <span className="sr-only">Loading reminders…</span>
                <div className="divide-y divide-line">
                  {Array.from({ length: 4 }, (_, index) => (
                    <div key={index} className="grid gap-1.5 px-4 py-3" style={{ opacity: 1 - index * 0.15 }}>
                      <Skeleton className="h-3 rounded" style={{ width: `${34 + ((index * 19) % 30)}%` }} />
                      <Skeleton className="h-2.5 w-32 rounded" />
                    </div>
                  ))}
                </div>
              </div>
            ) : rows.length === 0 ? (
              <div className="rounded-panel border border-line bg-surface">
                <EmptyState compact icon="bell" title={EMPTY_TITLES[bucket]} />
              </div>
            ) : (
              <ul className="divide-y divide-line overflow-hidden rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]">
                {rows.map((reminder) => (
                  <li
                    key={reminder.id}
                    className="flex flex-col gap-2 px-4 py-2.5 transition-colors duration-100 hover:bg-surface-hover sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-dense font-medium text-fg">{reminder.title}</p>
                      <p className="text-meta text-fg-muted">
                        <span className={cx('tnum', bucket === 'overdue' && 'font-medium text-negative')}>
                          {formatDue(reminder.dueAt, reminder.timezone)}
                        </span>
                        {reminder.conversationId ? ' · from a lead' : ' · personal'}
                      </p>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1">
                      {reminder.conversationId && onOpenConversation ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          iconRight="arrowUpRight"
                          onClick={() => onOpenConversation(reminder.conversationId!)}
                          className="max-sm:h-10"
                        >
                          Open lead
                        </Button>
                      ) : null}

                      {bucket === 'upcoming' || bucket === 'overdue' ? (
                        <>
                          <Button
                            variant="ghost"
                            size="sm"
                            icon="clock"
                            disabled={busyId === reminder.id}
                            onClick={() => setRescheduling(reminder)}
                            className="max-sm:h-10"
                          >
                            Reschedule
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            icon="check"
                            disabled={busyId === reminder.id}
                            onClick={() =>
                              void act(
                                reminder.id,
                                (token) => completeFollowUp({ token, taskId: reminder.id }),
                                'Marked done.',
                              )
                            }
                            className="max-sm:h-10"
                          >
                            Done
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busyId === reminder.id}
                            onClick={() =>
                              void act(
                                reminder.id,
                                (token) => cancelFollowUp({ token, taskId: reminder.id }),
                                'Reminder cancelled.',
                              )
                            }
                            className="hover:bg-negative-soft hover:text-negative max-sm:h-10"
                          >
                            Cancel
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {rescheduling ? (
          <RescheduleReminderDialog
            title={rescheduling.title}
            dueAt={rescheduling.dueAt}
            busy={busyId === rescheduling.id}
            error={error}
            onCancel={() => {
              setRescheduling(null);
              setError(null);
            }}
            onSave={(dueAtIso) => {
              const target = rescheduling;

              void act(
                target.id,
                (token) =>
                  rescheduleFollowUp({
                    token,
                    taskId: target.id,
                    dueAt: dueAtIso,
                    // The dialog's datetime-local is read in the browser's zone, so the reminder
                    // adopts it - same invariant as creation, and the list then shows the time
                    // that was actually typed rather than converting it into the old zone.
                    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                  }),
                'Reminder moved.',
              ).then(() => setRescheduling(null));
            }}
          />
        ) : null}

        <p className="text-meta text-fg-subtle">
          Phone alarms are ordinary Android notifications: they can be delayed by battery saving,
          and only ring if the app synced the reminder before it fell due. The WhatsApp message is
          sent separately by the server — one arriving does not mean the other did.
        </p>
      </div>
    </div>
  );
};

export default RemindersPage;
