import { type ChangeEvent, type FormEvent, useState } from 'react';

import { createAccount } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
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

type Provider = 'baileys' | 'cloud';

type Props = {
  onCreated: (account: WhatsAppAccount) => void;
  /**
   * Whether this installation can offer the Cloud API at all (WHATSAPP_CLOUD_ENABLED on the
   * server). When false only QR linking is offered, and the choice is hidden rather than shown
   * with one option disabled.
   */
  cloudAvailable?: boolean;
};

/**
 * The two ways a number can connect, described in the terms that decide which one an owner
 * wants. The risks are stated here rather than discovered later.
 */
const PROVIDER_CHOICES = [
  {
    value: 'baileys' as const,
    title: 'Link by QR code',
    summary: 'Scan a QR from WhatsApp on your phone. Free, and you can message anyone, any time.',
    caveat: 'Unofficial. Meta may ban the number, and the phone must stay online.',
  },
  {
    value: 'cloud' as const,
    title: 'Official WhatsApp API',
    summary: 'Sign in with Meta and pick your number. No phone session to keep connected.',
    caveat:
      'Meta applies messaging policies and usage charges. Approved templates are required outside the 24-hour customer service window.',
  },
];

const AddAccountForm = ({ onCreated, cloudAvailable = false }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [form, setForm] = useState<AccountForm>({ name: '', brandKey: '', description: '' });
  const [choice, setChoice] = useState<Provider>('cloud');
  // Without the Cloud API there is nothing to choose: QR is the only way to connect.
  const provider: Provider = cloudAvailable ? choice : 'baileys';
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
          provider,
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
      description={provider === 'cloud'
        ? 'Name this connection, then choose your business number in Meta.'
        : 'Name this connection, then scan the QR code with WhatsApp on the phone.'}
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

          {cloudAvailable ? (
            <fieldset>
              <legend className="mb-1.5 text-meta font-medium text-fg-muted">How it connects</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {PROVIDER_CHOICES.map((option) => {
                  const selected = provider === option.value;
                  return (
                    <label
                      key={option.value}
                      className={cx(
                        'flex cursor-pointer items-start gap-2.5 rounded-card border p-3 text-left transition-[border-color,background-color,box-shadow] duration-150',
                        selected
                          ? 'border-brand bg-brand-soft/40 shadow-[0_0_0_1px_var(--brand)]'
                          : 'border-line-strong bg-surface hover:border-fg-subtle',
                      )}
                    >
                      <input
                        type="radio"
                        name="acct-provider"
                        value={option.value}
                        checked={selected}
                        onChange={() => setChoice(option.value)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-brand-solid"
                      />
                      <span className="min-w-0">
                        <span className="block text-dense font-medium text-fg">{option.title}</span>
                        <span className="mt-0.5 block text-meta text-fg-muted">{option.summary}</span>
                        <span className="mt-1.5 flex items-start gap-1.5 text-meta text-caution">
                          <Icon name="alert" size={13} className="mt-0.5 shrink-0" />
                          <span>{option.caveat}</span>
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ) : null}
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
            {saving ? 'Preparing…' : provider === 'cloud' ? 'Continue to Meta' : 'Continue to QR code'}
          </Button>
        </div>
      </form>
    </Section>
  );
};

export default AddAccountForm;
