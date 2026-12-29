/**
 * The Conversions API settings panel.
 *
 * WHAT THIS SCREEN CAN GET WRONG IS EXPENSIVE AND QUIET. Switching delivery on starts changing
 * how an ad account spends money, and a panel that reads "sending" while nothing is sent — or
 * reads "test mode" while real conversions flow — is worse than one that refuses to load.
 *
 * So: storing a token must not start delivery, the test-event state must be visible, the token
 * must never come back, and Meta's own refusals must be shown as written rather than replaced
 * with "something went wrong".
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  useAuth: vi.fn(),
  getCapiConnection: vi.fn(),
  getCapiStatus: vi.fn(),
  connectCapi: vi.fn(),
  disconnectCapi: vi.fn(),
  sendCapiTestEvent: vi.fn(),
  retryCapiEvents: vi.fn(),
  setCapiEnabled: vi.fn(),
  setCapiEvents: vi.fn(),
  getCapiMetaAttempt: vi.fn(),
  selectCapiMetaDataset: vi.fn(),
}));

vi.mock('../api/capi', () => ({
  getCapiConnection: mocks.getCapiConnection,
  getCapiStatus: mocks.getCapiStatus,
  connectCapi: mocks.connectCapi,
  disconnectCapi: mocks.disconnectCapi,
  sendCapiTestEvent: mocks.sendCapiTestEvent,
  retryCapiEvents: mocks.retryCapiEvents,
  setCapiEnabled: mocks.setCapiEnabled,
  setCapiEvents: mocks.setCapiEvents,
  getCapiMetaAttempt: mocks.getCapiMetaAttempt,
  selectCapiMetaDataset: mocks.selectCapiMetaDataset,
  startCapiMeta: vi.fn(),
}));

vi.mock('../auth/AuthContext', () => ({ useAuth: mocks.useAuth }));

const ConversionsApiPanel = (await import('../components/settings/ConversionsApiPanel')).default;

const AVAILABLE = [
  { key: 'lead_received', metaEventName: 'Lead' },
  { key: 'lead_qualified', metaEventName: 'QualifiedLead' },
  { key: 'lead_won', metaEventName: 'Won' },
  { key: 'purchase', metaEventName: 'Purchase' },
];

const connection = (over: Record<string, unknown> = {}) => ({
  connected: false,
  enabled: false,
  datasetId: null,
  accessTokenLast4: null,
  testEventCode: null,
  selectedEvents: [],
  connectedAt: null,
  lastDeliveredAt: null,
  lastError: null,
  lastErrorAt: null,
  availableEvents: AVAILABLE,
  ...over,
});

const status = (over: Record<string, unknown> = {}) => ({
  counts: { pending: 0, sent: 0, failed: 0, expired: 0, unmatchable: 0 },
  maxAttempts: 6,
  recentFailures: [],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.useAuth.mockReturnValue({
    permissions: ['settings.manage'],
    authedRequest: (make: (token: string) => unknown) => Promise.resolve(make('t')),
  });
  mocks.getCapiConnection.mockResolvedValue({ data: connection() });
  mocks.getCapiStatus.mockResolvedValue({ data: status() });
});

describe('an unconnected workspace', () => {
  it('explains that this is the CRM integration, not a pixel', async () => {
    // An admin who thinks this is a pixel goes looking for a website to install it on.
    render(<ConversionsApiPanel />);

    expect(await screen.findByText(/no pixel and no script/i)).toBeInTheDocument();
  });

  it('offers Meta login and keeps token entry as a manual option', async () => {
    mocks.getCapiConnection.mockResolvedValue({ data: connection({ metaConnectAvailable: true }) });
    render(<ConversionsApiPanel />);
    expect(await screen.findByRole('button', { name: 'Connect with Meta' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Access token')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use a token instead' }));
    expect(screen.getByLabelText('Access token')).toHaveAttribute('type', 'password');
  });

  it('lists the granted datasets and saves the selection', async () => {
    const original = window.location.href;
    window.history.replaceState(null, '', '/?capiConnect=setup123');
    const granted = { id: '1234567890123', name: 'Studio Ads' };
    mocks.getCapiConnection.mockResolvedValue({ data: connection({ metaConnectAvailable: true }) });
    mocks.getCapiMetaAttempt.mockResolvedValue({ data: { status: 'ready', datasets: [granted] } });
    mocks.selectCapiMetaDataset.mockResolvedValue({ data: connection({ connected: true }) });
    try {
      render(<ConversionsApiPanel />);
      const picker = await screen.findByLabelText('Choose a Meta dataset');
      expect(within(picker).getByRole('option', { name: /Studio Ads/ })).toBeInTheDocument();
      fireEvent.change(picker, { target: { value: granted.id } });
      fireEvent.click(screen.getByRole('button', { name: 'Use this dataset' }));
      await waitFor(() => expect(mocks.selectCapiMetaDataset).toHaveBeenCalledWith({
        token: 't', attemptId: 'setup123', datasetId: granted.id,
      }));
      expect(await screen.findByText(/Dataset saved/)).toBeInTheDocument();
      expect(mocks.setCapiEnabled).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, '', original);
    }
  });

  it('connects a dataset with Qualified and Won chosen, and starts nothing', async () => {
    mocks.connectCapi.mockResolvedValue({ data: connection({ connected: true }) });
    render(<ConversionsApiPanel />);

    const token = await screen.findByLabelText('Access token');
    expect(token).toHaveAttribute('type', 'password');
    expect(screen.queryByRole('button', { name: /Start sending/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect dataset' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Dataset'), { target: { value: ' 1234567890123 ' } });
    fireEvent.change(token, { target: { value: 'a-long-enough-access-token' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect dataset' }));

    await waitFor(() => expect(mocks.connectCapi).toHaveBeenCalledWith({
      token: 't',
      datasetId: '1234567890123',
      accessToken: 'a-long-enough-access-token',
      testEventCode: null,
      selectedEvents: ['lead_qualified', 'lead_won'],
    }));
    expect(await screen.findByRole('status')).toHaveTextContent(/Nothing is sent until/i);
    expect(screen.queryByDisplayValue('a-long-enough-access-token')).not.toBeInTheDocument();
    expect(mocks.setCapiEnabled).not.toHaveBeenCalled();
  });

  it('keeps what was typed when the server refuses it', async () => {
    mocks.connectCapi.mockRejectedValue(new Error('That is not a Meta dataset id.'));
    render(<ConversionsApiPanel />);

    fireEvent.change(await screen.findByLabelText('Dataset'), { target: { value: '12' } });
    fireEvent.change(screen.getByLabelText('Access token'), { target: { value: 'a-long-enough-access-token' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect dataset' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('That is not a Meta dataset id.');
    expect(screen.getByLabelText('Dataset')).toHaveValue('12');
  });
});

describe('a connected workspace', () => {
  const connected = (over: Record<string, unknown> = {}) =>
    mocks.getCapiConnection.mockResolvedValue({
      data: connection({
        connected: true,
        datasetId: '1234567890123',
        accessTokenLast4: 'bcd1',
        selectedEvents: ['lead_qualified', 'purchase'],
        ...over,
      }),
    });

  it('never renders the access token, because none is returned', async () => {
    connected();

    render(<ConversionsApiPanel />);

    await screen.findByText(/Dataset 1234567890123/);

    expect(screen.queryByText(/bcd1/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Access token')).not.toBeInTheDocument();
  });

  it('reads as paused until delivery is switched on', async () => {
    connected({ enabled: false });

    render(<ConversionsApiPanel />);

    expect(await screen.findByText('Paused')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start sending' })).toBeInTheDocument();
  });

  it('reads as sending once it is on', async () => {
    connected({ enabled: true });

    render(<ConversionsApiPanel />);

    expect(await screen.findByText('Sending')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause delivery' })).toBeInTheDocument();
  });

  it('sends a test event only once a test code is saved', async () => {
    connected();
    const { unmount } = render(<ConversionsApiPanel />);
    expect(await screen.findByRole('button', { name: 'Send test event' })).toBeDisabled();
    unmount();

    connected({ testEventCode: 'TEST12345' });
    mocks.sendCapiTestEvent.mockResolvedValue({ data: { accepted: true } });
    render(<ConversionsApiPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Send test event' }));

    expect(await screen.findByText(/Meta accepted the test event/i)).toBeInTheDocument();
  });

  it('lets an admin clear the test code before starting live delivery', async () => {
    connected({ testEventCode: 'TEST12345' });
    mocks.setCapiEvents.mockImplementation(async () => {
      connected();
      return { data: connection({ connected: true }) };
    });
    render(<ConversionsApiPanel />);

    const start = await screen.findByRole('button', { name: 'Start sending' });
    expect(start).toBeDisabled();
    expect(screen.getByText('Clear the test code before starting live delivery.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear test code' }));
    await waitFor(() => expect(start).toBeEnabled());
    expect(mocks.setCapiEvents).toHaveBeenCalledWith({
      token: 't', selectedEvents: ['lead_qualified', 'purchase'], testEventCode: null,
    });
    expect(mocks.setCapiEnabled).not.toHaveBeenCalled();
  });

  it('asks before disconnecting', async () => {
    connected({ enabled: true });
    mocks.disconnectCapi.mockResolvedValue({ data: { ...connection(), cancelledEvents: 2 } });
    render(<ConversionsApiPanel />);

    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    const dialog = screen.getByRole('dialog', { name: /Disconnect this dataset/i });
    expect(mocks.disconnectCapi).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(mocks.disconnectCapi).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('replaces the token without showing the old one', async () => {
    connected({ enabled: true });
    render(<ConversionsApiPanel />);

    fireEvent.click(await screen.findByRole('button', { name: 'Replace token' }));

    expect(screen.getByLabelText('Access token')).toHaveValue('');
    expect(screen.getByLabelText('Dataset')).toHaveValue('1234567890123');
  });

  it('will not save an empty choice', async () => {
    connected({ selectedEvents: ['lead_won'] });
    render(<ConversionsApiPanel />);

    fireEvent.click(await screen.findByRole('checkbox', { name: /Booking won/ }));

    expect(screen.getByRole('button', { name: 'Save what gets reported' })).toBeDisabled();
  });

  it('marks a saved test code, because real events carry it', async () => {
    connected({ enabled: true, testEventCode: 'TEST12345' });

    render(<ConversionsApiPanel />);

    expect(await screen.findByText('Test code on')).toBeInTheDocument();
  });

  it('warns that enabling starts changing how the ad account spends', async () => {
    connected({ enabled: false });

    render(<ConversionsApiPanel />);

    mocks.setCapiEnabled.mockResolvedValue({ data: connection({ connected: true, enabled: true }) });

    fireEvent.click(await screen.findByRole('button', { name: 'Start sending' }));

    expect(await screen.findByRole('status')).toHaveTextContent(/will be reported to Meta/i);
  });

  it('shows the selected milestones as chosen', async () => {
    connected();

    render(<ConversionsApiPanel />);

    await screen.findByText('Lead qualified');

    const qualified = screen.getByRole('checkbox', { name: /Lead qualified/ });
    const received = screen.getByRole('checkbox', { name: /Lead received/ });

    expect(qualified).toBeChecked();
    expect(received).not.toBeChecked();
  });
});

describe('what the milestones mean', () => {
  beforeEach(() => {
    mocks.getCapiConnection.mockResolvedValue({ data: connection({ connected: true }) });
  });

  it('says a purchase is money arriving, not an invoice being raised', async () => {
    // The single most important distinction on this screen: reporting invoices as sales would
    // optimise the ad account toward people who get billed rather than people who pay.
    render(<ConversionsApiPanel />);

    expect(await screen.findByText(/Never when an invoice is raised/i)).toBeInTheDocument();
  });

  it('explains why the raw lead event matters for coverage', async () => {
    render(<ConversionsApiPanel />);

    expect(await screen.findByText(/share of your leads it can see/i)).toBeInTheDocument();
  });

  it("passes on Meta's advice to send two stages without demanding it", async () => {
    render(<ConversionsApiPanel />);

    expect(await screen.findByText(/Meta recommends at least two/i)).toBeInTheDocument();
  });

  it('says a test code does not keep events out of real reporting', async () => {
    render(<ConversionsApiPanel />);

    expect(await screen.findByText(/Meta still counts events sent with a code/i)).toBeInTheDocument();
  });
});

describe('errors are surfaced, not paraphrased', () => {
  it("shows the server's refusal as written", async () => {
    mocks.getCapiConnection.mockResolvedValue({
      data: connection({ connected: true, datasetId: '1234567890123', selectedEvents: ['purchase'] }),
    });
    mocks.setCapiEvents.mockRejectedValue(
      new Error('A test event code looks like TEST12345, from the Test Events tab.'),
    );

    render(<ConversionsApiPanel />);

    fireEvent.click(await screen.findByRole('button', { name: 'Save what gets reported' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/looks like TEST12345/i);
  });

  it('says sending has stopped when a token has been revoked, and keeps the code', async () => {
    mocks.getCapiConnection.mockResolvedValue({
      data: connection({
        connected: true,
        datasetId: '1234567890123',
        enabled: true,
        needsAttention: true,
        lastError: 'Meta no longer accepts this access token. (Meta code 190)',
      }),
    });

    render(<ConversionsApiPanel />);

    expect(await screen.findByText(/Meta code 190/i)).toBeInTheDocument();
    expect(screen.getByText('Sending has stopped')).toBeInTheDocument();
  });
});

describe('delivery status', () => {
  it('shows counts by state', async () => {
    mocks.getCapiStatus.mockResolvedValue({
      data: status({ counts: { pending: 3, sent: 42, failed: 1, expired: 0, unmatchable: 2 } }),
    });

    render(<ConversionsApiPanel />);

    await screen.findByText('Delivery');

    expect(screen.getByText('Delivered:')).toBeInTheDocument();
    expect(screen.getByText('42')).toBeInTheDocument();
  });

  it('lists recent failures with their reason', async () => {
    // A conversion that never reached Meta is a number missing from somebody's reporting, and
    // this panel is the only place anyone would notice.
    mocks.getCapiStatus.mockResolvedValue({
      data: status({
        recentFailures: [
          {
            eventKey: 'purchase',
            state: 'failed',
            attempts: 6,
            lastError: 'Meta is temporarily unavailable.',
            lastErrorAt: '2026-11-24T00:00:00.000Z',
          },
        ],
      }),
    });

    render(<ConversionsApiPanel />);

    expect(await screen.findByText(/temporarily unavailable/i)).toBeInTheDocument();
  });

  it('tries failed events again on request', async () => {
    mocks.getCapiConnection.mockResolvedValue({
      data: connection({ connected: true, enabled: true, datasetId: '1234567890123' }),
    });
    mocks.getCapiStatus.mockResolvedValue({ data: status({ counts: { failed: 2 } }) });
    mocks.retryCapiEvents.mockResolvedValue({ data: { queued: 2 } });
    render(<ConversionsApiPanel />);

    fireEvent.click(await screen.findByRole('button', { name: 'Try failed again' }));

    expect(await screen.findByText(/Trying 2 again/i)).toBeInTheDocument();
  });

  it('says plainly when nothing has failed', async () => {
    render(<ConversionsApiPanel />);

    expect(await screen.findByText('Nothing has failed.')).toBeInTheDocument();
  });
});

describe('loading and failure', () => {
  it('shows a spinner first', () => {
    mocks.getCapiConnection.mockReturnValue(new Promise(() => {}));

    render(<ConversionsApiPanel />);

    expect(screen.getByText(/Loading Conversions API settings/i)).toBeInTheDocument();
  });

  it('reports a failed load rather than an empty panel', async () => {
    mocks.getCapiConnection.mockRejectedValue(new Error('Upstream unavailable.'));

    render(<ConversionsApiPanel />);

    expect(await screen.findByRole('alert')).toHaveTextContent(/Upstream unavailable/i);
  });
});
