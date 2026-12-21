/**
 * Platform admin -> AI usage & credits -> Credit calculator.
 *
 * A planning tool, fully separate from live pricing: it runs in the browser on the numbers typed
 * here and writes nothing. It only READS - the provider rates on file, the current rate card and
 * the measured token averages - to pre-fill its inputs, and every pre-filled value stays editable.
 *
 * WHAT IT ANSWERS
 *   - What one managed action costs Vistaar at a provider's token rate, and per 100 actions.
 *   - How many actions the free welcome grant buys, and what it costs Vistaar if fully spent.
 *   - What a credit pack costs Vistaar if every credit in it is spent, against its sale price.
 *   - The same for a mix of actions, which is how credits are really spent.
 *
 *   - Every managed model on file, priced side by side for the same action.
 *
 * EVERY COST IS AN ASSUMPTION THE OPERATOR TYPES: gateway fees (percentage, fixed, tax on the
 * fee), hosting and operations per month, and the share of credits that gets spent. None has a
 * default, so no figure here is a real rate unless someone typed it. Not modelled at all, and said
 * so on screen: GST on the sale, refunds and chargebacks, and calls beyond requests-per-action.
 */
import { useEffect, useState } from 'react';

import {
  formatMoney,
  getCalculatorBaseline,
  getPricingConfig,
  getProviderRates,
  PROVIDER_LABELS,
  type ProviderRate,
} from '../../api/aiCredits';
import { useAuth } from '../../auth/AuthContext';
import {
  actionCost, actionsForCredits, overheadPerCredit, packMargin as packEconomics, ratesInForce, type TokenRate,
} from '../../lib/credit-calculator';
import { AiTabs, Figure } from './aiParts';
import { btnGhost, btnSecondary, cx, formatDate, headingText, inputBase, labelText, mutedText, useLoad } from './kit';
import { Notice, Pill, Section } from './ui';

const num = (value: string) => {
  const parsed = Number(value);
  return value.trim() !== '' && Number.isFinite(parsed) ? parsed : null;
};

interface MixRow { label: string; actions: string; credits: string; input: string; output: string }

const NumberField = ({ label, value, onChange, hint, suffix, id }: {
  label: string; value: string; onChange: (value: string) => void; hint?: string; suffix?: string; id: string;
}) => (
  <label htmlFor={id} className="block space-y-1">
    <span className={labelText}>{label}</span>
    <span className="flex items-center gap-2">
      <input id={id} className={cx(inputBase, 'text-right tabular-nums')} inputMode="decimal" value={value}
        onChange={(event) => onChange(event.target.value.replace(/[^0-9.]/g, ''))} />
      {suffix ? <span className="shrink-0 text-xs text-slate-600 dark:text-slate-400">{suffix}</span> : null}
    </span>
    {hint ? <span className="block text-xs text-slate-600 dark:text-slate-400">{hint}</span> : null}
  </label>
);

