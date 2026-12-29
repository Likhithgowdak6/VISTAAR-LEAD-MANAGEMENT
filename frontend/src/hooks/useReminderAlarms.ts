/**
 * Keeps this handset's alarms in step with the server's reminders.
 *
 * Mounted once, high in the authenticated tree. It syncs on startup and again whenever the app
 * comes back to the foreground, because that is when the device learns about anything created
 * on the dashboard or extracted from a lead's message while the app was closed.
 *
 * THE HONEST LIMIT, stated here because this is where someone will look for it: a local alarm
 * can only fire if it was armed BEFORE its due moment. If the owner never opens the app between
 * a reminder being created and falling due, this device will not ring - the backend's WhatsApp
 * message is the independent channel that covers exactly that gap. Neither path reports the
 * other's success.
 *
 * WHAT IT ARMED IS REMEMBERED IN localStorage, keyed by reminder id -> version. Without it,
 * every cold start would re-arm everything it had already armed, and the reconciler could not
 * tell "unchanged" from "changed" - which is how duplicate alarms appear. It is a cache, not a
 * source of truth: if it is cleared, `getPending()` still tells the reconciler what the OS
 * actually holds.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { LocalNotifications } from '@capacitor/local-notifications';

import { syncReminders } from '../api/endpoints';
import {
  canArmClockAlarmsInBackground,
  requestClockAlarmBackgroundArming,
  syncClockAlarms,
} from '../lib/clock-alarm';
import {
  checkExactAlarmSetting,
  checkReminderPermission,
  ensureReminderChannel,
  reconcileReminderAlarms,
  requestExactAlarmSetting,
  requestReminderPermission,
  type DeviceReminder,
  type ReminderPermission,
} from '../lib/reminder-alarms';

const ARMED_KEY = 'vistaar.reminders.armed';
const CURSOR_KEY = 'vistaar.reminders.syncedAt';
/**
 * Which reminders already have an alarm sitting in the phone's Clock app.
 *
 * A SOURCE OF TRUTH, not a cache - unlike ARMED_KEY, which the reconciler can rebuild from
 * getPending(). Nothing can ask the Clock app what it holds, and nothing can delete from it, so
 * if this record is lost the next sync creates a second alarm for the same reminder and the
 * owner is rung twice with no way to tell which one is current.
 */
const CLOCK_KEY = 'vistaar.reminders.clockAlarms';

type AuthedRequest = <T>(makeRequest: (token: string | null) => Promise<T>) => Promise<T>;

const readJson = <T,>(key: string, fallback: T): T => {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    // A corrupted cache must not break the app - the reconciler recovers from getPending().
    return fallback;
  }
};

const writeJson = (key: string, value: unknown): void => {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode, or a full quota. Alarms still get armed; they are just re-evaluated more
    // often than strictly necessary.
  }
};

export interface UseReminderAlarmsOptions {
  authedRequest: AuthedRequest;
  /** False while signed out - no session, nothing to sync. */
  enabled: boolean;
  /** Called when the owner taps a reminder notification. */
  onOpenReminder?: (target: { reminderId: string; conversationId: string | null }) => void;
}

export interface ReminderAlarmStatus {
  permission: ReminderPermission;
  /**
   * Whether alarms may fire at the minute they were set for.
   *
   * Tracked separately from `permission` because the two fail differently and only one of them
   * is visible to the owner. With notifications granted but this denied, every reminder is
   * armed, nothing errors, and they all arrive late.
   */
  exactAlarm: ReminderPermission;
  /** How many alarms this device currently believes it has armed. */
  armedCount: number;
  /** Why the last pass armed nothing, when it armed nothing. */
  lastSkip: 'unsupported-platform' | 'permission-denied' | null;
  /** True when the last sync could not reach the server - offline, or the session expired. */
  lastSyncFailed: boolean;
  /** How many alarms are sitting in the phone's Clock app for this owner's reminders. */
  clockAlarmCount: number;
  /**
   * Pending reminders more than 24 hours out, which cannot have a Clock alarm yet.
   *
   * Surfaced rather than hidden: the owner should not believe every reminder in the list will
   * ring like an alarm when the ones further out only get one once the app is next opened
   * inside a day of them falling due.
   */
  clockAlarmsPending: number;
  /** Set when the handset has no app that can answer ACTION_SET_ALARM. */
  clockAlarmUnavailable: boolean;
  /**
   * Whether a Clock alarm can be created while Vistaar is CLOSED.
   *
   * The difference between alarms that need the owner to open the app and alarms that simply
   * appear. Needs Android's "Display over other apps", which is the only exemption from the
   * background-activity-launch rule an ordinary app can reach.
   */
  clockAlarmBackgroundGranted: boolean;
}

