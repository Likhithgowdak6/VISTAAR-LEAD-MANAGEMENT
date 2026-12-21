/**
 * Platform admin -> AI usage & credits -> Pricing & packs.
 *
 * Two LIVE price lists and one cost list, kept on separate cards because they must never be
 * confused:
 *   - the credit rate card: credits per customer-facing AI action (what customers are charged);
 *   - credit packs: credits for rupees (what customers can buy);
 *   - provider token rates: what OpenAI / Anthropic / OpenRouter charge Vistaar. Used only for
 *     cost estimates and the calculator; it never changes a price or a balance.
 *
 * The rate card and packs save together as one revision. If another operator saved since this
 * page loaded, the save is refused rather than silently overwriting theirs.
 */
import { type FormEvent, useEffect, useState } from 'react';

import {
  addProviderRate,
  type AiPack,
  formatMoney,
  formatRupees,
  getPricingConfig,
  getProviderRates,
  PROVIDER_LABELS,
  savePricingConfig,
} from '../../api/aiCredits';
import { ApiError } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { errorMessage } from '../types';
import { AiTabs, DataTable } from './aiParts';
import { btnGhost, btnPrimary, btnSecondary, cx, formatDate, formatDateTime, headingText, inputBase, labelText, mutedText, useLoad } from './kit';
import { ErrorState, LoadingRows, Notice, Pill, Section } from './ui';

interface PackDraft { id: string; label: string; credits: string; rupees: string; active: boolean }

const toDraft = (pack: AiPack): PackDraft => ({
  id: pack.id, label: pack.label, credits: String(pack.credits), rupees: (pack.pricePaise / 100).toFixed(pack.pricePaise % 100 ? 2 : 0), active: pack.active,
});

