import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import AccountsPage from '../pages/AccountsPage';
import * as endpointsApi from '../api/endpoints';
import { PERMISSIONS } from '../lib/permissions';
import { AUTH_PAYLOAD, renderAuthed } from './lead-helpers';

// Tests may use `any` for Vitest mocks of untyped endpoint modules.
const endpoints = endpointsApi as any;

vi.mock('../api/endpoints');

const ACCOUNTS = [
  { id: 'a1', name: 'Sales Line', brandKey: 'sales-line', status: 'disconnected', runtime: {} },
  { id: 'a2', name: 'Support', brandKey: 'support', status: 'active', runtime: {} },
];

beforeEach(() => {
  endpoints.listAccounts.mockResolvedValue({ data: ACCOUNTS, meta: { cloudAvailable: true } });
  endpoints.getEmbeddedSignupConfig.mockResolvedValue({ data: { available: false } });
});

afterEach(() => {
  vi.clearAllMocks();
});

const asManager = () =>
  endpoints.refresh.mockResolvedValue(
    AUTH_PAYLOAD({
      role: 'admin',
      permissions: [PERMISSIONS.ACCOUNTS_READ, PERMISSIONS.ACCOUNTS_MANAGE],
    }),
  );

describe('AccountsPage', () => {
  it('lists accounts with their status', async () => {
    asManager();
    renderAuthed(<AccountsPage />);

    expect(await screen.findByText('Sales Line')).toBeInTheDocument();
    expect(screen.getByText('Support')).toBeInTheDocument();
    expect(screen.getByText('active')).toBeInTheDocument();
  });

  it('creates a new account', async () => {
    asManager();
    endpoints.createAccount.mockResolvedValue({ data: { id: 'a3', provider: 'cloud', name: 'New Line' } });
    renderAuthed(<AccountsPage />);

    await screen.findByText('Sales Line');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'New Line' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Meta' }));

    await waitFor(() =>
      expect(endpoints.createAccount).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'New Line', brandKey: 'new-line', provider: 'cloud' }),
      ),
    );
  });

  it('offers QR pairing again for a disconnected legacy number', async () => {
    asManager();
    endpoints.connectAccount.mockResolvedValue({ data: {} });
    renderAuthed(<AccountsPage />);

    await screen.findByText('Sales Line');
    expect(screen.getAllByText('Legacy WhatsApp')).toHaveLength(2);
    // Only the disconnected number offers Connect; the active one does not.
    const connect = screen.getAllByRole('button', { name: 'Connect' });
    expect(connect).toHaveLength(1);
    fireEvent.click(connect[0]);

    expect(await screen.findByRole('dialog', { name: 'Connect Sales Line' })).toBeInTheDocument();
    await waitFor(() => expect(endpoints.connectAccount).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'a1' })));
    expect(endpoints.startEmbeddedSignup).not.toHaveBeenCalled();
  });

  it('adds a QR number when QR is chosen and opens the QR scanner', async () => {
    asManager();
    endpoints.createAccount.mockResolvedValue({ data: { id: 'a3', provider: 'baileys', name: 'QR Line', status: 'pending' } });
    endpoints.connectAccount.mockResolvedValue({ data: {} });
    renderAuthed(<AccountsPage />);

    await screen.findByText('Sales Line');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'QR Line' } });
    fireEvent.click(screen.getByRole('radio', { name: /Link by QR code/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to QR code' }));

    await waitFor(() =>
      expect(endpoints.createAccount).toHaveBeenCalledWith(expect.objectContaining({ name: 'QR Line', provider: 'baileys' })),
    );
    expect(await screen.findByRole('dialog', { name: 'Connect QR Line' })).toBeInTheDocument();
    expect(endpoints.getEmbeddedSignupConfig).not.toHaveBeenCalled();
  });

  it('offers only QR linking when the Official API is not set up', async () => {
    asManager();
    endpoints.listAccounts.mockResolvedValue({ data: ACCOUNTS, meta: { cloudAvailable: false } });
    endpoints.createAccount.mockResolvedValue({ data: { id: 'a3', provider: 'baileys', name: 'QR Line', status: 'pending' } });
    renderAuthed(<AccountsPage />);

    await screen.findByText('Sales Line');
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'QR Line' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue to QR code' }));
    await waitFor(() =>
      expect(endpoints.createAccount).toHaveBeenCalledWith(expect.objectContaining({ provider: 'baileys' })),
    );
  });

  it('leaves a soft-removed number out of the list entirely', async () => {
    asManager();
    endpoints.listAccounts.mockResolvedValue({
      data: [
        ...ACCOUNTS,
        { id: 'a3', name: 'Likhith Gowda k', brandKey: 'likhith', status: 'removed', runtime: {} },
      ],
    });

    renderAuthed(<AccountsPage />);

    await screen.findByText('Sales Line');
    expect(screen.queryByText('Likhith Gowda k')).not.toBeInTheDocument();
  });

  it('asks before removing, and does not call the API until it is confirmed', async () => {
    asManager();
    renderAuthed(<AccountsPage />);

    await screen.findByText('Sales Line');
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]);

    expect(await screen.findByRole('dialog', { name: 'Remove Sales Line' })).toBeInTheDocument();
    expect(endpoints.removeAccount).not.toHaveBeenCalled();
  });

  it('cancelling the confirmation removes nothing', async () => {
    asManager();
    renderAuthed(<AccountsPage />);

    await screen.findByText('Sales Line');
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Remove Sales Line' })).not.toBeInTheDocument(),
    );
    expect(endpoints.removeAccount).not.toHaveBeenCalled();
  });

  it('says so when a number with no history was deleted permanently', async () => {
    asManager();
    endpoints.removeAccount.mockResolvedValue({
      data: {
        outcome: 'deleted',
        account: { id: 'a1', name: 'Sales Line' },
        references: { conversations: 0, messages: 0, leadSources: 0, total: 0 },
      },
    });

    renderAuthed(<AccountsPage />);

    await screen.findByText('Sales Line');
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove number' }));

    await waitFor(() =>
      expect(endpoints.removeAccount).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: 'a1' }),
      ),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Sales Line was deleted permanently.',
    );
  });

  it('says why a number with history was only hidden', async () => {
    asManager();
    endpoints.removeAccount.mockResolvedValue({
      data: {
        outcome: 'hidden',
        account: { id: 'a2', name: 'Support' },
        references: { conversations: 47, messages: 912, leadSources: 0, total: 959 },
      },
    });

    renderAuthed(<AccountsPage />);

    await screen.findByText('Support');
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[1]);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove number' }));

    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent('Support was disconnected and hidden from this list');
    expect(notice).toHaveTextContent('47 conversations and 912 messages');
  });

  it('hides management controls without accounts.manage', async () => {
    endpoints.refresh.mockResolvedValue(
      AUTH_PAYLOAD({ role: 'manager', permissions: [PERMISSIONS.ACCOUNTS_READ] }),
    );

    renderAuthed(<AccountsPage />);

    await screen.findByText('Sales Line');
    expect(screen.queryByRole('button', { name: 'Continue to Meta' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument();
  });
});

// --------------------------------------------------------------------------
// "Delete its history too" - the opt-in that makes Remove destructive.
//
// The property that matters is not that the checkbox works; it is that nothing reaches the
// server with purgeHistory set unless a human ticked it on this dialog, for this number, just
// now. There is no undo behind it.
// --------------------------------------------------------------------------
describe('deleting a number together with its history', () => {
  const openRemoveDialog = async () => {
    renderAuthed(<AccountsPage />);
    await screen.findByText('Sales Line');
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]!);
    return screen.findByRole('dialog', { name: 'Remove Sales Line' });
  };

  it('starts unticked, so the default removal is the safe one', async () => {
    asManager();
    endpoints.removeAccount.mockResolvedValue({
      data: {
        outcome: 'hidden',
        account: { id: 'a1', name: 'Sales Line' },
        references: { conversations: 3, messages: 9, leadSources: 0, total: 12 },
        purged: null,
      },
    });

    await openRemoveDialog();
    expect(screen.getByRole('checkbox')).not.toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Remove number' }));

    await waitFor(() =>
      expect(endpoints.removeAccount).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: 'a1', purgeHistory: false }),
      ),
    );
  });

  it('sends the purge only once the box is ticked', async () => {
    asManager();
    endpoints.removeAccount.mockResolvedValue({
      data: {
        outcome: 'purged',
        account: { id: 'a1', name: 'Sales Line', brandKey: 'sales-line' },
        references: { conversations: 134, messages: 818, leadSources: 1, total: 953 },
        purged: { conversations: 134, messages: 818, total: 953 },
      },
    });

    await openRemoveDialog();
    fireEvent.click(screen.getByRole('checkbox'));

    // The button restates the choice, so the last thing read before clicking is which one it is.
    fireEvent.click(await screen.findByRole('button', { name: 'Delete everything' }));

    await waitFor(() =>
      expect(endpoints.removeAccount).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: 'a1', purgeHistory: true }),
      ),
    );
  });

  it('reports what was destroyed and that the brand key is free again', async () => {
    asManager();
    endpoints.removeAccount.mockResolvedValue({
      data: {
        outcome: 'purged',
        account: { id: 'a1', name: 'Sales Line', brandKey: 'sales-line' },
        references: { conversations: 134, messages: 818, leadSources: 1, total: 953 },
        purged: { conversations: 134, messages: 818, total: 953 },
      },
    });

    await openRemoveDialog();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete everything' }));

    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent('134 conversations, 818 messages and 1 lead source are gone');
    expect(notice).toHaveTextContent('"sales-line" is free to use again');
  });

  it('forgets the tick between removals', async () => {
    asManager();
    endpoints.removeAccount.mockResolvedValue({
      data: {
        outcome: 'purged',
        account: { id: 'a1', name: 'Sales Line', brandKey: 'sales-line' },
        references: { conversations: 1, messages: 1, leadSources: 0, total: 2 },
        purged: { conversations: 1, messages: 1, total: 2 },
      },
    });

    await openRemoveDialog();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Reopening must not carry the previous answer forward - deleting 800 messages is a
    // decision taken for one number, not a preference that persists.
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]!);
    expect(await screen.findByRole('checkbox')).not.toBeChecked();
  });
});

