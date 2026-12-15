import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import {
  getEmbeddedSignupConfig, startEmbeddedSignup, exchangeEmbeddedSignup, completeEmbeddedSignup,
  type EmbeddedSignupConfig,
} from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Icon } from '../../crm/ui/icons';
import { Button, Field, Input, Spinner } from '../../crm/ui/primitives';
import { TOUCH } from '../../crm/workspace-admin/layout';
import { loadFacebookSdk, parseSignupEvent, type FacebookSdk, type SignupAssets } from '../../lib/meta-embedded-signup';
import { errorMessage, type WhatsAppAccount } from '../types';

interface Props {
  accountId: string;
  onConnected: (account: WhatsAppAccount) => void;
  onWaitingForMeta?: (waiting: boolean) => void;
}
type Ready = { config: EmbeddedSignupConfig; state: string; sdk: FacebookSdk };
type SignupPhase = 'waiting-for-meta' | 'connecting';

const ConnectMetaButton = ({ accountId, onConnected, onWaitingForMeta }: Props) => {
  const { authedRequest } = useAuth();
  const [ready, setReady] = useState<Ready | null>(null);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [phase, setPhase] = useState<SignupPhase | null>(null);
  const busy = phase !== null;
  const [error, setError] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [generation, setGeneration] = useState(0);
  const cleanup = useRef<(() => void) | null>(null);

  useEffect(() => {
    let stopped = false;
    void (async () => {
      try {
        const { data: config } = await authedRequest((token) => getEmbeddedSignupConfig({ token, accountId }));
        if (stopped) return;
        setAvailable(config.available);
        if (!config.available) return;
        if (!config.appId || !config.configId || !config.graphVersion) throw new Error('Meta setup is incomplete.');
        const sdk = await loadFacebookSdk();
        if (stopped) return;
        sdk.init({ appId: config.appId, version: config.graphVersion, autoLogAppEvents: false, xfbml: false });
        const { data } = await authedRequest((token) => startEmbeddedSignup({ token, accountId }));
        if (!stopped) setReady({ config, sdk, state: data.state });
      } catch (err) {
        if (!stopped) setError(errorMessage(err, 'Unable to prepare Meta login.'));
      }
    })();
    return () => { stopped = true; cleanup.current?.(); cleanup.current = null; };
  }, [accountId, authedRequest, generation]);

  const launch = () => {
    if (!ready || busy || !/^\d{6}$/.test(pin)) return;
    setPhase('waiting-for-meta');
    onWaitingForMeta?.(true);
    setError(null);
    let stopped = false;
    let assets: SignupAssets | null = null;
    let exchanged = false;
    let exchanging = false;
    let finishing = false;
    const end = () => { stopped = true; window.removeEventListener('message', receive); clearTimeout(timeout); };
    const fail = (message: string) => {
      if (stopped) return;
      end(); setPhase(null); onWaitingForMeta?.(false); setReady(null); setError(message);
    };
    const complete = async () => {
      if (stopped || !exchanged || !assets || finishing) return;
      finishing = true;
      try {
        const selected = assets;
        const result = await authedRequest((token) => completeEmbeddedSignup({ token, accountId,
          state: ready.state, ...selected, pin }));
        if (!stopped) { end(); setPhase(null); setPin(''); onConnected(result.data); }
      } catch (err) { fail(errorMessage(err, 'Unable to connect WhatsApp. Start Connect with Meta again.')); }
    };
    const receive = (event: MessageEvent) => {
      if (stopped) return;
      const parsed = parseSignupEvent(event);
      if (!parsed) return;
      if (parsed.kind === 'finish') { assets = parsed.assets; void complete(); }
      else fail(parsed.kind === 'cancel' ? 'Meta login was cancelled. You can try again.' :
        parsed.kind === 'unsupported' ? 'Choose a Cloud API phone number in Meta. This connection does not support Business App coexistence or account-only signup.' :
          'Meta reported an onboarding error. Please try again.');
    };
    const timeout = window.setTimeout(() => fail('Meta login timed out. Start a new connection attempt.'), 5 * 60_000);
    cleanup.current = end;
    window.addEventListener('message', receive);
    try {
      // Launch synchronously inside the click handler. Awaiting preparation here blocks popups.
      ready.sdk.login((response) => {
        if (stopped || exchanging) return;
        const code = response.authResponse?.code;
        if (!code) { fail('Meta login did not complete. Please try again.'); return; }
        exchanging = true;
        setPhase('connecting');
        onWaitingForMeta?.(false);
        // Do not wait for the independent FINISH event: Meta's code lives for just 30 seconds.
        void authedRequest((token) => exchangeEmbeddedSignup({ token, accountId, state: ready.state, code }))
          .then(() => { exchanged = true; void complete(); })
          .catch((err: unknown) => {
            if (err instanceof ApiError && err.code === 'META_SIGNUP_REDIRECT_MISMATCH') {
              fail('Meta rejected the WhatsApp sign-in redirect. Contact Vistaar support to finish setup.');
              return;
            }
            fail(errorMessage(err, 'Unable to authorize this connection.'));
          });
      }, { config_id: ready.config.configId!, response_type: 'code', override_default_response_type: true, extras: { setup: {} } });
    } catch { fail('Meta login could not open. Allow popups and try again.'); }
  };

  return <section className="space-y-3" aria-label="Connect with Meta">
    <div className="flex items-start gap-3">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-card bg-surface-sunken text-fg-muted ring-1 ring-inset ring-line" aria-hidden="true">
        <Icon name="facebook" size={16} />
      </span>
      <p className="text-dense text-fg-muted">Connect your business WhatsApp through Meta without copying API credentials.</p>
    </div>
    {available === false ? <p className="flex items-start gap-1.5 rounded-card bg-caution-soft px-3 py-2 text-dense text-caution">
      <Icon name="clock" size={14} className="mt-0.5 shrink-0" />
      <span>Connect with Meta is awaiting platform setup. Contact your platform administrator.</span>
    </p> : <>
      <Field label="WhatsApp two-step verification PIN" htmlFor="meta-signup-pin"
        hint="Choose six digits for your new number, or enter its existing PIN. Keep it safe; this is not the SMS code.">
        <Input id="meta-signup-pin" type="password" inputMode="numeric" autoComplete="new-password" maxLength={6}
          value={pin} disabled={busy} onChange={(event) => setPin(event.target.value.replace(/\D/g, ''))}
          className={`tnum tracking-[0.3em] ${TOUCH}`} />
      </Field>
      <Button variant="primary" disabled={!ready || busy || !/^\d{6}$/.test(pin)} onClick={launch}
        className={`w-full ${TOUCH}`}>
        {busy || (!ready && !error) ? <Spinner /> : null}
        {phase === 'waiting-for-meta' ? 'Waiting for Meta sign-in…' :
          phase === 'connecting' ? 'Connecting WhatsApp…' : ready ? 'Connect with Meta' : 'Preparing Meta login…'}
      </Button>
      {phase === 'waiting-for-meta' ? <p role="status" className="text-dense text-fg-muted">
        Complete signup in the Meta popup. If it’s behind this window, switch to it in your browser or
        taskbar. If your browser blocked the popup, allow popups for this site, then cancel and try again.
      </p> : null}
    </>}
    {error ? <><p role="alert" className="text-meta text-negative">{error}</p>
      <Button size="sm" variant="ghost" icon="refresh" onClick={() => { cleanup.current?.(); setReady(null); setError(null); setGeneration((value) => value + 1); }}
        className={TOUCH}>Prepare a new connection</Button></> : null}
  </section>;
};
export default ConnectMetaButton;
