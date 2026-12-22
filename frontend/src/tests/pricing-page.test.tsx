/**
 * /pricing leads with the Basic offer read from the catalog (GET /public/plans), and stays about
 * prices; /demo keeps the product tour and carries no prices; the homepage is neither.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import * as endpointsApi from '../api/endpoints';
import { navigation } from '../landing/access';
import HomePage from '../landing/HomePage';
import LandingPage from '../landing/LandingPage';
import PricingPage from '../landing/PricingPage';
import * as plans from '../landing/pricing/plans';
import { DEFAULT_CATALOG, parseCatalog, type PlanCatalog } from '../landing/pricing/plans';
import { landingStore } from '../landing/store';

// Tests may use `any` for Vitest mocks of untyped endpoint modules.
const endpoints = endpointsApi as any;

vi.mock('../api/endpoints');
vi.mock('../landing/pricing/plans', async (importOriginal) => {
  const actual = await importOriginal<typeof plans>();
  return { ...actual, fetchCatalog: vi.fn() };
});

const PRICES = {
  basic: { monthlyPaise: 80_000, yearlyPaise: 5_699_900 },
  mid: { monthlyPaise: 999_900, yearlyPaise: 10_799_900 },
  max: { monthlyPaise: 1_999_900, yearlyPaise: 21_599_900 },
};

/** What GET /public/plans returns for a populated catalog after the Basic ₹800 update. */
const liveCatalog = (basic: { monthlyPaise: number | null; yearlyPaise: number | null } = PRICES.basic): PlanCatalog =>
  parseCatalog({
    features: DEFAULT_CATALOG.features,
    plans: DEFAULT_CATALOG.plans.map((plan) => ({
      ...plan, prices: plan.key === 'basic' ? basic : PRICES[plan.key], implementationPaise: plan.key === 'basic' ? 999_900 : 1_999_900,
    })),
  })!;

const signup = (enabled: boolean) => endpoints.getSignupOptions.mockResolvedValue({ data: { enabled, inviteRequired: false } });

beforeAll(async () => { await import('../landing/sections/Demo'); }, 60_000);

