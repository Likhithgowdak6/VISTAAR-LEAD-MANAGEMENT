/**
 * Settings -> AI: how this workspace pays for AI, and with what.
 *
 * TWO MODES, ONE ACTIVE. "Vistaar Credits" runs on Vistaar's AI and spends credits; "My API Key"
 * runs on the workspace's own OpenAI, Anthropic or OpenRouter key and spends none. The balance is
 * kept either way, so switching back finds it where it was. The model is the server's choice per
 * provider and is shown, not chosen.
 *
 * THE KEY GOES ONE WAY. It is typed here, sent once to be tested and stored encrypted, and the
 * field is cleared whatever happens. Nothing returns it: the panel shows the provider and the
 * last four characters. A replacement that fails its test leaves the working key in place.
 *
 * Every control here is a request the server checks again (settings.manage, an active key before
 * switching, a pack price it sets itself); the disabled states only explain the refusal early.
 */
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react';

import {
  type AiLedgerRow,
  type AiMode,
  type AiOrder,
  type AiPack,
  type AiProvider,
  canBuyCredits,
  createAiOrder,
  formatCredits,
  formatRupees,
  getAiLedger,
  listAiOrders,
  newRequestId,
  removeProviderKey,
  saveProviderKey,
  setAiMode,
  setAutomationLimit,
  syncAiOrder,
  testProviderKey,
} from '../../api/aiCredits';
import { useAuth } from '../../auth/AuthContext';
import { cx } from '../../crm/ui/cx';
import { Button, Input, Pill, Select } from '../../crm/ui/primitives';
import {
  Callout, DisclosurePanel, PAD, PanelFooter, SELECT_TOUCH, SettingRow, SettingsPanel, SettingsSkeleton, StatusLine, TOUCH,
} from '../../crm/settings/parts';
import { useAiCredits } from '../../lib/ai-credits';
import { errorMessage } from '../types';

const PROVIDERS: { value: AiProvider; label: string; hint: string }[] = [
  { value: 'openai', label: 'OpenAI', hint: 'Starts with sk-' },
  { value: 'anthropic', label: 'Anthropic', hint: 'Starts with sk-ant-' },
  { value: 'openrouter', label: 'OpenRouter', hint: 'Starts with sk-or-' },
];

const DATE_TIME = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const when = (value: string | null | undefined) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : DATE_TIME.format(date);
};

const ORDER_STATUS: Record<string, { label: string; tone: 'positive' | 'caution' | 'neutral' | 'negative' }> = {
  paid: { label: 'Paid', tone: 'positive' },
  pending: { label: 'Waiting for payment', tone: 'caution' },
  creating: { label: 'Starting', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'negative' },
};

// ---------------------------------------------------------------------------------------------
// Mode
// ---------------------------------------------------------------------------------------------

const ModeChoice = ({ mode, current, title, body, disabled, disabledHint, onPick, busy }: {
  mode: AiMode; current: AiMode; title: string; body: string; disabled?: boolean; disabledHint?: string;
  onPick: (mode: AiMode) => void; busy: boolean;
}) => {
  const on = mode === current;
  return (
    <label className={cx(
      'relative flex min-w-0 cursor-pointer gap-3 rounded-card border px-3.5 py-3 transition-[border-color,background-color] duration-150',
      on ? 'border-brand-solid bg-brand-soft/40' : 'border-line bg-surface hover:bg-surface-hover',
      (disabled || busy) && !on ? 'cursor-not-allowed opacity-60 hover:bg-surface' : null,
    )}>
      <input type="radio" name="ai-mode" value={mode} checked={on} disabled={(disabled || busy) && !on}
        onChange={() => onPick(mode)} className="mt-0.5 h-4 w-4 shrink-0 accent-brand-solid" />
      <span className="min-w-0">
        <span className="block text-dense font-medium text-fg">{title}</span>
        <span className="mt-0.5 block text-meta text-fg-muted">{body}</span>
        {disabled && !on && disabledHint ? <span className="mt-1 block text-meta text-caution">{disabledHint}</span> : null}
      </span>
    </label>
  );
};

