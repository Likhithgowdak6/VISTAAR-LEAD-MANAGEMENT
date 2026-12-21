import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import {
  cancelEmbeddedSignup, completeEmbeddedSignup, getEmbeddedSignupAttempt, getEmbeddedSignupConfig, startEmbeddedSignup,
  type EmbeddedSignupAttempt, type EmbeddedSignupCandidate,
} from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Icon } from '../../crm/ui/icons';
import { Button, Field, Input, Spinner } from '../../crm/ui/primitives';
import { TOUCH } from '../../crm/workspace-admin/layout';
import { clearPendingSignup, savePendingSignup, signupPlatform } from '../../lib/whatsapp-signup';
import { errorMessage } from '../types';

export interface ConnectedNumber { verifiedName: string | null; displayPhoneNumber: string | null }
interface Props {
  accountId: string;
  /** An attempt already under way: back from Meta, or the app reopened mid-signup. */
  resumeAttemptId?: string | null;
  onConnected: (number: ConnectedNumber) => void;
}

const POLL_MS = 2500;
const EXPIRED: EmbeddedSignupAttempt = { status: 'failed', code: 'META_SIGNUP_SESSION_EXPIRED',
  message: 'This connection attempt expired or was already used. Start Connect with Meta again.' };
const settled = (attempt: EmbeddedSignupAttempt | null) =>
  attempt !== null && ['choose', 'connected', 'cancelled', 'failed'].includes(attempt.status);
const isExpired = (error: unknown) => error instanceof ApiError && error.code === 'META_SIGNUP_SESSION_EXPIRED';
const label = (candidate: EmbeddedSignupCandidate) =>
  [candidate.verifiedName, candidate.displayPhoneNumber].filter(Boolean).join(' · ') || `Number ${candidate.phoneNumberId}`;

