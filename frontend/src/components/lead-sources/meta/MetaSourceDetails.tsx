import { useCallback, useEffect, useState } from 'react';

import {
  getMetaConnection,
  retryMetaWebhookSubscription,
  runMetaDiagnostics,
} from '../../../api/endpoints';
import { useAuth } from '../../../auth/AuthContext';
import {
  LoadingLine,
  MetaMark,
  Notice,
  OverlayDialog,
  SummaryList,
  SummaryRow,
  TOUCH,
} from '../../../crm/lead-sources/ui';
import { cx } from '../../../crm/ui/cx';
import { Icon } from '../../../crm/ui/icons';
import { Button, Pill } from '../../../crm/ui/primitives';
import RelativeTime from '../../RelativeTime';
import { errorMessage, type AuthValue } from '../../types';
import { type LeadSource, type MetaConnection, type MetaDiagnostics } from './meta-wizard-types';
import MetaPhoneMapping from './MetaPhoneMapping';
import { useMobileBackLayer } from '../../../hooks/useMobileBackLayer';

type Props = {
  leadSource: LeadSource;
  onClose: () => void;
  onChanged: () => void;
  /** Opens the wizard at step one, for re-authorising Facebook. */
  onReconnect: () => void;
};

const CHECK_LABELS: Readonly<Record<string, string>> = {
  connection: 'Facebook account',
  page_access: 'Page access',
  form_access: 'Lead form',
  webhook: 'Instant delivery',
};

/**
 * Step 7. What state this connection is actually in, and the two buttons that fix it.
 *
 * Diagnostics are RE-RUN against Meta rather than read off our own record. A stored
 * `webhookSubscribedAt` only says we once succeeded; it cannot know that the page was since
 * disconnected from the app in Business Suite, which is exactly the failure someone opens this
 * panel to understand.
 */