export const useReminderAlarms = ({
  authedRequest,
  enabled,
  onOpenReminder,
}: UseReminderAlarmsOptions): {
  syncNow: () => Promise<void>;
  status: ReminderAlarmStatus;
  requestPermission: () => Promise<ReminderPermission>;
  requestExactAlarm: () => Promise<ReminderPermission>;
  requestClockAlarmBackground: () => Promise<boolean>;
} => {
  const [status, setStatus] = useState<ReminderAlarmStatus>({
    permission: 'unsupported',
    exactAlarm: 'unsupported',
    armedCount: 0,
    lastSkip: null,
    lastSyncFailed: false,
    clockAlarmCount: 0,
    clockAlarmsPending: 0,
    clockAlarmBackgroundGranted: false,
    clockAlarmUnavailable: false,
  });
  // Guards against two syncs overlapping - a resume event arriving mid-startup-sync would
  // otherwise have both passes reading the same `getPending()` and both arming the same alarm.
  const syncing = useRef(false);
  const retrySync = useRef(false);
  // Held in a ref so the tap listener is registered ONCE and still calls the latest handler.
  // Assigned in an effect rather than during render - writing a ref mid-render is a React
  // correctness error, and the listener below only ever reads it from a callback anyway.
  const openRef = useRef(onOpenReminder);

  useEffect(() => {
    openRef.current = onOpenReminder;
  }, [onOpenReminder]);

  /**
   * Held in a ref so `syncNow` does not change identity when the caller passes a fresh closure.
   *
   * Without this the hook is a footgun: a consumer that builds `authedRequest` inline re-creates
   * it every render, which re-creates `syncNow`, which re-runs the startup effect, which calls
   * setState, which renders again. An infinite sync loop, and the symptom is thousands of
   * requests rather than an obvious crash.
   */
  const requestRef = useRef(authedRequest);

  useEffect(() => {
    requestRef.current = authedRequest;
  }, [authedRequest]);

  const syncNow = useCallback(async () => {
    if (enabled && syncing.current) retrySync.current = true;
    if (!enabled || syncing.current) {
      return;
    }

    syncing.current = true;

    try {
      const armed = readJson<Record<string, number>>(ARMED_KEY, {});
      const pushToken = window.localStorage.getItem('vistaar.push.token') || undefined;
      const migrated = window.localStorage.getItem('aiware.privateAlarms') === '1';
      const since = migrated ? readJson<string | null>(CURSOR_KEY, null) : null;

      const payload = await requestRef.current((token) =>
        syncReminders({ token, since, pushToken, acknowledgedIds: Object.keys(armed) }),
      );

      const reminders = (payload?.data?.reminders ?? []) as DeviceReminder[];

      const pushManaged = payload?.data?.pushManaged === true;
      const outcome = await reconcileReminderAlarms(reminders, {
        armedVersions: migrated || pushManaged ? armed : {}, ...(pushManaged ? { pushManaged } : {}),
      });
      if (pushManaged && !outcome.skipped) {
        writeJson(ARMED_KEY, {});
        window.localStorage.removeItem(CURSOR_KEY);
        window.localStorage.setItem('aiware.privateAlarms', '1');
        setStatus((prev) => ({ ...prev, armedCount: 0, lastSyncFailed: false, lastSkip: null }));
        return;
      }
      if (!outcome.skipped) window.localStorage.setItem('aiware.privateAlarms', '1');

      setStatus((previous) => ({
        ...previous,
        lastSkip: outcome.skipped,
        lastSyncFailed: false,
      }));

      // Nothing was armed because the platform or the permission said no. The cursor is still
      // advanced - the server state was received, we simply cannot act on it here.
      if (outcome.skipped === null) {
        const next: Record<string, number> = {};

        reminders.forEach((reminder) => {
          if (outcome.armed.includes(reminder.id)) {
            next[reminder.id] = reminder.version;
          }
        });

        // Reminders not in this incremental page keep whatever they were armed at.
        Object.entries(armed).forEach(([id, version]) => {
          if (!reminders.some((reminder) => reminder.id === id)) {
            next[id] = version;
          }
        });

        writeJson(ARMED_KEY, next);
        setStatus((previous) => ({ ...previous, armedCount: Object.keys(next).length }));
      }

      // THE CLOCK APP IS A SEPARATE CHANNEL and is reconciled separately. It deliberately does
      // not share the local notification's armed map: that one is version-keyed and rebuilt from
      // getPending(), while a Clock alarm cannot be read back, cannot be deleted, and must
      // therefore be created exactly once per reminder for the life of the install.
      //
      // Runs after the notifications are armed, not instead of them. On an OEM that ignores
      // skipUi this call can open the Clock app, and anything after it would not run until the
      // owner came back.
      const clockCreated = readJson<Record<string, true>>(CLOCK_KEY, {});
      const clockOutcome = await syncClockAlarms(reminders, { created: clockCreated });

      if (clockOutcome.created.length > 0) {
        clockOutcome.created.forEach((id) => {
          clockCreated[id] = true;
        });

        writeJson(CLOCK_KEY, clockCreated);
      }

      setStatus((previous) => ({
        ...previous,
        clockAlarmCount: Object.keys(clockCreated).length,
        clockAlarmsPending: clockOutcome.remaining,
        clockAlarmUnavailable: clockOutcome.skipped === 'no-clock-app',
      }));

      if (payload?.data?.syncedAt) {
        writeJson(CURSOR_KEY, payload.data.syncedAt);
      }
    } catch {
      // Offline, or the session expired. Both are normal on a phone: the alarms already armed
      // still fire, and the next resume tries again. Recorded rather than thrown, so the
      // reminders screen can say "not synced" instead of the app showing a toast every time
      // the handset passes through a lift.
      setStatus((previous) => ({ ...previous, lastSyncFailed: true }));
    } finally {
      syncing.current = false;
      if (retrySync.current) {
        retrySync.current = false;
        void syncNow();
      }
    }
  }, [enabled]);

  // Startup: create the channel once, then sync.
  useEffect(() => {
    if (!enabled) {
      return;
    }

    void ensureReminderChannel()
      .then(() =>
        Promise.all([
          checkReminderPermission(),
          checkExactAlarmSetting(),
          canArmClockAlarmsInBackground(),
        ]),
      )
      .then(([permission, exactAlarm, clockAlarmBackgroundGranted]) =>
        setStatus((previous) => ({
          ...previous,
          permission,
          exactAlarm,
          clockAlarmBackgroundGranted,
        })),
      )
      .then(() => syncNow());
  }, [enabled, syncNow]);

  // Resume: coming back to the foreground is when this device learns about anything created
  // elsewhere while it was closed.
  //
  // `visibilitychange` rather than @capacitor/app's appStateChange - the WebView fires it on
  // resume, it needs no extra plugin, and the same code then works in the browser build where
  // switching tabs back is the equivalent moment.
  useEffect(() => {
    if (!enabled) {
      return;
    }

    const onVisible = () => {
      if (document.visibilityState !== 'visible') {
        return;
      }

      // Re-read BOTH permissions as well as syncing: the owner may have just come back from
      // Android's own settings screen, and that change is invisible to this app otherwise.
      // The exact-alarm one especially - granting it is a round trip through settings, so this
      // resume is the only moment the app finds out it succeeded.
      // The overlay permission is read here too, and this is the ONLY place it can be: it is
      // granted on a system screen that gives no callback, so returning to the app is the one
      // moment Vistaar can discover it succeeded.
      void Promise.all([
        checkReminderPermission(),
        checkExactAlarmSetting(),
        canArmClockAlarmsInBackground(),
      ]).then(([permission, exactAlarm, clockAlarmBackgroundGranted]) =>
        setStatus((previous) => ({
          ...previous,
          permission,
          exactAlarm,
          clockAlarmBackgroundGranted,
        })),
      );
      void syncNow();
    };

    document.addEventListener('visibilitychange', onVisible);

    return () => {
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, syncNow]);

  // Tap: open the lead the reminder is about, or the reminder itself.
  useEffect(() => {
    const handle = LocalNotifications.addListener(
      'localNotificationActionPerformed',
      (action) => {
        const extra = action?.notification?.extra as
          | { reminderId?: string; conversationId?: string | null }
          | undefined;

        if (extra?.reminderId) {
          openRef.current?.({
            reminderId: extra.reminderId,
            conversationId: extra.conversationId ?? null,
          });
        }
      },
    );

    return () => {
      void handle.then((listener) => listener.remove());
    };
  }, []);

  /**
   * Asks for permission from a deliberate user action, then syncs so anything that could not
   * be armed before is armed now.
   */
  const requestPermission = useCallback(async (): Promise<ReminderPermission> => {
    const result = await requestReminderPermission();

    setStatus((previous) => ({ ...previous, permission: result }));

    if (result === 'granted') {
      await syncNow();
    }

    return result;
  }, [syncNow]);

  /**
   * Opens Android's "Alarms & reminders" screen.
   *
   * Deliberately does NOT sync on the way back: granting leaves the app backgrounded, and the
   * visibility listener above already re-reads the setting and re-syncs on return. Doing it here
   * too would just be a second pass over the same reminders.
   */
  const requestExactAlarm = useCallback(async (): Promise<ReminderPermission> => {
    const result = await requestExactAlarmSetting();

    setStatus((previous) => ({ ...previous, exactAlarm: result }));

    return result;
  }, []);

  /**
   * Opens Android's "Display over other apps" screen.
   *
   * Like `requestExactAlarm`, it does not sync on the way back: granting backgrounds the app,
   * and the visibility listener re-reads the permission and re-syncs on return. Returns only
   * whether the SCREEN opened - Android reports nothing about what the owner chose there.
   */
  const requestClockAlarmBackground = useCallback(
    () => requestClockAlarmBackgroundArming(),
    [],
  );

  return {
    syncNow,
    status,
    requestPermission,
    requestExactAlarm,
    requestClockAlarmBackground,
  };
};
