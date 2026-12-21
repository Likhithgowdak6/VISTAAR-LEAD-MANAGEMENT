/**
 * AI credits in the browser: the price is shown before an AI action runs, a paused workspace is
 * told why and offered both ways out, the workspace's API key is never echoed back, and the
 * calculator's arithmetic does not double count cached tokens.
 *
 * The credit state is supplied through the context directly; the API modules are mocked.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as aiCredits from '../api/aiCredits';
import type { AiCreditSummary } from '../api/aiCredits';
import { ApiError } from '../api/client';
import * as endpoints from '../api/endpoints';
import AiCreditsBanner from '../components/ai/AiCreditsBanner';
import AiCreditsProvider from '../components/ai/AiCreditsProvider';
import AiPricingView from '../components/platform/AiPricingView';
import AiUsageView from '../components/platform/AiUsageView';
import CreditCalculatorView from '../components/platform/CreditCalculatorView';
import { parseRoute, RouterContext } from '../components/platform/routing';
import ReplySuggestionDialog from '../components/ReplySuggestionDialog';
import AiCreditsPanel from '../components/settings/AiCreditsPanel';
import AssistantComposer from '../components/assistant/AssistantComposer';
import AiProposalSection from '../components/lead/AiProposalSection';
import { AiCreditsContext, type AiCreditsValue, describeAiCost } from '../lib/ai-credits';
import { actionCost, actionsForCredits, overheadPerCredit, packMargin, ratesInForce } from '../lib/credit-calculator';
import { AUTH_PAYLOAD, renderAuthed } from './lead-helpers';

vi.mock('../api/endpoints');
vi.mock('../api/aiCredits', async (importOriginal) => {
  const actual = await importOriginal<typeof aiCredits>();
  return {
    ...actual,
    saveProviderKey: vi.fn(),
    testProviderKey: vi.fn(),
    removeProviderKey: vi.fn(),
    listAiOrders: vi.fn(),
    createAiOrder: vi.fn(),
    getAiLedger: vi.fn(),
    setAiMode: vi.fn(),
    setAutomationLimit: vi.fn(),
    dismissAiOnboarding: vi.fn(),
    getAiCredits: vi.fn(),
    syncAiOrder: vi.fn(),
    getProviderRates: vi.fn(),
    getPricingConfig: vi.fn(),
    getCalculatorBaseline: vi.fn(),
    getPlatformAiOverview: vi.fn(),
    getAiMigration: vi.fn(),
    getAiUnresolved: vi.fn(),
    savePricingConfig: vi.fn(),
  };
});

const SUMMARY = (overrides: Partial<AiCreditSummary> = {}): AiCreditSummary => ({
  metering: 'credits',
  mode: 'managed',
  metered: true,
  balance: { free: 87, purchased: 0, total: 87 },
  lowBalance: false,
  lowBalanceThreshold: 20,
  welcomeCredits: 100,
  automation: { limit: null, used: 0, month: '2026-12' },
  paused: null,
  key: null,
  rates: [{
    feature: 'reply_suggestion', label: 'Suggested reply', description: 'Drafts a reply.', unit: 'drafts',
    trigger: 'interactive', calls: '1 model call', credits: 1, defaultCredits: 1,
  }],
  packs: [],
  topupsAvailable: false,
  onboarding: { suggestedFeature: 'reply_suggestion', show: false },
  ...overrides,
});

const KEY = {
  provider: 'openai' as const, providerLabel: 'OpenAI', last4: 'wxyz', status: 'active', model: 'gpt-4.1-mini',
  keySetAt: '2026-12-01T10:00:00Z', lastTestedAt: '2026-12-01T10:00:00Z', lastTestOk: true,
  lastErrorCode: null, lastErrorMessage: null, lastErrorAt: null,
};

const credits = (summary: AiCreditSummary | null, overrides: Partial<AiCreditsValue> = {}): AiCreditsValue => ({
  summary,
  canManage: true,
  reload: vi.fn(),
  apply: vi.fn(),
  openSettings: vi.fn(),
  topup: null,
  clearTopup: vi.fn(),
  ...overrides,
});

const withCredits = (value: AiCreditsValue, ui: ReactNode) =>
  renderAuthed(<AiCreditsContext.Provider value={value}>{ui}</AiCreditsContext.Provider>);

beforeEach(() => {
  vi.mocked(endpoints.refresh).mockResolvedValue(AUTH_PAYLOAD({ permissions: ['ai.generate', 'messages.send', 'settings.manage'] }) as never);
  vi.mocked(endpoints.generateAiDraft).mockResolvedValue({ data: { id: 'd1', draftText: 'What date is your event?' } } as never);
  vi.mocked(aiCredits.listAiOrders).mockResolvedValue({ data: [] } as never);
});
afterEach(() => vi.resetAllMocks());

const RATE = (feature: string, creditsEach: number) => ({
  feature, label: feature, description: '', unit: 'actions', trigger: 'interactive' as const, calls: '1 model call',
  credits: creditsEach, defaultCredits: creditsEach,
});

describe('one shared cost line for every AI action a person starts', () => {
  const rated = (overrides: Partial<AiCreditSummary> = {}) =>
    SUMMARY({ rates: [RATE('assistant_question', 2), RATE('proposal', 2), RATE('lead_screening', 0)], ...overrides });

  it('phrases credits, free, own key and a key problem from the server rate card only', () => {
    expect(describeAiCost(rated(), 'assistant_question')).toMatchObject({ kind: 'credits', price: 2, short: 'Costs 2 credits', line: 'Costs 2 credits · 87 credits left', shortOfCredits: false });
    expect(describeAiCost(rated(), 'lead_screening')).toMatchObject({ kind: 'free', short: 'Free' });
    expect(describeAiCost(rated({ balance: { free: 1, purchased: 0, total: 1 } }), 'proposal'))
      .toMatchObject({ shortOfCredits: true, line: 'Needs 2 credits · 1 credit left' });
    expect(describeAiCost(rated({ mode: 'byok', key: KEY }), 'proposal')).toMatchObject({ kind: 'own-key', price: null, short: 'Uses your OpenAI key' });
    expect(describeAiCost(rated({ mode: 'byok', key: null, paused: 'key_missing' }), 'proposal')).toMatchObject({ keyProblem: true });
  });

  it('says nothing for an unknown feature, before the summary loads, or for a pre-credits workspace on Vistaar AI', () => {
    expect(describeAiCost(rated(), 'not_on_the_card')).toBeNull();
    expect(describeAiCost(null, 'proposal')).toBeNull();
    expect(describeAiCost(rated({ metering: 'legacy', metered: false }), 'proposal')).toBeNull();
    // A pre-credits workspace on its own key does run on that key, so it is told so.
    expect(describeAiCost(rated({ metering: 'legacy', metered: false, mode: 'byok', key: KEY }), 'proposal'))
      .toMatchObject({ kind: 'own-key' });
  });

  it('shows the price per question under the assistant box', () => {
    withCredits(credits(rated()), <AssistantComposer value="" onChange={vi.fn()} onSubmit={vi.fn()} busy={false} />);
    expect(screen.getByTestId('ai-cost-note')).toHaveTextContent('Costs 2 credits · 87 credits left');
  });

  it('shows the proposal price beside Draft proposal and stays silent outside the credits provider', () => {
    withCredits(credits(rated()), <AiProposalSection conversationId="c1" displayName="Asha" />);
    expect(screen.getByTestId('ai-cost-note')).toHaveTextContent('Costs 2 credits');
    expect(endpoints.generateAiProposal).not.toHaveBeenCalled();
  });

  it('renders nothing at all for a pre-credits workspace, so its screens are unchanged', () => {
    withCredits(credits(rated({ metering: 'legacy', metered: false })), <AiProposalSection conversationId="c1" displayName="Asha" />);
    expect(screen.queryByTestId('ai-cost-note')).not.toBeInTheDocument();
  });
});

describe('Draft a reply shows its cost first', () => {
  it('shows the price and what is left before anything runs', async () => {
    withCredits(credits(SUMMARY()), <ReplySuggestionDialog conversationId="c1" onClose={vi.fn()} onUse={vi.fn()} />);

    expect(screen.getByTestId('ai-cost')).toHaveTextContent('Costs 1 credit · 87 credits left');
    expect(endpoints.generateAiDraft).not.toHaveBeenCalled();
  });

  it('says no credits are used on the workspace’s own key', () => {
    withCredits(credits(SUMMARY({ mode: 'byok', key: KEY })),
      <ReplySuggestionDialog conversationId="c1" onClose={vi.fn()} onUse={vi.fn()} />);

    expect(screen.getByTestId('ai-cost')).toHaveTextContent('Runs on your OpenAI key. No credits are used.');
  });

  it('shows no price at all for a workspace that is not on credits', () => {
    withCredits(credits(SUMMARY({ metering: 'legacy', metered: false })),
      <ReplySuggestionDialog conversationId="c1" onClose={vi.fn()} onUse={vi.fn()} />);

    expect(screen.queryByTestId('ai-cost')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Generate draft' })).toBeEnabled();
  });

  it('holds the button and offers Buy credits and Use my API key when out of credits (purchases on)', () => {
    const value = credits(SUMMARY({ balance: { free: 0, purchased: 0, total: 0 }, paused: 'credits', purchasesEnabled: true }));
    const onClose = vi.fn();
    withCredits(value, <ReplySuggestionDialog conversationId="c1" onClose={onClose} onUse={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Generate draft' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Use my API key' }));
    expect(value.openSettings).toHaveBeenCalledWith('key');
    expect(onClose).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Buy credits' })).toBeInTheDocument();
  });

  it('tells someone who cannot buy credits who to ask, and that writing by hand still works', () => {
    withCredits(credits(SUMMARY({ balance: { free: 0, purchased: 0, total: 0 }, paused: 'credits' }), { canManage: false }),
      <ReplySuggestionDialog conversationId="c1" onClose={vi.fn()} onUse={vi.fn()} />);

    expect(screen.queryByRole('button', { name: 'Buy credits' })).not.toBeInTheDocument();
    expect(screen.getByText(/Ask a workspace admin/)).toHaveTextContent('You can still write the reply yourself.');
  });

  it('explains a refusal from the server as a pause, and refreshes the balance', async () => {
    vi.mocked(endpoints.generateAiDraft).mockRejectedValue(new ApiError({
      status: 402, code: 'AI_CREDITS_EXHAUSTED', message: 'This workspace has run out of AI credits.', details: null,
    }));
    const value = credits(SUMMARY({ purchasesEnabled: true }));
    withCredits(value, <ReplySuggestionDialog conversationId="c1" onClose={vi.fn()} onUse={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Generate draft' }));

    expect(await screen.findByText('This workspace has run out of AI credits.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Buy credits' })).toBeInTheDocument();
    expect(value.reload).toHaveBeenCalled();
  });
});

describe('the AI banner', () => {
  it('offers both ways out of a pause to an admin (purchases on)', () => {
    const value = credits(SUMMARY({ balance: { free: 0, purchased: 0, total: 0 }, paused: 'credits', purchasesEnabled: true }));
    withCredits(value, <AiCreditsBanner view="inbox" />);

    expect(screen.getByRole('alert')).toHaveTextContent('AI is paused: this workspace is out of credits');
    fireEvent.click(screen.getByRole('button', { name: 'Buy credits' }));
    expect(value.openSettings).toHaveBeenCalledWith('credits');
    expect(screen.getByRole('button', { name: 'Use my API key' })).toBeInTheDocument();
  });

  it('never offers a silent fallback when the workspace’s own key was rejected', () => {
    withCredits(credits(SUMMARY({ mode: 'byok', key: { ...KEY, status: 'invalid' }, paused: 'key_invalid' })),
      <AiCreditsBanner view="inbox" />);

    expect(screen.getByRole('alert')).toHaveTextContent('Aiware Os does not fall back to its own key');
    expect(screen.getByRole('button', { name: 'Replace the key' })).toBeInTheDocument();
  });

  it('warns an admin when the balance is low', () => {
    withCredits(credits(SUMMARY({ balance: { free: 5, purchased: 0, total: 5 }, lowBalance: true })), <AiCreditsBanner view="leads" />);

    expect(screen.getByText('Only 5 credits left')).toBeInTheDocument();
  });

  it('suggests Draft a reply as the first action, with its price, and can be dismissed', async () => {
    vi.mocked(aiCredits.dismissAiOnboarding).mockResolvedValue({ data: { dismissed: true } } as never);
    const value = credits(SUMMARY({ balance: { free: 100, purchased: 0, total: 100 }, onboarding: { suggestedFeature: 'reply_suggestion', show: true } }));
    withCredits(value, <AiCreditsBanner view="leads" onOpenInbox={vi.fn()} />);

    const card = await screen.findByText('You have 100 credits to try the AI');
    expect(card.parentElement).toHaveTextContent('press Draft a reply. It costs 1 credit');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(aiCredits.dismissAiOnboarding).toHaveBeenCalled());
    expect(screen.queryByText('You have 100 credits to try the AI')).not.toBeInTheDocument();
  });
});

describe('the workspace API key in Settings', () => {
  it('shows only the last four characters of a connected key', () => {
    withCredits(credits(SUMMARY({ key: KEY })), <AiCreditsPanel />);

    expect(screen.getByLabelText('Key ending wxyz')).toHaveTextContent('•••• wxyz');
    expect(screen.getByText('gpt-4.1-mini')).toBeInTheDocument();
  });

  it('a failed replacement keeps the current key, and the typed key leaves the page', async () => {
    vi.mocked(aiCredits.saveProviderKey).mockRejectedValue(new ApiError({
      status: 400, code: 'AI_KEY_TEST_FAILED', message: 'OpenAI refused the key.', details: null,
    }));
    const value = credits(SUMMARY({ key: KEY }));
    withCredits(value, <AiCreditsPanel />);

    fireEvent.click(screen.getByRole('button', { name: 'Replace key' }));
    const input = screen.getByLabelText('API key') as HTMLInputElement;
    expect(input.type).toBe('password');
    fireEvent.change(input, { target: { value: 'sk-very-secret-key-123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test and replace' }));

    expect(await screen.findByText('OpenAI refused the key. Your current key is unchanged.')).toBeInTheDocument();
    // Sent once, to the one endpoint that tests and stores it.
    expect(vi.mocked(aiCredits.saveProviderKey).mock.calls.map((call) => call.slice(1))).toEqual([['openai', 'sk-very-secret-key-123']]);
    expect(input.value).toBe('');
    expect(document.body.textContent).not.toContain('sk-very-secret-key-123');
    const stored = [window.localStorage, window.sessionStorage]
      .flatMap((store) => Object.keys(store).map((name) => store.getItem(name) ?? ''));
    expect(stored.some((entry) => entry.includes('sk-very-secret-key-123'))).toBe(false);
  });

  it('cannot switch to My API Key before a key passes its test', () => {
    withCredits(credits(SUMMARY()), <AiCreditsPanel />);

    expect(screen.getByRole('radio', { name: /My API Key/ })).toBeDisabled();
    expect(screen.getByText('Connect and test a key below first.')).toBeInTheDocument();
  });

  it('says when no credit packs are on sale instead of inventing a price', () => {
    withCredits(credits(SUMMARY({ topupsAvailable: true, packs: [], purchasesEnabled: true })), <AiCreditsPanel />);

    expect(screen.getByText('No credit packs are on sale yet')).toBeInTheDocument();
  });
});

describe('credit calculator arithmetic', () => {
  const rate = { input: 3, output: 15, cached: 0.3 };

  it('bills cached input at the cached rate, inside the input rather than on top', () => {
    // 1,000 plain input x 3 + 1,000 cached x 0.3 + 500 output x 15, per million.
    expect(actionCost(rate, 2000, 500, 1000, 1)).toBeCloseTo(0.0108, 10);
  });

  it('never counts more cached tokens than there was input', () => {
    expect(actionCost(rate, 2000, 500, 5000, 1)).toBeCloseTo(0.0081, 10);
  });

  it('charges cached input at the input rate when no cached rate is set', () => {
    expect(actionCost({ ...rate, cached: null }, 2000, 500, 1000, 1)).toBeCloseTo(0.0135, 10);
  });

  it('multiplies by the requests one action makes', () => {
    expect(actionCost(rate, 2000, 500, 1000, 3)).toBeCloseTo(0.0324, 10);
  });

  it('counts whole actions a grant buys', () => {
    expect(actionsForCredits(100, 1)).toBe(100);
    expect(actionsForCredits(100, 3)).toBe(33);
    expect(actionsForCredits(100, 0)).toBeNull();
  });

  it('works out a pack margin with and without a payment fee', () => {
    const plain = packMargin({ packCredits: 500, packPrice: 499, creditsPerAction: 1, costPerAction: 0.9, feePct: null })!;
    expect(plain.providerCost).toBeCloseTo(450);
    expect(plain.margin).toBeCloseTo(49);
    const withFee = packMargin({ packCredits: 500, packPrice: 499, creditsPerAction: 1, costPerAction: 0.9, feePct: 2 })!;
    expect(withFee.net).toBeCloseTo(489.02);
    expect(withFee.margin).toBeCloseTo(39.02);
  });

  it('takes a fixed fee and tax on the fee off the sale, and only typed assumptions', () => {
    // 2% of 499 = 9.98, + 3 fixed = 12.98; 10% tax on that = 1.298; net 499 - 14.278.
    const econ = packMargin({ packCredits: 500, packPrice: 499, creditsPerAction: 1, costPerAction: 0.9, feePct: 2, feeFixed: 3, feeTaxPct: 10 })!;
    expect(econ.gatewayFee).toBeCloseTo(12.98);
    expect(econ.feeTax).toBeCloseTo(1.298);
    expect(econ.net).toBeCloseTo(484.722);
    expect(econ.netPerCredit).toBeCloseTo(0.969444, 5);
  });

  it('costs only the credits that get spent, and adds overhead per spent credit', () => {
    const econ = packMargin({ packCredits: 500, packPrice: 499, creditsPerAction: 2, costPerAction: 0.9, feePct: null,
      usedPct: 80, overheadPerCredit: 0.05 })!;
    // 400 credits spent = 200 actions; provider 180; overhead 400 x 0.05 = 20.
    expect(econ.actions).toBeCloseTo(200);
    expect(econ.providerCost).toBeCloseTo(180);
    expect(econ.overhead).toBeCloseTo(20);
    expect(econ.margin).toBeCloseTo(299);
    expect(econ.costPerSpentCredit).toBeCloseTo(0.5);
  });

  it('spreads monthly overhead over credits spent, and needs both figures', () => {
    expect(overheadPerCredit(5000, 100000)).toBeCloseTo(0.05);
    expect(overheadPerCredit(5000, null)).toBeNull();
    expect(overheadPerCredit(5000, 0)).toBeNull();
  });

  it('compares only the rate in force today for each model, never a future or unpriced one', () => {
    const row = (id: string, model: string, effectiveFrom: string, input: number | null = 1) => ({
      id, provider: 'openai', model, currency: 'USD' as const, effectiveFrom, inputPerMTok: input, outputPerMTok: 2, cachedInputPerMTok: null,
    });
    const now = Date.parse('2026-12-04T00:00:00Z');
    const picked = ratesInForce([row('old', 'a', '2026-01-01'), row('now', 'a', '2026-11-01'), row('future', 'a', '2027-01-01'),
      row('unpriced', 'b', '2026-01-01', null)], now);
    expect(picked.map((entry) => entry.id)).toEqual(['now']);
  });
});


const PACKS = [
  { id: 'starter', label: 'Starter', credits: 500, pricePaise: 49900, active: true },
  { id: 'growth', label: 'Growth', credits: 2000, pricePaise: 179900, active: true },
];

const platform = (path: string, ui: ReactNode) => {
  const [pathname, search = ''] = path.split('?');
  const router = { route: parseRoute({ pathname, search: search ? `?${search}` : '', hash: '' }), navigate: vi.fn(), setParams: vi.fn() };
  return renderAuthed(<RouterContext.Provider value={router}>{ui}</RouterContext.Provider>);
};

describe('buying credits', () => {
  it('names each Buy button after its pack, so they can be told apart', () => {
    withCredits(credits(SUMMARY({ topupsAvailable: true, packs: PACKS, purchasesEnabled: true })), <AiCreditsPanel />);

    expect(screen.getByRole('button', { name: 'Buy Starter: 500 credits for ₹499' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Buy Growth: 2,000 credits for ₹1,799' })).toBeInTheDocument();
  });

  it('drops the order id and Razorpay’s callback fields from the address after the return', async () => {
    const orderId = 'a'.repeat(24);
    window.history.replaceState(null, '', `/settings?keep=1&topup=${orderId}&razorpay_payment_id=pay_x&razorpay_signature=abc`);
    vi.mocked(aiCredits.getAiCredits).mockResolvedValue({ data: SUMMARY() } as never);
    vi.mocked(aiCredits.syncAiOrder).mockResolvedValue({ data: { id: orderId, status: 'paid', credits: 500 } } as never);
    renderAuthed(<AiCreditsProvider onOpenSettings={vi.fn()}><span>shell</span></AiCreditsProvider>);

    await waitFor(() => expect(aiCredits.syncAiOrder).toHaveBeenCalled());
    expect(vi.mocked(aiCredits.syncAiOrder).mock.calls[0][1]).toBe(orderId);
    expect(window.location.search).toBe('?keep=1');
    window.history.replaceState(null, '', '/');
  });
});

describe('platform AI screens', () => {
  it('the calculator starts from the managed model’s rate on file', async () => {
    vi.mocked(aiCredits.getProviderRates).mockResolvedValue({ data: {
      managed: { provider: 'anthropic', model: 'claude-haiku-4-5-20251001' }, providers: ['anthropic'], defaults: [],
      rates: [
        { id: 'old', provider: 'anthropic', model: 'claude-haiku-4-5-20251001', currency: 'USD', effectiveFrom: '2026-01-01T00:00:00Z',
          inputPerMTok: 0.8, outputPerMTok: 4, cachedInputPerMTok: null, cacheWritePerMTok: null, source: '', createdAt: null },
        { id: 'now', provider: 'anthropic', model: 'claude-haiku-4-5-20251001', currency: 'USD', effectiveFrom: '2026-08-01T00:00:00Z',
          inputPerMTok: 1, outputPerMTok: 5, cachedInputPerMTok: 0.1, cacheWritePerMTok: null, source: '', createdAt: null },
        { id: 'future', provider: 'anthropic', model: 'claude-haiku-4-5-20251001', currency: 'USD', effectiveFrom: '2999-01-01T00:00:00Z',
          inputPerMTok: 9, outputPerMTok: 9, cachedInputPerMTok: null, cacheWritePerMTok: null, source: '', createdAt: null },
      ],
    } } as never);
    vi.mocked(aiCredits.getPricingConfig).mockResolvedValue({ data: { rates: SUMMARY().rates, packs: PACKS, revision: 1, updatedAt: null, welcomeCredits: 100 } } as never);
    platform('/admin/ai/calculator', <CreditCalculatorView />);

    await waitFor(() => expect(screen.getByLabelText(/Output per 1M tokens/)).toHaveValue('5'));
    expect(screen.getByLabelText(/Input per 1M tokens/)).toHaveValue('1');
    expect(screen.getByLabelText(/Cached input per 1M/)).toHaveValue('0.1');
  });

  it('names the workspace on unresolved holds and requests without usage', async () => {
    vi.mocked(aiCredits.getPlatformAiOverview).mockReturnValue(new Promise(() => undefined) as never);
    vi.mocked(aiCredits.getAiMigration).mockResolvedValue({ data: { workspaces: [] } } as never);
    vi.mocked(aiCredits.getAiUnresolved).mockResolvedValue({ data: {
      staleReservations: [{ actionId: 'x1', organizationId: 'o1', workspaceName: 'Synthetic Hall', feature: 'reply_suggestion',
        featureLabel: 'Suggested reply', createdAt: null, expiresAt: null, calls: 0, okCalls: 0, reserved: { free: 1, purchased: 0 } }],
      missingUsage: [{ organizationId: 'o2', workspaceName: 'Other Venue', reason: 'PROVIDER_UNAVAILABLE', requests: 3 }],
    } } as never);
    platform('/admin/ai', <AiUsageView />);

    expect(await screen.findByRole('link', { name: 'Synthetic Hall' })).toBeInTheDocument();
    expect(screen.getByText('Suggested reply')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Other Venue' })).toBeInTheDocument();
    expect(screen.getByText('Provider error or timeout')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Open' })).not.toBeInTheDocument();
  });
});

describe('the free-credits pilot: purchases off', () => {
  const OUT = { balance: { free: 0, purchased: 0, total: 0 }, paused: 'credits' as const, purchasesEnabled: false };

  it('Draft a reply offers only Use my API key when the credits run out', () => {
    const value = credits(SUMMARY(OUT));
    withCredits(value, <ReplySuggestionDialog conversationId="c1" onClose={vi.fn()} onUse={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Generate draft' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Buy credits' })).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).not.toHaveTextContent(/buy/i);
    fireEvent.click(screen.getByRole('button', { name: 'Use my API key' }));
    expect(value.openSettings).toHaveBeenCalledWith('key');
  });

  it('a teammate is told to ask for an API key, not to buy credits', () => {
    withCredits(credits(SUMMARY(OUT), { canManage: false }),
      <ReplySuggestionDialog conversationId="c1" onClose={vi.fn()} onUse={vi.fn()} />);

    expect(screen.getByText(/Ask a workspace admin/)).toHaveTextContent('Ask a workspace admin to connect an API key.');
    expect(screen.getByText(/Ask a workspace admin/)).not.toHaveTextContent(/buy/i);
  });

  it('the pause banner and the low-balance notice never offer to buy', () => {
    const paused = credits(SUMMARY(OUT));
    const { unmount } = withCredits(paused, <AiCreditsBanner view="inbox" />);
    expect(screen.getByRole('alert')).toHaveTextContent('AI is paused: this workspace has used its AI credits');
    expect(screen.queryByRole('button', { name: 'Buy credits' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use my API key' }));
    expect(paused.openSettings).toHaveBeenCalledWith('key');
    unmount();

    withCredits(credits(SUMMARY({ balance: { free: 5, purchased: 0, total: 5 }, lowBalance: true, purchasesEnabled: false })),
      <AiCreditsBanner view="leads" />);
    expect(screen.getByText('Only 5 credits left')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Buy credits' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use my API key' })).toBeInTheDocument();
  });

  it('Settings shows the free balance and the key, with no Buy credits panel or checkout', () => {
    withCredits(credits(SUMMARY({ purchasesEnabled: false, topupsAvailable: false })), <AiCreditsPanel />);

    expect(screen.getByTestId('ai-balance')).toHaveTextContent('87 credits');
    expect(screen.queryByRole('heading', { name: 'Buy credits' })).not.toBeInTheDocument();
    expect(screen.queryByText('Purchased')).not.toBeInTheDocument();
    expect(screen.getByText(/Your remaining credits are kept if you switch/)).toBeInTheDocument();
    expect(aiCredits.listAiOrders).not.toHaveBeenCalled();
  });

  it('an operator sees no pack management, and a save sends only the rate card', async () => {
    vi.mocked(aiCredits.getPricingConfig).mockResolvedValue({ data: {
      rates: SUMMARY().rates, packs: [], revision: 3, updatedAt: null, welcomeCredits: 100, purchasesEnabled: false,
    } } as never);
    vi.mocked(aiCredits.getProviderRates).mockResolvedValue({ data: { managed: { provider: 'anthropic', model: 'claude-haiku-4-5-20251001' }, providers: [], defaults: [], rates: [] } } as never);
    vi.mocked(aiCredits.savePricingConfig).mockResolvedValue({ data: {} } as never);
    platform('/admin/ai/pricing', <AiPricingView />);

    expect(await screen.findByText(/Credit purchases are switched off on this server/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add pack' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Credits for Suggested reply')).toHaveValue('1'));
    fireEvent.submit(screen.getByRole('button', { name: 'Save pricing' }).closest('form')!);
    await waitFor(() => expect(aiCredits.savePricingConfig).toHaveBeenCalled(), { timeout: 5_000 });
    const body = vi.mocked(aiCredits.savePricingConfig).mock.calls[0][1];
    expect(body).toEqual({ expectedRevision: 3, rates: { reply_suggestion: 1 } });
  }, 20_000);

  it('the admin usage table lists grants, balances, own-key tokens and managed cost per workspace', async () => {
    const totals = { inputTokens: 0, outputTokens: 0, totalTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0,
      reasoningTokens: 0, requests: 0, usageMissing: 0, failedRequests: 0, actions: 0, credits: 0 };
    vi.mocked(aiCredits.getPlatformAiOverview).mockResolvedValue({ data: {
      trackingStartedAt: null, totals, creditsNote: null, byFeature: [], byProvider: [], byModel: [], byMode: [],
      managedCost: { providerReported: [], estimated: [], unavailableRequests: 0, unpricedModels: [] },
      filters: { features: [], providers: [] }, range: { from: null, to: null },
      byWorkspace: [{
        ...totals, organizationId: 'o1', name: 'Pilot Hall', inputTokens: 120, outputTokens: 30, totalTokens: 311, requests: 2,
        credits: 1, managed: { ...totals, totalTokens: 150, requests: 1 }, customerKey: { ...totals, totalTokens: 161, requests: 1 },
        metering: 'credits', mode: 'byok', freeGranted: 100, balance: 99,
        managedCost: { providerReported: [], estimated: [{ currency: 'USD', amount: 0.00027 }], unavailableRequests: 0, unpricedModels: [] },
      }],
    } } as never);
    vi.mocked(aiCredits.getAiMigration).mockResolvedValue({ data: { workspaces: [] } } as never);
    vi.mocked(aiCredits.getAiUnresolved).mockResolvedValue({ data: { staleReservations: [], missingUsage: [] } } as never);
    platform('/admin/ai', <AiUsageView />);

    const table = await screen.findByRole('table', { name: 'AI usage by workspace' });
    const row = within(table).getByRole('row', { name: /Pilot Hall/ });
    expect(row).toHaveTextContent('My API Key');
    expect(row).toHaveTextContent('100');
    expect(row).toHaveTextContent('99');
    expect(row).toHaveTextContent('161');
    expect(row).toHaveTextContent('$0.0003');
  });
});
