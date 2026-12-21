import { useState } from 'react';

import { Callout } from '../../crm/tasks-calendar/Callout';
import { Button } from '../../crm/ui/primitives';
import { type ReminderPermission } from '../../lib/reminder-alarms';

/**
 * Tells the owner whether this phone will actually ring, and offers the one action that helps.
 *
 * THE DISTINCTION THAT DRIVES THIS COMPONENT. `prompt` and `denied` look similar and need
 * opposite treatment: asking again after a refusal does nothing on Android - the OS resolves
 * straight back to denied without showing a dialog - so a button there would visibly do
 * nothing. One state gets a button; the other gets an explanation of where to change it.
 *
 * TWO PERMISSIONS, NOT ONE, and the second is the one that bites. `permission` decides whether
 * a reminder is shown at all; `exactAlarm` decides whether it is shown at the minute it was set
 * for. An app with the first and not the second arms every alarm, reports success, and delivers
 * them late - so "Phone alarms are on" on its own was a reassuring message that could be wrong.
 * Granted-but-inexact therefore gets its own warning rather than being folded into the happy path.
 *
 * ONE DEEP LINK, AND ONLY ONE. The plugin exposes `changeExactNotificationSetting()`, which
 * opens Android's "Alarms & reminders" screen - so the exact-alarm case gets a real button.
 * There is no equivalent API for the general notification settings, so that case still describes
 * where to go rather than pretending to a button that cannot work.
 *
 * ANDROID ONLY TELLS HALF THE STORY. Whatever this says, the server still sends the WhatsApp
 * reminder - the two channels are independent, and the copy says so rather than implying a
 * denied permission means no reminder at all.
 */
interface Props {
  permission: ReminderPermission;
  /** Whether alarms may fire at the exact minute. 'unsupported' on iOS, the web and Android < 12. */
  exactAlarm?: ReminderPermission;
  lastSkip: 'unsupported-platform' | 'permission-denied' | null;
  lastSyncFailed: boolean;
  armedCount: number;
  onRequest: () => Promise<ReminderPermission>;
  /** Opens Android's "Alarms & reminders" screen. */
  onRequestExactAlarm?: () => Promise<ReminderPermission>;
  /** How many of this owner's reminders have a real alarm in the phone's Clock app. */
  clockAlarmCount?: number;
  /** Pending reminders more than 24 hours out, which cannot have a Clock alarm yet. */
  clockAlarmsPending?: number;
  /** True when nothing on this handset can answer ACTION_SET_ALARM. */
  clockAlarmUnavailable?: boolean;
  /**
   * Whether a Clock alarm can be created while Vistaar is CLOSED.
   *
   * False is the normal state, not an error: it needs "Display over other apps", which Android
   * only grants from its own settings screen. Without it Clock alarms still appear, but only
   * for reminders the owner was in the app to see.
   */
  clockAlarmBackgroundGranted?: boolean;
  /** Opens Android's "Display over other apps" screen. */
  onRequestClockAlarmBackground?: () => Promise<boolean>;
}

