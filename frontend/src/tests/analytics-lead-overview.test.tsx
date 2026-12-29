/**
 * The four cards at the top of Analytics, and the date filter they share with the reports below.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import DateRangeControl from '../components/analytics/DateRangeControl';
import TrendsChart from '../components/analytics/TrendsChart';
import type { AnalyticsRange } from '../types/analytics';

const api = vi.hoisted(() => ({
  getAnalyticsOverview: vi.fn(),
  getAnalyticsTrends: vi.fn(),
  getAnalyticsAiPerformance: vi.fn(),
  getAnalyticsBreakdowns: vi.fn(),
  getAnalyticsReminders: vi.fn(),
  getAnalyticsAttention: vi.fn(),
  downloadAttentionCsv: vi.fn(),
}));
const auth = vi.hoisted(() => ({
  authedRequest: (make: (token: string) => Promise<unknown>) => make('token'),
}));

vi.mock('../api/endpoints', () => api);
vi.mock('../auth/AuthContext', () => ({ useAuth: () => auth }));

const AnalyticsPage = (await import('../pages/AnalyticsPage')).default;

const range: AnalyticsRange = {
  preset: 'last_30_days',
  from: '2026-11-29T18:30:00.000Z',
  to: '2026-12-29T18:30:00.000Z',
  timeZone: 'Asia/Kolkata',
  days: 30,
};
const count = (value: number, definition = 'What it counts.') => ({ value, definition });
const overview = (leads: number, qualified: number, converted: number, openPipeline: number) => ({
  data: {
    range,
    aiStatusCounts: [],
    enquiryClassCounts: [],
    leadOverview: {
      asOf: '2026-12-29T09:00:00.000Z',
      leads: count(leads),
      qualified: count(qualified),
      converted: count(converted),
      openPipeline: count(openPipeline, 'Every lead still being worked right now.'),
    },
  },
});

const section = () => screen.getByRole('region', { name: 'Lead overview' });
const card = (label: string) => {
  const found = section().querySelector<HTMLElement>(`[data-metric="${label}"]`);
  if (!found) throw new Error(`No ${label} card`);
  return within(found);
};
const LABELS = ['Leads', 'Qualified', 'Converted', 'Open pipeline'];

beforeEach(() => {
  Object.values(api).forEach((mock) => mock.mockReset().mockResolvedValue({ data: null }));
  api.getAnalyticsOverview.mockResolvedValue(overview(24, 5, 3, 41));
});

describe('Lead overview', () => {
  it('shows the four CRM counts, in order, above the existing figures', async () => {
    render(<AnalyticsPage />);
    expect(await card('Leads').findByText('24')).toBeInTheDocument();
    expect(card('Qualified').getByText('5')).toBeInTheDocument();
    expect(card('Converted').getByText('3')).toBeInTheDocument();
    expect(card('Open pipeline').getByText('41')).toBeInTheDocument();
    expect(within(section()).getAllByRole('heading').map((node) => node.textContent)).toEqual(LABELS);
    const existing = await screen.findByRole('region', { name: 'Key figures' });
    expect(section().compareDocumentPosition(existing) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('labels Open pipeline as a snapshot and explains it on request', async () => {
    render(<AnalyticsPage />);
    expect(card('Open pipeline').getByText('Right now, all dates')).toBeInTheDocument();
    await card('Open pipeline').findByText('41');
    fireEvent.click(card('Open pipeline').getByRole('button', { name: /what "Open pipeline" counts/i }));
    expect(card('Open pipeline').getByText('Every lead still being worked right now.')).toBeInTheDocument();
  });

  it('shows a counted zero as 0', async () => {
    api.getAnalyticsOverview.mockResolvedValue(overview(0, 0, 0, 0));
    render(<AnalyticsPage />);
    await card('Leads').findByText('0');
    LABELS.forEach((label) => expect(card(label).getByText('0')).toBeInTheDocument());
  });

  it('shows a dash, not a zero, when the server does not send the counts', async () => {
    api.getAnalyticsOverview.mockResolvedValue({ data: { range, aiStatusCounts: [], enquiryClassCounts: [] } });
    render(<AnalyticsPage />);
    await card('Leads').findByText('—');
    LABELS.forEach((label) => expect(card(label).getByText('—')).toBeInTheDocument());
  });

  it('shows no number while the next period loads, then that period', async () => {
    render(<AnalyticsPage />);
    await card('Leads').findByText('24');
    let finish = (_value: unknown) => {};
    api.getAnalyticsOverview.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Yesterday' }));
    await waitFor(() => expect(section()).toHaveAttribute('aria-busy', 'true'));
    expect(card('Leads').queryByText('24')).not.toBeInTheDocument();
    finish(overview(2, 1, 0, 41));
    expect(await card('Leads').findByText('2')).toBeInTheDocument();
    expect(section()).toHaveAttribute('aria-busy', 'false');
  });

  it('shows dashes with the error, and recovers on Retry', async () => {
    api.getAnalyticsOverview.mockRejectedValue(new Error('Analytics is unavailable.'));
    render(<AnalyticsPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Analytics is unavailable.');
    LABELS.forEach((label) => expect(card(label).getByText('—')).toBeInTheDocument());
    api.getAnalyticsOverview.mockResolvedValue(overview(24, 5, 3, 41));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await card('Leads').findByText('24')).toBeInTheDocument();
  });
});

describe('The shared date filter', () => {
  it('shows no old number while a custom range is missing its dates', async () => {
    render(<AnalyticsPage />);
    await card('Leads').findByText('24');
    fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
    LABELS.forEach((label) => expect(card(label).getByText('—')).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-10' } });
    expect(await card('Leads').findByText('24')).toBeInTheDocument();
    expect(api.getAnalyticsOverview).toHaveBeenLastCalledWith(expect.objectContaining({
      query: { preset: 'custom', fromDate: '2026-12-01', toDate: '2026-12-10' } }));
  });

  it('names the year on the chart only when the days cross one', async () => {
    const point = (day: string) => ({ day, conversationsCreated: 1, enquiriesConfirmed: 0,
      inboundMessages: 0, outboundMessagesDelivered: 0 });
    const chart = (first: string) => render(
      <TrendsChart trends={{ range, points: [point(first), point('2026-12-29')], definitions: {} }} />);
    chart('2025-03-10');
    expect(screen.getByText(/10.*2025|2025.*10/)).toBeInTheDocument();
    cleanup();
    chart('2026-12-10');
    expect(screen.queryByText(/2026/)).not.toBeInTheDocument();
  });

  it('opens on the existing default, the last 30 days', async () => {
    render(<AnalyticsPage />);
    await card('Leads').findByText('24');
    expect(screen.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true');
    expect(api.getAnalyticsOverview).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: { preset: 'last_30_days' } }));
  });

  it.each([
    ['All time', 'all_time'], ['Today', 'today'], ['Yesterday', 'yesterday'], ['This week', 'this_week'],
  ])('%s asks the cards and every report for the same period', async (label, preset) => {
    render(<AnalyticsPage />);
    await card('Leads').findByText('24');
    expect(screen.getAllByRole('group', { name: 'Date range' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: label }));
    const reports = [api.getAnalyticsOverview, api.getAnalyticsTrends, api.getAnalyticsAiPerformance,
      api.getAnalyticsBreakdowns, api.getAnalyticsReminders, api.getAnalyticsAttention];
    await waitFor(() => reports.forEach((report) => expect(report).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: { preset } }))));
  });

  it.each<[string, Partial<AnalyticsRange>, RegExp]>([
    // Midnight to midnight in India: the day named is the 28th, whatever zone this browser is in.
    ['yesterday', { preset: 'yesterday', from: '2026-12-27T18:30:00.000Z', to: '2026-12-28T18:30:00.000Z' }, /^Showing \D*28\D+2026 · day boundaries in Asia\/Kolkata$/],
    ['this_week', { preset: 'this_week', from: '2026-12-27T18:30:00.000Z', to: '2026-12-29T18:30:00.000Z' }, /28\D+2026 – \D*29\D+2026/],
    ['all_time', { preset: 'all_time', from: '1999-12-31T18:30:00.000Z' }, /^Showing everything up to \D*29\D+2026/],
  ])('says which days %s covers, in the workspace timezone', (_name, patch, text) => {
    const resolved = { ...range, ...patch };
    render(<DateRangeControl preset={resolved.preset} fromDate="" toDate="" resolved={resolved}
      onPresetChange={vi.fn()} onCustomChange={vi.fn()} />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });
});