describe('AccountsPage returning from Connect WhatsApp', () => {
  const accountId = 'b'.repeat(24);
  const attemptId = 'Abcdefghijklmnopqrstu_';
  afterEach(() => window.history.replaceState({}, '', '/'));

  it('reopens the connect dialog on the attempt and wipes it from the address bar', async () => {
    asManager();
    endpoints.listAccounts.mockResolvedValue({ data: [{ id: accountId, name: 'Official Line', brandKey: 'official', provider: 'cloud', status: 'disconnected', runtime: {} }], meta: { cloudAvailable: true } });
    endpoints.getEmbeddedSignupAttempt.mockResolvedValue({ data: { status: 'connected', candidates: [{ wabaId: '111111111', phoneNumberId: '222222222', displayPhoneNumber: '+91 98000 00001', verifiedName: 'Saffron Gardens' }] } });
    window.history.replaceState({}, '', `/accounts?whatsappSignup=${attemptId}&whatsappAccount=${accountId}`);
    renderAuthed(<AccountsPage />);

    expect(await screen.findByText('Connected')).toBeInTheDocument();
    expect(endpoints.getEmbeddedSignupAttempt).toHaveBeenCalledWith(expect.objectContaining({ accountId, attemptId }));
    expect(window.location.search).toBe('');
  });

  it('explains an expired return instead of opening anything', async () => {
    asManager();
    window.history.replaceState({}, '', '/accounts?whatsappSignup=expired');
    renderAuthed(<AccountsPage />);

    expect(await screen.findByText(/expired or was already used/)).toBeInTheDocument();
    expect(endpoints.getEmbeddedSignupAttempt).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
  });
});
