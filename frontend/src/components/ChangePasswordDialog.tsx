import { type ChangeEvent, type FormEvent, useState } from 'react';

import { changePassword } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import { type AuthUser, type AuthValue, errorMessage } from './types';
import { useMobileBackLayer } from '../hooks/useMobileBackLayer';
import { FormField } from '../crm/dialogs-extras/parts';
import { OVERLAY_ROOT, PANEL, PANEL_BODY, PANEL_FOOTER, SCRIM, TOUCH } from '../crm/dialogs-extras/styles';
import { cx } from '../crm/ui/cx';
import { Icon } from '../crm/ui/icons';
import { Button, Input } from '../crm/ui/primitives';

/** Mirrors PASSWORD_POLICY.MIN_LENGTH in the backend's password.service.ts - change both together. */
const MIN_PASSWORD_LENGTH = 8;

type Props = {
  onClose: () => void;
};

type PasswordForm = {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
};

type PasswordField = keyof PasswordForm;

/**
 * Changing your own password, any time, from the header.
 *
 * Distinct from ChangePasswordGate, which REPLACES the whole app while a temporary password is
 * still in force and cannot be dismissed. This one is voluntary and closable, so it is a dialog.
 *
 * It exists because the Team page deliberately hides every action on your own row and on any
 * super-admin row (`showActions = canManage && !isSelf && !isSuperAdmin` in UserRow) - sensible
 * for stopping an admin locking themselves out or editing a super admin, but it left the owner
 * with no route to his own password except a mongosh command. Anyone can reach this one: it is
 * your own credential, so it needs no permission beyond being signed in.
 */
const ChangePasswordDialog = ({ onClose }: Props) => {
  // Mounted only while open, so `active: true` is the whole condition. On a phone the back
  // gesture dismisses this layer instead of leaving the app.
  useMobileBackLayer({ active: true, onBack: onClose });
  const { authedRequest, applyUser, user } = useAuth() as AuthValue;
  const [form, setForm] = useState<PasswordForm>({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const update = (field: PasswordField) => (event: ChangeEvent<HTMLInputElement>) =>
    setForm((current) => ({ ...current, [field]: event.target.value }));

  const mismatch = form.confirmPassword.length > 0 && form.newPassword !== form.confirmPassword;
  const tooShort = form.newPassword.length > 0 && form.newPassword.length < MIN_PASSWORD_LENGTH;
  const reused = form.newPassword.length > 0 && form.newPassword === form.currentPassword;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (saving || mismatch || tooShort || reused) {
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
        applyUser({ ...user, mustChangePassword: false });
      } else {
        throw new Error('Could not confirm the password change. Refresh the page before trying again.');
      }
      setDone(true);
    } catch (submitError: unknown) {
      setError(errorMessage(submitError, 'Unable to change the password.'));
    } finally {
      setSaving(false);
    }
  };

  if (done) {
    return (
      <div
        role="dialog"
        aria-label="Password changed"
        data-mobile-sheet-backdrop
        className={cx(OVERLAY_ROOT, 'z-[60]')}
      >
        <div className={SCRIM} aria-hidden="true" />
        <div className={cx(PANEL, 'lg:max-w-sm')}>
          <div className="px-5 pb-4 pt-5">
            <span className="mb-3 grid h-9 w-9 place-items-center rounded-full bg-positive-soft text-positive">
              <Icon name="checkCircle" size={18} />
            </span>
            <h3 className="text-heading font-semibold text-fg">Password changed</h3>
            <p className="mt-1 text-dense text-fg-muted">
              Use the new one next time you sign in. Sessions already open elsewhere are not signed
              out.
            </p>
          </div>
          <div className={PANEL_FOOTER}>
            <Button variant="primary" onClick={onClose} className={cx('w-full', TOUCH)}>
              Done
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-label="Change your password"
      data-mobile-sheet-backdrop
      className={cx(OVERLAY_ROOT, 'z-[60]')}
    >
      <div className={SCRIM} aria-hidden="true" />
      <form onSubmit={handleSubmit} className={cx(PANEL, 'lg:max-w-sm')}>
        <header className="flex shrink-0 items-center gap-3 border-b border-line px-5 py-4">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-surface-sunken text-fg-muted ring-1 ring-inset ring-line">
            <Icon name="key" size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-heading font-semibold text-fg">Change your password</h3>
          </div>
        </header>

        <div className={cx(PANEL_BODY, 'grid gap-4')}>
          <FormField label="Current password" htmlFor="cpd-current">
            <Input
              id="cpd-current"
              type="password"
              required
              autoComplete="current-password"
              value={form.currentPassword}
              onChange={update('currentPassword')}
              disabled={saving}
              className={TOUCH}
            />
          </FormField>

          <FormField
            label="New password"
            htmlFor="cpd-new"
            hint={<>At least {MIN_PASSWORD_LENGTH} characters.</>}
            invalid={reused ? 'That is your current password. Choose a different one.' : null}
          >
            <Input
              id="cpd-new"
              type="password"
              required
              autoComplete="new-password"
              minLength={MIN_PASSWORD_LENGTH}
              value={form.newPassword}
              onChange={update('newPassword')}
              disabled={saving}
              aria-invalid={reused || undefined}
              className={TOUCH}
            />
          </FormField>

          <FormField
            label="Confirm new password"
            htmlFor="cpd-confirm"
            invalid={mismatch ? 'Passwords do not match.' : null}
          >
            <Input
              id="cpd-confirm"
              type="password"
              required
              autoComplete="new-password"
              value={form.confirmPassword}
              onChange={update('confirmPassword')}
              disabled={saving}
              aria-invalid={mismatch || undefined}
              className={TOUCH}
            />
          </FormField>

          {error ? (
            <p role="alert" className="flex items-start gap-2 rounded-card bg-negative-soft px-3 py-2 text-dense text-fg">
              <Icon name="alertCircle" size={15} className="mt-0.5 shrink-0 text-negative" />
              {error}
            </p>
          ) : null}
        </div>

        <div className={PANEL_FOOTER}>
          <Button variant="secondary" onClick={onClose} disabled={saving} className={TOUCH}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={saving || mismatch || tooShort || reused || form.currentPassword === ''}
            className={TOUCH}
          >
            {saving ? 'Saving…' : 'Change password'}
          </Button>
        </div>
      </form>
    </div>
  );
};

export default ChangePasswordDialog;