// ---------------------------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------------------------

export default function AiCreditsPanel() {
  const { authedRequest } = useAuth();
  const { summary, apply, reload } = useAiCredits();
  const [modeBusy, setModeBusy] = useState(false);
  const [modeError, setModeError] = useState<string | null>(null);
  const [modeSaved, setModeSaved] = useState<string | null>(null);

  const changeMode = async (mode: AiMode) => {
    if (!summary || mode === summary.mode || modeBusy) return;
    setModeBusy(true);
    setModeError(null);
    setModeSaved(null);
    try {
      const result = await authedRequest((token) => setAiMode(token, mode));
      if (result.data) apply(result.data);
      setModeSaved(mode === 'byok'
        ? 'AI now runs on your own key. Work already queued uses whichever mode is set when it runs.'
        : 'AI now runs on Aiware Credits.');
    } catch (failure) {
      setModeError(errorMessage(failure, 'Could not change how AI is paid for.'));
    } finally {
      setModeBusy(false);
    }
  };

  if (!summary) {
    return (
      <SettingsPanel id="settings-ai" title="AI credits">
        <SettingsSkeleton label="Loading AI credits…" rows={2} />
      </SettingsPanel>
    );
  }

  const keyReady = summary.key?.status === 'active';

  return (
    <div className="grid gap-5">
      <SettingsPanel id="settings-ai" title="AI credits"
        description="Choose how this workspace pays for AI. One mode is active at a time, and your credit balance is kept when you switch.">
        <div className={cx('grid gap-3 py-4 sm:grid-cols-2', PAD)} role="radiogroup" aria-label="How AI is paid for">
          <ModeChoice mode="managed" current={summary.mode} busy={modeBusy} onPick={changeMode}
            title="Aiware Credits"
            body="Runs on Aiware Os's AI. Each AI action spends credits at the rates below." />
          <ModeChoice mode="byok" current={summary.mode} busy={modeBusy} onPick={changeMode}
            disabled={!keyReady} disabledHint="Connect and test a key below first."
            title="My API Key"
            body="Runs on your own OpenAI, Anthropic or OpenRouter key and spends no credits. Your provider bills you directly." />
        </div>

        {!summary.metered ? (
          <div className={cx('pb-4', PAD)}>
            <Callout tone="neutral" title="This workspace is not on credits yet">
              It was set up before AI credits, so Aiware Os AI runs without spending any. Aiware Os will tell you before that changes.
            </Callout>
          </div>
        ) : null}

        {summary.metered ? <Balance /> : null}

        {(modeError || modeSaved) ? (
          <PanelFooter status={modeError
            ? <StatusLine tone="negative" role="alert">{modeError}</StatusLine>
            : <StatusLine tone="positive" role="status">{modeSaved}</StatusLine>} />
        ) : null}
      </SettingsPanel>

      {/* The free pilot sells nothing: no Buy credits panel, no checkout, while purchases are off. */}
      {canBuyCredits(summary) ? <BuyCredits /> : null}

      <ApiKeyPanel onChanged={reload} />

      {summary.metered ? <AutomationLimit /> : null}

      <RateCard />

      {summary.metered ? <CreditHistory /> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Balance
// ---------------------------------------------------------------------------------------------

function Balance() {
  const { summary } = useAiCredits();
  if (!summary) return null;
  const { balance } = summary;
  const buy = canBuyCredits(summary);
  return (
    <div className={cx('grid gap-3 border-t border-line py-4', PAD)}>
      <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
        <div>
          <p className="text-meta text-fg-muted">Balance</p>
          <p className="tnum mt-0.5 text-title font-semibold text-fg" data-testid="ai-balance">{formatCredits(balance.total)}</p>
        </div>
        {buy || balance.purchased !== 0 ? (
          <dl className="flex flex-wrap gap-x-6 gap-y-1 pb-1 text-dense">
            <div className="flex gap-1.5"><dt className="text-fg-muted">Free</dt><dd className="tnum font-medium text-fg">{balance.free}</dd></div>
            <div className="flex gap-1.5"><dt className="text-fg-muted">Purchased</dt><dd className="tnum font-medium text-fg">{balance.purchased}</dd></div>
          </dl>
        ) : (
          <p className="pb-1 text-dense text-fg-muted">Free credits from Aiware Os</p>
        )}
      </div>
      <p className="max-w-[75ch] text-meta text-fg-muted">
        {buy ? 'Free credits are spent first. ' : null}Credits are held when an AI action starts and charged once it finishes;
        if the AI fails, the hold is given back.{buy ? ' Purchased credits do not expire.' : ' When they run out, connect your own API key to keep using AI. Your remaining credits are kept if you switch.'}
      </p>
      {summary.mode === 'byok' ? (
        <StatusLine tone="neutral">Your own key is active, so nothing is being spent from this balance.</StatusLine>
      ) : summary.lowBalance ? (
        <Callout tone="caution" title={`Low balance: ${formatCredits(balance.total)} left`}>
          AI that uses Aiware Credits pauses at zero.{buy ? null : ' Connect your own API key below to keep using AI.'}{' '}
          Writing and sending messages yourself always keeps working.
        </Callout>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Buying credits
// ---------------------------------------------------------------------------------------------

function BuyCredits() {
  const { authedRequest } = useAuth();
  const { summary, reload } = useAiCredits();
  const [orders, setOrders] = useState<AiOrder[] | null>(null);
  const [buying, setBuying] = useState<string | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One id per pack per visit: a double click or a retry is the same order, not a second one.
  const attempt = useRef<Record<string, string>>({});

  const loadOrders = useCallback(async () => {
    try {
      const result = await authedRequest((token) => listAiOrders(token));
      setOrders(result.data ?? []);
    } catch {
      setOrders([]);
    }
  }, [authedRequest]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadOrders();
  }, [loadOrders]);

  if (!summary) return null;

  const buy = async (pack: AiPack) => {
    if (buying) return;
    setBuying(pack.id);
    setError(null);
    attempt.current[pack.id] ??= newRequestId('aic');
    try {
      const result = await authedRequest((token) => createAiOrder(token, pack.id, attempt.current[pack.id]));
      const url = result.data?.paymentUrl;
      if (!url) throw new Error('Razorpay did not return a payment page. Please try again.');
      delete attempt.current[pack.id];
      window.location.assign(url);
    } catch (failure) {
      setError(errorMessage(failure, 'Could not start the payment.'));
      setBuying(null);
    }
  };

  const check = async (order: AiOrder) => {
    setChecking(order.id);
    setError(null);
    try {
      await authedRequest((token) => syncAiOrder(token, order.id));
      await loadOrders();
      reload();
    } catch (failure) {
      setError(errorMessage(failure, 'Could not check the payment.'));
    } finally {
      setChecking(null);
    }
  };

  const open = (orders ?? []).filter((order) => order.status === 'pending');
  const recent = (orders ?? []).filter((order) => order.status !== 'pending' && order.status !== 'creating').slice(0, 5);

  return (
    <SettingsPanel id="settings-ai-buy" title="Buy credits"
      description="Paid through Razorpay. Credits are added once Razorpay confirms the payment, never on the redirect alone.">
      <div className={cx('grid gap-3 py-4', PAD)}>
        {!summary.topupsAvailable ? (
          <Callout tone="neutral" title="Buying credits online is not switched on yet">
            Contact Aiware Os to add credits to this workspace, or connect your own API key to keep using AI without credits.
          </Callout>
        ) : summary.packs.length === 0 ? (
          <Callout tone="neutral" title="No credit packs are on sale yet">
            Aiware Os has not published credit packs. Until then, connect your own API key to keep using AI without credits.
          </Callout>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {summary.packs.map((pack) => (
              <li key={pack.id} className="flex flex-col gap-2 rounded-card border border-line bg-surface px-3.5 py-3">
                <div className="min-w-0">
                  <p className="truncate text-dense font-medium text-fg">{pack.label}</p>
                  <p className="tnum mt-0.5 text-meta text-fg-muted">
                    {formatCredits(pack.credits)} · {formatRupees(Math.round(pack.pricePaise / pack.credits))} per credit
                  </p>
                </div>
                <div className="mt-auto flex items-center justify-between gap-2">
                  <span className="tnum text-heading font-semibold text-fg">{formatRupees(pack.pricePaise)}</span>
                  <Button size="sm" variant="primary" loading={buying === pack.id} disabled={buying !== null && buying !== pack.id}
                    onClick={() => void buy(pack)} className={TOUCH}
                    aria-label={`Buy ${pack.label}: ${formatCredits(pack.credits)} for ${formatRupees(pack.pricePaise)}`}>
                    Buy
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {open.length > 0 ? (
          <div className="grid gap-2">
            <p className="text-meta font-medium text-fg-muted">Waiting for payment</p>
            {open.map((order) => (
              <div key={order.id} className="flex flex-wrap items-center gap-2 rounded-card bg-surface-sunken px-3 py-2 text-dense">
                <span className="min-w-0 flex-1 truncate text-fg">
                  {order.label} · <span className="tnum">{formatRupees(order.pricePaise)}</span>
                </span>
                {order.paymentUrl ? (
                  <a href={order.paymentUrl} className="text-dense font-medium text-brand underline-offset-2 hover:underline">Continue payment</a>
                ) : null}
                <Button size="sm" variant="ghost" icon="refresh" loading={checking === order.id} onClick={() => void check(order)}>
                  Check payment
                </Button>
              </div>
            ))}
          </div>
        ) : null}

        {recent.length > 0 ? (
          <div className="grid gap-1.5">
            <p className="text-meta font-medium text-fg-muted">Recent purchases</p>
            <ul className="divide-y divide-line rounded-card border border-line">
              {recent.map((order) => {
                const status = ORDER_STATUS[order.status] ?? { label: order.status, tone: 'neutral' as const };
                return (
                  <li key={order.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-dense">
                    <span className="min-w-0 flex-1 truncate text-fg">{order.label}</span>
                    <span className="tnum text-fg-muted">{formatRupees(order.pricePaise)}</span>
                    <Pill tone={status.tone}>{status.label}</Pill>
                    {order.creditsReversed > 0 ? (
                      <Pill tone="caution">{formatCredits(order.creditsReversed)} reversed</Pill>
                    ) : null}
                    {order.disputed ? <Pill tone="negative">Disputed</Pill> : null}
                    <span className="w-full text-meta text-fg-subtle sm:w-auto">{when(order.paidAt ?? order.createdAt)}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {error ? <StatusLine tone="negative" role="alert">{error}</StatusLine> : null}
      </div>
    </SettingsPanel>
  );
}

// ---------------------------------------------------------------------------------------------
// The workspace's own API key
// ---------------------------------------------------------------------------------------------

function ApiKeyPanel({ onChanged }: { onChanged: () => void }) {
  const { authedRequest } = useAuth();
  const { summary } = useAiCredits();
  const key = summary?.key ?? null;
  const [editing, setEditing] = useState(false);
  const [provider, setProvider] = useState<AiProvider>(key?.provider ?? 'openai');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | 'remove' | null>(null);
  const [status, setStatus] = useState<{ tone: 'positive' | 'negative'; text: string } | null>(null);
  const providerId = useId();
  const keyId = useId();

  const showForm = editing || !key;

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = secret.trim();
    if (!value || busy) return;
    setBusy('save');
    setStatus(null);
    try {
      await authedRequest((token) => saveProviderKey(token, provider, value));
      setEditing(false);
      setStatus({ tone: 'positive', text: 'The key worked and is saved. Switch to "My API Key" above to start using it.' });
      onChanged();
    } catch (failure) {
      setStatus({
        tone: 'negative',
        text: `${errorMessage(failure, 'The key could not be saved.')}${key ? ' Your current key is unchanged.' : ''}`,
      });
    } finally {
      // The key leaves the page whatever happened; it is never kept to be re-sent.
      setSecret('');
      setBusy(null);
    }
  };

  const test = async () => {
    if (busy) return;
    setBusy('test');
    setStatus(null);
    try {
      const result = await authedRequest((token) => testProviderKey(token));
      setStatus(result.data?.status === 'active'
        ? { tone: 'positive', text: 'The key works.' }
        : { tone: 'negative', text: result.data?.lastErrorMessage ?? 'Your provider refused the key.' });
    } catch (failure) {
      setStatus({ tone: 'negative', text: errorMessage(failure, 'The key could not be tested.') });
    } finally {
      setBusy(null);
      onChanged();
    }
  };

  const remove = async () => {
    if (busy || !window.confirm('Remove the API key from this workspace? Aiware Os keeps no copy of it.')) return;
    setBusy('remove');
    setStatus(null);
    try {
      await authedRequest((token) => removeProviderKey(token));
      setStatus({ tone: 'positive', text: 'The key was removed.' });
      onChanged();
    } catch (failure) {
      setStatus({ tone: 'negative', text: errorMessage(failure, 'The key could not be removed.') });
    } finally {
      setBusy(null);
    }
  };

  const active = key?.status === 'active';
  const inUse = summary?.mode === 'byok';

  return (
    <SettingsPanel id="settings-ai-key" title="Your own API key"
      description="Use your own OpenAI, Anthropic or OpenRouter account. AI usage still shows in Analytics; your provider bills you for it.">
      {key ? (
        <SettingRow label="Connected key" hint={<>The model is chosen by Aiware Os for each provider.</>}>
          <div className="grid gap-1.5 text-dense">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-fg">{key.providerLabel}</span>
              <span className="font-code tnum text-fg-muted" aria-label={`Key ending ${key.last4 ?? ''}`}>•••• {key.last4}</span>
              <Pill tone={active ? 'positive' : 'negative'} icon={active ? 'checkCircle' : 'alertCircle'}>
                {active ? 'Working' : 'Rejected'}
              </Pill>
              {inUse ? <Pill tone="brand">In use</Pill> : null}
            </div>
            <p className="text-meta text-fg-muted">
              Model <span className="font-code text-fg">{key.model}</span> · Last tested {when(key.lastTestedAt)}
            </p>
            {!active && key.lastErrorMessage ? (
              <StatusLine tone="negative">{key.lastErrorMessage}</StatusLine>
            ) : null}
          </div>
        </SettingRow>
      ) : null}

      {showForm ? (
        <form onSubmit={save} aria-label={key ? 'Replace API key' : 'Connect an API key'} autoComplete="off"
          className={cx(key ? 'border-t border-line' : null)}>
          <SettingRow label="Provider" htmlFor={providerId}>
            <Select id={providerId} value={provider} onChange={(event) => setProvider(event.target.value as AiProvider)}
              disabled={busy !== null} className={cx('max-w-72', SELECT_TOUCH)}>
              {PROVIDERS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </Select>
          </SettingRow>
          <SettingRow label="API key" htmlFor={keyId}
            hint="Tested with one tiny request before it is saved, then stored encrypted. It is never shown again.">
            <Input id={keyId} type="password" value={secret} onChange={(event) => setSecret(event.target.value)}
              placeholder={PROVIDERS.find((option) => option.value === provider)?.hint}
              autoComplete="new-password" spellCheck={false} disabled={busy !== null}
              className={cx('font-code max-w-96', TOUCH)} />
          </SettingRow>
          <PanelFooter status={status ? <StatusLine tone={status.tone} role={status.tone === 'negative' ? 'alert' : 'status'}>{status.text}</StatusLine> : null}>
            {key ? <Button variant="ghost" onClick={() => { setEditing(false); setSecret(''); }} disabled={busy !== null} className={TOUCH}>Cancel</Button> : null}
            <Button type="submit" variant="primary" icon="key" loading={busy === 'save'} disabled={!secret.trim()} className={TOUCH}>
              {busy === 'save' ? 'Testing…' : key ? 'Test and replace' : 'Test and connect'}
            </Button>
          </PanelFooter>
        </form>
      ) : (
        <PanelFooter status={status ? <StatusLine tone={status.tone} role={status.tone === 'negative' ? 'alert' : 'status'}>{status.text}</StatusLine> : null}>
          <Button variant="ghost" icon="trash" onClick={() => void remove()} loading={busy === 'remove'}
            disabled={inUse} title={inUse ? 'Switch to Aiware Credits before removing the key in use.' : undefined} className={TOUCH}>
            Remove
          </Button>
          <Button variant="secondary" icon="refresh" onClick={() => void test()} loading={busy === 'test'} className={TOUCH}>Test again</Button>
          <Button variant="secondary" icon="key" onClick={() => { setProvider(key?.provider ?? 'openai'); setEditing(true); setStatus(null); }} className={TOUCH}>
            Replace key
          </Button>
        </PanelFooter>
      )}
    </SettingsPanel>
  );
}

// ---------------------------------------------------------------------------------------------
// Monthly limit for automations
// ---------------------------------------------------------------------------------------------

function AutomationLimit() {
  const { authedRequest } = useAuth();
  const { summary, apply } = useAiCredits();
  const [value, setValue] = useState<string>(() => (summary?.automation.limit == null ? '' : String(summary.automation.limit)));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ tone: 'positive' | 'negative'; text: string } | null>(null);
  const inputId = useId();
  if (!summary) return null;
  const { automation } = summary;

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = value.trim();
    const limit = trimmed === '' ? null : Number(trimmed);
    if (limit !== null && (!Number.isInteger(limit) || limit < 0)) {
      setStatus({ tone: 'negative', text: 'Enter a whole number of credits, or leave it empty for no limit.' });
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const result = await authedRequest((token) => setAutomationLimit(token, limit));
      if (result.data) apply(result.data);
      setStatus({ tone: 'positive', text: limit === null ? 'Automations have no monthly limit.' : 'Saved.' });
    } catch (failure) {
      setStatus({ tone: 'negative', text: errorMessage(failure, 'Could not save the limit.') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsPanel id="settings-ai-limit" title="Monthly limit for automations"
      description="Caps the credits automatic replies, greetings and follow-ups may spend each month. Drafting a reply by hand is not counted against it.">
      <form onSubmit={save}>
        <SettingRow label="Credit limit" htmlFor={inputId}
          hint={<>Used this month: <span className="tnum font-medium text-fg">{formatCredits(automation.used)}</span>. When the limit is reached, automations pause until next month and conversations wait for a person.</>}>
          <div className="flex flex-wrap items-center gap-2">
            <Input id={inputId} inputMode="numeric" value={value} onChange={(event) => setValue(event.target.value.replace(/[^0-9]/g, ''))}
              placeholder="No limit" disabled={busy} className={cx('tnum w-36', TOUCH)} aria-describedby={`${inputId}-unit`} />
            <span id={`${inputId}-unit`} className="text-dense text-fg-muted">credits per month</span>
          </div>
        </SettingRow>
        <PanelFooter status={status ? <StatusLine tone={status.tone} role={status.tone === 'negative' ? 'alert' : 'status'}>{status.text}</StatusLine> : null}>
          <Button type="submit" variant="primary" loading={busy} className={TOUCH}>Save limit</Button>
        </PanelFooter>
      </form>
    </SettingsPanel>
  );
}

// ---------------------------------------------------------------------------------------------
// Rate card
// ---------------------------------------------------------------------------------------------

function RateCard() {
  const { summary } = useAiCredits();
  if (!summary) return null;
  return (
    <DisclosurePanel id="settings-ai-rates" icon="list" title="What each AI action costs"
      description="One action is charged once, however many model calls it needs. Credits are never charged per token.">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[34rem] text-left text-dense">
          <thead className="text-meta text-fg-muted">
            <tr className="border-b border-line">
              <th scope="col" className={cx('py-2 font-medium', PAD)}>Action</th>
              <th scope="col" className="py-2 pr-4 font-medium">Started by</th>
              <th scope="col" className="py-2 pr-4 font-medium">Model calls</th>
              <th scope="col" className="py-2 pr-4 text-right font-medium sm:pr-5">Credits</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {summary.rates.map((rate) => (
              <tr key={rate.feature}>
                <td className={cx('py-2.5 align-top', PAD)}>
                  <p className="font-medium text-fg">{rate.label}</p>
                  <p className="mt-0.5 max-w-[52ch] text-meta text-fg-muted">{rate.description}</p>
                </td>
                <td className="py-2.5 pr-4 align-top text-fg-muted">{rate.trigger === 'automation' ? 'Automation' : 'You'}</td>
                <td className="py-2.5 pr-4 align-top text-fg-muted">{rate.calls}</td>
                <td className="tnum py-2.5 pr-4 text-right align-top font-medium text-fg sm:pr-5">{rate.credits === 0 ? 'Free' : rate.credits}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={cx('border-t border-line py-3 text-meta text-fg-muted', PAD)}>
        On your own API key no credits are used; your provider charges you for the tokens instead.
      </p>
    </DisclosurePanel>
  );
}

// ---------------------------------------------------------------------------------------------
// Credit history
// ---------------------------------------------------------------------------------------------

function CreditHistory() {
  const { authedRequest } = useAuth();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<AiLedgerRow[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (before: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const result = await authedRequest((token) => getAiLedger(token, before));
      setRows((current) => (before ? [...(current ?? []), ...(result.data?.rows ?? [])] : result.data?.rows ?? []));
      setNext(result.data?.next ?? null);
    } catch (failure) {
      setError(errorMessage(failure, 'Could not load the credit history.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest]);

  return (
    <DisclosurePanel id="settings-ai-history" icon="history" title="Credit history"
      description="Every credit added or spent, newest first."
      onToggle={(event) => {
        const isOpen = event.currentTarget.open;
        setOpen(isOpen);
        if (isOpen && rows === null) void load(null);
      }}>
      {!open ? null : rows === null ? (
        <SettingsSkeleton label="Loading credit history…" rows={2} />
      ) : rows.length === 0 ? (
        <p className={cx('py-4 text-dense text-fg-muted', PAD)}>Nothing yet.</p>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((row) => {
            // Credits move when an action STARTS (held) and the charge only confirms the hold, so
            // the history shows a charge as what it cost and leaves the holds out.
            const amount = row.type === 'charge' ? -(row.charged ?? 0) : row.credits;
            return (
            <li key={row.id} className={cx('flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2.5 text-dense', PAD)}>
              <span className="min-w-0 flex-1">
                <span className="font-medium text-fg">{row.featureLabel ?? row.label}</span>
                {row.note ? <span className="text-fg-muted"> · {row.note}</span> : null}
                <span className="block text-meta text-fg-subtle">{when(row.createdAt)}</span>
              </span>
              <span className={cx('tnum font-medium', amount > 0 ? 'text-positive' : amount < 0 ? 'text-fg' : 'text-fg-muted')}>
                {amount > 0 ? '+' : ''}{amount}
              </span>
              {typeof row.balanceAfter === 'number' ? (
                <span className="tnum w-24 text-right text-meta text-fg-subtle">{row.balanceAfter} left</span>
              ) : null}
            </li>
            );
          })}
        </ul>
      )}
      {error ? <div className={cx('py-3', PAD)}><StatusLine tone="negative" role="alert">{error}</StatusLine></div> : null}
      {next ? (
        <PanelFooter>
          <Button variant="secondary" loading={loading} onClick={() => void load(next)} className={TOUCH}>Show older</Button>
        </PanelFooter>
      ) : null}
    </DisclosurePanel>
  );
}
