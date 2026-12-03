import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createManualLead, listAiCategories, listSendableAccounts, refresh } from '../api/endpoints';
import AddLeadDialog from '../components/AddLeadDialog';
import { AUTH_PAYLOAD, renderAuthed } from './lead-helpers';

vi.mock('../api/endpoints');

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(refresh).mockResolvedValue(AUTH_PAYLOAD() as Awaited<ReturnType<typeof refresh>>);
  vi.mocked(listSendableAccounts).mockResolvedValue({ data: [
    { id: 'a1', name: 'Sales', brandKey: null, provider: 'baileys' },
    { id: 'a2', name: 'Events', brandKey: null, provider: 'baileys' },
  ] });
  vi.mocked(listAiCategories).mockResolvedValue({ data: [] } as Awaited<ReturnType<typeof listAiCategories>>);
});

describe('the add lead dialog', () => {
  it('focuses the dialog and lets the keyboard dismiss it', async () => {
    const onClose = vi.fn();
    renderAuthed(<AddLeadDialog onClose={onClose} onCreated={vi.fn()} />);
    const dialog = await screen.findByRole('dialog', { name: 'Add a lead' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('creates the lead through the existing API with messaging off by default', async () => {
    const onCreated = vi.fn();
    vi.mocked(createManualLead).mockResolvedValue({ data: { id: 'lead-1' } } as Awaited<ReturnType<typeof createManualLead>>);
    renderAuthed(<AddLeadDialog onClose={vi.fn()} onCreated={onCreated} />);
    await screen.findByRole('option', { name: /Sales/ });
    fireEvent.change(screen.getByLabelText('Your number'), { target: { value: 'a1' } });
    fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '9000000010' } });
    fireEvent.click(screen.getByRole('button', { name: /^Add lead$/ }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('lead-1'));
    expect(createManualLead).toHaveBeenCalledWith(expect.objectContaining({
      phone: '9000000010', whatsappAccountId: 'a1', greetNow: false,
    }));
  });
});
