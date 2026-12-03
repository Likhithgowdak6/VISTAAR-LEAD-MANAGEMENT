import { useCallback, useEffect, useId, useState } from 'react';

import {
  connectCapi,
  getCapiConnection,
  getCapiStatus,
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
};

/**
 * Connecting a Meta dataset and choosing which CRM milestones get reported.
 *
 * THIS IS THE CRM INTEGRATION, NOT A WEB PIXEL, and the copy says so — because an admin who
 * thinks this is a pixel will go looking for a website to install it on. Meta treats Lead Ads
 * conversions as a separate integration: the lead id travels with the event, nothing is
 * collected from a browser, and there is no script to paste anywhere.
 *
 * DISABLED UNTIL SOMEBODY SWITCHES IT ON. Pasting a token stores a credential; the toggle is a
 * separate, deliberate act, because the moment it is on, real conversions start changing how an
 * ad account spends money.
 *
 * THE TEST EVENT CODE IS THE SAFE WAY TO PROVE IT. With one set, everything lands in Meta's Test
 * Events tab and nothing touches the advertiser's reporting — so the real milestones flow through
 * the real code path while the numbers stay untouched. There is deliberately no "send a test
 * event" button: that would prove the button works.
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
  const [testEventCode, setTestEventCode] = useState('');
  const [selected, setSelected] = useState<string[]>([]);

  const load = useCallback(async () => {
    try {
      const [connectionPayload, statusPayload] = await Promise.all([
        authedRequest((token) => getCapiConnection({ token })),
        authedRequest((token) => getCapiStatus({ token })).catch(() => null),
      ]);

      setConnection(connectionPayload.data);
      setStatus(statusPayload?.data ?? null);
      setSelected(connectionPayload.data.selectedEvents ?? []);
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

  const run = async (action: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      await action();
      setNotice(success);
      await load();
    } catch (actionError: unknown) {
      // The server's messages are written for whoever is reading the screen — "Meta needs at
      // least two funnel stages to model a conversion rate" — so they are shown as written.
      setError(errorMessage(actionError, 'That did not work.'));
    } finally {
      setBusy(false);
    }
  };

  const connect = () =>
    run(
      () =>
        authedRequest((token) =>
          connectCapi({
            token,
            datasetId: datasetId.trim(),
            accessToken: accessToken.trim(),
            testEventCode: testEventCode.trim() || null,
            selectedEvents: selected,
          }),
        ).then(() => {
          // Cleared the moment it is stored: no reason for an access token to sit in component
          // state while a success message is on screen.
          setAccessToken('');
          setDatasetId('');
        }),
      'Dataset connected. Nothing is being sent until you switch delivery on.',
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
        'leads that actually become customers. This is the CRM integration — there is no pixel and ' +
        'no script to install anywhere.'
      }
      actions={connection?.connected ? (
        <>
          {connection.enabled
            ? <Pill tone="positive" icon="send">Sending</Pill>
            : <Pill tone="neutral" icon="pause">Paused</Pill>}

          {/* Live and test look identical from here otherwise, and the difference is whether
              an advertiser's reported conversions are changing. */}
          {connection.testEventCode ? <Pill tone="caution" icon="alert">Test events only</Pill> : null}
        </>
      ) : null}
    >
      {loadFailed || connection?.lastError || connection?.connected ? (
        <div className={cx('space-y-3 border-b border-line py-4', PAD)}>
          {loadFailed ? <ErrorState message={error} /> : null}

          {connection?.lastError ? (
            <Callout tone="caution" title="Meta reported a problem">
              {/* Meta's own words, verbatim. Paraphrasing them loses the error code somebody needs
                  to search for. */}
              <p>{connection.lastError}</p>
            </Callout>
          ) : null}

          {connection?.connected ? (
            <p className="flex items-center gap-2 text-meta text-fg-muted">
              <Icon name="link" size={14} className="shrink-0 text-fg-subtle" />
              <span className="font-code">
                Dataset {connection.datasetId}
                {connection.accessTokenLast4 ? ` · token ····${connection.accessTokenLast4}` : ''}
              </span>
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="divide-y divide-line">
        <SettingRow label="Dataset credentials"
          hint="The token is encrypted before it is stored and is never shown again. To change it, paste a new one.">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Dataset ID" htmlFor="capi-dataset">
              <Input
                id="capi-dataset"
                value={datasetId}
                onChange={(e) => setDatasetId(e.target.value)}
                placeholder={connection?.datasetId ?? '1234567890123'}
                autoComplete="off"
                className={cx('font-code', TOUCH)}
              />
            </Field>

            <Field label="Access token" htmlFor="capi-token">
              <Input
                id="capi-token"
                type="password"
                value={accessToken}
                onChange={(e) => setAccessToken(e.target.value)}
                autoComplete="off"
                className={cx('font-code', TOUCH)}
              />
            </Field>

            <Field label="Test event code" htmlFor="capi-test-code"
              hint="While this is set, nothing reaches your real reporting.">
              <Input
                id="capi-test-code"
                value={testEventCode}
                onChange={(e) => setTestEventCode(e.target.value.toUpperCase())}
                placeholder="TEST12345"
                autoComplete="off"
                className={cx('font-code', TOUCH)}
              />
            </Field>
          </div>
        </SettingRow>

        <SettingRow label="What gets reported" labelId={eventsLabelId}
          hint="Meta needs at least two of these to work out a conversion rate. Reporting only payments is refused.">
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
      </div>

      <PanelFooter status={messages}>
        {connection?.connected ? (
          <>
            <Button
              variant="secondary"
              onClick={() =>
                run(
                  () =>
                    authedRequest((token) =>
                      setCapiEvents({
                        token,
                        selectedEvents: selected,
                        testEventCode: testEventCode.trim() || null,
                      }),
                    ),
                  'Saved.',
                )
              }
              disabled={busy}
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
                    ? 'Delivery paused. Milestones stop being queued.'
                    : 'Delivery on. New milestones will be reported to Meta.',
                )
              }
              disabled={busy}
              className={TOUCH}
            >
              {connection.enabled ? 'Pause delivery' : 'Start sending'}
            </Button>
          </>
        ) : null}

        <Button
          variant={connection?.connected ? 'secondary' : 'primary'}
          icon={connection?.connected ? 'key' : 'plug'}
          onClick={connect}
          disabled={busy || datasetId.trim() === '' || accessToken.trim() === ''}
          className={TOUCH}
        >
          {connection?.connected ? 'Replace credentials' : 'Connect dataset'}
        </Button>
      </PanelFooter>

      {status ? (
        <div className={cx('border-t border-line py-4', PAD)}>
          <h3 className="text-dense font-semibold text-fg">Delivery</h3>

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
    </SettingsPanel>
  );
};

export default ConversionsApiPanel;
