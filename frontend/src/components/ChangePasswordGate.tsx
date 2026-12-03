import { type ChangeEvent, type FormEvent, useState } from 'react';

import { changePassword } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import { type AuthUser, type AuthValue, errorMessage } from './types';
import { FormField } from '../crm/dialogs-extras/parts';
import { Icon } from '../crm/ui/icons';
import { Button, Input } from '../crm/ui/primitives';

/** Mirrors PASSWORD_POLICY.MIN_LENGTH in the backend's password.service.ts - change both together. */
const MIN_PASSWORD_LENGTH = 8;

type PasswordForm = {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
};

type PasswordField = keyof PasswordForm;

/**
 * Shown instead of the app while `user.mustChangePassword` is set, so an admin-assigned
 * temporary password cannot stay in use. The backend enforces the same rule (every product
 * route returns 403 PASSWORD_CHANGE_REQUIRED until this is satisfied).
 */
const ChangePasswordGate = () => {
  const { authedRequest, applyUser, logout, user } = useAuth() as AuthValue;
  const [form, setForm] = useState<PasswordForm>({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update = (field: PasswordField) => (event: ChangeEvent<HTMLInputElement>) =>
    setForm((current) => ({ ...current, [field]: event.target.value }));

  const mismatch = form.confirmPassword.length > 0 && form.newPassword !== form.confirmPassword;
  const tooShort = form.newPassword.length > 0 && form.newPassword.length < MIN_PASSWORD_LENGTH;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (saving || mismatch || tooShort) {
      return;
    }

    setSaving(true);
    setError(null);

    try {
      const payload = await authedRequest((token) =>
        changePassword({
          token,
          currentPassword: form.currentPassword,
          newPassword: form.newPassword,
        }),
      );

      const updatedUser = payload?.data?.user as AuthUser | undefined;
      if (updatedUser?.mustChangePassword === false) {
        applyUser(updatedUser);
      } else if (payload?.data?.passwordChanged === true && user) {
        // The Python API confirms success without returning a user profile.
        applyUser({ ...user, mustChangePassword: false });
      } else {
        throw new Error('Could not confirm the password change. Refresh the page before trying again.');
      }
    } catch (submitError: unknown) {
      setError(errorMessage(submitError, 'Unable to change the password.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="crm flex min-h-dvh items-center justify-center bg-canvas px-4 py-10">
      <form
        onSubmit={handleSubmit}
        aria-label="Change your password"
        className="anim-rise w-full max-w-sm rounded-panel border border-line bg-surface p-6 shadow-[var(--shadow-2)] sm:p-7"
      >
        <span className="mb-4 grid h-10 w-10 place-items-center rounded-card bg-brand-soft text-brand-fg">
          <Icon name="lock" size={18} />
        </span>
        <h1 className="text-title font-semibold tracking-[-0.01em] text-fg">Choose a new password</h1>
        <p className="mt-1 text-dense text-fg-muted">
          {user?.name ? `Hi ${user.name}. ` : ''}
          Your account uses a temporary password. Set your own to continue.
        </p>

        <div className="mt-6 grid gap-4">
          <FormField label="Current (temporary) password" htmlFor="current-password">
            <Input
              id="current-password"
              type="password"
              required
              value={form.currentPassword}
              onChange={update('currentPassword')}
              className="h-10"
            />
          </FormField>

          <FormField
            label="New password"
            htmlFor="new-password"
            hint={<>At least {MIN_PASSWORD_LENGTH} characters.</>}
          >
            <Input
              id="new-password"
              type="password"
              required
              minLength={MIN_PASSWORD_LENGTH}
              value={form.newPassword}
              onChange={update('newPassword')}
              className="h-10"
            />
          </FormField>

          <FormField
            label="Confirm new password"
            htmlFor="confirm-password"
            invalid={mismatch ? 'Passwords do not match.' : null}
          >
            <Input
              id="confirm-password"
              type="password"
              required
              value={form.confirmPassword}
              onChange={update('confirmPassword')}
              aria-invalid={mismatch || undefined}
              className="h-10"
            />
          </FormField>
        </div>

        {error ? (
          <p role="alert" className="mt-4 flex items-start gap-2 rounded-card bg-negative-soft px-3 py-2 text-dense text-fg">
            <Icon name="alertCircle" size={15} className="mt-0.5 shrink-0 text-negative" />
            {error}
          </p>
        ) : null}

        <Button
          type="submit"
          variant="primary"
          size="lg"
          disabled={saving || mismatch || tooShort || form.currentPassword === ''}
          className="mt-6 w-full"
        >
          {saving ? 'Saving…' : 'Set password and continue'}
        </Button>

        <Button variant="ghost" size="lg" icon="logOut" onClick={logout} className="mt-2 w-full">
          Sign out
        </Button>
      </form>
    </div>
  );
};

export default ChangePasswordGate;
