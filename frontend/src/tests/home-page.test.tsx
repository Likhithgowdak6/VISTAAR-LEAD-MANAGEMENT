/**
 * The short homepage at "/": four sections, one primary action, and every other path leading to
 * the full site at /pricing - without loading it, its plans or its prices.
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
  it('says what the product does and offers one next step, in six sections', async () => {
    signup(true);
    render(<HomePage />);

    expect(screen.getByRole('heading', { level: 1, name: 'Manage leads and follow-ups in one place.' })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.getAttribute('aria-label') ?? h.textContent)).toEqual([
      'What changes for your team.',
      'One enquiry, start to finish.',
      'How it works',
      'Choosing a plan.',
      'Bring every lead into one place.',
    ]);
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Every new lead lands in one list', 'Staff reply from a shared inbox', 'See which enquiries need attention',
    ]);
    expect(screen.getByText(/Bring new enquiries, WhatsApp conversations and follow-ups into one workspace/)).toBeInTheDocument();
    expect(document.title).toBe('VISTAAR CRM — Manage leads and follow-ups in one place');

    // Registration once sign-up is known to be open.
    const getStarted = await screen.findAllByRole('link', { name: /Get started/ });
    expect(getStarted.length).toBeGreaterThanOrEqual(2);
    getStarted.forEach((link) => expect(link).toHaveAttribute('href', '/login?mode=register'));
  });

  it('keeps the navigation to Pricing, Sign in and the primary action', () => {
    signup(true);
    render(<HomePage />);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Pricing' })).toHaveAttribute('href', '/pricing');
    expect(within(nav).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
    expect(within(nav).getByRole('link', { name: /Get started/ })).toBeInTheDocument();
    expect(within(nav).getAllByRole('link')).toHaveLength(4); // the logo, Pricing, Sign in, Get started
  });

  it('sends every deeper question to the matching place on /pricing', () => {
    signup(true);
    render(<HomePage />);
    expect(screen.getByRole('link', { name: 'See plans' })).toHaveAttribute('href', '/pricing#pricing');
    expect(screen.getByRole('link', { name: /Explore the interactive demo/ })).toHaveAttribute('href', '/pricing#demo');
    expect(screen.getByRole('link', { name: /Compare plans/ })).toHaveAttribute('href', '/pricing#pricing');
    expect(screen.getByRole('link', { name: 'Book a demo' })).toHaveAttribute('href', '/pricing#book-demo');
    const footer = screen.getByRole('navigation', { name: 'Footer' });
    expect(within(footer).getByRole('link', { name: 'Features' })).toHaveAttribute('href', '/pricing#features');
    expect(within(footer).getByRole('link', { name: 'Contact' })).toHaveAttribute('href', '/pricing#contact');
    expect(within(footer).getByRole('link', { name: 'Privacy policy' })).toHaveAttribute('href', '/privacy.html');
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

  it('walks through one sample enquiry with three callouts', () => {
    signup(true);
    render(<HomePage />);
    const callouts = ['A new lead appears', 'The chat sits beside his details', 'The next action is tracked'];
    callouts.forEach((name) => expect(screen.getByRole('button', { name: new RegExp(name) })).toHaveAttribute('aria-pressed', 'false'));
    fireEvent.click(screen.getByRole('button', { name: /The next action is tracked/ }));
    expect(screen.getByRole('button', { name: /The next action is tracked/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/Sample enquiry/)).toBeInTheDocument();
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
