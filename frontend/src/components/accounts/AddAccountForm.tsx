import { type ChangeEvent, type FormEvent, useState } from 'react';

import { createAccount } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Button, Field, Input, Section } from '../../crm/ui/primitives';
import { TOUCH } from '../../crm/workspace-admin/layout';
import { type WhatsAppAccount, type AuthValue, errorMessage } from '../types';

const toBrandKey = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

type AccountForm = {
  name: string;
  brandKey: string;
  description: string;
};

type Props = {
  onCreated: (account: WhatsAppAccount) => void;
};

const AddAccountForm = ({ onCreated }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [form, setForm] = useState<AccountForm>({ name: '', brandKey: '', description: '' });
  const [brandKeyTouched, setBrandKeyTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateName = (event: ChangeEvent<HTMLInputElement>) => {
    const name = event.target.value;
    setForm((current) => ({
      ...current,
      name,
      brandKey: brandKeyTouched ? current.brandKey : toBrandKey(name),
    }));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) {
      return;
    }
    setSaving(true);
    setError(null);

    try {
      const { data } = await authedRequest((token) =>
        createAccount({
          token,
          name: form.name.trim(),
          brandKey: toBrandKey(form.brandKey || form.name),
          description: form.description.trim() || undefined,
          provider: 'cloud',
        }),
      );
      setForm({ name: '', brandKey: '', description: '' });
      setBrandKeyTouched(false);
      onCreated(data);
    } catch (submitError: unknown) {
      setError(errorMessage(submitError, 'Unable to add account.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Section
      title="Add a WhatsApp number"
      description="Name this connection, then choose your business number in Meta."
    >
      <form onSubmit={handleSubmit} aria-label="Add WhatsApp number">
        <div className="space-y-4 px-4 py-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" htmlFor="acct-name">
              <Input
                id="acct-name"
                required
                value={form.name}
                onChange={updateName}
                className={TOUCH}
              />
            </Field>
            <Field label="Brand key" htmlFor="acct-brand" hint="Filled in from the name until you edit it.">
              <Input
                id="acct-brand"
                required
                value={form.brandKey}
                onChange={(event) => {
                  setBrandKeyTouched(true);
                  setForm((current) => ({ ...current, brandKey: event.target.value }));
                }}
                className={`font-code ${TOUCH}`}
              />
            </Field>
          </div>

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
            icon="plus"
            disabled={saving || form.name.trim() === ''}
            className={TOUCH}
          >
            {saving ? 'Preparing…' : 'Continue to Meta'}
          </Button>
        </div>
      </form>
    </Section>
  );
};

export default AddAccountForm;
