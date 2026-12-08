import { Capacitor, registerPlugin } from '@capacitor/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../api/client';
import { useAuth } from '../auth/AuthContext';

type GoogleApi = { accounts: { id: {
  initialize: (options: { client_id: string; nonce: string; callback: (result: { credential: string }) => void }) => void;
  renderButton: (element: HTMLElement, options: Record<string, unknown>) => void;
} } };

type LoginResult = { data: { selectionRequired?: boolean; workspaces?: { id: string; name: string }[] } };
type GoogleNonce = { data: { nonce: string } };

const nativeGoogle = registerPlugin<{
  signIn: (options: { clientId: string; nonce: string }) => Promise<{ credential: string }>;
}>('NativeGoogleSignIn');

export default function GoogleSignIn({ clientId, inviteCode }: { clientId: string; inviteCode: string }) {
  const { acceptSession } = useAuth();
  const isAndroid = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  const container = useRef<HTMLDivElement>(null);
  const nativeRequest = useRef<AbortController | null>(null);
  const [error, setError] = useState('');
  const [credential, setCredential] = useState('');
  const [choices, setChoices] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const submit = useCallback(async (token: string, signal?: AbortSignal, organizationId?: string) => {
    const result = await apiFetch<LoginResult>('/auth/google', {
      method: 'POST',
      body: { credential: token, organizationId, inviteCode },
      ...(signal ? { signal } : {}),
    });
    if (signal?.aborted) return;
    if (result.data.selectionRequired) {
      setCredential(token);
      setChoices(result.data.workspaces ?? []);
    } else {
      acceptSession(result);
    }
  }, [acceptSession, inviteCode]);

  useEffect(() => () => nativeRequest.current?.abort(), []);

  const signInOnAndroid = async () => {
    if (nativeRequest.current) return;
    const controller = new AbortController();
    nativeRequest.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError('');
    setChoices([]);
    setCredential('');
    try {
      const { data } = await apiFetch<GoogleNonce>('/auth/google/nonce', { signal });
      if (signal.aborted) return;
      const result = await nativeGoogle.signIn({ clientId, nonce: data.nonce });
      if (!signal.aborted) await submit(result.credential, signal);
    } catch (err) {
      const cancelled = typeof err === 'object' && err !== null && 'code' in err && err.code === 'GOOGLE_CANCELLED';
      if (!signal.aborted && !cancelled) {
        setError(err instanceof Error ? err.message : 'Google sign-in failed.');
      }
    } finally {
      nativeRequest.current = null;
      if (!signal.aborted) setBusy(false);
    }
  };

  useEffect(() => {
    if (isAndroid) return;
    const controller = new AbortController();
    const { signal } = controller;
    const signInOnWeb = async (token: string) => {
      if (signal.aborted) return;
      setBusy(true); setError('');
      try {
        await submit(token, signal);
      } catch (err) { if (!signal.aborted) setError(err instanceof Error ? err.message : 'Google sign-in failed.'); }
      finally { if (!signal.aborted) setBusy(false); }
    };
    void (async () => {
      try {
        const { data } = await apiFetch<GoogleNonce>('/auth/google/nonce', { signal });
        if (signal.aborted) return;
        const initialize = () => {
          const google = (window as Window & { google?: GoogleApi }).google;
          if (signal.aborted || !google || !container.current) return;
          google.accounts.id.initialize({ client_id: clientId, nonce: data.nonce,
            callback: (result) => { void signInOnWeb(result.credential); } });
          google.accounts.id.renderButton(container.current, { theme: 'outline', size: 'large',
            text: 'continue_with', shape: 'pill', width: Math.min(340, container.current.clientWidth || 280) });
        };
        if ((window as Window & { google?: GoogleApi }).google) initialize();
        else {
          const script = document.createElement('script');
          script.src = 'https://accounts.google.com/gsi/client'; script.async = true;
          script.onload = initialize;
          script.onerror = () => { if (!signal.aborted) setError('Unable to load Google sign-in.'); };
          document.head.appendChild(script);
        }
      } catch (err) { if (!signal.aborted) setError(err instanceof Error ? err.message : 'Google sign-in unavailable.'); }
    })();
    return () => controller.abort();
  }, [clientId, attempt, isAndroid, submit]);
  const choose = async (id: string) => {
    setBusy(true); setError('');
    try { await submit(credential, undefined, id); }
    catch (err) { setError(err instanceof Error ? err.message : 'Unable to open workspace.'); }
    finally { setBusy(false); }
  };
  return <div className="grid gap-3">
    {isAndroid ? <button type="button" disabled={busy} onClick={() => void signInOnAndroid()}
      className="pressable mx-auto min-h-10 w-full max-w-[340px] rounded-full border border-line bg-surface px-4 text-dense font-medium text-fg hover:bg-surface-hover disabled:opacity-50">
      Continue with Google
    </button> : <div ref={container} className="flex min-h-10 justify-center" aria-label="Continue with Google" />}
    {busy ? <p role="status" className="text-center text-meta text-fg-muted">Signing in...</p> : null}
    {choices.length ? <div className="grid gap-2"><p className="text-dense font-medium text-fg">Choose your workspace</p>
      {choices.map((choice) => <button key={choice.id} type="button" disabled={busy} onClick={() => void choose(choice.id)}
        className="pressable flex h-10 w-full items-center justify-between gap-2 rounded-ctl border border-line bg-surface px-3 text-left text-dense font-medium text-fg transition-colors hover:border-line-strong hover:bg-surface-hover disabled:opacity-50">
        <span className="min-w-0 truncate">{choice.name}</span><span aria-hidden="true" className="text-fg-subtle">&rarr;</span></button>)}
    </div> : null}
    {error ? <div className="grid justify-items-start gap-1.5"><p role="alert" className="text-meta text-negative">{error}</p>{!isAndroid && <button type="button"
      onClick={() => { setError(''); setChoices([]); setAttempt((value) => value + 1); }} className="text-meta font-medium text-brand underline-offset-4 hover:underline">Try Google again</button>}</div> : null}
  </div>;
}
