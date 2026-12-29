import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as client from '../api/client';
import * as endpoints from '../api/endpoints';
import { LeadStudio } from '../components/LeadStudio';
import { AUTH_PAYLOAD, renderAuthed } from './lead-helpers';

vi.mock('../api/endpoints', () => ({ refresh: vi.fn() }));
vi.mock('../api/client', async (load) => ({ ...(await load<typeof client>()), apiFetch: vi.fn() }));

const api = vi.mocked(client.apiFetch);
const IMPORT = '/studio/lead/l1/meeting/m1/transcript';
const NOTES = 'Notes or transcript';
let notes: unknown[] = [];
let transcript: () => Promise<unknown>;

const refuse = (code: string, details: unknown = null) => () =>
  Promise.reject(new client.ApiError({ status: 409, code, message: 'server wording', details }));
const imports = () => api.mock.calls.filter(([path]) => path === IMPORT);

async function openWorkspace(permissions = ['settings.manage', 'ai.generate']) {
  vi.mocked(endpoints.refresh).mockResolvedValue(AUTH_PAYLOAD({ permissions }) as never);
  renderAuthed(<LeadStudio id="l1" onTasks={vi.fn()} />);
  await waitFor(() => expect(endpoints.refresh).toHaveBeenCalled());
  await new Promise((done) => setTimeout(done));
  fireEvent.click(screen.getByRole('button', { name: 'Calls, meetings & memory' }));
  await screen.findByLabelText(NOTES);
}

async function importNotes() {
  fireEvent.click(screen.getByRole('button', { name: 'Meet' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Import Meet notes' }));
}

describe('importing a Google Meet transcript', () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    notes = [];
    transcript = () => Promise.resolve({ text: 'Asha: Hello' });
    api.mockImplementation((path, options) => {
      if (path === IMPORT) return transcript() as never;
      if (path === '/studio/lead/l1/notes') {
        notes = [
          {
            id: 'n1',
            kind: 'meeting',
            at: '2026-12-29T10:00:00Z',
            summary: 'Budget agreed',
            facts: [],
            actions: ['Send the quote'],
            nextStep: 'Quote',
            reply: '',
          },
        ];
        return Promise.resolve({ id: 'n1' }) as never;
      }
      if (options?.method === 'POST') return Promise.resolve({ id: 'x' }) as never;
      return Promise.resolve({
        memory: '',
        facts: {},
        notes,
        requests: [],
        calendly: '',
        duration: 30,
        meetings: [
          {
            id: 'm1',
            title: 'Review',
            start: '2026-12-29T09:00:00Z',
            minutes: 30,
            provider: 'google',
            state: 'booked',
            link: 'https://meet.google.com/abc-defg-hij',
          },
        ],
      }) as never;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('goes from import to a reminder only through the person', async () => {
    await openWorkspace();
    await importNotes();
    expect(await screen.findByLabelText(NOTES)).toHaveValue('Asha: Hello');
    expect(imports()[0]?.[1]).toMatchObject({ method: 'POST', body: { consent: true } });
    const paths = () => api.mock.calls.map(([path]) => path);
    expect(paths()).not.toContain('/studio/lead/l1/notes');

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Summarise & suggest actions' }));
    fireEvent.click(await screen.findByRole('button', { name: '+ Send the quote' }));
    expect(screen.getByLabelText('My next action')).toHaveValue('Send the quote');
    expect(paths()).not.toContain('/studio/lead/l1/task');

    fireEvent.change(screen.getByLabelText('Remind me at'), { target: { value: '2027-01-05T10:00' } });
    const create = screen.getByRole('button', { name: 'Create reminder' });
    fireEvent.click(create);
    // Nothing can be pressed twice while the first request is running.
    expect(create).toBeDisabled();
    await screen.findByText('Reminder added to Tasks');
    expect(paths().filter((path) => path === '/studio/lead/l1/task')).toHaveLength(1);
    expect(api.mock.calls.find(([path]) => path === '/studio/lead/l1/task')?.[1]?.body).toMatchObject({
      title: 'Send the quote',
      source: 'n1',
    });
  });

  it('does nothing without permission, and warns before replacing typed notes', async () => {
    vi.mocked(window.confirm).mockReturnValue(false);
    await openWorkspace();
    fireEvent.change(screen.getByLabelText(NOTES), { target: { value: 'my own notes' } });
    await importNotes();
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('replace the unsaved notes'));
    expect(imports()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Notes' }));
    expect(screen.getByLabelText(NOTES)).toHaveValue('my own notes');
  });

  it.each([
    ['MEET_OFF', 'Transcript import is switched off', false],
    ['MEET_RECONNECT', 'Google needs to be reconnected', true],
    ['MEET_PERMISSION', 'Transcript permission is missing', true],
    ['MEET_API_DISABLED', 'The Google Meet API is not switched on', true],
    ['MEET_ACCESS_DENIED', 'This Google account cannot read the transcript', false],
    ['MEET_NO_LINK', 'No Google Meet link yet', false],
    ['MEET_NOT_FINISHED', 'The meeting has not finished', true],
    ['MEET_PROCESSING', 'Google is still preparing the transcript', true],
    ['MEET_NO_TRANSCRIPT', 'This meeting has no transcript', true],
    ['MEET_NOT_FOUND', 'Google has no record of this call', true],
    ['MEET_EXPIRED', 'This transcript is no longer available here', false],
    ['MEET_MULTIPLE', 'There is more than one transcript', false],
    ['MEET_TOO_LONG', 'The transcript is too long to import at once', false],
    ['MEET_BUSY', 'Google Meet is busy', true],
    ['MEET_UNAVAILABLE', 'Google Meet did not answer', true],
    ['SOMETHING_ELSE', 'The transcript could not be imported', true],
  ])('explains %s and keeps manual notes open', async (code, title, retry) => {
    transcript = refuse(code);
    await openWorkspace();
    fireEvent.change(screen.getByLabelText(NOTES), { target: { value: 'my own notes' } });
    await importNotes();
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(Boolean(screen.queryByRole('button', { name: 'Try again' }))).toBe(retry);
    fireEvent.click(screen.getByRole('button', { name: 'Paste or type notes instead' }));
    expect(screen.getByLabelText(NOTES)).toHaveValue('my own notes');
    expect(screen.getByRole('button', { name: 'Meeting' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('imports on a retry once Google has finished', async () => {
    transcript = refuse('MEET_PROCESSING');
    await openWorkspace();
    await importNotes();
    const again = await screen.findByRole('button', { name: 'Try again' });
    transcript = () => Promise.resolve({ text: 'Asha: Ready now' });
    fireEvent.click(again);
    expect(await screen.findByLabelText(NOTES)).toHaveValue('Asha: Ready now');
    expect(window.confirm).toHaveBeenCalledTimes(1);
  });

  it('gives setup steps to an admin and sends staff to their admin', async () => {
    transcript = refuse('MEET_PERMISSION');
    await openWorkspace(['ai.generate']);
    await importNotes();
    expect(await screen.findByText(/Ask your admin/)).toBeInTheDocument();
    expect(screen.queryByText(/choose Reconnect Google/)).toBeNull();
  });

  it('links a long transcript to Google Docs, and nowhere else', async () => {
    transcript = refuse('MEET_TOO_LONG', { document: 'https://docs.google.com/document/d/1/view' });
    await openWorkspace();
    await importNotes();
    expect(await screen.findByRole('link', { name: /Google Docs/ })).toHaveAttribute(
      'href',
      'https://docs.google.com/document/d/1/view',
    );
  });
});
