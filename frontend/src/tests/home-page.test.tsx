/**
 * The short homepage at "/": hero, benefits, how it works and a closing call to action, with View
 * pricing (/pricing) and See demo (/demo) as the next steps - without loading either page, the
 * plans or the prices.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as endpointsApi from '../api/endpoints';
import { navigation } from '../landing/access';
import HomePage from '../landing/HomePage';
import * as plans from '../landing/pricing/plans';
import { landingStore } from '../landing/store';

// Tests may use `any` for Vitest mocks of untyped endpoint modules.
const endpoints = endpointsApi as any;

vi.mock('../api/endpoints');
vi.mock('../landing/pricing/plans', async (importOriginal) => {
  const actual = await importOriginal<typeof plans>();
  return { ...actual, fetchCatalog: vi.fn(actual.fetchCatalog) };
});

const signup = (enabled: boolean) => endpoints.getSignupOptions.mockResolvedValue({ data: { enabled, inviteRequired: false } });

beforeEach(() => {
  act(() => landingStore.setSignup(null));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('homepage', () => {
  it('says what the product does in a hero, three benefits, how it works and a closing action', async () => {
    signup(true);
    render(<HomePage />);

    expect(screen.getByRole('heading', { level: 1, name: 'Manage leads and follow-ups in one place.' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.getAttribute('aria-label') ?? h.textContent)).toEqual([
      'What changes for your team.',
      'How it works',
      'Bring every lead into one place.',
    ]);
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Every new lead lands in one list', 'Staff reply from a shared inbox', 'See which enquiries need attention',
    ]);
    expect(screen.getByText(/Bring new enquiries, WhatsApp conversations and follow-ups into one workspace/)).toBeInTheDocument();
    expect(document.title).toBe('Aiware Os — Manage leads and follow-ups in one place');

    // Registration once sign-up is known to be open: the header keeps the primary action.
    const getStarted = await screen.findAllByRole('link', { name: /Get started/ });
    getStarted.forEach((link) => expect(link).toHaveAttribute('href', '/login?mode=register'));
  });

  it('keeps the navigation to Pricing, Demo, Sign in and the primary action', () => {
    signup(true);
    render(<HomePage />);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Pricing' })).toHaveAttribute('href', '/pricing');
    expect(within(nav).getByRole('link', { name: 'Demo' })).toHaveAttribute('href', '/demo');
    expect(within(nav).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
    expect(within(nav).getByRole('link', { name: /Get started/ })).toBeInTheDocument();
    expect(within(nav).getAllByRole('link')).toHaveLength(5); // the logo, Pricing, Demo, Sign in, Get started
  });

  it('offers View pricing and See demo, and sends the footer to the page that has each section', () => {
    signup(true);
    render(<HomePage />);
    const pricing = screen.getAllByRole('link', { name: /View pricing/ });
    const demo = screen.getAllByRole('link', { name: 'See demo' });
    expect(pricing).toHaveLength(2); // hero and closing action
    expect(demo).toHaveLength(2);
    pricing.forEach((link) => expect(link).toHaveAttribute('href', '/pricing'));
    demo.forEach((link) => expect(link).toHaveAttribute('href', '/demo'));
    const footer = screen.getByRole('navigation', { name: 'Footer' });
    expect(within(footer).getByRole('link', { name: 'Pricing' })).toHaveAttribute('href', '/pricing#pricing');
    expect(within(footer).getByRole('link', { name: 'Features' })).toHaveAttribute('href', '/demo#features');
    expect(within(footer).getByRole('link', { name: 'Interactive demo' })).toHaveAttribute('href', '/demo#demo');
    expect(within(footer).getByRole('link', { name: 'FAQ' })).toHaveAttribute('href', '/demo#faq');
    expect(within(footer).getByRole('link', { name: 'Contact' })).toHaveAttribute('href', '/demo#contact');
    expect(within(footer).getByRole('link', { name: 'Privacy policy' })).toHaveAttribute('href', '/privacy.html');
  });

  it('carries no feature tour, interactive demo or plan comparison', () => {
    signup(true);
    render(<HomePage />);
    expect(screen.queryByText(/Choosing a plan/)).not.toBeInTheDocument();
    expect(screen.queryByText(/One enquiry, start to finish/)).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(document.getElementById('demo')).toBeNull();
    expect(document.getElementById('pricing')).toBeNull();
  });

  it('asks for access on /pricing when sign-up is closed', async () => {
    signup(false);
    const leave = vi.spyOn(navigation, 'assign').mockImplementation(() => undefined);
    render(<HomePage />);
    const buttons = await screen.findAllByRole('button', { name: /Request access/ });
    expect(screen.queryByRole('link', { name: /Get started/ })).not.toBeInTheDocument();
    fireEvent.click(buttons[0]);
    expect(leave).toHaveBeenCalledWith('/pricing#request-access');
  });

  it('shows no prices and does not load the plans', () => {
    signup(true);
    render(<HomePage />);
    expect(document.body.textContent).not.toMatch(/₹/);
    expect(vi.mocked(plans.fetchCatalog)).not.toHaveBeenCalled();
  });

  it('gives each step a concrete example', () => {
    signup(true);
    render(<HomePage />);
    expect(screen.getAllByText(/For example:/)).toHaveLength(3);
  });

  it('lets the visitor step through how it works', () => {
    signup(true);
    render(<HomePage />);
    const step = screen.getByRole('button', { name: /Track the follow-up/ });
    // The autoplay is not announced; only a step the visitor picks is.
    expect(screen.queryByText(/Step \d of 3/)).not.toBeInTheDocument();
    fireEvent.click(step);
    expect(step).toHaveAttribute('aria-current', 'step');
    expect(screen.getByText('Step 3 of 3: Track the follow-up')).toBeInTheDocument();
  });
});
