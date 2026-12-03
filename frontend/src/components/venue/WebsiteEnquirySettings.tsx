import { type FormEvent, useId, useState } from 'react';
import { listAccounts } from '../../api/endpoints';
import { readWebsiteForm, saveWebsiteForm, shareUrl, type WebsiteForm } from '../../api/venue';
import { useAuth } from '../../auth/AuthContext';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, ErrorState, Input, Select, Textarea } from '../../crm/ui/primitives';
import {
  DisclosurePanel, NATIVE_CHECK, PAD, PanelFooter, SELECT_TOUCH, SettingRow, StatusLine, TOUCH,
} from '../../crm/settings/parts';
import { type WhatsAppAccount } from '../../types';
import { errorMessage } from '../types';

export default function WebsiteEnquirySettings() {
  const { authedRequest } = useAuth();
  const [form, setForm] = useState<WebsiteForm>();
  const [accounts, setAccounts] = useState<WhatsAppAccount[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [source, setSource] = useState('');
  const ids = { account: useId(), enabled: useId(), source: useId(), share: useId(), embed: useId() };

  async function load() {
    setBusy(true);
    setError('');
    try {
      const [configuration, list] = await Promise.all([
        authedRequest(readWebsiteForm),
        authedRequest((token) => listAccounts({ token })),
      ]);
      setForm(configuration.data);
      setAccounts((list.data ?? []).filter((account) => account.status !== 'removed'));
    } catch (err) {
      setError(errorMessage(err, 'Could not load the website form.'));
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setSaved(false);
    setError('');
    try {
      const response = await authedRequest((token) => saveWebsiteForm(token, {
        accountId: String(values.get('accountId') ?? '') || null,
        enabled: values.get('enabled') === 'on',
      }));
      setForm(response.data);
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err, 'Could not save the website form.'));
    } finally {
      setBusy(false);
    }
  }

  const query = new URLSearchParams({ form: form?.id ?? '' });
  if (source) query.set('source', source.trim());
  const url = form?.enabled && form.id ? shareUrl('/enquire?' + query) : '';
  const embed = '<iframe src="' + url.replaceAll('&', '&amp;') +
    '" title="Event enquiry" width="100%" height="780" style="border:0" loading="lazy"></iframe>';

  return <DisclosurePanel icon="globe" title="Website enquiry form"
    description="A public form on your website that creates leads in this workspace."
    onToggle={(event) => {
      if (event.currentTarget.open && !form && !busy) void load();
    }}>
    {!form && <div className={cx('space-y-3 py-4', PAD)}>
      {error && <ErrorState message={error} />}
      <Button type="button" variant="secondary" icon="refresh" onClick={() => void load()} loading={busy} className={TOUCH}>
        {busy ? 'Loading…' : 'Load enquiry form settings'}
      </Button>
    </div>}
    {form && <form onSubmit={save}>
      <div className="divide-y divide-line">
        <SettingRow label="Receiving WhatsApp account" htmlFor={ids.account}
          hint="Website enquiries create leads under the selected WhatsApp account.">
          <Select key={form.accountId} id={ids.account} name="accountId" defaultValue={form.accountId ?? ''} className={SELECT_TOUCH}>
            <option value="">Choose an account</option>
            {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
          </Select>
        </SettingRow>
        <SettingRow label="Publish">
          <label className="flex min-h-8 cursor-pointer items-center gap-2.5 text-dense text-fg max-sm:min-h-10">
            <input id={ids.enabled} name="enabled" type="checkbox" defaultChecked={form.enabled} className={NATIVE_CHECK} />
            Publish the enquiry form
          </label>
        </SettingRow>
      </div>
      <PanelFooter status={
        error ? <StatusLine tone="negative" role="alert">{error}</StatusLine>
          : saved ? <StatusLine tone="positive" role="status">Form settings saved.</StatusLine>
            : null
      }>
        <Button type="submit" variant="primary" loading={busy} className={TOUCH}>{busy ? 'Saving…' : 'Save form settings'}</Button>
      </PanelFooter>
    </form>}
    {url && <div className="divide-y divide-line border-t border-line">
      <SettingRow label="Source label (optional)" htmlFor={ids.source}
        hint="Added to the link, so you can tell which page an enquiry came from.">
        <Input id={ids.source} value={source} maxLength={120} placeholder="Wedding landing page" className={TOUCH}
          onChange={(event) => setSource(event.target.value.replace(/[^\p{L}\p{N}_. -]/gu, ''))} />
      </SettingRow>
      <SettingRow label="Share link" htmlFor={ids.share}
        hint={<a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
          Preview form<Icon name="arrowUpRight" size={13} />
        </a>}>
        <Input id={ids.share} value={url} readOnly onFocus={(event) => event.currentTarget.select()} className={cx('font-code', TOUCH)} />
      </SettingRow>
      <SettingRow label="Website embed code" htmlFor={ids.embed}>
        <Textarea id={ids.embed} readOnly value={embed} rows={3} onFocus={(event) => event.currentTarget.select()} className="font-code text-meta" />
      </SettingRow>
    </div>}
  </DisclosurePanel>;
}
