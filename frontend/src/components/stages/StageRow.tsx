import { useState } from 'react';

import { archiveStage, deleteStage } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Button, Pill, StageMark } from '../../crm/ui/primitives';
import { TOUCH } from '../../crm/workspace-admin/layout';
import { type AuthValue, type CustomStage, errorMessage } from '../types';

type Props = {
  stage: CustomStage;
  canManage: boolean;
  onChanged?: () => void;
  /**
   * Where the stage sits in the pipeline and the colour the lead screens give it. Optional: without
   * it the row shows the stage's own colour and no position.
   */
  pipeline?: { index: number; total: number; color: string };
};

const StageRow = ({ stage, canManage, onChanged, pipeline }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isArchived = stage.status === 'archived';

  const handleArchive = async () => {
    setBusy(true);
    setError(null);
    try {
      await authedRequest((token) => archiveStage({ token, stageId: stage.id }));
      onChanged?.();
    } catch (archiveError: unknown) {
      setError(errorMessage(archiveError, 'Unable to archive stage.'));
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    setBusy(true);
    setError(null);
    try {
      await authedRequest((token) => deleteStage({ token, stageId: stage.id }));
      onChanged?.();
    } catch (deleteError: unknown) {
      setError(errorMessage(deleteError, 'Unable to delete stage.'));
      setBusy(false);
    }
  };

  // An uncoloured stage falls back to the muted token, not a light tint: on this background a
  // pale dot reads as the brightest thing in the row.
  const color = pipeline?.color ?? stage.color ?? 'var(--fg-subtle)';

  return (
    <li className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span className={isArchived ? 'min-w-0 opacity-60' : 'min-w-0'}>
          <StageMark name={stage.label} index={pipeline?.index ?? -1} total={pipeline?.total ?? 0} color={color} />
        </span>
        {isArchived ? <Pill>Archived</Pill> : null}
        {error ? <span role="alert" className="text-meta text-negative">{error}</span> : null}
      </div>

      {canManage ? (
        <div className="flex shrink-0 items-center gap-1.5">
          {!isArchived ? (
            <Button size="sm" variant="secondary" icon="archive" onClick={handleArchive} disabled={busy} className={TOUCH}>
              Archive
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            icon="trash"
            onClick={handleDelete}
            disabled={busy}
            className={`text-negative hover:bg-negative-soft hover:text-negative ${TOUCH}`}
          >
            Delete
          </Button>
        </div>
      ) : null}
    </li>
  );
};

export default StageRow;
