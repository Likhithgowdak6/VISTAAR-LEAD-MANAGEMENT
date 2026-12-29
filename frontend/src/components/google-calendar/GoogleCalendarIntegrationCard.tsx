import React, { useCallback, useEffect, useState } from 'react';
import {
  disconnectGoogleCalendar,
  getGoogleCalendarAuthUrl,
  getGoogleCalendarStatus,
  listUncertainEvents,
  syncGoogleCalendarNow,
  updateGoogleCalendars,
  type GoogleCalendarItem,
  type GoogleCalendarStatusResponse,
  type UncertainEventItem,
} from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Callout } from '../../crm/tasks-calendar/Callout';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, Pill, Select, Skeleton, Switch } from '../../crm/ui/primitives';
import { MeetTranscriptSetup, type MeetTranscriptState } from './MeetTranscriptSetup';
import { UncertainEventsReviewModal } from './UncertainEventsReviewModal';

/** The message on whatever was thrown, read the way `err?.message` always read it here. */
const messageOf = (err: unknown): string | undefined =>
  (err as { message?: string } | null | undefined)?.message;

type CardStatus = GoogleCalendarStatusResponse & { meetTranscripts?: MeetTranscriptState };

const GoogleLogo = ({ className = 'w-5 h-5' }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#4285F4"
      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
    />
    <path
      fill="#34A853"
      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
    />
    <path
      fill="#FBBC05"
      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
    />
    <path
      fill="#EA4335"
      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
    />
  </svg>
);