export default function CreditCalculatorView() {
  const { authedRequest } = useAuth();
  const rates = useLoad((token) => getProviderRates(token), ['calc-rates']);
  const config = useLoad((token) => getPricingConfig(token), ['calc-config']);

  const [rateId, setRateId] = useState('');
  const [provider, setProvider] = useState('anthropic');
  const [model, setModel] = useState('');
  const [currency, setCurrency] = useState<'USD' | 'INR'>('USD');
  const [inputRate, setInputRate] = useState('');
  const [outputRate, setOutputRate] = useState('');
  const [cachedRate, setCachedRate] = useState('');
  const [feature, setFeature] = useState('reply_suggestion');
  const [inputTokens, setInputTokens] = useState('');
  const [outputTokens, setOutputTokens] = useState('');
  const [cachedTokens, setCachedTokens] = useState('0');
  const [requests, setRequests] = useState('1');
  const [charge, setCharge] = useState('');
  const [usdInr, setUsdInr] = useState('');
  const [grant, setGrant] = useState('');
  const [packCredits, setPackCredits] = useState('');
  const [packRupees, setPackRupees] = useState('');
  const [feePct, setFeePct] = useState('');
  const [feeFixed, setFeeFixed] = useState('');
  const [feeTaxPct, setFeeTaxPct] = useState('');
  const [usedPct, setUsedPct] = useState('100');
  const [monthlyOverhead, setMonthlyOverhead] = useState('');
  const [creditsPerMonth, setCreditsPerMonth] = useState('');
  const [baselineNote, setBaselineNote] = useState<string | null>(null);
  const [mix, setMix] = useState<MixRow[]>([]);
  // "In force today" means as of opening the page, so the table does not shift while typing.
  const [openedAt] = useState(() => Date.now());

  const applyRate = (row: ProviderRate | undefined) => {
    setRateId(row?.id ?? '');
    if (!row) return;
    setProvider(row.provider);
    setModel(row.model);
    setCurrency(row.currency);
    setInputRate(row.inputPerMTok === null ? '' : String(row.inputPerMTok));
    setOutputRate(row.outputPerMTok === null ? '' : String(row.outputPerMTok));
    setCachedRate(row.cachedInputPerMTok === null ? '' : String(row.cachedInputPerMTok));
  };

  // Defaults from what is on file, once: the managed model, the live price of the chosen action,
  // the welcome grant and the first pack. Every one is editable afterwards.
  const ratesData = rates.data;
  const configData = config.data;
  useEffect(() => {
    if (!ratesData || model) return;
    // The managed model's rate in force today, if one is on file; otherwise just the model, and
    // the operator types the provider's published rates.
    const { provider: managedProvider, model: managedModel } = ratesData.managed;
    const inForce = ratesInForce(ratesData.rates, Date.now())
      .find((row) => row.provider === managedProvider && row.model === managedModel);
    if (inForce) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      applyRate(inForce);
      return;
    }
    setProvider(managedProvider);
    setModel(managedModel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ratesData]);
  useEffect(() => {
    if (!configData) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setGrant((current) => current || String(configData.welcomeCredits ?? 100));
    const pack = configData.packs.find((entry) => entry.active) ?? configData.packs[0];
    if (pack) {
      setPackCredits((current) => current || String(pack.credits));
      setPackRupees((current) => current || String(pack.pricePaise / 100));
    }
    setMix((current) => (current.length ? current : configData.rates.filter((rate) => rate.credits > 0).slice(0, 4).map((rate) => ({
      label: rate.label, actions: '', credits: String(rate.credits), input: '', output: '',
    }))));
  }, [configData]);
  useEffect(() => {
    const live = configData?.rates.find((rate) => rate.feature === feature);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (live) setCharge(String(live.credits));
  }, [configData, feature]);

  const loadBaseline = async () => {
    setBaselineNote('Reading measured averages…');
    try {
      const result = await authedRequest((token) => getCalculatorBaseline(token, provider, model, feature));
      const data = result.data;
      if (!data?.enough) {
        setBaselineNote(`Only ${data?.actions ?? 0} measured actions for this model and action (at least ${data?.minimumActions ?? 20} are needed). Enter your own estimates.`);
        return;
      }
      setInputTokens(String(data.inputTokens ?? ''));
      setOutputTokens(String(data.outputTokens ?? ''));
      setCachedTokens(String(data.cachedInputTokens ?? 0));
      setRequests(String(data.requestsPerAction ?? 1));
      setBaselineNote(`Filled from ${data.actions} measured actions of real managed traffic.`);
    } catch {
      setBaselineNote('Could not read measured averages. Enter your own estimates.');
    }
  };

  const rate: TokenRate | null = num(inputRate) !== null && num(outputRate) !== null
    ? { input: num(inputRate)!, output: num(outputRate)!, cached: num(cachedRate) }
    : null;
  const toInr = currency === 'INR' ? 1 : num(usdInr);
  const inr = (amount: number | null) => (amount === null || toInr === null ? null : amount * toInr);
  const showInr = (amount: number | null) => (amount === null ? 'Enter the exchange rate' : formatMoney(amount, 'INR'));

  const results = (() => {
    const input = num(inputTokens);
    const output = num(outputTokens);
    const credits = num(charge);
    if (!rate || input === null || output === null) return null;
    const cost = actionCost(rate, input, output, num(cachedTokens) ?? 0, num(requests) ?? 1);
    const grantCredits = num(grant);
    const grantActions = credits !== null && grantCredits !== null ? actionsForCredits(grantCredits, credits) : null;
    const packC = num(packCredits);
    const packPrice = num(packRupees);
    const packActions = credits && credits > 0 && packC !== null ? packC / credits : null;
    return { cost, credits, grantActions, packActions, packPrice };
  })();

  const fee = num(feePct);
  const fixedFee = num(feeFixed);
  const feeTax = num(feeTaxPct);
  const overhead = overheadPerCredit(num(monthlyOverhead), num(creditsPerMonth));
  const anyFee = fee !== null || fixedFee !== null;
  const assumptions = { feePct: fee, feeFixed: fixedFee, feeTaxPct: feeTax, usedPct: num(usedPct), overheadPerCredit: overhead };
  const costPerActionInr = results ? inr(results.cost) : null;
  const pack = results && results.credits !== null && costPerActionInr !== null && num(packCredits) !== null && results.packPrice !== null
    ? packEconomics({ packCredits: num(packCredits)!, packPrice: results.packPrice, creditsPerAction: results.credits,
      costPerAction: costPerActionInr, ...assumptions })
    : null;
  const packCostInr = pack ? pack.providerCost : null;
  const packNet = results?.packPrice != null
    ? results.packPrice - (results.packPrice * ((fee ?? 0) / 100) + (fixedFee ?? 0)) * (1 + (feeTax ?? 0) / 100)
    : null;
  const packMargin = pack ? pack.margin : null;

  // Every model with a rate in force today, priced for the same action, so providers can be compared.
  const comparison = (() => {
    const input = num(inputTokens);
    const output = num(outputTokens);
    if (!ratesData || input === null || output === null) return [];
    const credits = num(charge);
    const fx = num(usdInr);
    return ratesInForce(ratesData.rates, openedAt).map((row) => {
      const cost = actionCost({ input: row.inputPerMTok!, output: row.outputPerMTok!, cached: row.cachedInputPerMTok },
        input, output, num(cachedTokens) ?? 0, num(requests) ?? 1);
      const costInr = row.currency === 'INR' ? cost : fx !== null ? cost * fx : null;
      const econ = credits && credits > 0 && costInr !== null && num(packCredits) !== null && num(packRupees) !== null
        ? packEconomics({ packCredits: num(packCredits)!, packPrice: num(packRupees)!, creditsPerAction: credits, costPerAction: costInr,
          ...assumptions })
        : null;
      return { row, cost, costInr, econ };
    });
  })();

  const mixResult = (() => {
    if (!rate) return null;
    let credits = 0;
    let cost = 0;
    let rows = 0;
    for (const row of mix) {
      const actions = num(row.actions);
      const c = num(row.credits);
      const i = num(row.input);
      const o = num(row.output);
      if (actions === null || c === null || i === null || o === null) continue;
      credits += actions * c;
      cost += actions * actionCost(rate, i, o, 0, 1);
      rows += 1;
    }
    return rows ? { credits, cost, rows } : null;
  })();
  const pricePerCredit = num(packCredits) && num(packRupees) ? num(packRupees)! / num(packCredits)! : null;

  return (
    <div>
      <h1 className={cx('mb-1 text-xl font-semibold', headingText)}>AI usage &amp; credits</h1>
      <p className={cx('mb-3 max-w-3xl', mutedText)}>
        A planning tool. Every figure here is an <strong>estimate</strong> from the rates and token counts below; it runs in your
        browser, saves nothing, and changes no live price, credit charge or balance.
      </p>
      <AiTabs />

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Section title="Provider and model" description="Pick a rate on file, or type the provider's published rates.">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 sm:col-span-2">
              <span className={labelText}>Rate on file</span>
              <select className={inputBase} value={rateId} onChange={(event) => applyRate(ratesData?.rates.find((row) => row.id === event.target.value))}>
                <option value="">Type rates by hand</option>
                {(ratesData?.rates ?? []).map((row) => (
                  <option key={row.id} value={row.id}>
                    {PROVIDER_LABELS[row.provider] ?? row.provider} · {row.model} · from {formatDate(row.effectiveFrom)} ({row.currency})
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className={labelText}>Provider</span>
              <select className={inputBase} value={provider} onChange={(event) => { setProvider(event.target.value); setRateId(''); }}>
                {(ratesData?.providers ?? ['openai', 'anthropic', 'openrouter']).map((entry) => <option key={entry} value={entry}>{PROVIDER_LABELS[entry] ?? entry}</option>)}
              </select>
            </label>
            <label className="block space-y-1">
              <span className={labelText}>Model id</span>
              <input className={inputBase} value={model} onChange={(event) => { setModel(event.target.value); setRateId(''); }} />
            </label>
            <label className="block space-y-1">
              <span className={labelText}>Rate currency</span>
              <select className={inputBase} value={currency} onChange={(event) => setCurrency(event.target.value as 'USD' | 'INR')}>
                <option value="USD">USD</option><option value="INR">INR</option>
              </select>
            </label>
            {currency === 'USD' ? (
              <NumberField id="calc-fx" label="1 USD in rupees" value={usdInr} onChange={setUsdInr} suffix="₹" hint="Your assumption. Needed for every rupee figure." />
            ) : <div />}
            <NumberField id="calc-in" label="Input per 1M tokens" value={inputRate} onChange={(value) => { setInputRate(value); setRateId(''); }} suffix={currency} />
            <NumberField id="calc-out" label="Output per 1M tokens" value={outputRate} onChange={(value) => { setOutputRate(value); setRateId(''); }} suffix={currency} />
            <NumberField id="calc-cached" label="Cached input per 1M (optional)" value={cachedRate} onChange={(value) => { setCachedRate(value); setRateId(''); }} suffix={currency} />
          </div>
        </Section>

        <Section title="One action" description="Typical tokens per action, from measured traffic when there is enough of it.">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 sm:col-span-2">
              <span className={labelText}>AI action</span>
              <select className={inputBase} value={feature} onChange={(event) => { setFeature(event.target.value); setBaselineNote(null); }}>
                {(configData?.rates ?? []).map((row) => <option key={row.feature} value={row.feature}>{row.label}</option>)}
              </select>
            </label>
            <NumberField id="calc-tin" label="Input tokens per request" value={inputTokens} onChange={setInputTokens} />
            <NumberField id="calc-tout" label="Output tokens per request" value={outputTokens} onChange={setOutputTokens} />
            <NumberField id="calc-tcached" label="Of the input, cached" value={cachedTokens} onChange={setCachedTokens} />
            <NumberField id="calc-req" label="Requests per action" value={requests} onChange={setRequests} hint="Multi-step actions and retries." />
            <NumberField id="calc-charge" label="Planned credit charge" value={charge} onChange={setCharge} suffix="credits" hint="Pre-filled from the live rate card." />
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" className={btnSecondary} disabled={!model} onClick={() => void loadBaseline()}>Use measured averages</button>
            {baselineNote ? <span className={mutedText}>{baselineNote}</span> : null}
          </div>
        </Section>
      </div>

      <div className="mt-4 grid gap-4">
        <Section title="Results" description="Aiware Os's provider cost only. Customer-key usage costs Aiware Os nothing and is not modelled.">
          {!results ? (
            <p className={mutedText}>Enter the provider's input and output rates and the tokens per request to see results.</p>
          ) : (
            <div className="grid gap-5">
              <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                <Figure label="Cost per action" value={formatMoney(results.cost, currency)} hint={currency === 'USD' ? showInr(inr(results.cost)) : undefined} />
                <Figure label="Cost per 100 actions" value={formatMoney(results.cost * 100, currency)} hint={currency === 'USD' ? showInr(inr(results.cost * 100)) : undefined} />
                <Figure label={`Actions in a ${grant || '—'}-credit trial`} value={results.grantActions ?? '—'}
                  hint={results.credits ? `At ${results.credits} credit${results.credits === 1 ? '' : 's'} each` : 'Set a credit charge'} />
                <Figure label={`Est. cost of a ${grant || '—'}-credit trial, fully spent`} value={results.grantActions !== null ? formatMoney(results.grantActions * results.cost, currency) : '—'}
                  hint={results.grantActions !== null && currency === 'USD' ? showInr(inr(results.grantActions * results.cost)) : undefined} />
              </dl>

              <div className="grid gap-3 border-t border-slate-200 pt-4 dark:border-slate-800">
                <h3 className={cx('text-sm font-semibold', headingText)}>
                  A credit pack, if every credit is spent on this action
                  {configData && !configData.purchasesEnabled ? <span className={cx('ml-2 font-normal', mutedText)}>Planning only: credit purchases are off on this server.</span> : null}
                </h3>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                  <NumberField id="calc-pack-c" label="Pack credits" value={packCredits} onChange={setPackCredits} />
                  <NumberField id="calc-pack-p" label="Pack price" value={packRupees} onChange={setPackRupees} suffix="₹" hint="Excluding any GST collected." />
                  <NumberField id="calc-fee" label="Gateway fee (optional)" value={feePct} onChange={setFeePct} suffix="%" hint="From your gateway agreement." />
                  <NumberField id="calc-fee-fixed" label="Fixed fee per payment" value={feeFixed} onChange={setFeeFixed} suffix="₹" hint="Optional." />
                  <NumberField id="calc-fee-tax" label="Tax on the fee" value={feeTaxPct} onChange={setFeeTaxPct} suffix="%" hint="Only if your accountant confirms one." />
                  <NumberField id="calc-used" label="Credits actually spent" value={usedPct} onChange={setUsedPct} suffix="%" hint="Unspent credits cost no provider spend." />
                </div>
                <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                  <Figure label="Actions spent from the pack" value={pack ? Math.floor(pack.actions) : results.packActions !== null ? Math.floor(results.packActions) : '—'} />
                  <Figure label="Provider cost of the pack" value={showInr(packCostInr)} />
                  <Figure label={anyFee ? 'Sale price after fees' : 'Sale price'} value={packNet !== null ? formatMoney(packNet, 'INR') : '—'}
                    hint={pack && anyFee ? `Fees ${formatMoney(pack.gatewayFee + pack.feeTax, 'INR')}` : undefined} />
                  <Figure label="Margin" value={packMargin !== null ? formatMoney(packMargin, 'INR') : '—'}
                    hint={pack && pack.marginPct !== null ? `${Math.round(pack.marginPct * 100)}% of the ${anyFee ? 'net' : 'sale'} price` : undefined} />
                  <Figure label="One credit sells for" value={pack?.netPerCredit != null ? formatMoney(pack.netPerCredit, 'INR') : '—'} hint={anyFee ? 'After fees' : undefined} />
                  <Figure label="One spent credit costs" value={pack ? formatMoney(pack.costPerSpentCredit, 'INR') : '—'}
                    hint={overhead !== null ? `Including ${formatMoney(overhead, 'INR')} overhead` : 'Provider cost only'} />
                  <Figure label="Overhead in this pack" value={pack && overhead !== null ? formatMoney(pack.overhead, 'INR') : '—'}
                    hint={overhead === null ? 'Set it under Hosting and operations' : undefined} />
                </dl>
                <Notice tone="info">
                  Not included: {anyFee ? '' : 'payment gateway fees, '}{overhead === null ? 'hosting, support and operations, ' : ''}GST on the
                  sale, refunds and chargebacks, and calls beyond the requests-per-action assumption.
                </Notice>
              </div>
            </div>
          )}
        </Section>

        <Section title="Hosting and operations" description="Fixed monthly costs spread over every credit spent. Your assumptions; nothing here is read from billing.">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <NumberField id="calc-overhead" label="Monthly hosting and operations" value={monthlyOverhead} onChange={setMonthlyOverhead} suffix="₹"
              hint="Servers, database, monitoring, support time." />
            <NumberField id="calc-credits-month" label="Credits spent a month" value={creditsPerMonth} onChange={setCreditsPerMonth}
              hint="Across all metered workspaces." />
            <Figure label="Overhead per credit" value={overhead !== null ? formatMoney(overhead, 'INR') : '—'}
              hint={overhead === null ? 'Enter both figures' : 'Added to the cost of every spent credit above'} />
          </div>
        </Section>

        <Section title="Compare providers and models" description="Every rate in force today, priced for the action above: same tokens, cache share and requests. Future-dated rates are left out.">
          {comparison.length === 0 ? (
            <p className={mutedText}>{(ratesData?.rates.length ?? 0) === 0 ? 'No provider rates are on file yet. Add them under Pricing.' : 'Enter the tokens per request above to compare.'}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] text-left text-sm">
                <thead>
                  <tr className={cx('border-b border-slate-200 dark:border-slate-800', labelText)}>
                    <th scope="col" className="py-2 pr-3 font-medium">Provider and model</th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">Cost per action</th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">In rupees</th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">Cost per spent credit</th>
                    <th scope="col" className="py-2 text-right font-medium">Pack margin</th>
                  </tr>
                </thead>
                <tbody>
                  {comparison.map(({ row, cost, costInr, econ }) => (
                    <tr key={row.id} className="border-b border-slate-100 last:border-0 dark:border-slate-800/60">
                      <th scope="row" className={cx('py-2 pr-3 font-medium', headingText)}>
                        {PROVIDER_LABELS[row.provider] ?? row.provider} · <span className="font-normal">{row.model}</span>
                        {ratesData && row.provider === ratesData.managed.provider && row.model === ratesData.managed.model
                          ? <span className="ml-2"><Pill tone="info">Managed today</Pill></span> : null}
                      </th>
                      <td className="py-2 pr-3 text-right tabular-nums">{formatMoney(cost, row.currency)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{costInr !== null ? formatMoney(costInr, 'INR') : 'Enter the exchange rate'}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{econ ? formatMoney(econ.costPerSpentCredit, 'INR') : '—'}</td>
                      <td className="py-2 text-right tabular-nums">
                        {econ ? `${formatMoney(econ.margin, 'INR')}${econ.marginPct !== null ? ` (${Math.round(econ.marginPct * 100)}%)` : ''}` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className={cx('mt-3', mutedText)}>
            Customer-key actions cost Aiware Os no provider spend and are not in this table. A rate on file is only as current as the last
            check of the provider&apos;s price page.
          </p>
        </Section>

        <Section title="Mixed use" description="How credits are really spent: several actions a month, each with its own price and size. Uses the provider rate above."
          actions={<button type="button" className={btnSecondary} onClick={() => setMix((current) => [...current, { label: 'Another action', actions: '', credits: '1', input: '', output: '' }])}>Add action</button>}>
          <div className="grid gap-2">
            {mix.map((row, index) => (
              <fieldset key={index} className="grid grid-cols-2 items-end gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800 sm:grid-cols-[minmax(0,1.6fr)_repeat(4,minmax(0,1fr))_auto]">
                <legend className="sr-only">{row.label}</legend>
                <label className="col-span-2 block space-y-1 sm:col-span-1">
                  <span className={labelText}>Action</span>
                  <input className={inputBase} value={row.label} onChange={(event) => setMix((current) => current.map((entry, at) => (at === index ? { ...entry, label: event.target.value } : entry)))} />
                </label>
                {(['actions', 'credits', 'input', 'output'] as const).map((key) => (
                  <NumberField key={key} id={`mix-${index}-${key}`}
                    label={{ actions: 'Per month', credits: 'Credits each', input: 'Input tokens', output: 'Output tokens' }[key]}
                    value={row[key]} onChange={(value) => setMix((current) => current.map((entry, at) => (at === index ? { ...entry, [key]: value } : entry)))} />
                ))}
                <button type="button" className={btnGhost} onClick={() => setMix((current) => current.filter((_, at) => at !== index))}>Remove</button>
              </fieldset>
            ))}
          </div>
          {!rate ? <p className={cx('mt-3', mutedText)}>Enter provider rates above to price the mix.</p> : !mixResult ? (
            <p className={cx('mt-3', mutedText)}>Fill in at least one row to see the blended figures.</p>
          ) : (
            <dl className="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
              <Figure label="Credits a month" value={mixResult.credits.toLocaleString('en-IN')} />
              <Figure label="Provider cost a month" value={formatMoney(mixResult.cost, currency)} hint={currency === 'USD' ? showInr(inr(mixResult.cost)) : undefined} />
              <Figure label="Cost per credit spent" value={mixResult.credits ? formatMoney(mixResult.cost / mixResult.credits, currency) : '—'} />
              <Figure label="Revenue at the pack's price" value={pricePerCredit !== null ? formatMoney(mixResult.credits * pricePerCredit, 'INR') : '—'}
                hint={pricePerCredit !== null && inr(mixResult.cost) !== null
                  ? `Margin ${formatMoney(mixResult.credits * pricePerCredit - inr(mixResult.cost)!, 'INR')} before excluded costs`
                  : 'Set a pack price and exchange rate'} />
            </dl>
          )}
          <p className={cx('mt-3 flex items-center gap-2', mutedText)}><Pill tone="neutral">Planning only</Pill> Nothing on this page is saved.</p>
        </Section>
      </div>
    </div>
  );
}