const MetaSourceDetails = ({ leadSource, onClose, onChanged, onReconnect }: Props) => {
  // Mounted only while open, so `active: true` is the whole condition. On a phone the back
  // gesture dismisses this layer instead of leaving the app.
  useMobileBackLayer({ active: true, onBack: onClose });
  const { authedRequest } = useAuth() as AuthValue;
  const [connection, setConnection] = useState<MetaConnection | null>(null);
  const [diagnostics, setDiagnostics] = useState<MetaDiagnostics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryNote, setRetryNote] = useState<string | null>(null);

  const pageId = leadSource.meta.pageId;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const connectionPayload = await authedRequest((token) => getMetaConnection({ token }));
      setConnection(connectionPayload.data?.connection ?? null);

      if (pageId) {
        const diagnosticsPayload = await authedRequest((token) =>
          runMetaDiagnostics({ token, pageId, formId: leadSource.meta.formId }),
        );
        setDiagnostics(diagnosticsPayload.data ?? null);
      }
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Could not check this connection.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest, leadSource.meta.formId, pageId]);

  useEffect(() => {
    // The panel's whole purpose is to go and ask Facebook the moment it opens, which is a fetch
    // that necessarily flips `loading` on the way in. Same exemption LeadSourcesPage takes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const handleRetry = async () => {
    if (retrying) {
      return;
    }

    setRetrying(true);
    setRetryNote(null);
    setError(null);

    try {
      const payload = await authedRequest((token) =>
        retryMetaWebhookSubscription({ token, leadSourceId: leadSource.id }),
      );

      setRetryNote(
        payload.data?.webhookSubscribed
          ? 'Subscribed. Leads from this form now arrive within seconds.'
          : (payload.data?.webhookError ?? 'Facebook refused the subscription again.'),
      );
      onChanged();
      await load();
    } catch (retryError: unknown) {
      setError(errorMessage(retryError, 'Could not retry the connection.'));
    } finally {
      setRetrying(false);
    }
  };

  const subscribed = Boolean(leadSource.meta.webhookSubscribedAt);

  return (
    <OverlayDialog label={`Connection details for ${leadSource.name}`} width={560}>
      <header className="flex items-start gap-3 border-b border-line px-5 py-4">
        <MetaMark size={32} className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-heading font-semibold text-fg">{leadSource.name}</h2>
          <p className="mt-0.5 text-dense text-fg-muted">Facebook lead form connection</p>
        </div>
        <Pill
          tone={leadSource.status === 'active' ? 'positive' : 'caution'}
          icon={leadSource.status === 'active' ? undefined : 'pause'}
          className="mt-1"
        >
          {leadSource.status === 'active' ? 'Active' : 'Paused'}
        </Pill>
      </header>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <div className="space-y-2">
          <SummaryList>
            <SummaryRow label="Facebook account">
              {connection?.metaUserName ?? (loading ? '…' : 'Not connected')}
            </SummaryRow>
            <SummaryRow label="Page">
              {leadSource.meta.pageName ?? leadSource.meta.pageId ?? '—'}
            </SummaryRow>
            <SummaryRow label="Lead form">
              {leadSource.meta.formName ?? leadSource.meta.formId ?? 'Every form'}
            </SummaryRow>
            <SummaryRow label="Instant delivery">
              {subscribed ? (
                <span className="text-positive">
                  On · since <RelativeTime value={leadSource.meta.webhookSubscribedAt ?? null} />
                </span>
              ) : (
                <span className="text-caution">Off — leads arrive on the ten-minute check</span>
              )}
            </SummaryRow>
          </SummaryList>

          {leadSource.meta.webhookError ? (
            <Notice tone="caution">{leadSource.meta.webhookError}</Notice>
          ) : null}

          {leadSource.lastError ? <Notice tone="negative">{leadSource.lastError}</Notice> : null}
        </div>

        <section aria-labelledby={`checks-${leadSource.id}`}>
          <div className="flex items-center justify-between gap-3">
            <h3 id={`checks-${leadSource.id}`} className="text-dense font-semibold text-fg">
              Checks
            </h3>
            <Button
              size="xs"
              variant="ghost"
              icon="refresh"
              onClick={() => void load()}
              disabled={loading}
              className="max-sm:h-10 max-sm:px-3"
            >
              Re-run
            </Button>
          </div>

          {loading ? <LoadingLine label="Checking with Facebook…" className="mt-2" /> : null}

          {!loading && !pageId ? (
            <p className="mt-2 text-dense text-fg-muted">
              This source has no page recorded, so there is nothing to check against Facebook.
            </p>
          ) : null}

          {!loading && diagnostics ? (
            <ul className="mt-2 divide-y divide-line rounded-card border border-line bg-surface">
              {diagnostics.checks.map((check) => (
                <li key={check.key} className="flex items-start gap-2.5 px-3 py-2 text-dense">
                  <Icon
                    name={check.ok ? 'checkCircle' : 'xCircle'}
                    size={15}
                    label={check.ok ? 'Passed' : 'Failed'}
                    className={cx('mt-0.5 shrink-0', check.ok ? 'text-positive' : 'text-negative')}
                  />
                  <span className="min-w-0">
                    <span className="block font-medium text-fg">
                      {CHECK_LABELS[check.key] ?? check.key}
                    </span>
                    <span className="block text-meta text-fg-muted">{check.detail}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        {retryNote ? (
          <Notice role="status" tone="neutral">
            {retryNote}
          </Notice>
        ) : null}

        {error ? (
          <p role="alert" className="flex items-center gap-1 text-meta text-negative">
            <Icon name="alertCircle" size={13} />
            {error}
          </p>
        ) : null}

        {/* Above the buttons: a setting to change, not an action to take. Only rendered for a
            single-form source, which is the only shape with one question list to offer. */}
        <div className="border-t border-line pt-4 empty:hidden">
          <MetaPhoneMapping leadSource={leadSource} onChanged={onChanged} />
        </div>
      </div>

      <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-surface-sunken/50 px-5 py-3">
        <Button onClick={onClose} className={cx('max-sm:mr-auto', TOUCH)}>
          Close
        </Button>
        <Button icon="facebook" onClick={onReconnect} className={TOUCH}>
          Reconnect Facebook
        </Button>
        {/* Offered whenever delivery is off — including when it never succeeded, which is the
            common case for a source created while the subscription was refused. */}
        {!subscribed ? (
          <Button
            variant="primary"
            icon="refresh"
            onClick={handleRetry}
            disabled={retrying}
            loading={retrying}
            className={TOUCH}
          >
            {retrying ? 'Retrying…' : 'Retry connection'}
          </Button>
        ) : null}
      </footer>
    </OverlayDialog>
  );
};

export default MetaSourceDetails;
