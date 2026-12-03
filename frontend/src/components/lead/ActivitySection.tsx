import { useCallback, useEffect, useState } from 'react';

import { getActivity } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { TAP } from '../../crm/lead-panel/tap';
import { InlineError, QuietEmpty, SectionHeader, SkeletonRows } from '../../crm/lead-panel/ui';
import { cx } from '../../crm/ui/cx';
import { Button } from '../../crm/ui/primitives';
import RelativeTime from '../RelativeTime';
import { type ActivityEntry, type AuthValue, errorMessage } from '../types';

type Props = {
  conversationId: string;
  refreshKey?: number;
  /**
   * Opens a call's detail. Optional, so the timeline still renders anywhere this is not wired -
   * the entry then reads as a plain line rather than offering a link to nothing.
   */
  onOpenCall?: (callId: string) => void;
};

const ActivitySection = ({ conversationId, refreshKey, onOpenCall }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) =>
        getActivity({ token, conversationId, limit: 30 }),
      );
      setActivity((payload?.data as ActivityEntry[] | undefined) ?? []);
      setError(null);
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Unable to load activity.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest, conversationId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load, refreshKey]);

  return (
    <section>
      <SectionHeader title="Activity" />

      {loading ? <SkeletonRows label="Loading activity…" rows={3} /> : null}
      {error ? <InlineError className="mb-2">{error}</InlineError> : null}
      {!loading && activity.length === 0 ? (
        <QuietEmpty>No activity yet. Actions on this lead will appear here.</QuietEmpty>
      ) : null}

      <ul>
        {activity.map((entry) => {
          /*
           * Call entries carry their call id, so the timeline can offer a way into the detail.
           * Read defensively rather than cast: `metadata` is a free-form bag, older rows
           * predate these keys, and a missing id must degrade to a plain line rather than
           * render a button that leads nowhere.
           */
          const callId =
            typeof entry.metadata?.callId === 'string' ? entry.metadata.callId : null;
          const durationSeconds =
            typeof entry.metadata?.durationSeconds === 'number'
              ? entry.metadata.durationSeconds
              : null;

          return (
            <li key={entry.id} className="group relative pb-3 pl-5 last:pb-0">
              {/* The timeline: a dot per entry on a hairline that stops at the last one. */}
              <span aria-hidden="true" className="absolute left-[3px] top-[7px] h-[7px] w-[7px] rounded-full bg-line-strong" />
              <span aria-hidden="true" className="absolute bottom-0 left-[6px] top-[18px] w-px bg-line group-last:hidden" />
              <p className="text-dense text-fg">{entry.summary}</p>
              <p className="tnum text-meta text-fg-subtle">
                <RelativeTime value={entry.createdAt} />
                {/* Only ever shown for a call somebody said connected - the server stores no
                    duration otherwise, so there is nothing here to invent. */}
                {durationSeconds ? <span> · {Math.round(durationSeconds / 60)} min</span> : null}
              </p>
              {callId && onOpenCall ? (
                <Button
                  size="xs"
                  variant="ghost"
                  icon="phone"
                  onClick={() => onOpenCall(callId)}
                  className={cx('-ml-2 mt-0.5', TAP)}
                >
                  View call
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
};

export default ActivitySection;
