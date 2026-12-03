import { useCallback, useEffect, useState } from 'react';

import { listTags } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import AddTagForm from '../components/tags/AddTagForm';
import TagRow from '../components/tags/TagRow';
import { type Tag } from '../components/types';
import { EmptyState, ErrorState, Section } from '../crm/ui/primitives';
import { AdminPage, ListSkeleton } from '../crm/workspace-admin/layout';
import { hasPermission, PERMISSIONS } from '../lib/permissions';

interface TagsPageProps {
  embedded?: boolean;
}

const TagsPage = ({ embedded = false }: TagsPageProps) => {
  const { authedRequest, permissions } = useAuth();
  const [tags, setTags] = useState<Tag[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const canManage = hasPermission(permissions, PERMISSIONS.CRM_TAGS_MANAGE);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => listTags({ token }));
      setTags(payload.data ?? []);
      setError(null);
    } catch (loadError: unknown) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load tags.');
    } finally {
      setLoading(false);
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const active = tags.filter((tag) => tag.status !== 'archived');
  const archived = tags.filter((tag) => tag.status === 'archived');

  const content = (
    <div className="space-y-5">
      <Section
        title="Active"
        description="Shown in the tag picker on every lead."
        actions={!loading && !error ? <span className="tnum text-meta text-fg-subtle">{active.length}</span> : null}
      >
        {canManage ? <AddTagForm onCreated={load} /> : null}
        {loading ? <ListSkeleton rows={3} label="Loading tags…" /> : null}
        {error ? (
          <div className="px-4 py-3">
            <ErrorState message={error} onRetry={load} />
          </div>
        ) : null}
        {!loading && !error && active.length === 0 ? (
          <EmptyState
            compact
            icon="tag"
            title="No tags yet"
            body={
              canManage ? 'Add one above to start tagging leads.' : 'An admin can add tags.'
            }
          />
        ) : null}
        {active.length > 0 ? (
          <ul className="divide-y divide-line">
            {active.map((tag) => (
              <TagRow key={tag.id} tag={tag} canManage={canManage} onChanged={load} />
            ))}
          </ul>
        ) : null}
      </Section>

      {archived.length > 0 ? (
        <Section
          title="Archived"
          description="Kept on leads that already have them, hidden from the picker."
          actions={<span className="tnum text-meta text-fg-subtle">{archived.length}</span>}
        >
          <ul className="divide-y divide-line">
            {archived.map((tag) => (
              <TagRow key={tag.id} tag={tag} canManage={canManage} onChanged={load} />
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <AdminPage
      title="Tags"
      description="Labels you can attach to a lead — a lead can carry many at once. Unlike a stage, tags describe what is true about a lead (budget, unit type, language) rather than where it sits in the pipeline. Archiving keeps a tag on leads that already have it, but removes it from the picker."
    >
      {content}
    </AdminPage>
  );
};

export default TagsPage;
