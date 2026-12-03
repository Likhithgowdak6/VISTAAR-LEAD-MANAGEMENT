import { type ChangeEvent, useCallback, useEffect, useState } from 'react';

import { attachTag, detachTag, listTags } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import { InlineError, SectionHeader } from '../../crm/lead-panel/ui';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Skeleton } from '../../crm/ui/primitives';
import { type AuthValue, errorMessage, type Tag } from '../types';

type Props = {
  conversationId: string;
  tagIds?: string[];
  onTagsChange?: (tagIds: string[]) => void;
};

const TagsSection = ({ conversationId, tagIds, onTagsChange }: Props) => {
  const { authedRequest, permissions } = useAuth() as AuthValue;
  const [allTags, setAllTags] = useState<Tag[]>([]);
  const [attachedIds, setAttachedIds] = useState<string[]>(tagIds ?? []);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const canManage = hasPermission(permissions, PERMISSIONS.CRM_TAGS_MANAGE);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => listTags({ token }));
      setAllTags((payload?.data as Tag[] | undefined) ?? []);
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Unable to load tags.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const tagById = new Map(allTags.map((tag) => [tag.id, tag]));
  const attachedTags = attachedIds.map((id) => tagById.get(id)).filter(Boolean) as Tag[];
  const availableTags = allTags.filter(
    (tag) => tag.status === 'active' && !attachedIds.includes(tag.id),
  );

  const applyResult = (result: { data?: { tags?: string[] } } | null | undefined) => {
    const nextIds = result?.data?.tags ?? [];
    setAttachedIds(nextIds);
    onTagsChange?.(nextIds);
  };

  const handleAttach = async (event: ChangeEvent<HTMLSelectElement>) => {
    const tagId = event.target.value;
    if (!tagId) {
      return;
    }
    setError(null);
    try {
      const payload = await authedRequest((token) => attachTag({ token, conversationId, tagId }));
      applyResult(payload as { data?: { tags?: string[] } });
    } catch (attachError: unknown) {
      setError(errorMessage(attachError, 'Unable to attach tag.'));
    }
  };

  const handleDetach = async (tagId: string) => {
    setError(null);
    try {
      const payload = await authedRequest((token) => detachTag({ token, conversationId, tagId }));
      applyResult(payload as { data?: { tags?: string[] } });
    } catch (detachError: unknown) {
      setError(errorMessage(detachError, 'Unable to remove tag.'));
    }
  };

  return (
    <section>
      <SectionHeader
        title="Tags"
        actions={
          canManage && availableTags.length > 0 ? (
            <select aria-label="Add tag" value="" onChange={handleAttach} className="crm-chip-select max-sm:h-10!">
              <option value="">Add a tag…</option>
              {availableTags.map((tag) => (
                <option key={tag.id} value={tag.id}>
                  {tag.name}
                </option>
              ))}
            </select>
          ) : null
        }
      />

      {loading ? (
        <div role="status" aria-label="Loading tags…" className="flex gap-1.5">
          <Skeleton className="h-6 w-16 rounded-[6px]" />
          <Skeleton className="h-6 w-20 rounded-[6px]" />
        </div>
      ) : null}

      <div className="flex flex-wrap gap-1.5">
        {attachedTags.map((tag) => (
          <span
            key={tag.id}
            className={cx(
              'inline-flex h-6 max-w-full items-center gap-1.5 rounded-[6px] bg-surface pl-2 text-meta font-medium text-fg ring-1 ring-inset ring-line max-sm:h-8',
              !canManage && 'pr-2',
            )}
          >
            <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: tag.color || 'var(--fg-subtle)' }} />
            <span className="truncate">{tag.name}</span>
            {canManage ? (
              <button
                type="button"
                aria-label={`Remove ${tag.name}`}
                title={`Remove ${tag.name}`}
                onClick={() => handleDetach(tag.id)}
                className="grid h-full w-6 shrink-0 place-items-center rounded-r-[6px] text-fg-subtle transition-colors hover:bg-negative-soft hover:text-negative max-sm:w-8"
              >
                <Icon name="x" size={12} />
              </button>
            ) : null}
          </span>
        ))}
        {attachedTags.length === 0 && !loading ? (
          <span className="text-meta text-fg-subtle">No tags</span>
        ) : null}
      </div>

      {error ? <InlineError>{error}</InlineError> : null}
    </section>
  );
};

export default TagsSection;
