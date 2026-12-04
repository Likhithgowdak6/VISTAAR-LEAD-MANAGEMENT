/**
 * The public site's two stateful pieces: the plan builder (prices, dependencies, persistence)
 * and the enquiry form (success only once the server confirms, safe retries).
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../api/client';
import { navigation } from '../landing/access';
import * as landingApi from '../landing/api';
import { DEFAULT_REQUIREMENTS } from '../landing/pricing/engine';
import { DEFAULT_CATALOG, parseCatalog } from '../landing/pricing/plans';
import GetStarted from '../landing/GetStarted';
import Builder from '../landing/sections/Builder';
import Contact from '../landing/sections/Contact';
import { landingStore } from '../landing/store';

vi.mock('../landing/api', async (importOriginal) => {
  const actual = await importOriginal<typeof landingApi>();
  return { ...actual, submitInquiry: vi.fn() };
});

const submitInquiry = vi.mocked(landingApi.submitInquiry);

beforeEach(() => {
  window.localStorage.clear();
  act(() => landingStore.resetBuilder());
});

afterEach(() => {
  vi.clearAllMocks();
});

const toggle = (name: string) => fireEvent.click(screen.getByRole('switch', { name: new RegExp('^' + name) }));

describe('plan builder', () => {
  it('shows the one-time implementation fee alongside the subscription price', () => {
    const catalog = parseCatalog({ ...DEFAULT_CATALOG, plans: DEFAULT_CATALOG.plans.map((plan) =>
      plan.key === 'basic' ? { ...plan, prices: { monthlyPaise: 499900, yearlyPaise: 5699900 },
        implementationPaise: 999900 } : plan),
    });
    expect(catalog).not.toBeNull();
    act(() => landingStore.setCatalog(catalog!));
    render(<Builder />);
    expect(screen.getAllByText(/₹9,999 one-time implementation/).length).toBeGreaterThan(0);
  });

  it('recommends the smallest eligible plan and saves needs across a reload', () => {
    act(() => landingStore.setCatalog({ ...DEFAULT_CATALOG, status: 'fallback' }));
    render(<Builder />);
    expect(screen.getAllByText('Basic').length).toBeGreaterThan(0);
    toggle('Instagram DMs');
    expect(screen.getAllByText('Mid').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/contact us for.*pricing/i).length).toBeGreaterThan(0);
    const saved = JSON.parse(window.localStorage.getItem('vistaar-site:plan-builder') ?? '{}');
    expect(saved.requirements.features).toContain('instagram');
  });

  it('adds required features and switches dependents off when a requirement is removed', () => {
    render(<Builder />);
    toggle('Customer quotes and deposits');
    expect(landingStore.get().builder.requirements.features).toEqual(expect.arrayContaining(['quotes', 'billing', 'venue_bookings']));
    toggle('Billing and invoices');
    expect(landingStore.get().builder.requirements.features).not.toContain('quotes');
  });

  it('resets the builder defaults', () => {
    render(<Builder />);
    toggle('Instagram DMs');
    fireEvent.click(screen.getByRole('button', { name: /^Reset$/ }));
    expect(landingStore.get().builder.requirements).toEqual(DEFAULT_REQUIREMENTS);
  });
});

it('routes Get started to registration when open and to an access enquiry when closed', () => {
  const leave = vi.spyOn(navigation, 'assign').mockImplementation(() => undefined);
  act(() => landingStore.setSignup({ enabled: true, inviteRequired: false }));
  const rendered = render(<GetStarted />);
  expect(screen.getByRole('link', { name: /Get started/i })).toHaveAttribute('href', '/login?mode=register');

  // Closed, on a page without the enquiry form (the homepage): open it on /pricing.
  act(() => landingStore.setSignup({ enabled: false, inviteRequired: false }));
  fireEvent.click(screen.getByRole('button', { name: /Request access/i }));
  expect(leave).toHaveBeenCalledWith('/pricing#request-access');
  rendered.unmount();

  // Closed, on the full site: the form on the page switches to an access request.
  render(<><GetStarted /><Contact /></>);
  fireEvent.click(screen.getAllByRole('button', { name: /Request access/i })[0]);
  expect(landingStore.get().contact.kind).toBe('registration');
  expect(leave).toHaveBeenCalledTimes(1);
  leave.mockRestore();
  act(() => {
    landingStore.setSignup(null);
    landingStore.prefillContact({ kind: 'demo', plan: 'undecided', attachPlan: false });
  });
});

it('keeps the enquiry mode on /pricing even before the form has rendered', () => {
  const leave = vi.spyOn(navigation, 'assign').mockImplementation(() => undefined);
  window.history.replaceState(null, '', '/pricing');
  try {
    act(() => landingStore.setSignup({ enabled: false, inviteRequired: false }));
    render(<GetStarted />);
    fireEvent.click(screen.getByRole('button', { name: /Request access/i }));
    expect(leave).not.toHaveBeenCalled();
    expect(landingStore.get().contact.kind).toBe('registration');
  } finally {
    leave.mockRestore();
    window.history.replaceState(null, '', '/');
    act(() => {
      landingStore.setSignup(null);
      landingStore.prefillContact({ kind: 'demo', plan: 'undecided', attachPlan: false });
    });
  }
});

const fillContact = () => {
  fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Asha Rao' } });
  fireEvent.change(screen.getByLabelText('Business name'), { target: { value: 'Rao Events' } });
  fireEvent.change(screen.getByLabelText('Business email'), { target: { value: 'asha@raoevents.in' } });
  fireEvent.change(screen.getByLabelText(/^Phone/), { target: { value: '+91 98765 43210' } });
  fireEvent.change(screen.getByLabelText('Team size'), { target: { value: '2-5' } });
  fireEvent.click(screen.getByRole('checkbox'));
};

const send = () => fireEvent.click(screen.getByRole('button', { name: /Book my demo/ }));

describe('enquiry form', () => {
  it('explains what is missing and sends nothing', () => {
    render(<Contact />);
    send();
    expect(screen.getByText('Enter your full name.')).toBeInTheDocument();
    expect(screen.getByText('Enter a valid email, like name@business.com.')).toBeInTheDocument();
    expect(screen.getByText('Please agree to be contacted about your enquiry.')).toBeInTheDocument();
    expect(submitInquiry).not.toHaveBeenCalled();
  });

  it('shows success only after the server confirms the enquiry', async () => {
    let confirm!: (value: Awaited<ReturnType<typeof landingApi.submitInquiry>>) => void;
    submitInquiry.mockReturnValue(new Promise((resolve) => { confirm = resolve; }));
    render(<Contact />);
    fillContact();
    send();

    expect(submitInquiry).toHaveBeenCalledTimes(1);
    const payload = submitInquiry.mock.calls[0][0];
    expect(payload).toMatchObject({ kind: 'demo', name: 'Asha Rao', teamSize: '2-5', consent: true, website: '' });
    expect(payload.plan).toBeUndefined();
    expect(screen.queryByText(/it's with us/)).not.toBeInTheDocument();

    await act(async () => confirm({ success: true, data: { received: true, reference: 'VW-1A2B3C4D' } } as never));
    expect(await screen.findByText(/it's with us/)).toBeInTheDocument();
    expect(screen.getByText('VW-1A2B3C4D')).toBeInTheDocument();
  });

  it('keeps what was typed after a failure and retries with the same request id', async () => {
    submitInquiry.mockRejectedValueOnce(new Error('offline'));
    render(<Contact />);
    fillContact();
    send();

    expect(await screen.findByText(/We could not send your enquiry/)).toBeInTheDocument();
    expect(screen.queryByText(/it's with us/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Full name')).toHaveValue('Asha Rao');

    submitInquiry.mockResolvedValueOnce({ success: true, data: { received: true, reference: 'VW-00000001' } } as never);
    send();
    await screen.findByText(/it's with us/);
    expect(submitInquiry).toHaveBeenCalledTimes(2);
    expect(submitInquiry.mock.calls[1][0].requestId).toBe(submitInquiry.mock.calls[0][0].requestId);
  });

  it('tells the visitor to wait when the server rate-limits them', async () => {
    submitInquiry.mockRejectedValueOnce(new ApiError({ status: 429, code: 'RATE_LIMITED', message: 'Too many' } as never));
    render(<Contact />);
    fillContact();
    send();
    expect(await screen.findByText(/Too many attempts from this connection/)).toBeInTheDocument();
  });

  it('attaches the custom plan the visitor built', async () => {
    submitInquiry.mockResolvedValueOnce({ success: true, data: { received: true, reference: 'VW-00000002' } } as never);
    render(<><Builder /><Contact /></>);
    toggle('Instagram DMs');
    act(() => landingStore.prefillContact({ kind: 'custom_plan', plan: 'custom', attachPlan: true }));

    expect(screen.getByText('The plan you built is attached')).toBeInTheDocument();
    fillContact();
    fireEvent.click(screen.getByRole('button', { name: /Send enquiry/ }));

    await waitFor(() => expect(submitInquiry).toHaveBeenCalledTimes(1));
    const payload = submitInquiry.mock.calls[0][0];
    expect(payload.kind).toBe('custom_plan');
    expect(payload.interestedPlan).toBe('custom');
    expect(payload.plan).not.toHaveProperty('monthlyPaise');
    expect(payload.plan).toMatchObject({ billing: 'monthly', requirements: { users: 2, whatsappAccounts: 1, aiRequests: 0 }, features: ['whatsapp', 'instagram'], recommendedPlan: 'mid' });
  });
});
