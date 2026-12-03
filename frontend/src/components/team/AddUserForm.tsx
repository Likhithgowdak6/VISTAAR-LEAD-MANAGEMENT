import { type ChangeEvent, type FormEvent, useState } from 'react';

import { createUser } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Button, Field, Input, Section, Select } from '../../crm/ui/primitives';
import { TOUCH } from '../../crm/workspace-admin/layout';
import { ASSIGNABLE_ROLES, ROLE_LABELS } from '../../lib/permissions';
import { type AssignableRole } from '../../types';
import { type AuthValue, errorMessage } from '../types';

/** Mirrors PASSWORD_POLICY.MIN_LENGTH in the backend's password.service.ts - change both together. */
const MIN_PASSWORD_LENGTH = 8;

type UserForm = {
  name: string;
  email: string;
  password: string;
  role: AssignableRole;
};

const EMPTY_FORM: UserForm = { name: '', email: '', password: '', role: 'staff' };

type Props = {
  onCreated?: () => void;
};

const AddUserForm = ({ onCreated }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [form, setForm] = useState<UserForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const update =
    (field: keyof UserForm) => (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setForm((current) => ({
        ...current,
        [field]: field === 'role' ? (event.target.value as AssignableRole) : event.target.value,
      }));

  const passwordTooShort = form.password.length > 0 && form.password.length < MIN_PASSWORD_LENGTH;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) {
      return;
    }
    setSaving(true);
    setError(null);

    try {
      await authedRequest((token) =>
        createUser({
          token,
          name: form.name.trim(),
          email: form.email.trim(),
          password: form.password,
          role: form.role,
          // New teammates must replace the temporary password on first sign-in.
          mustChangePassword: true,
        }),
      );
      setForm(EMPTY_FORM);
      onCreated?.();
    } catch (submitError: unknown) {
      setError(errorMessage(submitError, 'Unable to add team member.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Section
      title="Add a team member"
      description="They sign in with a temporary password and replace it on first sign-in."
    >
      <form onSubmit={handleSubmit} aria-label="Add team member">
        <div className="grid gap-4 px-4 py-4 sm:grid-cols-2">
          <Field label="Name" htmlFor="user-name">
            <Input
              id="user-name"
              required
              value={form.name}
              onChange={update('name')}
              className={TOUCH}
            />
          </Field>
          <Field label="Email" htmlFor="user-email">
            <Input
              id="user-email"
              type="email"
              required
              value={form.email}
              onChange={update('email')}
              className={TOUCH}
            />
          </Field>
          <Field
            label="Temporary password"
            htmlFor="user-password"
            hint={
              <span className={passwordTooShort ? 'text-negative' : undefined}>
                At least {MIN_PASSWORD_LENGTH} characters. They must change it on first sign-in.
              </span>
            }
          >
            <Input
              id="user-password"
              type="password"
              required
              minLength={MIN_PASSWORD_LENGTH}
              value={form.password}
              onChange={update('password')}
              aria-invalid={passwordTooShort || undefined}
              className={TOUCH}
            />
          </Field>
          <Field label="Role" htmlFor="user-role">
            <Select
              id="user-role"
              value={form.role}
              onChange={update('role')}
              className="max-sm:[&>select]:h-10"
            >
              {ASSIGNABLE_ROLES.map((role) => (
                <option key={role} value={role}>
                  {ROLE_LABELS[role]}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line px-4 py-3">
          {error ? (
            <p role="alert" className="mr-auto text-meta text-negative">
              {error}
            </p>
          ) : null}
          <Button
            type="submit"
            variant="primary"
            icon="userPlus"
            disabled={saving || form.name.trim() === '' || form.email.trim() === '' || passwordTooShort}
            className={TOUCH}
          >
            {saving ? 'Adding…' : 'Add member'}
          </Button>
        </div>
      </form>
    </Section>
  );
};

export default AddUserForm;
