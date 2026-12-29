import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { apiFetch } from '../api/client';
import { LeadStudio } from '../components/LeadStudio';

vi.mock('../api/client', async (original) => ({
  ...(await original<object>()),
  apiFetch: vi.fn(),
}));
const authedRequest = (call: (token: string) => unknown) => call('token');
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ authedRequest }) }));

const request = vi.mocked(apiFetch);
const meeting = (id: string, title: string, extra = {}) => ({
  id,
  title,
  start: '2030-01-07T08:30:00Z',
  minutes: 30,
  provider: 'google',
  state: 'booked',
  link: 'https://meet.google.com/abc-defg-hij',
  moving: null,
  ...extra,
});
let meetings = [meeting('m1', 'Site visit'), meeting('m2', 'Design review')];
let available = true;
let moveFails = false;

const sent = (path: string) =>
  request.mock.calls.filter(([url]) => String(url).endsWith(path)).map(([, options]) => options?.body);
const card = (title: string) => within(screen.getByText(new RegExp(title + ' ·')).closest('article')!);
const check = (title: string) => card(title).getByRole('button', { name: 'Check time for this move' });
const move = (title: string) => card(title).getByRole('button', { name: 'Move to selected time' });
const confirmation = () => screen.getByLabelText(/Customer confirmed the selected time/);

async function openMeet() {
  render(<LeadStudio id="lead1" onTasks={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /Call & meeting summaries/ }));
  fireEvent.click(await screen.findByText('Meet'));
  await screen.findByText(/Site visit ·/);
  await waitFor(() => expect(screen.queryByText('Working…')).toBeNull());
}
const pickTime = (value = '2030-01-07T14:15') =>
  fireEvent.change(screen.getByLabelText(/^Start/), { target: { value } });

describe('moving a booked meeting', () => {
  beforeEach(() => {
    meetings = [meeting('m1', 'Site visit'), meeting('m2', 'Design review')];
    available = true;
    moveFails = false;
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    request.mockReset();
    request.mockImplementation(async (path) => {
      if (String(path).endsWith('/availability')) return { available, alternatives: ['2030-01-07T10:30:00Z'] };
      if (String(path).endsWith('/move')) {
        if (moveFails) throw new Error('Google did not confirm the new time.');
        return { ok: true };
      }
      return { memory: '', facts: {}, notes: [], requests: [], meetings, calendly: '', duration: 30 };
    });
  });

  it('says which meeting is moving, then moves only that one', async () => {
    await openMeet();
    expect(check('Site visit')).toBeDisabled();
    pickTime();
    fireEvent.click(check('Site visit'));
    await card('Site visit').findByText(/can move to the selected time/);
    expect(sent('/availability')).toEqual([
      expect.objectContaining({ meeting: 'm1', minutes: 30, start: new Date('2030-01-07T14:15').toISOString() }),
    ]);

    expect(move('Site visit')).toBeDisabled();
    fireEvent.click(confirmation());
    expect(move('Site visit')).toBeEnabled();
    expect(move('Design review')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save meeting request' })).toBeDisabled();

    fireEvent.click(move('Site visit'));
    await screen.findByText('Meeting moved.');
    expect(sent('/meeting/m1/move')).toEqual([expect.objectContaining({ confirmed: true, minutes: 30 })]);
    expect(move('Site visit')).toBeDisabled();
    expect(confirmation()).not.toBeChecked();
  });

  it('does not offer a move from an ordinary check, an unavailable time or a changed time', async () => {
    await openMeet();
    pickTime();
    fireEvent.click(confirmation());
    fireEvent.click(screen.getByRole('button', { name: 'Check Google Calendar' }));
    await screen.findByText('Available at last check');
    expect(sent('/availability')[0]).not.toHaveProperty('meeting');
    expect(move('Site visit')).toBeDisabled();

    fireEvent.click(check('Site visit'));
    await waitFor(() => expect(move('Site visit')).toBeEnabled());
    pickTime('2030-01-07T15:00');
    expect(move('Site visit')).toBeDisabled();

    available = false;
    fireEvent.click(confirmation());
    fireEvent.click(check('Site visit'));
    await card('Site visit').findByText(/cannot move to the selected time/);
    expect(move('Site visit')).toBeDisabled();
  });

  it('shows the old time and the unconfirmed one when Google does not answer', async () => {
    await openMeet();
    pickTime();
    fireEvent.click(check('Site visit'));
    await card('Site visit').findByText(/can move to the selected time/);
    fireEvent.click(confirmation());
    moveFails = true;
    meetings = [meeting('m1', 'Site visit', { moving: '2030-01-07T08:45:00Z' })];
    fireEvent.click(move('Site visit'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Google did not confirm the new time.');
    expect(await card('Site visit').findByText(/Google has not confirmed the move to/)).toBeInTheDocument();
    expect(card('Site visit').getByRole('button', { name: 'Refresh link' })).toBeEnabled();
  });
});
