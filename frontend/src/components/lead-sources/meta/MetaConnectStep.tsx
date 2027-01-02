import { LoadingLine, MetaMark, Notice, TOUCH } from '../../../crm/lead-sources/ui';
import { cx } from '../../../crm/ui/cx';
import { Icon } from '../../../crm/ui/icons';
import { Button, Pill } from '../../../crm/ui/primitives';
import { type MetaConnection, type MetaConnectReturn } from './meta-wizard-types';

type Props = {
  loading: boolean;
  /** False when the SERVER has no Meta app credentials — the button would fail at Facebook. */
  configured: boolean;
  connection: MetaConnection | null;
  /** The outcome of a redirect we have just come back from, if any. */
  returned: MetaConnectReturn | null;
  starting: boolean;
  error: string | null;
  onConnect: () => void;
  onDisconnect: () => void;
  /** Gives the button back when the sign-in was closed without finishing. */
  onStopWaiting: () => void;
};

/**
 * Step 1. Authorise Facebook once for the whole organisation.
 *
 * This is the only step that leaves the app: Facebook's consent screen cannot be embedded, so
 * "Connect" is a full-page redirect and the backend redirects back. Nothing is selected yet when
 * that happens, which is exactly why the redirect lives in step one — a later step would throw
 * away a page, a form and a reviewed mapping on the way out.
 */
const MetaConnectStep = ({
  loading,
  configured,
  connection,
  returned,
  starting,
  error,
  onConnect,
  onDisconnect,
  onStopWaiting,
}: Props) => {
  if (loading) {
    return <LoadingLine label="Checking your Facebook connection…" className="py-6" />;
  }

  const isConnected = connection !== null && connection.status !== 'disconnected';
  const needsAttention = connection?.status === 'needs_attention';

  return (
    <div className="space-y-4">
      {returned && returned.outcome !== 'connected' && !starting ? (
        <Notice role="alert" tone={returned.outcome === 'cancelled' ? 'neutral' : 'negative'}>
          {returned.message ??
            (returned.outcome === 'cancelled'
              ? 'Facebook sign-in was cancelled.'
              : 'Facebook sign-in could not be completed.')}
        </Notice>
      ) : null}

      {!configured ? (
        <Notice tone="caution">
          Facebook sign-in is awaiting platform setup. Contact Aiware Os support.
        </Notice>
      ) : null}

      {isConnected ? (
        <div className="rounded-card border border-line bg-surface p-4">
          <div className="flex items-start gap-3">
            <MetaMark size={36} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="truncate text-body font-semibold text-fg">
                  {connection.metaUserName ?? 'Facebook account'}
                </p>
                <Pill
                  tone={needsAttention ? 'caution' : 'positive'}
                  icon={needsAttention ? 'alert' : 'check'}
                >
                  {needsAttention ? 'Needs attention' : 'Connected'}
                </Pill>
              </div>
              <p className="mt-0.5 text-dense text-fg-muted">
                {needsAttention
                  ? 'This connection needs attention — reconnect to continue.'
                  : 'Connected. Aiware Os can read this account’s pages and lead forms.'}
              </p>
            </div>
          </div>

          {connection.lastError ? (
            <Notice tone="caution" className="mt-3">
              {connection.lastError}
            </Notice>
          ) : null}

          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              icon="refresh"
              onClick={onConnect}
              disabled={starting || !configured}
              loading={starting}
              className={TOUCH}
            >
              {starting ? 'Opening Facebook…' : 'Reconnect'}
            </Button>
            <Button
              variant="ghost"
              onClick={onDisconnect}
              disabled={starting}
              className={cx('text-negative hover:bg-negative-soft hover:text-negative', TOUCH)}
            >
              Disconnect
            </Button>
          </div>
        </div>
      ) : (
        <div className="rounded-card border border-line bg-surface p-4">
          <p className="text-body text-fg">
            Sign in with the Facebook account that manages your page. Aiware Os will then list your
            lead forms for you.
          </p>
          <ul className="mt-3 space-y-1.5 text-dense text-fg-muted">
            <li className="flex items-start gap-2">
              <Icon name="check" size={14} className="mt-[3px] shrink-0 text-positive" />
              You&apos;ll be taken to Facebook and brought straight back.
            </li>
            <li className="flex items-start gap-2">
              <Icon name="check" size={14} className="mt-[3px] shrink-0 text-positive" />
              Nothing is posted to your page, and no adverts are changed.
            </li>
            <li className="flex items-start gap-2">
              <Icon name="check" size={14} className="mt-[3px] shrink-0 text-positive" />
              There is no token to copy anywhere.
            </li>
          </ul>

          <Button
            variant="primary"
            size="lg"
            onClick={onConnect}
            disabled={starting || !configured}
            loading={starting}
            className="mt-4 max-sm:w-full"
          >
            {starting ? 'Opening Facebook…' : 'Connect Facebook'}
          </Button>
        </div>
      )}

      {starting ? (
        <Notice tone="neutral">
          <p>
            Finish signing in on Facebook. If it opened in another window, come back here
            afterwards and this screen moves on by itself.
          </p>
          <Button onClick={onStopWaiting} className={cx('mt-2', TOUCH)}>
            Try again
          </Button>
        </Notice>
      ) : null}

      {error ? (
        <p role="alert" className="flex items-center gap-1 text-meta text-negative">
          <Icon name="alertCircle" size={13} />
          {error}
        </p>
      ) : null}
    </div>
  );
};

export default MetaConnectStep;
