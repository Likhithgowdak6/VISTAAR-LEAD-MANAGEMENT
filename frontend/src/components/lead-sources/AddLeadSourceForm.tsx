import { type FormEvent, useState } from 'react';

import { createLeadSource } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { CheckOption, SourceTile, TOUCH } from '../../crm/lead-sources/ui';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, Field, Input, Select } from '../../crm/ui/primitives';
import { type AuthValue, errorMessage, type WhatsAppAccount } from '../types';

/**
 * Connects a Google Sheet that lead ads write into.
 *
 * NOT CURRENTLY MOUNTED, and kept on purpose. Routing lead ads through a spreadsheet was the
 * workaround for not having Meta's API; LeadSourcesPage now offers Facebook Login instead and
 * no longer renders this form. Everything behind it is untouched and still live: the API still
 * accepts `kind: 'google_sheet'`, the importer still polls, and every sheet source already
 * configured keeps syncing and rendering in the list.
 *
 * It is covered by its own tests rather than through the page, so the path stays known-good.
 * Re-mount it here if the sheet route ever needs offering again; delete it only once no
 * organisation has a sheet source left.
 */

type Props = {
  accounts: readonly WhatsAppAccount[];
  onCreated?: () => void;
};

const AddLeadSourceForm = ({ accounts, onCreated }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [name, setName] = useState('');
  const [sheetUrl, setSheetUrl] = useState('');
  const [whatsappAccountId, setWhatsappAccountId] = useState('');
  const [defaultCountryCode, setDefaultCountryCode] = useState('91');
  const [aiContextEnabled, setAiContextEnabled] = useState(false);
  const [importExisting, setImportExisting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedAccountId = whatsappAccountId || (accounts[0]?.id ?? '');
  const isComplete = name.trim() !== '' && sheetUrl.trim() !== '' && selectedAccountId !== '';

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !isComplete) {
      return;
    }

    setSaving(true);
    setError(null);

    try {
      await authedRequest((token) =>
        createLeadSource({
          token,
          name: name.trim(),
          sheetUrl: sheetUrl.trim(),
          whatsappAccountId: selectedAccountId,
          defaultCountryCode: defaultCountryCode.trim(),
          aiContextEnabled,
          importExisting,
        }),
      );
      setName('');
      setSheetUrl('');
      setAiContextEnabled(false);
      setImportExisting(false);
      onCreated?.();
    } catch (submitError: unknown) {
      setError(errorMessage(submitError, 'Unable to connect the sheet.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      aria-label="Connect a lead sheet"
      className="rounded-panel border border-line bg-surface p-4 shadow-[var(--shadow-1)]"
    >
      <div className="flex items-center gap-2.5">
        <SourceTile icon="sheet" size={28} />
        <h3 className="text-dense font-semibold text-fg">Connect a sheet</h3>
      </div>

      <div className="mt-4 grid gap-4">
        <Field label="Name" htmlFor="lead-source-name">
          <Input
            id="lead-source-name"
            required
            placeholder="Meta wedding leads"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>

        <Field
          label="Google Sheet link"
          htmlFor="lead-source-url"
          hint={
            <>
              Share the sheet as “anyone with the link can view”, then paste the link. Include the
              tab’s <code className="font-code text-fg-muted">#gid=</code> if the leads are not on
              the first tab.
            </>
          }
        >
          <Input
            id="lead-source-url"
            required
            type="url"
            placeholder="https://docs.google.com/spreadsheets/d/…"
            value={sheetUrl}
            onChange={(event) => setSheetUrl(event.target.value)}
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-[1fr_calc(var(--spacing)*32)]">
          <Field label="WhatsApp number for new leads" htmlFor="lead-source-account">
            <Select
              id="lead-source-account"
              value={selectedAccountId}
              onChange={(event) => setWhatsappAccountId(event.target.value)}
            >
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Country code" htmlFor="lead-source-country">
            <Input
              id="lead-source-country"
              required
              inputMode="numeric"
              value={defaultCountryCode}
              onChange={(event) => setDefaultCountryCode(event.target.value)}
              className="tnum"
            />
          </Field>
        </div>

        <div className="grid gap-3">
          <CheckOption
            checked={importExisting}
            onChange={setImportExisting}
            label="Import every row already in the sheet."
            hint="Off by default — otherwise only leads submitted from now on are imported."
          />
          <CheckOption
            checked={aiContextEnabled}
            onChange={setAiContextEnabled}
            label="Let AI drafts use the form answers."
            hint="Sends answers like event type and date to the AI provider. Name, email and phone are never included."
          />
        </div>
      </div>

      {error ? (
        <p role="alert" className="mt-3 flex items-center gap-1 text-meta text-negative">
          <Icon name="alertCircle" size={13} />
          {error}
        </p>
      ) : null}

      <Button
        type="submit"
        variant="primary"
        disabled={saving || !isComplete}
        loading={saving}
        className={cx('mt-4', TOUCH)}
      >
        {saving ? 'Connecting…' : 'Connect sheet'}
      </Button>
    </form>
  );
};

export default AddLeadSourceForm;