export const GoogleCalendarIntegrationCard: React.FC = () => {
  const { authedRequest } = useAuth();
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [status, setStatus] = useState<CardStatus | null>(null);
  const [calendars, setCalendars] = useState<GoogleCalendarItem[]>([]);
  const [uncertainEvents, setUncertainEvents] = useState<UncertainEventItem[]>([]);
  const [reviewModalOpen, setReviewModalOpen] = useState(false);
  const [customMinutes, setCustomMinutes] = useState(120);
  const [savingSettings, setSavingSettings] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await authedRequest((token) => getGoogleCalendarStatus({ token }));
      const payload = res?.data || (res as unknown as GoogleCalendarStatusResponse);
      setStatus(payload);
      if (payload?.calendars) {
        setCalendars(payload.calendars);
      }
      if (payload?.connection?.customReminderMinutes) {
        setCustomMinutes(payload.connection.customReminderMinutes);
      }
      if (payload?.uncertainCount && payload.uncertainCount > 0) {
        const eventsRes = await authedRequest((token) => listUncertainEvents({ token }));
        const eventsData = eventsRes?.data?.events || (eventsRes as unknown as { events?: UncertainEventItem[] } | undefined)?.events || [];
        setUncertainEvents(eventsData);
      } else {
        setUncertainEvents([]);
      }
      setError(null);
    } catch (err: unknown) {
      setError(messageOf(err) || 'Failed to load Google Calendar status.');
    } finally {
      setLoading(false);
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchStatus();
    // Catch OAuth callback redirect parameters
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('google_calendar_connected') === 'true') {
        setNotice('Google Calendar connected successfully!');
        window.history.replaceState({}, document.title, window.location.pathname);
      } else if (params.get('google_calendar_error')) {
        const errParam = params.get('google_calendar_error');
        setError(
          errParam === 'access_denied'
            ? 'Google authentication was cancelled.'
            : errParam === 'calendar_permission_missing'
              ? 'Google Calendar was not ticked, so nothing was changed. Connect again and allow the calendar permissions.'
              : `Google connection error: ${errParam}`,
        );
        window.history.replaceState({}, document.title, window.location.pathname);
      }
    } catch {
      // Ignore URL parsing errors in test environments
    }
  }, [fetchStatus]);

  const handleConnect = async () => {
    setConnecting(true);
    setError(null);
    try {
      const res = await authedRequest((token) => getGoogleCalendarAuthUrl({ token }));
      const authUrl = res?.data?.authUrl || (res as unknown as { authUrl?: string } | undefined)?.authUrl;
      if (authUrl) {
        window.location.href = authUrl;
      } else {
        setError('No authorization URL received from server.');
        setConnecting(false);
      }
    } catch (err: unknown) {
      setError(messageOf(err) || 'Failed to start Google authentication.');
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    if (!window.confirm('Disconnect Google Calendar? Scheduled calendar reminders will be halted.')) {
      return;
    }
    setDisconnecting(true);
    setError(null);
    try {
      await authedRequest((token) => disconnectGoogleCalendar({ token }));
      setNotice('Google Calendar disconnected.');
      await fetchStatus();
    } catch (err: unknown) {
      setError(messageOf(err) || 'Failed to disconnect.');
    } finally {
      setDisconnecting(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await authedRequest((token) => syncGoogleCalendarNow({ token }));
      const s: Record<string, number> = res?.data?.stats || (res as unknown as { stats?: Record<string, number> } | undefined)?.stats || {};
      setNotice(`Sync complete: ${s.created || 0} created, ${s.updated || 0} updated, ${s.cancelled || 0} cancelled.`);
      await fetchStatus();
    } catch (err: unknown) {
      setError(messageOf(err) || 'Sync failed.');
    } finally {
      setSyncing(false);
    }
  };

  const handleToggleCalendar = async (calendarId: string, currentEnabled: boolean) => {
    const updated = calendars.map((c) =>
      c.calendarId === calendarId ? { ...c, syncEnabled: !currentEnabled } : c
    );
    setCalendars(updated);
    setSavingSettings(true);
    try {
      await authedRequest((token) =>
        updateGoogleCalendars({
          token,
          calendars: updated.map((c) => ({
            calendarId: c.calendarId,
            syncEnabled: c.syncEnabled,
          })),
          customReminderMinutes: customMinutes,
        })
      );
      setNotice('Calendar preferences saved.');
      await fetchStatus();
    } catch (err: unknown) {
      setError(messageOf(err) || 'Failed to update calendar selection.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveReminderSettings = async () => {
    setSavingSettings(true);
    setError(null);
    try {
      await authedRequest((token) =>
        updateGoogleCalendars({
          token,
          calendars: calendars.map((c) => ({
            calendarId: c.calendarId,
            syncEnabled: c.syncEnabled,
          })),
          customReminderMinutes: customMinutes,
        })
      );
      setNotice('Reminder timing updated.');
    } catch (err: unknown) {
      setError(messageOf(err) || 'Failed to update reminder timings.');
    } finally {
      setSavingSettings(false);
    }
  };

  if (loading) {
    return (
      <section
        role="status"
        className="rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]"
      >
        <span className="sr-only">Loading Google Calendar…</span>
        <div className="flex items-center gap-3 px-4 py-4">
          <Skeleton className="h-10 w-10 rounded-card" />
          <div className="grid flex-1 gap-2">
            <Skeleton className="h-3.5 w-48 max-w-full rounded" />
            <Skeleton className="h-3 w-72 max-w-full rounded" />
          </div>
          <Skeleton className="hidden h-8 w-40 rounded-ctl sm:block" />
        </div>
      </section>
    );
  }

  const isConnected = Boolean(status?.connected && status?.connection && status.connection.status === 'connected');
  const isNeedsReauth = Boolean(status?.connection && status.connection.status === 'needs_reauth');

  return (
    <section className="rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]">
      {/* Header: what this is, whether it is connected, and the one action that matters now. */}
      <header className="flex flex-col gap-4 px-4 py-4 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 items-start gap-3 sm:items-center">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-card bg-surface-sunken ring-1 ring-inset ring-line">
            <GoogleLogo className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-heading font-semibold text-fg">Google Calendar integration</h2>
              {isConnected ? (
                <Pill tone="positive" icon="check">Connected</Pill>
              ) : isNeedsReauth ? (
                <Pill tone="caution" icon="alert">Re-auth required</Pill>
              ) : (
                <Pill tone="neutral">Not connected</Pill>
              )}
            </div>
            <p className="mt-0.5 text-dense text-fg-muted">
              Two-way calendar sync, smart event classification, WhatsApp reminders &amp; Android alarms.
            </p>
            <p className="mt-1 text-meta text-fg-muted">
              Aiware Os uses data from your selected calendars for sync and reminders.{' '}
              <a href="/privacy.html" target="_blank" rel="noopener noreferrer" className="text-brand underline underline-offset-2">
                Read the privacy policy
              </a>
            </p>
          </div>
        </div>

        {/* Primary action (Connect / Sync / Disconnect) */}
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {isConnected ? (
            <>
              <Button
                variant="secondary"
                icon="refresh"
                loading={syncing}
                disabled={syncing}
                onClick={handleSyncNow}
                className="max-sm:h-10"
              >
                Sync now
              </Button>
              <Button
                variant="danger"
                loading={disconnecting}
                disabled={disconnecting}
                onClick={handleDisconnect}
                className="max-sm:h-10"
              >
                Disconnect
              </Button>
            </>
          ) : (
            <Button
              variant={isNeedsReauth ? 'primary' : 'secondary'}
              loading={connecting}
              disabled={connecting}
              onClick={handleConnect}
              className="max-sm:h-10 max-sm:w-full"
            >
              {connecting ? null : (
                <span className="grid h-4.5 w-4.5 place-items-center rounded-full bg-surface">
                  <GoogleLogo className="h-3 w-3" />
                </span>
              )}
              {connecting
                ? 'Connecting to Google…'
                : isNeedsReauth
                  ? 'Reconnect Google Calendar'
                  : 'Connect Google Calendar'}
            </Button>
          )}
        </div>
      </header>

      {/* Notices & alerts */}
      {isNeedsReauth || notice || error ? (
        <div className="grid gap-2 px-4 pb-4">
          {isNeedsReauth && (
            <Callout tone="caution" icon="alert">
              <p className="font-medium text-fg">Google Calendar authorization was revoked or expired.</p>
              <p className="mt-0.5 text-fg-muted">
                Click &ldquo;Reconnect Google Calendar&rdquo; above to authorize sync again.
              </p>
            </Callout>
          )}

          {notice && (
            <Callout tone="positive" icon="checkCircle" role="status" onDismiss={() => setNotice(null)} dismissLabel="Dismiss message">
              <span>{notice}</span>
            </Callout>
          )}

          {error && (
            <Callout tone="negative" icon="alertCircle" role="alert" onDismiss={() => setError(null)} dismissLabel="Dismiss error">
              <span>{error}</span>
            </Callout>
          )}
        </div>
      ) : null}

      {/* Connected details */}
      {isConnected && status?.connection && (
        <>
          {/* Account and freshness */}
          <dl className="flex flex-wrap items-center gap-x-6 gap-y-1 border-t border-line px-4 py-3 text-dense">
            <div className="flex min-w-0 items-center gap-2">
              <dt className="text-fg-muted">Account</dt>
              <dd className="min-w-0 truncate font-medium text-fg">{status.connection.accountEmail}</dd>
            </div>
            {status.connection.lastSyncAt && (
              <div className="flex items-center gap-2">
                <dt className="text-fg-muted">Last synced</dt>
                <dd className="tnum font-medium text-fg">
                  {new Date(status.connection.lastSyncAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </dd>
              </div>
            )}
          </dl>

          {/* Events waiting on a person */}
          {uncertainEvents.length > 0 && (
            <div className="border-t border-line px-4 py-3">
              <Callout tone="caution" icon="alert">
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-fg">
                    <strong className="tnum font-semibold">{uncertainEvents.length} event(s)</strong> require customer
                    confirmation before automated WhatsApp reminders will fire.
                  </p>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setReviewModalOpen(true)}
                    className="shrink-0 max-sm:h-10"
                  >
                    Review events
                  </Button>
                </div>
              </Callout>
            </div>
          )}

          {/* Calendar selection */}
          <div className="border-t border-line">
            <div className="px-4 pb-1 pt-3">
              <h3 className="text-dense font-semibold text-fg">Connected calendars</h3>
              <p className="text-meta text-fg-subtle">Events from the calendars switched on here are synced.</p>
            </div>
            {calendars.length === 0 ? (
              <p className="px-4 pb-3 pt-1 text-dense text-fg-muted">No calendars found.</p>
            ) : (
              <ul className="divide-y divide-line">
                {calendars.map((cal) => (
                  <li key={cal.calendarId}>
                    <label className="flex min-h-12 cursor-pointer items-center gap-3 px-4 py-2 transition-colors duration-100 hover:bg-surface-hover">
                      <span className="min-w-0 flex-1">
                        <span className={cx('block truncate text-dense font-medium', cal.syncEnabled ? 'text-fg' : 'text-fg-muted')}>
                          {cal.summary || 'Primary calendar'}
                        </span>
                        <span className="block truncate text-meta text-fg-muted">
                          {cal.isPrimary ? 'Primary Google Calendar' : cal.timeZone}
                        </span>
                      </span>
                      <Switch
                        checked={cal.syncEnabled}
                        disabled={savingSettings}
                        onChange={() => handleToggleCalendar(cal.calendarId, cal.syncEnabled)}
                        label={`Sync ${cal.summary || 'Primary calendar'}`}
                      />
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Automated reminders & alarms */}
          <div className="border-t border-line">
            <div className="px-4 pb-1 pt-3">
              <h3 className="text-dense font-semibold text-fg">Automated reminders &amp; handset alarms</h3>
            </div>
            <ul className="divide-y divide-line">
              {/* Default WhatsApp reminder */}
              <li className="flex items-start gap-3 px-4 py-3">
                <Icon name="whatsapp" size={16} className="mt-0.5 shrink-0 text-wa" />
                <div className="min-w-0">
                  <p className="text-dense font-medium text-fg">Standard WhatsApp reminder</p>
                  <p className="mt-0.5 text-dense text-fg-muted">
                    Fires automatically <strong className="tnum font-medium text-fg">15 minutes</strong> before confirmed
                    customer meetings via WhatsApp.
                  </p>
                </div>
              </li>

              {/* Custom WhatsApp reminder */}
              <li className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <Icon name="clock" size={16} className="mt-0.5 shrink-0 text-fg-muted" />
                  <div className="min-w-0">
                    <p className="text-dense font-medium text-fg">Custom advance reminder</p>
                    <p className="mt-0.5 text-dense text-fg-muted">Owner-defined second advance WhatsApp reminder.</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 max-sm:pl-7">
                  <Select
                    aria-label="Custom advance reminder"
                    value={customMinutes}
                    onChange={(e) => setCustomMinutes(Number(e.target.value))}
                    className="min-w-0 flex-1 sm:w-52 sm:flex-none [&_select]:max-sm:h-10"
                  >
                    <option value={30}>30 minutes before</option>
                    <option value={60}>1 hour before</option>
                    <option value={120}>2 hours before (default)</option>
                    <option value={240}>4 hours before</option>
                    <option value={1440}>1 day before (24 hours)</option>
                    <option value={2880}>2 days before (48 hours)</option>
                  </Select>
                  <Button
                    variant="secondary"
                    disabled={savingSettings}
                    onClick={handleSaveReminderSettings}
                    className="max-sm:h-10"
                  >
                    Save
                  </Button>
                </div>
              </li>
            </ul>
          </div>
        </>
      )}

      {status?.meetTranscripts && (
        <MeetTranscriptSetup state={status.meetTranscripts} connecting={connecting} onReconnect={handleConnect} />
      )}

      {/* Review modal */}
      <UncertainEventsReviewModal
        isOpen={reviewModalOpen}
        events={uncertainEvents}
        onClose={() => setReviewModalOpen(false)}
        onUpdated={() => {
          setReviewModalOpen(false);
          fetchStatus();
        }}
      />
    </section>
  );
};