const NotificationPermissionNotice = ({
  permission,
  exactAlarm = 'unsupported',
  lastSkip,
  lastSyncFailed,
  armedCount,
  onRequest,
  onRequestExactAlarm,
  clockAlarmCount = 0,
  clockAlarmsPending = 0,
  clockAlarmUnavailable = false,
  clockAlarmBackgroundGranted = false,
  onRequestClockAlarmBackground,
}: Props) => {
  const [busy, setBusy] = useState(false);
  const [justDenied, setJustDenied] = useState(false);
  const [openingSettings, setOpeningSettings] = useState(false);
  const [openingOverlay, setOpeningOverlay] = useState(false);

  // The browser build. There is no such thing as a local notification here, and saying
  // "notifications are off" would read as a fault rather than as the nature of a web page.
  if (permission === 'unsupported' || lastSkip === 'unsupported-platform') {
    return (
      <Callout tone="neutral" icon="info">
        <p className="text-fg-muted">
          Phone alarms work in the Aiware Os Android app. Here on the web you will still get the
          WhatsApp reminder.
        </p>
      </Callout>
    );
  }

  if (permission === 'granted') {
    // Notifications are allowed but Android will not let them fire on the minute. Worth its own
    // warning: everything looks healthy from inside the app, and the reminders just turn up late.
    if (exactAlarm === 'denied' || exactAlarm === 'prompt') {
      return (
        <Callout role="alert" tone="caution" icon="alarm">
          <p className="font-medium text-fg">Reminders may ring late.</p>
          <p className="mt-0.5 text-fg-muted">
            Alarms are on, but Android is allowed to delay them while the phone is idle — a
            reminder set for 2:20 can arrive several minutes afterwards. Allow{' '}
            <strong className="font-medium text-fg">Alarms &amp; reminders</strong> and they will ring on the minute.
          </p>
          <Button
            variant="secondary"
            size="sm"
            disabled={openingSettings}
            onClick={() => {
              setOpeningSettings(true);
              // Opens Android settings, so this app goes to the background. The value that comes
              // back is the setting as it was on the way out; the resume listener re-reads the
              // real one when they return, which is what updates this notice.
              void onRequestExactAlarm?.().finally(() => setOpeningSettings(false));
            }}
            className="mt-2.5 max-sm:h-10"
          >
            {openingSettings ? 'Opening…' : 'Allow exact alarms'}
          </Button>
          <p className="mt-2 text-meta text-fg-muted">
            {armedCount > 0 ? `${armedCount} armed on this device. ` : ''}
            The WhatsApp reminder is unaffected — that one is sent by the server.
          </p>
        </Callout>
      );
    }

    return (
      <Callout role="status" tone="positive" icon="bell">
        <p className="text-fg">
          Phone alarms are on
          {exactAlarm === 'granted' ? ' and will ring on the minute' : ''}
          {armedCount > 0 ? ` — ${armedCount} armed on this device` : ''}.
          {lastSyncFailed
            ? ' Could not reach the server just now, so this list may be behind.'
            : ''}
        </p>

        {/*
            The one thing standing between "alarms when I remember to open the app" and "alarms
            always". Shown only where it can be acted on: there is a clock app to accept them,
            and the owner has not granted the permission yet. The copy names the real trade -
            Android has no gentler way to allow a closed app to create an alarm.
        */}
        {!clockAlarmUnavailable && !clockAlarmBackgroundGranted && onRequestClockAlarmBackground ? (
          <div className="mt-2.5 border-t border-line pt-2.5">
            <p className="font-medium text-fg">Clock alarms need the app open right now.</p>
            <p className="mt-0.5 text-fg-muted">
              Android only lets a closed app add an alarm to your Clock if{' '}
              <strong className="font-medium text-fg">Display over other apps</strong> is allowed for Aiware Os. Turn it on and
              reminders reach your Clock app even when Aiware Os has been closed for days.
            </p>
            <Button
              variant="secondary"
              size="sm"
              disabled={openingOverlay}
              onClick={() => {
                setOpeningOverlay(true);
                // Opens Android settings, so this app backgrounds. Android reports no result,
                // so the resume listener re-reads the real state when they come back.
                void onRequestClockAlarmBackground().finally(() => setOpeningOverlay(false));
              }}
              className="mt-2.5 max-sm:h-10"
            >
              {openingOverlay ? 'Opening…' : 'Allow Clock alarms when closed'}
            </Button>
          </div>
        ) : null}

        {clockAlarmUnavailable ? (
          <p className="mt-1 text-fg-muted">
            This phone has no clock app that accepts alarms from other apps, so reminders arrive
            as notifications only.
          </p>
        ) : clockAlarmCount > 0 || clockAlarmsPending > 0 ? (
          <p className="mt-1 text-fg-muted">
            {clockAlarmCount > 0
              ? `${clockAlarmCount} ${clockAlarmCount === 1 ? 'alarm is' : 'alarms are'} in your Clock app and will ring there. `
              : ''}
            {/* Stated plainly because the platform gives no way around it: ACTION_SET_ALARM can
                create an alarm and cannot remove one, so a reminder finished here leaves its
                alarm behind. Better said once than discovered at 6am. */}
            {clockAlarmCount > 0
              ? 'Finishing a reminder here does not delete its Clock alarm — remove that in the Clock app. '
              : ''}
            {clockAlarmsPending > 0
              ? `${clockAlarmsPending} further out ${clockAlarmsPending === 1 ? 'gets its' : 'get their'} alarm when you next open the app within a day of ${clockAlarmsPending === 1 ? 'it being' : 'them being'} due.`
              : ''}
          </p>
        ) : null}
      </Callout>
    );
  }

  if (permission === 'denied') {
    return (
      <Callout role="alert" tone="caution" icon="alert">
        <p className="font-medium text-fg">This phone will not ring for reminders.</p>
        <p className="mt-0.5 text-fg-muted">
          Notifications are turned off for Aiware Os. Android will not ask again from inside the
          app — turn them back on in{' '}
          <strong className="font-medium text-fg">Settings → Apps → Aiware Os → Notifications</strong>,
          then reopen this screen.
        </p>
        <p className="mt-1 text-fg-muted">
          You will still get the WhatsApp reminder either way; that is sent by the server, not
          by this phone.
        </p>
      </Callout>
    );
  }

  // 'prompt' - asking is still worth doing.
  return (
    <Callout tone="brand" icon="bell">
      <p className="text-fg">
        Turn on notifications and this phone will ring for your reminders, as well as WhatsApp.
      </p>
      {justDenied ? (
        <p role="alert" className="mt-1 text-negative">
          Notifications were declined. You can change that in Android&apos;s app settings.
        </p>
      ) : null}
      <Button
        variant="primary"
        size="sm"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void onRequest()
            .then((result) => setJustDenied(result === 'denied'))
            .finally(() => setBusy(false));
        }}
        className="mt-2.5 max-sm:h-10"
      >
        {busy ? 'Asking…' : 'Enable notifications'}
      </Button>
    </Callout>
  );
};

export default NotificationPermissionNotice;