export default function AiPricingView() {
  const { authedRequest } = useAuth();
  const config = useLoad((token) => getPricingConfig(token), ['config']);
  const [rates, setRates] = useState<Record<string, string>>({});
  const [packs, setPacks] = useState<PackDraft[]>([]);
  const [revision, setRevision] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ tone: 'good' | 'danger' | 'warn'; text: string } | null>(null);

  // A fresh copy from the server resets the form; edits are local until saved.
  const data = config.data;
  useEffect(() => {
    if (!data) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRates(Object.fromEntries(data.rates.map((rate) => [rate.feature, String(rate.credits)])));
    setPacks(data.packs.map(toDraft));
    setRevision(data.revision);
  }, [data]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (revision === null || busy) return;
    const cleanRates: Record<string, number> = {};
    for (const [feature, value] of Object.entries(rates)) {
      const number = Number(value);
      if (value.trim() === '' || !Number.isInteger(number) || number < 0 || number > 1000) {
        setStatus({ tone: 'danger', text: 'Every action needs a whole number of credits from 0 to 1,000.' });
        return;
      }
      cleanRates[feature] = number;
    }
    const cleanPacks: AiPack[] = [];
    for (const pack of data?.purchasesEnabled ? packs : []) {
      const credits = Number(pack.credits);
      const paise = Math.round(Number(pack.rupees) * 100);
      if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(pack.id)) {
        setStatus({ tone: 'danger', text: `Pack id "${pack.id}" must be 2-32 lowercase letters, digits, hyphens or underscores.` });
        return;
      }
      if (!Number.isInteger(credits) || credits < 1 || !Number.isFinite(paise) || paise < 100) {
        setStatus({ tone: 'danger', text: `Pack "${pack.label || pack.id}" needs at least 1 credit and a price of at least ₹1.` });
        return;
      }
      cleanPacks.push({ id: pack.id, label: pack.label.trim() || `${credits} credits`, credits, pricePaise: paise, active: pack.active });
    }
    setBusy(true);
    setStatus(null);
    try {
      // While purchases are off the server refuses pack changes, so only the rate card is sent.
      await authedRequest((token) => savePricingConfig(token, data?.purchasesEnabled
        ? { expectedRevision: revision, rates: cleanRates, packs: cleanPacks }
        : { expectedRevision: revision, rates: cleanRates }));
      setStatus({ tone: 'good', text: 'Saved. New prices apply to AI actions that start from now; actions already running keep the price they started with.' });
      config.reload();
    } catch (failure) {
      setStatus(failure instanceof ApiError && failure.code === 'AI_CONFIG_CONFLICT'
        ? { tone: 'warn', text: 'Another operator changed pricing since you opened this page. Reload to see theirs, then apply your change again.' }
        : { tone: 'danger', text: errorMessage(failure, 'Could not save pricing.') });
    } finally {
      setBusy(false);
    }
  };

  const updatePack = (index: number, change: Partial<PackDraft>) =>
    setPacks((current) => current.map((pack, at) => (at === index ? { ...pack, ...change } : pack)));

  return (
    <div>
      <h1 className={cx('mb-1 text-xl font-semibold', headingText)}>AI usage &amp; credits</h1>
      <p className={cx('mb-3 max-w-3xl', mutedText)}>
        What customers are charged{data?.purchasesEnabled ? ', and what they can buy' : ' in credits'}. Changes here are live and audited.
      </p>
      <AiTabs />

      {config.error ? <ErrorState message={config.error} onRetry={config.reload} /> : null}
      {!data ? <LoadingRows rows={6} /> : (
        <form onSubmit={(event) => void save(event)} className="grid gap-4">
          <Section title="Credit rate card"
            description="Credits per customer-facing AI action. One action is charged once, however many model calls it makes; a failed action is not charged.">
            <DataTable caption="Credit rate card" rows={data.rates} rowKey={(row) => row.feature} empty="" minWidth={720}
              columns={[
                { label: 'Action', align: 'left', className: 'whitespace-normal', render: (row) => (
                  <span><span className={cx('font-semibold', headingText)}>{row.label}</span>
                    <span className="block max-w-md text-xs text-slate-600 dark:text-slate-400">{row.description}</span></span>
                ) },
                { label: 'Started by', align: 'left', render: (row) => (row.trigger === 'automation' ? 'Automation' : 'A person') },
                { label: 'Model calls', align: 'left', render: (row) => row.calls },
                { label: 'Default', render: (row) => row.defaultCredits },
                { label: 'Credits', render: (row) => (
                  <input aria-label={`Credits for ${row.label}`} inputMode="numeric" className={cx(inputBase, 'w-20 text-right')}
                    value={rates[row.feature] ?? ''} onChange={(event) => setRates((current) => ({ ...current, [row.feature]: event.target.value.replace(/[^0-9]/g, '') }))} />
                ) },
              ]} />
          </Section>

          {data.purchasesEnabled ? <Section title="Credit packs"
            description={data.topupsConfigured
              ? 'What a workspace can buy through Razorpay. Prices are set here and never taken from the browser.'
              : 'Razorpay is not configured for credit purchases on this server, so packs are not offered yet even if listed here.'}
            actions={<button type="button" className={btnSecondary} onClick={() => setPacks((current) => [...current, { id: `pack-${current.length + 1}`, label: '', credits: '', rupees: '', active: true }])}>Add pack</button>}>
            {packs.length === 0 ? (
              <p className={mutedText}>No packs. Workspaces see “No credit packs are on sale yet” and can still connect their own API key.</p>
            ) : (
              <div className="grid gap-2">
                {packs.map((pack, index) => {
                  const credits = Number(pack.credits);
                  const paise = Math.round(Number(pack.rupees) * 100);
                  const perCredit = credits > 0 && paise > 0 ? formatRupees(Math.round(paise / credits)) : '—';
                  return (
                    <fieldset key={index} className="grid grid-cols-2 items-end gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800 sm:grid-cols-[8rem_minmax(0,1fr)_7rem_8rem_auto_auto]">
                      <legend className="sr-only">Pack {index + 1}</legend>
                      <label className="space-y-1"><span className={labelText}>Id</span>
                        <input className={inputBase} value={pack.id} onChange={(event) => updatePack(index, { id: event.target.value.toLowerCase() })} /></label>
                      <label className="space-y-1"><span className={labelText}>Label</span>
                        <input className={inputBase} value={pack.label} placeholder={`${pack.credits || 'N'} credits`} onChange={(event) => updatePack(index, { label: event.target.value })} /></label>
                      <label className="space-y-1"><span className={labelText}>Credits</span>
                        <input className={cx(inputBase, 'text-right')} inputMode="numeric" value={pack.credits} onChange={(event) => updatePack(index, { credits: event.target.value.replace(/[^0-9]/g, '') })} /></label>
                      <label className="space-y-1"><span className={labelText}>Price (₹)</span>
                        <input className={cx(inputBase, 'text-right')} inputMode="decimal" value={pack.rupees} onChange={(event) => updatePack(index, { rupees: event.target.value.replace(/[^0-9.]/g, '') })} /></label>
                      <label className="inline-flex min-h-[2.5rem] items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
                        <input type="checkbox" className="h-4 w-4 accent-blue-700" checked={pack.active} onChange={(event) => updatePack(index, { active: event.target.checked })} />
                        On sale
                      </label>
                      <div className="flex items-center gap-2 justify-self-end">
                        <span className="text-xs tabular-nums text-slate-600 dark:text-slate-400">{perCredit}/credit</span>
                        <button type="button" className={btnGhost} onClick={() => setPacks((current) => current.filter((_, at) => at !== index))}>Remove</button>
                      </div>
                    </fieldset>
                  );
                })}
              </div>
            )}
          </Section> : (
            <Section title="Credit packs" description="Credit purchases are switched off on this server (the free-credits pilot).">
              <p className={mutedText}>
                Workspaces get their free credits and can connect their own API key. Nothing is sold, so there are no
                packs to manage. Purchases stay off until AI_CREDIT_PURCHASES_ENABLED is turned on in a later release.
              </p>
            </Section>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className={mutedText}>
              Revision {data.revision}{data.updatedAt ? `, saved ${formatDateTime(data.updatedAt)}` : ' (defaults, never saved)'}.
              New workspaces get {data.welcomeCredits ?? '—'} welcome credits (server setting AI_WELCOME_CREDITS).
            </p>
            <div className="flex gap-2">
              <button type="button" className={btnSecondary} onClick={() => { setStatus(null); config.reload(); }}>Discard changes</button>
              <button type="submit" className={btnPrimary} disabled={busy}>{busy ? 'Saving…' : 'Save pricing'}</button>
            </div>
          </div>
          {status ? <Notice tone={status.tone === 'good' ? 'good' : status.tone === 'warn' ? 'warn' : 'danger'}>{status.text}</Notice> : null}
        </form>
      )}

      <div className="mt-4"><ProviderRates /></div>
    </div>
  );
}

const today = () => new Date().toISOString().slice(0, 10);

function ProviderRates() {
  const { authedRequest } = useAuth();
  const list = useLoad((token) => getProviderRates(token), ['provider-rates']);
  const [form, setForm] = useState({ provider: 'openai', model: '', currency: 'USD', effectiveFrom: today(), inputPerMTok: '', outputPerMTok: '', cachedInputPerMTok: '', cacheWritePerMTok: '', source: '' });
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ tone: 'good' | 'danger'; text: string } | null>(null);
  const data = list.data;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setStatus(null);
    const optional = (value: string) => (value.trim() === '' ? null : Number(value));
    try {
      await authedRequest((token) => addProviderRate(token, {
        provider: form.provider, model: form.model.trim(), currency: form.currency as 'USD' | 'INR', effectiveFrom: form.effectiveFrom,
        inputPerMTok: Number(form.inputPerMTok), outputPerMTok: Number(form.outputPerMTok),
        cachedInputPerMTok: optional(form.cachedInputPerMTok), cacheWritePerMTok: optional(form.cacheWritePerMTok), source: form.source.trim(),
      }));
      setStatus({ tone: 'good', text: 'Rate added. It applies to usage from its effective date; earlier usage keeps the rate in force then.' });
      setForm((current) => ({ ...current, inputPerMTok: '', outputPerMTok: '', cachedInputPerMTok: '', cacheWritePerMTok: '', source: '' }));
      list.reload();
    } catch (failure) {
      setStatus({ tone: 'danger', text: errorMessage(failure, 'Could not add the rate.') });
    } finally {
      setBusy(false);
    }
  };

  const field = (key: keyof typeof form) => ({
    value: form[key],
    onChange: (event: { target: { value: string } }) => setForm((current) => ({ ...current, [key]: event.target.value })),
  });

  return (
    <Section title="Provider token rates"
      description="What each provider charges Aiware Os per million tokens. Used for cost estimates and the calculator only - never for customer prices or balances.">
      {data ? (
        <p className={cx('mb-3', mutedText)}>
          Aiware Credits currently run on <code className="text-xs">{data.managed.provider}/{data.managed.model}</code>.
          Customer keys default to {data.defaults.map((entry) => `${PROVIDER_LABELS[entry.provider] ?? entry.provider} ${entry.model}`).join(', ')}.
        </p>
      ) : null}
      {list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : null}
      {!data ? <LoadingRows rows={2} /> : (
        <DataTable caption="Provider token rates" rows={data.rates} rowKey={(row) => row.id} minWidth={820}
          empty="No provider rates yet. Until one exists for a model, its cost shows as unavailable."
          columns={[
            { label: 'Provider', align: 'left', render: (row) => PROVIDER_LABELS[row.provider] ?? row.provider },
            { label: 'Model', align: 'left', render: (row) => <code className="text-xs">{row.model}</code> },
            { label: 'From', align: 'left', render: (row) => formatDate(row.effectiveFrom) },
            { label: 'Input / M', render: (row) => (row.inputPerMTok === null ? '—' : formatMoney(row.inputPerMTok, row.currency)) },
            { label: 'Output / M', render: (row) => (row.outputPerMTok === null ? '—' : formatMoney(row.outputPerMTok, row.currency)) },
            { label: 'Cached in / M', render: (row) => (row.cachedInputPerMTok === null ? '—' : formatMoney(row.cachedInputPerMTok, row.currency)) },
            { label: 'Cache write / M', render: (row) => (row.cacheWritePerMTok === null ? '—' : formatMoney(row.cacheWritePerMTok, row.currency)) },
            { label: 'Source', align: 'left', render: (row) => (row.source ? <span className="block max-w-[14rem] truncate" title={row.source}>{row.source}</span> : '—') },
          ]} />
      )}

      <form onSubmit={(event) => void submit(event)} className="mt-4 grid gap-3 border-t border-slate-200 pt-4 dark:border-slate-800">
        <h3 className={cx('text-sm font-semibold', headingText)}>Add a rate <Pill tone="neutral">does not change customer prices</Pill></h3>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <label className="space-y-1"><span className={labelText}>Provider</span>
            <select className={inputBase} {...field('provider')}>
              {(data?.providers ?? ['openai', 'anthropic', 'openrouter']).map((provider) => <option key={provider} value={provider}>{PROVIDER_LABELS[provider] ?? provider}</option>)}
            </select></label>
          <label className="col-span-2 space-y-1 sm:col-span-1"><span className={labelText}>Model id</span>
            <input className={inputBase} required placeholder="e.g. gpt-4.1-mini" {...field('model')} /></label>
          <label className="space-y-1"><span className={labelText}>Currency</span>
            <select className={inputBase} {...field('currency')}><option value="USD">USD</option><option value="INR">INR</option></select></label>
          <label className="space-y-1"><span className={labelText}>Effective from</span>
            <input type="date" className={inputBase} required {...field('effectiveFrom')} /></label>
          <label className="space-y-1"><span className={labelText}>Input per 1M tokens</span>
            <input className={inputBase} inputMode="decimal" required {...field('inputPerMTok')} /></label>
          <label className="space-y-1"><span className={labelText}>Output per 1M tokens</span>
            <input className={inputBase} inputMode="decimal" required {...field('outputPerMTok')} /></label>
          <label className="space-y-1"><span className={labelText}>Cached input per 1M (optional)</span>
            <input className={inputBase} inputMode="decimal" {...field('cachedInputPerMTok')} /></label>
          <label className="space-y-1"><span className={labelText}>Cache write per 1M (optional)</span>
            <input className={inputBase} inputMode="decimal" {...field('cacheWritePerMTok')} /></label>
          <label className="col-span-2 space-y-1 sm:col-span-4"><span className={labelText}>Source (optional)</span>
            <input className={inputBase} placeholder="Where these figures come from, e.g. the provider's pricing page on a date" {...field('source')} /></label>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3">
          {status ? <div className="mr-auto"><Notice tone={status.tone}>{status.text}</Notice></div> : null}
          <button type="submit" className={btnPrimary} disabled={busy}>{busy ? 'Adding…' : 'Add rate'}</button>
        </div>
      </form>
    </Section>
  );
}
