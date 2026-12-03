import { useCallback, useEffect, useState } from 'react';

import { listUsers } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import { useFeature } from '../lib/features';
import AddUserForm from '../components/team/AddUserForm';
import UserRow from '../components/team/UserRow';
import { type TeamMember } from '../components/types';
import { EmptyState, ErrorState, Section } from '../crm/ui/primitives';
import { AdminPage, ListSkeleton } from '../crm/workspace-admin/layout';
import { hasPermission, PERMISSIONS } from '../lib/permissions';

interface TeamPageProps {
  /** Rendered inside the Team & Accounts tabs, which supply their own heading and padding. */
  embedded?: boolean;
}

const TeamPage = ({ embedded = false }: TeamPageProps) => {
  const { authedRequest, permissions, user } = useAuth();
  const [users, setUsers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const teamAllowed = useFeature('team');
  const canManage = teamAllowed && hasPermission(permissions, PERMISSIONS.USERS_MANAGE);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => listUsers({ token }));
      setUsers(payload.data ?? []);
      setError(null);
    } catch (loadError: unknown) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load team members.');
    } finally {
      setLoading(false);
    }
  }, [authedRequest]);

  useEffect(() => {
    // Fetch-on-mount: state updates happen after the awaited request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const content = (
    <div className="space-y-5">
      <Section
        title="Members"
        description="Admins manage numbers and people. Managers see every conversation. Staff only see the conversations assigned to them."
        actions={!loading && !error ? <span className="tnum text-meta text-fg-subtle">{users.length}</span> : null}
      >
        {/* Column labels for the wide layout; on narrower screens each row stacks. */}
        {users.length > 0 ? (
          <div
            aria-hidden="true"
            className="hidden h-8 items-center gap-4 border-b border-line bg-surface-sunken/50 px-4 text-meta font-medium text-fg-subtle lg:grid lg:grid-cols-[minmax(0,1fr)_calc(var(--spacing)*36)_minmax(0,auto)]"
          >
            <span>Member</span>
            <span>Status</span>
            <span />
          </div>
        ) : null}
        {loading ? <ListSkeleton rows={3} avatar label="Loading team…" /> : null}
        {error ? (
          <div className="px-4 py-3">
            <ErrorState message={error} onRetry={load} />
          </div>
        ) : null}
        {!loading && !error && users.length === 0 ? (
          <EmptyState
            compact
            icon="users"
            title="No team members yet"
            body={canManage ? 'Add your first teammate below.' : 'An admin can add teammates.'}
          />
        ) : null}
        {users.length > 0 ? (
          <ul className="divide-y divide-line">
            {users.map((teamMember) => (
              <UserRow
                key={teamMember.id}
                user={teamMember}
                currentUserId={user?.id}
                onChanged={load}
              />
            ))}
          </ul>
        ) : null}
      </Section>

      {canManage ? <AddUserForm onCreated={load} /> : null}
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <AdminPage width="wide" title="Team" count={loading || error ? null : users.length}>
      {content}
    </AdminPage>
  );
};

export default TeamPage;
