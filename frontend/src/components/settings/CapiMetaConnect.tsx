import { Capacitor } from '@capacitor/core';
import { useEffect, useId, useState } from 'react';

import { getCapiMetaAttempt, selectCapiMetaDataset, startCapiMeta, type CapiMetaAttempt } from '../../api/capi';
import { API_BASE_URL } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { Button } from '../../crm/ui/primitives';
import { errorMessage } from '../types';

const returnAttempt = () => new URLSearchParams(window.location.search).get('capiConnect');

export default function CapiMetaConnect({ connected, onConnected }: {
  connected: boolean;
  onConnected: () => Promise<void>;
}) {
  const { authedRequest } = useAuth();
  const [attemptId, setAttemptId] = useState(returnAttempt);
  const [attempt, setAttempt] = useState<CapiMetaAttempt>();
  const [datasetId, setDatasetId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const datasetLabelId = useId();
  const native = Capacitor.isNativePlatform();

  useEffect(() => {
    if (!attemptId || native) return;
    let active = true;
    void authedRequest((token) => getCapiMetaAttempt({ token, attemptId }))
      .then(({ data }) => { if (active) setAttempt(data); })
      .catch((failure: unknown) => {
        if (active) setError(errorMessage(failure, 'Could not load the Meta setup. Start again.'));
      });
    return () => { active = false; };
  }, [attemptId, authedRequest, native]);

  const connect = async () => {
    setBusy(true);
    setError('');
    try {
      const { data } = await authedRequest((token) => startCapiMeta({ token }));
      window.location.assign(data.authorizeUrl);
    } catch (failure: unknown) {
      setError(errorMessage(failure, 'Could not open Meta sign-in.'));
      setBusy(false);
    }
  };

  const clearAttempt = () => {
    setAttemptId(null);
    setAttempt(undefined);
    setDatasetId('');
    setError('');
    const url = new URL(window.location.href);
    url.searchParams.delete('capiConnect');
    window.history.replaceState(window.history.state, '', url);
  };

  const saveDataset = async () => {
    if (!attemptId || !datasetId) return;
    setBusy(true);
    setError('');
    try {
      await authedRequest((token) => selectCapiMetaDataset({ token, attemptId, datasetId }));
      clearAttempt();
      setNotice('Dataset saved. Use Test delivery to check it before you start sending.');
      await onConnected();
    } catch (failure: unknown) {
      setError(errorMessage(failure, 'Could not save the dataset.'));
    } finally {
      setBusy(false);
    }
  };

  if (native) {
    const link = new URL('/?openCapi=1#settings-capi', API_BASE_URL).href;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 items-center rounded-ctl border border-line px-3 text-dense font-medium text-brand">
          Open Meta setup in browser
        </a>
        <span className="text-meta text-fg-muted">Meta business sign-in opens in a web browser.</span>
      </div>
    );
  }

  return (
    <div className="grid gap-2">
      <p className="text-meta text-fg-muted">
        Sign in to Meta, grant access to your dataset, then choose it here. Aiware Os saves the credential for you.
      </p>
      {attemptId && !attempt && !error ? <p role="status" className="text-dense">Loading Meta datasets…</p> : null}
      {attempt?.status === 'ready' ? (
        <>
          <label id={datasetLabelId} htmlFor={`${datasetLabelId}-input`} className="text-dense font-medium text-fg">Choose a Meta dataset</label>
          <select
            id={`${datasetLabelId}-input`}
            value={datasetId}
            disabled={busy}
            onChange={(event) => setDatasetId(event.target.value)}
            className="min-h-10 min-w-0 w-full rounded-ctl border border-line bg-surface px-3 text-dense text-fg"
          >
            <option value="">Select a dataset</option>
            {attempt.datasets?.map(({ id, name }) => <option key={id} value={id}>{name} ({id})</option>)}
          </select>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => void saveDataset()} disabled={busy || !datasetId}>Use this dataset</Button>
            <Button variant="ghost" onClick={clearAttempt} disabled={busy}>Cancel</Button>
          </div>
        </>
      ) : !attemptId || attempt || error ? (
        <div>
          <Button variant="primary" icon="link" onClick={() => void connect()} loading={busy}>
            {connected ? 'Reconnect with Meta' : 'Connect with Meta'}
          </Button>
        </div>
      ) : null}
      {attempt?.message ? <p role="status" className="text-dense text-fg-muted">{attempt.message}</p> : null}
      {error ? <p role="alert" className="text-dense text-negative">{error}</p> : null}
      {notice ? <p role="status" className="text-dense text-positive">{notice}</p> : null}
    </div>
  );
}