beforeEach(() => {
  act(() => { landingStore.setSignup(null); landingStore.setCatalog(DEFAULT_CATALOG); });
  vi.mocked(plans.fetchCatalog).mockResolvedValue(liveCatalog());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('/pricing', () => {
  it('leads with Basic at the catalog price: ₹800 a month, GST treatment and what it includes', async () => {
    signup(true);
    render(<PricingPage />);

    const heading = await screen.findByRole('heading', { level: 1, name: 'Basic CRM for ₹800 a month.' });
    expect(vi.mocked(plans.fetchCatalog)).toHaveBeenCalledTimes(1);
    const offer = heading.closest('section')!;
    expect(offer.id).toBe('offer');
    // The first section on the page, before every plan card and the comparison.
    expect(document.querySelector('main > section')).toBe(offer);
    expect(offer.compareDocumentPosition(document.getElementById('pricing')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(within(offer).getByText('₹800')).toBeInTheDocument();
    expect(within(offer).getByText('/month')).toBeInTheDocument();
    expect(within(offer).getByText(/Billed monthly\. Prices exclude GST and are confirmed during setup\. Meta messaging fees are separate\./)).toBeInTheDocument();
    expect(within(offer).getByText('₹9,999 one-time implementation.')).toBeInTheDocument();

    const basic = DEFAULT_CATALOG.plans.find((plan) => plan.key === 'basic')!;
    expect(within(offer).getByText(`${basic.limits.users} team members`)).toBeInTheDocument();
    const features = within(offer).getByRole('list', { name: 'Features in Basic' });
    const labels = DEFAULT_CATALOG.features.filter((f) => basic.features.includes(f.key)).map((f) => f.label);
    expect(within(features).getAllByRole('listitem').map((li) => li.textContent)).toEqual(labels);

    await waitFor(() => expect(within(offer).getByRole('link', { name: /Get started with Basic/ })).toHaveAttribute('href', '/login?mode=register&plan=basic'));
    expect(within(offer).getByRole('link', { name: 'See demo' })).toHaveAttribute('href', '/demo');
    expect(document.title).toBe('Pricing · Aiware Os');
  });

  it('asks for access on the page itself when sign-up is closed', async () => {
    signup(false);
    const leave = vi.spyOn(navigation, 'assign').mockImplementation(() => undefined);
    render(<PricingPage />);
    const offer = (await screen.findByRole('heading', { level: 1, name: /Basic CRM for ₹800/ })).closest('section')!;
    fireEvent.click(await within(offer).findByRole('button', { name: /Request access/ }));
    expect(leave).not.toHaveBeenCalled();
    expect(landingStore.get().contact).toMatchObject({ kind: 'registration', plan: 'basic' });
  });

  it('shows "Contact us for pricing" when Basic has no approved monthly price', async () => {
    signup(true);
    vi.mocked(plans.fetchCatalog).mockResolvedValue(liveCatalog({ monthlyPaise: null, yearlyPaise: null }));
    render(<PricingPage />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Start with Basic CRM.' })).toBeInTheDocument();
    await waitFor(() => expect(landingStore.get().catalog.status).toBe('live'));
    const offer = document.getElementById('offer')!;
    expect(within(offer).getByRole('button', { name: /Contact us for pricing/ })).toBeInTheDocument();
    expect(within(offer).queryByText('/month')).not.toBeInTheDocument();
  });

  it('keeps only pricing content: plans, comparison, builder, pricing questions and the enquiry form', async () => {
    signup(true);
    render(<PricingPage />);
    await screen.findByRole('heading', { level: 1, name: /Basic CRM for ₹800/ });
    for (const id of ['offer', 'pricing', 'compare', 'builder', 'pricing-faq', 'contact']) expect(document.getElementById(id)).not.toBeNull();
    for (const id of ['demo', 'features', 'workflow', 'integrations', 'solutions', 'benefits', 'how-it-works']) expect(document.getElementById(id)).toBeNull();
    const faq = document.getElementById('pricing-faq')!;
    expect(within(faq).getByText('Do prices include GST?')).toBeInTheDocument();
    expect(within(faq).queryByText('What is Aiware Os?')).not.toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Pricing' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Demo' })).toHaveAttribute('href', '/demo');
  });

  it('is a different page from the homepage', async () => {
    signup(true);
    const home = render(<HomePage />);
    const homeHeadings = screen.getAllByRole('heading').map((h) => h.getAttribute('aria-label') ?? h.textContent);
    home.unmount();
    render(<PricingPage />);
    await screen.findByRole('heading', { level: 1, name: /Basic CRM for ₹800/ });
    const pricingHeadings = screen.getAllByRole('heading').map((h) => h.getAttribute('aria-label') ?? h.textContent);
    expect(pricingHeadings.filter((heading) => homeHeadings.includes(heading))).toEqual([]);
  });
});

describe('/demo', () => {
  it('keeps the product tour and the enquiry form, without plans or prices', async () => {
    signup(true);
    render(<LandingPage />);
    await screen.findByRole('heading', { level: 1, name: /Every lead/ });
    await waitFor(() => expect(document.getElementById('contact')).not.toBeNull());
    for (const id of ['features', 'workflow', 'integrations', 'solutions', 'faq', 'contact']) expect(document.getElementById(id)).not.toBeNull();
    for (const id of ['offer', 'pricing', 'compare', 'builder', 'finder', 'roi', 'pricing-faq']) expect(document.getElementById(id)).toBeNull();
    expect(document.body.textContent).not.toMatch(/\/month|a month|billed yearly/i);
    expect(screen.queryByText('Do prices include GST?')).not.toBeInTheDocument();
    expect(document.title).toBe('Product tour and interactive demo · Aiware Os');
  });

  it('points every plan and pricing link at /pricing', async () => {
    signup(true);
    const leave = vi.spyOn(navigation, 'assign').mockImplementation(() => undefined);
    render(<LandingPage />);
    await screen.findByRole('heading', { level: 1, name: /Every lead/ });
    await waitFor(() => expect(document.getElementById('solutions')).not.toBeNull());
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Pricing' })).toHaveAttribute('href', '/pricing');
    screen.getAllByRole('link', { name: 'View pricing' }).forEach((link) => expect(link).toHaveAttribute('href', '/pricing'));
    const footer = screen.getByRole('navigation', { name: 'Footer' });
    expect(within(footer).getByRole('link', { name: 'Pricing' })).toHaveAttribute('href', '/pricing#pricing');
    expect(within(footer).getByRole('link', { name: 'Features' })).toHaveAttribute('href', '#features');
    fireEvent.click(screen.getByRole('button', { name: /Tailor it on pricing/ }));
    expect(leave).toHaveBeenCalledWith('/pricing#builder');
  });
});
