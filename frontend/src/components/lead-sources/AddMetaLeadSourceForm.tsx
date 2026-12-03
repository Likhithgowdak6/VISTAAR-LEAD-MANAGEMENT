import { type FormEvent, useState } from 'react';

import {
  createMetaLeadSource,
  listMetaLeadForms,
  testMetaLeadSourceConnection,
} from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { CheckOption, Notice, TOUCH } from '../../crm/lead-sources/ui';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, Field, Input, Select } from '../../crm/ui/primitives';
import {
  type AuthValue,
  errorMessage,
  type MetaLeadFormSummary,
  type MetaPageSummary,
  type WhatsAppAccount,
} from '../types';

type Props = {
  accounts: readonly WhatsAppAccount[];
  onCreated?: () => void;
};

/** Sentinel for the "every form on this page" option; the API takes null for it. */
const ALL_FORMS = '__all__';

/**
 * Paste a Page access token → test it → pick the page and the form from what came back → save.
 *
 * The token is held in component state only long enough to be tested and then submitted; it is
 * cleared the moment the source is created, and no endpoint ever gives it back. The page and form
 * pickers exist so nobody has to hand-copy a seventeen-digit id out of Meta's Business Suite.
 */
const AddMetaLeadSourceForm = ({ accounts, onCreated }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [name, setName] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [pages, setPages] = useState<MetaPageSummary[]>([]);
  const [pageId, setPageId] = useState('');
  const [forms, setForms] = useState<MetaLeadFormSummary[]>([]);
  const [formId, setFormId] = useState(ALL_FORMS);
  const [whatsappAccountId, setWhatsappAccountId] = useState('');
  const [defaultCountryCode, setDefaultCountryCode] = useState('91');
  const [aiContextEnabled, setAiContextEnabled] = useState(false);
  const [importExisting, setImportExisting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedAccountId = whatsappAccountId || (accounts[0]?.id ?? '');
  const selectedPage = pages.find((page) => page.id === pageId) ?? null;
  const selectedForm = forms.find((form) => form.id === formId) ?? null;
  const isComplete = name.trim() !== '' && tested && pageId !== '' && selectedAccountId !== '';

  const loadForms = async (nextPageId: string) => {
    setPageId(nextPageId);
    setFormId(ALL_FORMS);
    setForms([]);

    if (nextPageId === '') {
      return;
    }

    try {
      const payload = await authedRequest((token) =>
        listMetaLeadForms({ token, accessToken: accessToken.trim(), pageId: nextPageId }),
      );

      setForms(payload.data ?? []);
    } catch (formsError: unknown) {
      // Not fatal: the source can still be saved as "every form on this page".
      setError(errorMessage(formsError, 'Could not list the forms on that page.'));
    }
  };

  const handleTest = async () => {
    if (testing || accessToken.trim() === '') {
      return;
    }

    setTesting(true);
    setError(null);

    try {
      const payload = await authedRequest((token) =>
        testMetaLeadSourceConnection({ token, accessToken: accessToken.trim() }),
      );

      const foundPages = payload.data?.pages ?? [];

      setPages(foundPages);
      setTested(true);

      // One page is the normal case for a Page access token — select it and fetch its forms
      // rather than making the admin choose from a list of one.
      if (foundPages.length === 1 && foundPages[0]) {
        await loadForms(foundPages[0].id);
      }
    } catch (testError: unknown) {
      setTested(false);
      setPages([]);
      setError(errorMessage(testError, 'Meta rejected that token.'));
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !isComplete) {
      return;
    }

    setSaving(true);
    setError(null);

    try {
      await authedRequest((token) =>
        createMetaLeadSource({
          token,
          name: name.trim(),
          accessToken: accessToken.trim(),
          pageId,
          pageName: selectedPage?.name ?? null,
          formId: formId === ALL_FORMS ? null : formId,
          formName: formId === ALL_FORMS ? null : (selectedForm?.name ?? null),
          whatsappAccountId: selectedAccountId,
          defaultCountryCode: defaultCountryCode.trim(),
          aiContextEnabled,
          importExisting,
        }),
      );

      setName('');
      setAccessToken('');
      setPages([]);
      setPageId('');
      setForms([]);
      setFormId(ALL_FORMS);
      setTested(false);
      setAiContextEnabled(false);
      setImportExisting(false);
      onCreated?.();
    } catch (submitError: unknown) {
      setError(errorMessage(submitError, 'Unable to connect the Meta form.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} aria-label="Connect a Meta lead form" className="max-w-168">
      <h3 className="text-dense font-semibold text-fg">Connect Meta Lead Ads</h3>

      <div className="mt-3 grid gap-4">
        <Field label="Name" htmlFor="meta-source-name">
          <Input
            id="meta-source-name"
            required
            placeholder="Meta wedding leads"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>

        <Field
          label="Page access token"
          htmlFor="meta-source-token"
          hint={
            <>
              The token is stored encrypted and is never shown again. It needs the{' '}
              <code className="font-code text-fg-muted">leads_retrieval</code>,{' '}
              <code className="font-code text-fg-muted">pages_show_list</code> and{' '}
              <code className="font-code text-fg-muted">pages_read_engagement</code> permissions.
            </>
          }
        >
          <div className="flex gap-2">
            <Input
              id="meta-source-token"
              required
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="Paste the Page access token"
              value={accessToken}
              onChange={(event) => {
                setAccessToken(event.target.value);
                setTested(false);
              }}
              className="min-w-0 flex-1"
            />
            <Button
              onClick={handleTest}
              disabled={testing || accessToken.trim() === ''}
              loading={testing}
              className={TOUCH}
            >
              {testing ? 'Testing…' : 'Test connection'}
            </Button>
          </div>
        </Field>

        {tested ? (
          <Notice tone="positive" role="status">
            Token accepted — {pages.length} page{pages.length === 1 ? '' : 's'} available.
          </Notice>
        ) : null}

        {tested ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Facebook page" htmlFor="meta-source-page">
              <Select
                id="meta-source-page"
                value={pageId}
                onChange={(event) => {
                  void loadForms(event.target.value);
                }}
              >
                <option value="">Choose a page…</option>
                {pages.map((page) => (
                  <option key={page.id} value={page.id}>
                    {page.name ?? page.id}
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="Lead form" htmlFor="meta-source-form">
              <Select
                id="meta-source-form"
                value={formId}
                onChange={(event) => setFormId(event.target.value)}
              >
                <option value={ALL_FORMS}>Every form on this page</option>
                {forms.map((form) => (
                  <option key={form.id} value={form.id}>
                    {form.name ?? form.id}
                    {form.status && form.status !== 'ACTIVE' ? ` (${form.status.toLowerCase()})` : ''}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-[1fr_calc(var(--spacing)*32)]">
          <Field label="WhatsApp number for new leads" htmlFor="meta-source-account">
            <Select
              id="meta-source-account"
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

          <Field label="Country code" htmlFor="meta-source-country">
            <Input
              id="meta-source-country"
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
            label="Import every lead the form has ever collected."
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
        {saving ? 'Connecting…' : 'Connect Meta form'}
      </Button>
    </form>
  );
};

export default AddMetaLeadSourceForm;
