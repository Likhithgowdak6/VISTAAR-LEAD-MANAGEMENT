import { type FormEvent, useState } from 'react';
import { listAccounts } from '../../api/endpoints';
import { readWebsiteForm, saveWebsiteForm, shareUrl, type WebsiteForm } from '../../api/venue';
import { useAuth } from '../../auth/AuthContext';
import { type WhatsAppAccount } from '../../types';
import { errorMessage } from '../types';
import { alert, field, muted, panel, primary } from './styles';

export default function WebsiteEnquirySettings() {
  const { authedRequest } = useAuth();
  const [form, setForm] = useState<WebsiteForm>();
  const [accounts, setAccounts] = useState<WhatsAppAccount[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [source, setSource] = useState('');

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

  return <details className={panel} onToggle={(event) => {
    if (event.currentTarget.open && !form && !busy) void load();
  }}>
    <summary className="cursor-pointer font-semibold">Website enquiry form</summary>
    {error && <p className={alert} role="alert">{error}</p>}
    {!form && <button className={primary} type="button" onClick={() => void load()} disabled={busy}>
      {busy ? 'Loading…' : 'Load enquiry form settings'}
    </button>}
    {form && <form className="space-y-3" onSubmit={save}>
      <p className={muted}>Website enquiries create leads under the selected WhatsApp account.</p>
      <label className="block text-sm">Receiving WhatsApp account
        <select key={form.accountId} name="accountId" className={field} defaultValue={form.accountId ?? ''}>
          <option value="">Choose an account</option>
          {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input name="enabled" type="checkbox" defaultChecked={form.enabled} /> Publish the enquiry form
      </label>
      <button className={primary} disabled={busy}>{busy ? 'Saving…' : 'Save form settings'}</button>
      {saved && <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">Form settings saved.</p>}
    </form>}
    {url && <div className="space-y-2">
      <label className="block text-sm">Source label (optional)
        <input className={field} value={source} maxLength={120} placeholder="Wedding landing page"
          onChange={(event) => setSource(event.target.value.replace(/[^\p{L}\p{N}_. -]/gu, ''))} />
      </label>
      <label className="block text-sm">Share link<input className={field} value={url} readOnly onFocus={(event) => event.currentTarget.select()} /></label>
      <a href={url} target="_blank" rel="noreferrer" className="text-sm font-medium text-blue-600 dark:text-blue-400">Preview form</a>
      <label className="block text-sm">Website embed code<textarea className={field} readOnly value={embed} rows={3} onFocus={(event) => event.currentTarget.select()} /></label>
    </div>}
  </details>;
}
