/**
 * Feature access on the client, and the two operator screens where a mistake costs the most:
 * the access editor and the renewal form.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../api/client';
import * as endpointsApi from '../api/endpoints';
import * as platformApi from '../api/platform';
import { type FeatureRow, type PlanRow, type WorkspaceDetail } from '../api/platform';
import { AuthProvider, useAuth } from '../auth/AuthContext';
import AccessEditor from '../components/platform/AccessEditor';
import { RenewalForm } from '../components/platform/WorkspaceDetailView';
import { FEATURE_CATALOG } from '../lib/featureCatalog';
import { PERMISSIONS } from '../lib/permissions';
import SettingsPage from '../pages/SettingsPage';

vi.mock('../api/endpoints');
vi.mock('../api/instagram', () => ({
  listInstagramAccounts: vi.fn().mockResolvedValue({ data: [] }),
  listInstagramCandidates: vi.fn().mockResolvedValue({ data: [] }),
  connectInstagramAccount: vi.fn(),
  updateInstagramAutomation: vi.fn(),
  disconnectInstagramAccount: vi.fn(),
  setInstagramTakeover: vi.fn(),
}));
vi.mock('../api/capi', () => ({
  getCapiConnection: vi.fn().mockResolvedValue({ data: { connected: false, enabled: false, selectedEvents: [], availableEvents: [] } }),
  getCapiStatus: vi.fn().mockResolvedValue({ data: { counts: {}, maxAttempts: 6, recentFailures: [] } }),
  connectCapi: vi.fn(),
  setCapiEnabled: vi.fn(),
  setCapiEvents: vi.fn(),
}));

const endpoints = endpointsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;

const session = (features: string[] | undefined, permissions: string[] = [PERMISSIONS.SETTINGS_MANAGE]) => ({
  data: {
    accessToken: 'token-1',
    user: { id: 'u1', name: 'Asha Menon', role: 'admin' },
    organization: { id: 'o1', name: 'Acme' },
    permissions,
    ...(features ? { features } : {}),
  },
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('catalog', () => {
  // Resolved by Vite at test time; empty when the Python service is not checked out beside this one.
  const canonical = Object.values(import.meta.glob('../../../crm-api/app/feature_catalog.json', { eager: true, import: 'default' }));

  it.skipIf(canonical.length === 0)('is identical to the Python catalog', () => {
    expect(JSON.parse(JSON.stringify(FEATURE_CATALOG))).toEqual(canonical[0]);
  });
});

describe('useFeature and the settings page', () => {
  it('hides the Instagram and Conversions API panels when the server says they are locked', async () => {
    endpoints.refresh.mockResolvedValue(session(['leads', 'whatsapp', 'team', 'ai_knowledge', 'templates', 'reminders']));
    endpoints.getSettings.mockResolvedValue({ data: { ownerWhatsappNumber: '' } });
    render(<AuthProvider><SettingsPage /></AuthProvider>);
    expect(await screen.findByLabelText('Owner WhatsApp number')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /instagram/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/conversions api/i)).not.toBeInTheDocument();
  });

  it('treats a server that sends no feature list as "everything", like an unmigrated workspace', async () => {
    let probe: ((key: string) => boolean) | null = null;
    const Probe = () => {
      probe = useAuth().hasFeature;
      return null;
    };
    endpoints.refresh.mockResolvedValue(session(undefined));
    render(<AuthProvider><Probe /></AuthProvider>);
    await waitFor(() => expect(probe).not.toBeNull());
    await waitFor(() => expect(probe!('conversions_api')).toBe(true));
  });

  it('re-reads access as soon as the server answers FEATURE_LOCKED', async () => {
    endpoints.refresh.mockResolvedValue(session(['leads', 'instagram']));
    endpoints.getMe.mockResolvedValue(session(['leads']));
    let auth: ReturnType<typeof useAuth> | null = null;
    const Probe = () => {
      auth = useAuth();
      return <span>{auth.hasFeature('instagram') ? 'instagram on' : 'instagram off'}</span>;
    };
    render(<AuthProvider><Probe /></AuthProvider>);
    expect(await screen.findByText('instagram on')).toBeInTheDocument();
    await act(async () => {
      await auth!.authedRequest(() => Promise.reject(new ApiError({ status: 403, code: 'FEATURE_LOCKED', message: 'locked', details: null })))
        .catch(() => undefined);
    });
    expect(await screen.findByText('instagram off')).toBeInTheDocument();
    expect(endpoints.getMe).toHaveBeenCalledTimes(1);
  });
});

const row = (key: string, over: Partial<FeatureRow> = {}): FeatureRow => {
  const feature = FEATURE_CATALOG.features.find((f) => f.key === key)!;
  return {
    key, label: feature.label, group: feature.group, core: feature.core, requires: [...feature.requires],
    inPlan: false, workspaceOverride: 'inherit', workspaceEnabled: false, workspaceReason: 'not_in_plan',
    workspaceReasonLabel: 'Not in plan', parent: null, enabled: false, reason: 'not_in_plan', reasonLabel: 'Not in plan',
    ...over,
  };
};

describe('access editor', () => {
  const workspaceRows = [
    row('leads', { core: true, inPlan: true, workspaceEnabled: true, enabled: true, workspaceReason: 'core', workspaceReasonLabel: 'Always included' }),
    row('instagram'),
    row('billing', { inPlan: true, workspaceEnabled: true, enabled: true, workspaceReason: 'plan', workspaceReasonLabel: 'Included in plan' }),
    row('quotes'),
  ];

  it('is a keyboard radio group that shows the inherited value and the live result', async () => {
    render(<AccessEditor mode="workspace" rows={workspaceRows} subjectName="Studio" onPreview={vi.fn()} onSave={vi.fn()} />);
    const group = screen.getByRole('radiogroup', { name: 'Instagram DMs and automation for Studio' });
    const inherit = within(group).getByRole('radio', { name: 'Inherit' });
    expect(inherit).toHaveAttribute('aria-checked', 'true');
    expect(group).toHaveAccessibleDescription('Inherit means off, not in the plan.');
    inherit.focus();
    fireEvent.keyDown(inherit, { key: 'ArrowRight' });
    expect(within(group).getByRole('radio', { name: 'Unlock' })).toHaveAttribute('aria-checked', 'true');
    expect(within(group).getByRole('radio', { name: 'Unlock' })).toHaveFocus();
    expect(screen.getByText('1 unsaved change')).toBeInTheDocument();
    // Core features have no control at all.
    expect(screen.queryByRole('radiogroup', { name: /Lead management/ })).not.toBeInTheDocument();
  });

  it('shows a child switched off by its parent, using the same dependency rule as the server', () => {
    render(<AccessEditor mode="workspace" rows={workspaceRows} subjectName="Studio" onPreview={vi.fn()} onSave={vi.fn()} />);
    const quotes = screen.getByRole('radiogroup', { name: 'Customer quotes and deposits for Studio' });
    fireEvent.click(within(quotes).getByRole('radio', { name: 'Unlock' }));
    // Quotes also needs Venue bookings, which this workspace does not have.
    expect(screen.getByText('Needs Venue bookings')).toBeInTheDocument();
  });

  it('asks the server for the impact before saving, and saves only what changed', async () => {
    const onPreview = vi.fn().mockResolvedValue({
      people: 4,
      changes: [{ key: 'instagram', label: 'Instagram DMs and automation', before: false, after: true, beforeReason: 'not_in_plan', afterReason: 'workspace_unlock', afterReasonLabel: 'Unlocked for workspace', usersAffected: 3, denied: 1 }],
    });
    const onSave = vi.fn().mockResolvedValue(workspaceRows.map((r) => (r.key === 'instagram' ? { ...r, workspaceOverride: 'unlock', enabled: true, workspaceEnabled: true } : r)));
    render(<AccessEditor mode="workspace" rows={workspaceRows} subjectName="Studio" onPreview={onPreview} onSave={onSave} />);
    fireEvent.click(within(screen.getByRole('radiogroup', { name: /Instagram/ })).getByRole('radio', { name: 'Unlock' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Review access for Studio' });
    expect(onPreview).toHaveBeenCalledWith({ instagram: 'unlock' });
    expect(within(dialog).getByText('3 of 4 people affected · 1 already denied individually')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save 1 change' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ instagram: 'unlock' }));
    expect(await screen.findByText(/Saved\. Studio sees the change/)).toBeInTheDocument();
  });

  it('warns that Permit cannot beat a workspace lock', async () => {
    const userRows = [row('instagram', { workspaceOverride: 'lock', workspaceReason: 'workspace_lock', workspaceReasonLabel: 'Locked by workspace', userOverride: 'inherit', roleAllows: true })];
    const onPreview = vi.fn().mockResolvedValue({ changes: [] });
    render(<AccessEditor mode="user" rows={userRows} subjectName="Ravi" onPreview={onPreview} onSave={vi.fn()} />);
    fireEvent.click(within(screen.getByRole('radiogroup', { name: /Instagram/ })).getByRole('radio', { name: 'Permit' }));
    // The live result stays Off, with the workspace's reason.
    expect(screen.getAllByText('Locked by workspace').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    expect(await screen.findByText(/A workspace lock always wins/)).toBeInTheDocument();
  });
});

describe('renewal form', () => {
  const plans: PlanRow[] = (['basic', 'mid', 'max'] as const).map((key, index) => ({
    key, name: key[0].toUpperCase() + key.slice(1), tagline: '', order: index + 1, features: [], revision: 0, updatedAt: null, workspaces: 0,
    limits: { users: 5, whatsappAccounts: 1, aiRequests: 1000 }, prices: { monthlyPaise: 249900, yearlyPaise: 2499900 },
  }));
  const detail = {
    workspace: { id: 'w1', name: 'Studio', slug: 'studio', plan: 'mid', planName: 'Mid', legacyPlan: false, subscriptionStatus: 'active', expiringSoon: true, daysLeft: 3, paidThrough: null, interval: 'monthly', amountPaise: 249900 },
    planRequest: null,
  } as unknown as WorkspaceDetail;

  it('resends the SAME key when the first attempt fails, and a new key once anything changes', async () => {
    endpoints.refresh.mockResolvedValue(session(undefined));
    const record = vi.spyOn(platformApi, 'recordPayment')
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ data: { payment: { id: 'p1', receiptNumber: 'VSR-1', plan: 'mid', interval: 'monthly', amountPaise: 249900, mode: 'upi', reference: null, paidThrough: '2027-01-31', previousPaidThrough: null, recordedAt: null, recordedBy: 'Ops' }, replayed: true } })
      .mockResolvedValue({ data: { payment: { id: 'p2', receiptNumber: 'VSR-2', plan: 'mid', interval: 'monthly', amountPaise: 300000, mode: 'upi', reference: null, paidThrough: '2027-01-31', previousPaidThrough: null, recordedAt: null, recordedBy: 'Ops' }, replayed: false } });
    render(<AuthProvider><RenewalForm detail={detail} plans={plans} onRecorded={vi.fn()} /></AuthProvider>);

    fireEvent.click(await screen.findByRole('checkbox', { name: /I have confirmed this money arrived/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    expect(await screen.findByText(/The payment was not recorded|network/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    expect(await screen.findByText(/Already recorded - this is the receipt from the first time/)).toBeInTheDocument();
    const [first, second] = record.mock.calls.map((call) => call[2].idempotencyKey);
    expect(first).toBe(second);
    expect(record.mock.calls[0][2]).toMatchObject({ plan: 'mid', interval: 'monthly', amount: '2499' });

    fireEvent.change(screen.getByLabelText('Amount received (₹)'), { target: { value: '3000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    await waitFor(() => expect(record).toHaveBeenCalledTimes(3));
    expect(record.mock.calls[2][2].idempotencyKey).not.toBe(first);
  });
});
