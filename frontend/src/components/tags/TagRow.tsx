import { useState } from 'react';

import { archiveTag } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { cx } from '../../crm/ui/cx';
import { Button, Pill } from '../../crm/ui/primitives';
import { TOUCH } from '../../crm/workspace-admin/layout';
import { type AuthValue, errorMessage, type Tag } from '../types';

type Props = {
  tag: Tag;
  canManage: boolean;
  onChanged?: () => void;
};

const TagRow = ({ tag, canManage, onChanged }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isArchived = tag.status === 'archived';

  const handleArchive = async () => {
    setBusy(true);
    setError(null);
    try {
      await authedRequest((token) => archiveTag({ token, tagId: tag.id }));
      onChanged?.();
    } catch (archiveError: unknown) {
      setError(errorMessage(archiveError, 'Unable to archive tag.'));
      setBusy(false);
    }
  };

  return (
    <li className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        {/* The tag as it appears on a lead: a chip in its own colour. An uncoloured tag falls
            back to the muted token. */}
        <span
          className={cx(
            'inline-flex h-6 min-w-0 max-w-full items-center gap-1.5 rounded-[6px] border border-line bg-surface px-2 text-dense font-medium text-fg',
            isArchived && 'opacity-60',
          )}
        >
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: tag.color ?? 'var(--fg-subtle)' }}
            aria-hidden="true"
          />
          <span className="truncate">{tag.name}</span>
        </span>
        <span className="truncate font-code text-meta text-fg-subtle">{tag.slug}</span>
        {isArchived ? <Pill>Archived</Pill> : null}
        {tag.description ? (
          <p className="w-full truncate text-meta text-fg-muted">{tag.description}</p>
        ) : null}
        {error ? <p role="alert" className="w-full text-meta text-negative">{error}</p> : null}
      </div>

      {canManage && !isArchived ? (
        <Button size="sm" variant="secondary" icon="archive" onClick={handleArchive} disabled={busy} className={TOUCH}>
          Archive
        </Button>
      ) : null}
    </li>
  );
};

export default TagRow;
