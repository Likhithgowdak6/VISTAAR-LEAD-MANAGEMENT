import { useCallback, useEffect, useState } from 'react';

import { getCall } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { useMobileBackLayer } from '../../hooks/useMobileBackLayer';
import { Dialog, ErrorState, Pill, Skeleton, type Tone } from '../../crm/ui/primitives';
import RelativeTime from '../RelativeTime';
import { type AuthValue, type CallRecord, errorMessage } from '../types';

/**
 * One call, in full: when the dialler was opened and what the agent said happened afterwards.
 *
 * THAT IS THE WHOLE OF IT, AND THE SCREEN DOES NOT PRETEND OTHERWISE. Vistaar hands the number
 * to the phone's own dialler and Android tells an ordinary app nothing more - not whether the
 * green button was pressed, not whether anyone answered, not how long they spoke. There is no
 * recording, no transcript and no AI summary here because the app captures none of those
 * things. Every field on this dialog is either observed (the moment the dialler opened) or
 * supplied by a human, and `Length` says which.
 */

type Props = {
  callId: string;
  onClose: () => void;
};

const STATUS_LABELS: Record<string, string> = {
  initiated: 'Dialler opened',
  completed: 'Spoke to the lead',
  failed: 'No answer',
  cancelled: 'Not called',
  unknown: 'Outcome not recorded',
};

const formatDuration = (seconds: number | null): string => {
  if (!seconds || seconds <= 0) {
    return '—';
  }

  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;

  return minutes > 0 ? `${minutes} min ${rest}s` : `${rest}s`;
};

const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="flex min-h-9 items-baseline gap-3 py-1.5">
    <dt className="w-24 shrink-0 text-meta text-fg-subtle">{label}</dt>
    <dd className="min-w-0 flex-1 text-dense text-fg">{children}</dd>
  </div>
);

/** The outcome's tone: green only for a call that connected, never for one that merely opened. */
const STATUS_TONES: Record<string, Tone> = {
  initiated: 'notice',
  completed: 'positive',
  failed: 'caution',
  cancelled: 'neutral',
  unknown: 'neutral',
};

const CallDetailDialog = ({ callId, onClose }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  useMobileBackLayer({ active: true, onBack: onClose });

  const [call, setCall] = useState<CallRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const callPayload = await authedRequest((token) => getCall({ token, callId }));

      setCall(callPayload?.data ?? null);
      setError(null);
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Unable to load this call.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest, callId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  return (
    <Dialog open onClose={onClose} title="Call details" width={440}>
      {loading ? (
        <div role="status" aria-label="Loading call…" className="space-y-3">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="flex items-center gap-3">
              <Skeleton className="h-3 w-20 rounded" />
              <Skeleton className="h-3 flex-1 rounded" style={{ maxWidth: `${70 - index * 10}%` }} />
            </div>
          ))}
        </div>
      ) : null}

      {error ? <ErrorState message={error} /> : null}

      {!loading && !call && !error ? (
        <p className="text-dense text-fg-muted">
          This call is no longer here. It may have been deleted, or it belongs to a different
          lead.
        </p>
      ) : null}

      {call ? (
        <dl className="divide-y divide-line">
          <Row label="Outcome">
            <Pill tone={STATUS_TONES[call.status] ?? 'neutral'}>{STATUS_LABELS[call.status] ?? call.status}</Pill>
          </Row>

          <Row label="When">
            {call.startedAt ? (
              <>
                <span className="tnum">{new Date(call.startedAt).toLocaleString()}</span>
                <span className="text-fg-muted">
                  {' '}(<RelativeTime value={call.startedAt} />)
                </span>
              </>
            ) : (
              '—'
            )}
          </Row>

          <Row label="Direction">{call.direction === 'inbound' ? 'Incoming' : 'Outgoing'}</Row>

          <Row label="Length">
            {call.status === 'completed' ? (
              <>
                <span className="tnum">{formatDuration(call.durationSeconds)}</span>
                <span className="text-fg-subtle"> · as reported by the agent</span>
              </>
            ) : (
              '—'
            )}
          </Row>
        </dl>
      ) : null}
    </Dialog>
  );
};

export default CallDetailDialog;
