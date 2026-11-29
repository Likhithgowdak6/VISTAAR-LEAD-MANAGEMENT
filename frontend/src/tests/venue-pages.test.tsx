import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CustomerQuotePage, PublicEnquiryPage } from '../pages/VenuePublicPage';
import { type PublicQuote } from '../api/venue';

const quoteToken = 'A'.repeat(43);
const formId = 'B'.repeat(32);
const offer: PublicQuote = {
  businessName: 'Venue Studio', hallName: 'Grand Hall', startAt: '2026-12-04T12:30:00Z',
  endAt: '2026-12-04T17:30:00Z', holdUntil: '2026-12-01T12:30:00Z', timeZone: 'Asia/Kolkata',
  status: 'held',
  quote: { title: 'Reception package', details: 'Hall hire and catering', terms: '',
    totalPaise: 5000000, depositPaise: 250000, depositPaidPaise: 0, acceptedAt: null, paymentPending: false },
};
const reply = (data: unknown) => new Response(JSON.stringify({ data }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

describe('guest venue pages', () => {
  it('reads a private quote without cookies, then opens checkout only after acceptance', async () => {
    const accepted = { ...offer, quote: { ...offer.quote, acceptedAt: '2026-11-28T10:00:00Z' } };
    const fetch = vi.fn()
      .mockResolvedValueOnce(reply(offer))
      .mockResolvedValueOnce(reply(accepted))
      .mockResolvedValueOnce(reply({ ...accepted, quote: { ...accepted.quote, paymentUrl: 'https://rzp.io/venue' } }));
    vi.stubGlobal('fetch', fetch);
    window.history.replaceState({}, '', '/quote#' + quoteToken);
    render(<CustomerQuotePage />);
    expect(await screen.findByRole('heading', { name: 'Reception package' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue to deposit' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Accept quote' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to deposit' }));
    expect(await screen.findByRole('link', { name: 'Pay deposit with Razorpay' })).toHaveAttribute('href', 'https://rzp.io/venue');
    expect(fetch.mock.calls.map(([path]) => path.split('/').at(-1))).toEqual(['view', 'accept', 'checkout']);
    for (const [path, init] of fetch.mock.calls) {
      expect(path).not.toContain(quoteToken);
      expect(init.credentials).toBe('omit');
      expect(JSON.parse(init.body)).toEqual({ token: quoteToken });
    }
  });

  it('does not offer online checkout when a booking is under deposit review', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(reply({
      ...offer, status: 'awaiting_review', quote: { ...offer.quote, acceptedAt: '2026-11-28T10:00:00Z', paymentPending: true },
    })));
    window.history.replaceState({}, '', '/quote#' + quoteToken);
    render(<CustomerQuotePage />);
    expect(await screen.findByText('Deposit under review')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue to deposit' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Pay deposit with Razorpay' })).toBeNull();
  });

  it('submits an enquiry with assent and source attribution without a CRM session', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply({ businessName: 'Venue Studio', today: '2026-11-28' }))
      .mockResolvedValueOnce(reply({ received: true }));
    vi.stubGlobal('fetch', fetch);
    window.history.replaceState({}, '', '/enquire?form=' + formId + '&source=Wedding+Page');
    render(<PublicEnquiryPage />);
    const page = within(screen.getByRole('main'));
    await page.findByRole('heading', { name: 'Enquire with Venue Studio' });
    for (const [name, value] of [
      ['Your name', 'Sample Guest'], ['Phone with country code', '+919812345678'],
      ['Event date', '2026-12-05'], ['Guests', '200'], ['Budget (₹)', '150000.50'],
    ]) fireEvent.change(page.getByLabelText(name), { target: { value } });
    fireEvent.click(page.getByRole('checkbox'));
    fireEvent.click(page.getByRole('button', { name: 'Send enquiry' }));
    expect(await page.findByRole('status')).toHaveTextContent('Your enquiry was received');
    expect(fetch.mock.calls[1][1].credentials).toBe('omit');
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({
      name: 'Sample Guest', guestCount: 200, budget: '150000.50', eventDate: '2026-12-05',
      consent: true, source: 'Wedding Page',
    });
  });
});
