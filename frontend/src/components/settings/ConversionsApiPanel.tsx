import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';

import {
  connectCapi,
  disconnectCapi,
  getCapiConnection,
  getCapiStatus,
  retryCapiEvents,
  sendCapiTestEvent,
  setCapiEnabled,
  setCapiEvents,
  type CapiConnection,
  type CapiStatus,
} from '../../api/capi';
import { useAuth } from '../../auth/AuthContext';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, ErrorState, Field, Input, Pill } from '../../crm/ui/primitives';
import {
  Callout, NATIVE_CHECK, PAD, PanelFooter, SettingRow, SettingsPanel, SettingsSkeleton, StatusLine, TOUCH,
} from '../../crm/settings/parts';
import ConfirmDialog from '../ConfirmDialog';
import CapiMetaConnect from './CapiMetaConnect';
import { errorMessage } from '../types';

/** How each milestone reads to somebody who has never seen Meta's funnel vocabulary. */
const EVENT_LABELS: Record<string, { title: string; detail: string }> = {
  lead_received: {
    title: 'Lead received',
    detail:
      'Every lead that arrives from a Meta form. Meta uses this to work out what share of your leads it can see — without it, qualified leads appear for leads it was never told about.',
  },
  lead_qualified: {
    title: 'Lead qualified',
    detail:
      'The stage moves to Qualified. This is the one most advertisers optimise toward.',
  },
  lead_won: {
    title: 'Booking won',
    detail: 'The stage moves to Won — a commitment, before any money has arrived.',
  },
  purchase: {
    title: 'Payment received',
    detail:
      'Money actually arrives in the ledger. Never when an invoice is raised — that is a request to be paid, not a sale.',
  },
};

const STATE_LABELS: Record<string, string> = {
  pending: 'Queued',
  sent: 'Delivered',
  failed: 'Failed',
  expired: 'Too old to send',
  unmatchable: 'Nothing to match on',
  cancelled: 'Cancelled',
};

const DATASET_HELP = 'https://www.facebook.com/events_manager2';

/**
 * Connecting a Meta dataset and choosing which CRM milestones get reported.
 *
 * THIS IS THE CRM INTEGRATION, NOT A WEB PIXEL, and the copy says so — because an admin who
 * thinks this is a pixel will go looking for a website to install it on. Meta treats Lead Ads
 * conversions as a separate integration: the lead id travels with the event, nothing is
 * collected from a browser, and there is no script to paste anywhere.
 *
 * Delivery starts only when a workspace manager explicitly enables it.
 *
 * THE TEST EVENT CODE IS NOT A SANDBOX. Meta shows those events on its Test Events tab and still
 * uses them for targeting and measurement, so the copy says to clear it. The test button sends
 * made-up details under its own event name, never a real lead.
 */