const ConnectMetaButton = ({ accountId, resumeAttemptId = null, onConnected }: Props) => {
  const { authedRequest } = useAuth();
  const [available, setAvailable] = useState<boolean | null>(resumeAttemptId ? true : null);
  const [attemptId, setAttemptId] = useState<string | null>(resumeAttemptId);
  const [attempt, setAttempt] = useState<EmbeddedSignupAttempt | null>(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const [choice, setChoice] = useState<string | null>(null);
  const reported = useRef(false);
  // A single granted number is pre-selected; with several, the admin must pick one.
  const candidates = attempt?.candidates ?? [];
  const selected = choice ?? (candidates.length === 1 ? candidates[0]!.phoneNumberId : null);

  useEffect(() => {
    if (resumeAttemptId) return;
    let stopped = false;
    void authedRequest((token) => getEmbeddedSignupConfig({ token, accountId }))
      .then(({ data }) => { if (!stopped) setAvailable(data.available); })
      .catch((err: unknown) => { if (!stopped) { setAvailable(false); setError(errorMessage(err, 'Unable to check Meta setup.')); } });
    return () => { stopped = true; };
  }, [accountId, authedRequest, resumeAttemptId]);

  const check = useCallback(async (id: string) => {
    try {
      const { data } = await authedRequest((token) => getEmbeddedSignupAttempt({ token, accountId, attemptId: id }));
      setAttempt(data);
      setCheckFailed(false);
    } catch (err) {
      if (isExpired(err)) setAttempt(EXPIRED);
      else setCheckFailed(true);
    }
  }, [accountId, authedRequest]);

  // Poll while Meta or the server is still working. Returning to the tab or the app checks at
  // once: Android pauses the WebView while the phone's browser is in front.
  const inProgress = attemptId !== null && !settled(attempt);
  useEffect(() => {
    if (!attemptId || !inProgress) return;
    // Same convention as AccountsPage's load: the state update lands after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void check(attemptId);
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void check(attemptId); }, POLL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void check(attemptId); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [attemptId, inProgress, check]);

  useEffect(() => {
    if (!attempt) return;
    if (attempt.status === 'connected' && !reported.current) {
      reported.current = true;
      clearPendingSignup();
      const number = attempt.candidates?.[0];
      onConnected({ verifiedName: number?.verifiedName ?? null, displayPhoneNumber: number?.displayPhoneNumber ?? null });
    }
    if (attempt.status === 'cancelled' || attempt.status === 'failed') clearPendingSignup();
  }, [attempt, onConnected]);

  const launch = async () => {
    if (busy || !/^\d{6}$/.test(pin)) return;
    setBusy(true);
    setError(null);
    try {
      const { data } = await authedRequest((token) => startEmbeddedSignup({ token, accountId, pin, platform: signupPlatform() }));
      savePendingSignup({ attemptId: data.attemptId, accountId });
      setPin('');
      setAttempt(null);
      setAttemptId(data.attemptId);
      // Web: this page is replaced by Meta's. Android: the phone's browser opens over the app.
      window.location.assign(data.authorizeUrl);
    } catch (err) {
      setError(errorMessage(err, 'Unable to start Connect with Meta.'));
    } finally {
      setBusy(false);
    }
  };

  const choose = async () => {
    const candidate = candidates.find((c) => c.phoneNumberId === selected);
    if (!attemptId || !candidate || busy) return;
    // Local busy state only: marking the attempt 'connecting' here would restart polling, and a
    // poll answered after this request could overwrite its result.
    setBusy(true);
    try {
      const { data } = await authedRequest((token) => completeEmbeddedSignup({ token, accountId, attemptId,
        phoneNumberId: candidate.phoneNumberId, wabaId: candidate.wabaId }));
      setAttempt(data);
    } catch (err) {
      setAttempt(isExpired(err) ? EXPIRED : { ...attempt!, status: 'choose', message: errorMessage(err, 'Unable to connect this number.') });
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!attemptId) return;
    setBusy(true);
    try {
      const { data } = await authedRequest((token) => cancelEmbeddedSignup({ token, accountId, attemptId }));
      setAttempt(data);
    } catch (err) {
      setAttempt(isExpired(err) ? EXPIRED : { status: 'cancelled', message: 'Connection cancelled.' });
    } finally {
      clearPendingSignup();
      setBusy(false);
    }
  };

  const startOver = () => {
    clearPendingSignup();
    reported.current = false;
    setAttemptId(null);
    setAttempt(null);
    setChoice(null);
    setError(null);
    setCheckFailed(false);
    setAvailable(true);
  };

  const intro = <div className="flex items-start gap-3">
    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-card bg-surface-sunken text-fg-muted ring-1 ring-inset ring-line" aria-hidden="true">
      <Icon name="facebook" size={16} />
    </span>
    <p className="text-dense text-fg-muted">Sign in with Meta, pick your business and number, and Aiware Os finishes the setup. No API tokens or webhook URLs to copy.</p>
  </div>;

  if (attemptId) {
    const status = attempt?.status ?? 'waiting';
    return <section className="space-y-3" aria-label="Connect with Meta">
      {intro}
      {status === 'waiting' ? <>
        <p role="status" className="flex items-start gap-2 text-dense text-fg">
          <Spinner /><span>Finish signing in with Meta. This page updates when you come back.</span>
        </p>
        <Button variant="secondary" disabled={busy} onClick={() => void cancel()} className={`w-full ${TOUCH}`}>Cancel connection</Button>
      </> : null}
      {status === 'connecting' ? <p role="status" className="flex items-start gap-2 text-dense text-fg">
        <Spinner /><span>Checking the number with Meta, subscribing to messages and registering it…</span>
      </p> : null}
      {status === 'choose' ? <fieldset className="space-y-2">
        <legend className="text-dense font-medium text-fg">Choose the number to connect</legend>
        {attempt?.message ? <p role="alert" className="text-meta text-negative">{attempt.message}</p> : null}
        {candidates.map((candidate) => (
          <label key={candidate.phoneNumberId} className={`flex items-center gap-3 rounded-card border border-line px-3 py-2 ${TOUCH}`}>
            <input type="radio" name="meta-signup-number" value={candidate.phoneNumberId}
              checked={selected === candidate.phoneNumberId} onChange={() => setChoice(candidate.phoneNumberId)} />
            <span className="tnum text-dense text-fg">{label(candidate)}</span>
          </label>
        ))}
        <Button variant="primary" disabled={busy || !selected} onClick={() => void choose()} className={`w-full ${TOUCH}`}>
          {busy ? <><Spinner />Connecting…</> : attempt?.code ? 'Try again' : 'Connect this number'}
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void cancel()} className={TOUCH}>Cancel</Button>
      </fieldset> : null}
      {status === 'cancelled' || status === 'failed' ? <>
        <p role="alert" className={`text-dense ${status === 'failed' ? 'text-negative' : 'text-fg-muted'}`}>
          {attempt?.message ?? (status === 'cancelled' ? 'Connection cancelled.' : 'Unable to connect WhatsApp.')}
        </p>
        <Button variant="primary" icon="refresh" onClick={startOver} className={`w-full ${TOUCH}`}>Start again</Button>
      </> : null}
      {checkFailed && !settled(attempt) ? <p className="text-meta text-fg-muted">Can’t reach Aiware Os right now. Retrying…</p> : null}
    </section>;
  }

  return <section className="space-y-3" aria-label="Connect with Meta">
    {intro}
    {available === false && !error ? <p className="flex items-start gap-1.5 rounded-card bg-caution-soft px-3 py-2 text-dense text-caution">
      <Icon name="clock" size={14} className="mt-0.5 shrink-0" />
      <span>Connect with Meta is awaiting platform setup. Contact your platform administrator.</span>
    </p> : null}
    {available ? <>
      <Field label="WhatsApp two-step verification PIN" htmlFor="meta-signup-pin"
        hint="Choose six digits for your new number, or enter its existing PIN. Keep it safe; this is not the SMS code.">
        <Input id="meta-signup-pin" type="password" inputMode="numeric" autoComplete="new-password" maxLength={6}
          value={pin} disabled={busy} onChange={(event) => setPin(event.target.value.replace(/\D/g, ''))}
          className={`tnum tracking-[0.3em] ${TOUCH}`} />
      </Field>
      <Button variant="primary" disabled={busy || !/^\d{6}$/.test(pin)} onClick={() => void launch()} className={`w-full ${TOUCH}`}>
        {busy ? <Spinner /> : null}Connect with Meta
      </Button>
    </> : null}
    {available === null && !error ? <p role="status" className="flex items-center gap-2 text-dense text-fg-muted"><Spinner />Checking Meta setup…</p> : null}
    {error ? <p role="alert" className="text-meta text-negative">{error}</p> : null}
  </section>;
};
export default ConnectMetaButton;
