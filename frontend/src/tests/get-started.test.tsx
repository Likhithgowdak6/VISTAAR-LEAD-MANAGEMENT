import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as endpointsApi from '../api/endpoints';
import { GetStarted } from '../crm/workspace/GetStarted';
import { PERMISSIONS } from '../lib/permissions';
import { setupStepsHidden, showSetupSteps } from '../lib/setupSteps';
import { AUTH_PAYLOAD, renderAuthed } from './lead-helpers';

const endpoints = endpointsApi as any;
vi.mock('../api/endpoints');

const ADMIN = [PERMISSIONS.ACCOUNTS_MANAGE, PERMISSIONS.LEAD_SOURCES_MANAGE, PERMISSIONS.USERS_READ, PERMISSIONS.USERS_MANAGE];

const show = ({ permissions = ADMIN, knowledge = true, onNavigate = vi.fn() } = {}) => {
  endpoints.refresh.mockResolvedValue(AUTH_PAYLOAD({ permissions }));
  renderAuthed(<GetStarted organizationId="o1" canManageKnowledge={knowledge} revision={0}
    onNavigate={onNavigate} onCreateLead={() => {}} />);
  return onNavigate;
};

beforeEach(() => {
  localStorage.clear();
  endpoints.listAccounts.mockResolvedValue({ data: [] });
  endpoints.listAiKnowledge.mockResolvedValue({ data: [] });
  endpoints.listConversations.mockResolvedValue({ data: [] });
  endpoints.listLeadSources.mockResolvedValue({ data: [] });
  endpoints.listUsers.mockResolvedValue({ data: [{ id: 'u1' }] });
});
afterEach(() => { vi.clearAllMocks(); });

describe('GetStarted', () => {
  it('lists what a new workspace still needs and opens the right screen', async () => {
    const onNavigate = show();
    expect(await screen.findByText('0 of 5 done')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(onNavigate).toHaveBeenCalledWith('team-and-accounts');
  });

  it('counts a number as connected only while it is active', async () => {
    endpoints.listAccounts.mockResolvedValue({ data: [{ id: 'a1', status: 'disconnected' }] });
    show();
    expect(await screen.findByRole('button', { name: 'Connect' })).toBeInTheDocument();
  });

  it('goes away once the essential steps are done, whatever is optional', async () => {
    endpoints.listAccounts.mockResolvedValue({ data: [{ id: 'a1', status: 'active' }] });
    endpoints.listAiKnowledge.mockResolvedValue({ data: [{ id: 'k1', status: 'active' }] });
    endpoints.listConversations.mockResolvedValue({ data: [{ id: 'c1' }] });
    show();
    await waitFor(() => expect(endpoints.listUsers).toHaveBeenCalled());
    await waitFor(() => expect(endpoints.listLeadSources).toHaveBeenCalled());
    expect(screen.queryByText('Get set up')).not.toBeInTheDocument();
  });

  it('leaves out a step it could not check, and steps this person cannot do', async () => {
    endpoints.listAccounts.mockRejectedValue(new Error('down'));
    show({ permissions: [PERMISSIONS.ACCOUNTS_MANAGE], knowledge: false });
    expect(await screen.findByText('0 of 1 done')).toBeInTheDocument();
    expect(screen.queryByText('Connect your WhatsApp number')).not.toBeInTheDocument();
    expect(endpoints.listUsers).not.toHaveBeenCalled();
  });

  it('stays hidden after it is dismissed', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Hide setup steps' }));
    expect(screen.queryByText('Get set up')).not.toBeInTheDocument();
    expect(setupStepsHidden('o1')).toBe(true);

    showSetupSteps('o1');
    expect(setupStepsHidden('o1')).toBe(false);
  });
});