const ConversionsApiPanel = () => {
  const { authedRequest } = useAuth();

  const [connection, setConnection] = useState<CapiConnection | null>(null);
  const [status, setStatus] = useState<CapiStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [datasetId, setDatasetId] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [manual, setManual] = useState(false);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const [testEventCode, setTestEventCode] = useState('');
  const [selected, setSelected] = useState<string[]>([]);

  const load = useCallback(async (keepEventChoices = false) => {
    try {
      const [connectionPayload, statusPayload] = await Promise.all([
        authedRequest((token) => getCapiConnection({ token })),
        authedRequest((token) => getCapiStatus({ token })).catch(() => null),
      ]);

      setConnection(connectionPayload.data);
      setStatus(statusPayload?.data ?? null);
      if (!keepEventChoices) {
        setSelected(connectionPayload.data.connected
          ? connectionPayload.data.selectedEvents ?? []
          : ['lead_qualified', 'lead_won']);
      }
      setDatasetId(connectionPayload.data.datasetId ?? '');
      setTestEventCode(connectionPayload.data.testEventCode ?? '');
      setError(null);
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Unable to load Conversions API settings.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const toggleEvent = (key: string) =>
    setSelected((current) =>
      current.includes(key) ? current.filter((value) => value !== key) : [...current, key],
    );

  const run = async <T,>(
    action: () => Promise<T>,
    success: string | ((result: T) => string),
    keepEventChoices = false,
  ) => {
    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const result = await action();
      setNotice(typeof success === 'function' ? success(result) : success);
      await load(keepEventChoices);

      return true;
    } catch (actionError: unknown) {
      // The server's messages are written for whoever is reading the screen, so they are shown
      // as written.
      setError(errorMessage(actionError, 'That did not work.'));

      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveConnection = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const saved = await run(
      () => authedRequest((token) => connectCapi({
        token,
        datasetId: datasetId.trim(),
        accessToken: accessToken.trim(),
        testEventCode: testEventCode.trim() || null,
        selectedEvents: selected,
      })),
      connection?.connected && connection.datasetId === datasetId.trim()
        ? 'Saved. The new access token is in use.'
        : 'Connected. Nothing is sent until you choose Start sending.',
    );

    if (saved) {
      setAccessToken('');
      setReplacing(false);
    }
  };

  const savedTestCode = connection?.testEventCode ?? '';
  const testCodeChanged = testEventCode.trim() !== savedTestCode;
  const savedEvents = connection?.selectedEvents ?? [];
  const eventsChanged = selected.length !== savedEvents.length ||
    selected.some((event) => !savedEvents.includes(event));
  const testCodeActive = Boolean(savedTestCode || testCodeChanged);
  const canStartDelivery = !testCodeActive && !eventsChanged;
  const saveReporting = (code: string, message: string, codeOnly = false) => run(
    () => authedRequest((token) => setCapiEvents({
      token,
      selectedEvents: codeOnly ? connection?.selectedEvents ?? [] : selected,
      testEventCode: code.trim() || null,
    })),
    message,
    codeOnly,
  );
  const eventsLabelId = useId();
  const title = 'Meta Conversions API';

  if (loading) {
    return (
      <SettingsPanel title={title}>
        <SettingsSkeleton label="Loading Conversions API settings…" rows={3} />
      </SettingsPanel>
    );
  }

  const events = connection?.availableEvents ?? [];
  // Without a connection there is nothing below to save, so a failed load is said up top.
  const loadFailed = !connection && error;
  const messages = !loadFailed && (error || notice) ? (
    <div className="grid gap-1">
      {error ? <StatusLine tone="negative" role="alert">{error}</StatusLine> : null}
      {notice ? <StatusLine tone="positive" role="status">{notice}</StatusLine> : null}
    </div>
  ) : null;

  return (
    <SettingsPanel
      title={title}
      description={
        'Reports what happens to your Meta leads back to Meta, so your ad account can optimise for ' +
        'leads that become customers. Set this up separately from the Meta connection in Lead sources. ' +
        'There is no pixel and no script to install.'
      }
      actions={connection?.connected ? (
        <>
          {connection.enabled
            ? <Pill tone="positive" icon="send">Sending</Pill>
            : <Pill tone="neutral" icon="pause">Paused</Pill>}

          {/* Real events carry the code for as long as it is saved, which Meta asks not to do. */}
          {connection.testEventCode ? <Pill tone="caution" icon="alert">Test code on</Pill> : null}
        </>
      ) : null}
    >
      {loadFailed || connection?.lastError || connection?.connected ? (
        <div className={cx('space-y-3 border-b border-line py-4', PAD)}>
          {loadFailed ? <ErrorState message={error} /> : null}

          {connection?.lastError ? (
            <Callout tone={connection.needsAttention ? 'negative' : 'caution'}
              title={connection.needsAttention ? 'Sending has stopped' : 'Meta reported a problem'}>
              {/* The server keeps Meta's error code in this line, for searching. */}
              <p>{connection.lastError}</p>
            </Callout>
          ) : null}

          {connection?.connected ? (
            <p className="flex items-center gap-2 text-meta text-fg-muted">
              <Icon name="link" size={14} className="shrink-0 text-fg-subtle" />
              <span className="min-w-0 font-code [overflow-wrap:anywhere]">
                {connection.datasetName ? `${connection.datasetName} · ` : ''}Dataset {connection.datasetId}
              </span>
            </p>
          ) : null}
        </div>
      ) : null}

      {connection?.metaConnectAvailable ? (
        <SettingRow label={connection.connected ? 'Meta sign-in' : 'Connect a dataset'}>
          <CapiMetaConnect connected={connection.connected} onConnected={load} />
          {!connection.connected ? (
            <Button variant="ghost" size="sm" className="mt-2" onClick={() => setManual((open) => !open)} aria-expanded={manual}>
              {manual ? 'Hide manual setup' : 'Use a token instead'}
            </Button>
          ) : null}
        </SettingRow>
      ) : null}

      {!loadFailed && ((!connection?.connected && (!connection?.metaConnectAvailable || manual)) || replacing) ? (
        <form onSubmit={saveConnection} autoComplete="off" className="border-b border-line"
          aria-label={connection?.connected ? 'Replace access token' : 'Connect a Meta dataset'}>
          <SettingRow label="Dataset" htmlFor="capi-dataset"
            hint={<>In <a href={DATASET_HELP} target="_blank" rel="noreferrer" className="underline">Meta Events
              Manager</a>, open Data sources, pick the dataset linked to your lead ads and copy its ID.</>}>
            <Input id="capi-dataset" value={datasetId} onChange={(e) => setDatasetId(e.target.value)}
              inputMode="numeric" placeholder="1234567890123456" autoComplete="off" disabled={busy}
              className={cx('font-code max-w-96', TOUCH)} />
          </SettingRow>
          <SettingRow label="Access token" htmlFor="capi-token"
            hint="In the same dataset, open Settings, then Conversions API, and choose Generate access token. It is stored encrypted and never shown again.">
            <Input id="capi-token" type="password" value={accessToken}
              onChange={(e) => setAccessToken(e.target.value)} autoComplete="new-password" spellCheck={false}
              disabled={busy} className={cx('font-code max-w-96', TOUCH)} />
          </SettingRow>
          <PanelFooter status={connection?.connected ? null : messages}>
            {replacing ? (
              <Button variant="ghost" disabled={busy} className={TOUCH}
                onClick={() => {
                  setReplacing(false);
                  setAccessToken('');
                  setDatasetId(connection?.datasetId ?? '');
                }}>
                Cancel
              </Button>
            ) : null}
            <Button type="submit" variant="primary" loading={busy}
              disabled={busy || !datasetId.trim() || !accessToken.trim()} className={TOUCH}>
              {connection?.connected ? 'Save' : 'Connect dataset'}
            </Button>
          </PanelFooter>
        </form>
      ) : null}

      {connection?.connected ? <div className="divide-y divide-line">
        <SettingRow label="Test delivery">
          <p className="mb-3 text-meta text-fg-muted">
            Save a code from Meta, send a test, then clear the code before starting live delivery.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Test event code" htmlFor="capi-test-code"
              hint="From the Test events tab in Events Manager. Meta still counts events sent with a code, so clear it when you finish testing.">
              <Input
                id="capi-test-code"
                value={testEventCode}
                onChange={(e) => setTestEventCode(e.target.value.toUpperCase())}
                placeholder="TEST12345"
                autoComplete="off"
                disabled={busy}
                className={cx('font-code', TOUCH)}
              />
            </Field>
            <div className="flex flex-wrap content-start items-start gap-2 sm:pt-5.5">
              <Button variant="secondary" className={TOUCH}
                disabled={busy || !testCodeChanged || connection.selectedEvents.length === 0}
                onClick={() => void saveReporting(testEventCode, testEventCode.trim() ? 'Test code saved.' : 'Test code cleared.', true)}>
                Save test code
              </Button>
              <Button variant="secondary" icon="send" className={TOUCH}
                disabled={busy || !savedTestCode || testCodeChanged}
                onClick={() => run(
                  () => authedRequest((token) => sendCapiTestEvent({ token })),
                  'Meta accepted the test event. Look for AiwareTestEvent on the Test events tab.',
                  true,
                )}>
                Send test event
              </Button>
              {savedTestCode || testEventCode.trim() ? (
                <Button variant="ghost" className={TOUCH}
                  disabled={busy}
                  onClick={() => {
                    if (savedTestCode) void saveReporting('', 'Test code cleared.', true);
                    else setTestEventCode('');
                  }}>
                  Clear test code
                </Button>
              ) : null}
              <p className="basis-full text-meta text-fg-subtle">
                {savedTestCode && !testCodeChanged
                  ? 'Sends one event with made-up details.'
                  : 'Enter and save a test code to send a test.'}
              </p>
            </div>
          </div>
        </SettingRow>

        <SettingRow label="What gets reported" labelId={eventsLabelId}
          hint="Choose one or more. To optimise ads for better leads, Meta recommends at least two, including Lead received. Leads that did not come from a Meta form are matched by scrambled (hashed) email and phone.">
          <fieldset aria-labelledby={eventsLabelId}
            className="divide-y divide-line overflow-hidden rounded-card border border-line">
            {events.map((event) => {
              const copy = EVENT_LABELS[event.key] ?? {
                title: event.key,
                detail: `Sent to Meta as ${event.metaEventName}.`,
              };
              const on = selected.includes(event.key);

              return (
                <label
                  key={event.key}
                  className={cx('flex cursor-pointer items-start gap-3 px-3 py-2.5 transition-colors duration-150',
                    on ? 'bg-brand-soft' : 'hover:bg-surface-hover')}
                >
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => toggleEvent(event.key)}
                    className={cx(NATIVE_CHECK, 'mt-0.5')}
                  />
                  <span className="min-w-0">
                    <span className="block text-dense font-medium text-fg">{copy.title}</span>
                    <span className="mt-0.5 block text-meta text-fg-muted">{copy.detail}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>
        </SettingRow>
      </div> : null}

      {connection?.connected ? (
        <PanelFooter status={messages}>
          <>
            <Button variant="ghost" onClick={() => setConfirmingDisconnect(true)} disabled={busy} className={TOUCH}>
              Disconnect
            </Button>
            <Button variant="secondary" onClick={() => setReplacing(true)} disabled={busy || replacing} className={TOUCH}>
              Replace token
            </Button>
            <Button
              variant="secondary"
              onClick={() => void saveReporting(testEventCode, 'Saved.')}
              disabled={busy || selected.length === 0}
              className={TOUCH}
            >
              Save what gets reported
            </Button>

            <Button
              variant={connection.enabled ? 'secondary' : 'primary'}
              icon={connection.enabled ? 'pause' : 'play'}
              onClick={() =>
                run(
                  () =>
                    authedRequest((token) =>
                      setCapiEnabled({ token, enabled: !connection.enabled }),
                    ),
                  connection.enabled
                    ? 'Delivery paused. New changes are not reported.'
                    : 'Delivery on. Changes from now on will be reported to Meta.',
                )
              }
              disabled={busy || (!connection.enabled && !canStartDelivery)}
              className={TOUCH}
            >
              {connection.enabled ? 'Pause delivery' : 'Start sending'}
            </Button>
            {!connection.enabled && !canStartDelivery ? (
              <p className="basis-full text-meta text-fg-muted">
                {testCodeActive
                  ? 'Clear the test code before starting live delivery.'
                  : 'Save what gets reported before starting live delivery.'}
              </p>
            ) : null}
          </>
        </PanelFooter>
      ) : null}

      {status ? (
        <div className={cx('border-t border-line py-4', PAD)}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-dense font-semibold text-fg">Delivery</h3>
            {status.counts.failed && connection?.enabled ? (
              <Button variant="secondary" size="sm" icon="refresh" disabled={busy} className={TOUCH}
                onClick={() => run(
                  () => authedRequest((token) => retryCapiEvents({ token })),
                  (result) => (result.data.queued
                    ? `Trying ${result.data.queued} again. Meta counts each one once.`
                    : 'Nothing can be tried again. These events are too old for Meta to accept or count safely.'),
                )}>
                Try failed again
              </Button>
            ) : null}
          </div>

          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1">
            {Object.entries(status.counts).map(([state, count]) => (
              <span key={state} className="text-dense text-fg-muted">
                {STATE_LABELS[state] ?? state}:{' '}
                <span className="tnum font-medium text-fg">{count}</span>
              </span>
            ))}
          </div>

          {status.recentFailures.length > 0 ? (
            <ul className="mt-3 divide-y divide-line overflow-hidden rounded-card border border-line">
              {status.recentFailures.map((failure, index) => (
                <li key={index} className="px-3 py-2">
                  <p className="text-dense font-medium text-fg">
                    {EVENT_LABELS[failure.eventKey ?? '']?.title ?? failure.eventKey} ·{' '}
                    {STATE_LABELS[failure.state ?? ''] ?? failure.state}
                  </p>
                  <p className="mt-0.5 text-meta text-negative">{failure.lastError}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 flex items-center gap-1.5 text-dense text-fg-muted">
              <Icon name="checkCircle" size={15} className="shrink-0 text-positive" />
              Nothing has failed.
            </p>
          )}
        </div>
      ) : null}

      {confirmingDisconnect ? (
        <ConfirmDialog
          title="Disconnect this dataset?"
          message="The access token is deleted and events not sent yet are cancelled, including failed ones. Events Meta already has stay there. To start again you will need a new token."
          confirmLabel="Disconnect"
          tone="danger"
          busy={busy}
          onCancel={() => setConfirmingDisconnect(false)}
          onConfirm={() => {
            void run(
              () => authedRequest((token) => disconnectCapi({ token })),
              'Disconnected. Nothing more is sent to Meta.',
            ).then(() => {
              setReplacing(false);
              setConfirmingDisconnect(false);
            });
          }}
        />
      ) : null}
    </SettingsPanel>
  );
};

export default ConversionsApiPanel;
