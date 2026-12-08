import { useState } from 'react';

import { disableUser, enableUser, removeUser, resetUserPassword, updateUser } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Avatar, Button, Pill, StatusDot, Switch } from '../../crm/ui/primitives';
import { TOUCH } from '../../crm/workspace-admin/layout';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import ConfirmDialog from '../ConfirmDialog';
import { type AuthValue, type AuthedRequest, errorMessage, type TeamMember } from '../types';
import RoleBadge from './RoleBadge';

/** Mirrors PASSWORD_POLICY.MIN_LENGTH in the backend's password.service.ts - change both together. */
const MIN_PASSWORD_LENGTH = 8;

type Props = {
  user: TeamMember;
  currentUserId?: string | null;
  onChanged?: () => void;
};

const UserRow = ({ user, currentUserId, onChanged }: Props) => {
  const { authedRequest, permissions } = useAuth() as AuthValue;
  const [busy, setBusy] = useState(false);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canManage = hasPermission(permissions, PERMISSIONS.USERS_MANAGE);

  // The API refuses to manage the super admin or the actor themselves; hide those controls
  // rather than offering buttons that are guaranteed to fail.
  const isSelf = user.id === currentUserId;
  const isSuperAdmin = user.role === 'super_admin';
  const showActions = canManage && !isSelf && !isSuperAdmin;
  const canRemove = showActions && user.email !== 'ai-assistant@internal.local';
  const phonePermission = PERMISSIONS.CLIENT_PII_REVEAL;
  const allowed = user.permissionOverrides?.allow ?? [];
  const denied = user.permissionOverrides?.deny ?? [];
  // Mirrors the backend defaults for this permission. An explicit deny always wins.
  const canViewPhone = !denied.includes(phonePermission) && (
    allowed.includes(phonePermission) || user.role === 'admin' || user.role === 'super_admin'
  );

  const run = async (makeRequest: Parameters<AuthedRequest>[0]) => {
    setBusy(true);
    setError(null);
    try {
      await authedRequest(makeRequest);
      await onChanged?.();
    } catch (actionError: unknown) {
      setError(errorMessage(actionError, 'Action failed.'));
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = () => {
    const password = window.prompt(
      `Set a temporary password for ${user.name} (at least ${MIN_PASSWORD_LENGTH} characters). They must change it on next sign-in.`,
    );

    if (password === null) {
      return;
    }

    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }

    run((token) =>
      resetUserPassword({ token, userId: user.id, password, mustChangePassword: true }),
    );
  };

  const disabled = user.status === 'disabled';

  const setPhoneAccess = (enabled: boolean) => {
    const allow = allowed.filter((permission) => permission !== phonePermission);
    const deny = denied.filter((permission) => permission !== phonePermission);
    if (enabled) allow.push(phonePermission);
    else deny.push(phonePermission);
    run((token) => updateUser({
      token, userId: user.id, permissionOverrides: { allow, deny },
    }));
  };

  return (
    <li className="flex flex-col gap-3 px-4 py-3 transition-colors duration-100 hover:bg-surface-hover lg:grid lg:min-h-14 lg:grid-cols-[minmax(0,1fr)_calc(var(--spacing)*36)_minmax(0,auto)] lg:items-center lg:gap-4 lg:py-2">
      <div className="flex min-w-0 items-center gap-3">
        <Avatar name={user.name} size={28} className={disabled ? 'opacity-60' : undefined} />
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate text-dense font-medium text-fg">{user.name}</span>
            <RoleBadge role={user.role} />
            {isSelf ? <span className="text-meta text-fg-subtle">You</span> : null}
          </div>
          <p className="truncate text-meta text-fg-muted">{user.email}</p>
          {error ? (
            <p role="alert" className="mt-1 text-meta text-negative">
              {error}
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 pl-10 text-meta text-fg-muted lg:pl-0">
        {disabled ? <Pill tone="negative">Disabled</Pill> : <StatusDot color="var(--positive)" label="Active" />}
        {user.mustChangePassword ? <Pill tone="caution">Must change password</Pill> : null}
      </div>

      {showActions ? (
        <div className="flex flex-wrap items-center gap-2 pl-10 lg:justify-end lg:pl-0">
          {/* A label, so the whole line (not just the small switch) is the touch target on a phone. */}
          <label className="mr-1 inline-flex min-h-8 cursor-pointer items-center gap-2 text-meta text-fg-muted max-sm:min-h-10">
            <span>Can view phone numbers</span>
            <Switch
              size="sm"
              label={`Can view phone numbers for ${user.name}`}
              checked={canViewPhone}
              disabled={busy}
              onChange={setPhoneAccess}
            />
          </label>
          {disabled ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => run((token) => enableUser({ token, userId: user.id }))}
              disabled={busy}
              className={TOUCH}
            >
              Enable
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => run((token) => disableUser({ token, userId: user.id }))}
              disabled={busy}
              className={`text-negative hover:bg-negative-soft hover:text-negative ${TOUCH}`}
            >
              Disable
            </Button>
          )}
          <Button size="sm" variant="secondary" icon="key" onClick={handleResetPassword} disabled={busy} className={TOUCH}>
            Reset password
          </Button>
          {canRemove ? (
            <Button size="sm" variant="ghost" className={`text-negative hover:bg-negative-soft ${TOUCH}`}
              disabled={busy} onClick={() => setConfirmRemoval(true)}>
              Remove member
            </Button>
          ) : null}
        </div>
      ) : (
        <span className="hidden lg:block" aria-hidden="true" />
      )}
      {confirmRemoval ? (
        <ConfirmDialog
          title={`Remove ${user.name}?`}
          message="This ends their access to this workspace. Past activity stays in the CRM. To give them access again, add them as a new member."
          confirmLabel="Remove member"
          tone="danger"
          onCancel={() => setConfirmRemoval(false)}
          onConfirm={() => {
            setConfirmRemoval(false);
            void run((token) => removeUser({ token, userId: user.id }));
          }}
        />
      ) : null}
    </li>
  );
};

export default UserRow;
