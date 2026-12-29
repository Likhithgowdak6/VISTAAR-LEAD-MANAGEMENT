import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as endpointsApi from '../api/endpoints';
import { GoogleCalendarIntegrationCard } from '../components/google-calendar/GoogleCalendarIntegrationCard';
import { AUTH_PAYLOAD, renderAuthed } from './lead-helpers';

const endpoints = endpointsApi as any;

vi.mock('../api/endpoints', () => ({
  getGoogleCalendarStatus: vi.fn(),
  getGoogleCalendarAuthUrl: vi.fn(),
  updateGoogleCalendars: vi.fn(),
  syncGoogleCalendarNow: vi.fn(),
  disconnectGoogleCalendar: vi.fn(),
  listUncertainEvents: vi.fn(),
  confirmUncertainEvent: vi.fn(),
  refresh: vi.fn(),
}));

describe('GoogleCalendarIntegrationCard', () => {
  beforeEach(() => {
    endpoints.refresh.mockResolvedValue(AUTH_PAYLOAD());
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders "Not Connected" state with connect button when no connection exists', async () => {
    endpoints.getGoogleCalendarStatus.mockResolvedValue({
      data: {
        connected: false,
        connection: null,
        calendars: [],
        uncertainCount: 0,
      },
    });

    renderAuthed(<GoogleCalendarIntegrationCard />);

    await waitFor(() => {
      expect(screen.getByText('Google Calendar integration')).toBeInTheDocument();
      expect(screen.getByText('Not connected')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Connect Google Calendar/i })).toBeInTheDocument();
    });
  });

  it('renders "Connected" state with account email, sync now, and disconnect buttons', async () => {
    endpoints.getGoogleCalendarStatus.mockResolvedValue({
      data: {
        connected: true,
        connection: {
          id: 'conn_1',
          accountEmail: 'photographer@studio.com',
          status: 'connected',
          defaultReminderMinutes: 15,
          customReminderMinutes: 120,
        },
        calendars: [
          {
            id: 'cal_1',
            calendarId: 'primary',
            summary: 'Studio Shoots',
            timeZone: 'Asia/Kolkata',
            isPrimary: true,
            syncEnabled: true,
          },
        ],
        uncertainCount: 0,
      },
    });

    renderAuthed(<GoogleCalendarIntegrationCard />);

    await waitFor(() => {
      expect(screen.getByText('Connected')).toBeInTheDocument();
      expect(screen.getByText('photographer@studio.com')).toBeInTheDocument();
      expect(screen.getByText('Studio Shoots')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Sync Now/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Disconnect/i })).toBeInTheDocument();
    });
  });

  it('renders "Re-auth Required" when connection status is needs_reauth', async () => {
    endpoints.getGoogleCalendarStatus.mockResolvedValue({
      data: {
        connected: false,
        connection: {
          id: 'conn_2',
          accountEmail: 'owner@studio.com',
          status: 'needs_reauth',
          lastSyncError: 'Token expired',
        },
        calendars: [],
        uncertainCount: 0,
      },
    });

    renderAuthed(<GoogleCalendarIntegrationCard />);

    await waitFor(() => {
      expect(screen.getByText('Re-auth required')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Reconnect Google Calendar/i })).toBeInTheDocument();
    });
  });

  it('triggers sync when "Sync Now" button is clicked', async () => {
    endpoints.getGoogleCalendarStatus.mockResolvedValue({
      data: {
        connected: true,
        connection: {
          id: 'conn_1',
          accountEmail: 'photographer@studio.com',
          status: 'connected',
        },
        calendars: [],
        uncertainCount: 0,
      },
    });
    endpoints.syncGoogleCalendarNow.mockResolvedValue({
      data: {
        success: true,
        stats: { created: 2, updated: 1, cancelled: 0 },
      },
    });

    renderAuthed(<GoogleCalendarIntegrationCard />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Sync Now/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Sync Now/i }));

    await waitFor(() => {
      expect(endpoints.syncGoogleCalendarNow).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/Sync complete: 2 created, 1 updated, 0 cancelled/i)).toBeInTheDocument();
    });
  });

  const showState = async (meetTranscripts: string, permissions: string[]) => {
    endpoints.refresh.mockResolvedValue(AUTH_PAYLOAD({ permissions }));
    endpoints.getGoogleCalendarStatus.mockResolvedValue({
      data: {
        connected: meetTranscripts !== 'not_connected',
        connection:
          meetTranscripts === 'not_connected'
            ? null
            : { id: 'conn_1', accountEmail: 'owner@studio.com', status: 'connected' },
        calendars: [],
        uncertainCount: 0,
        meetTranscripts,
      },
    });
    renderAuthed(<GoogleCalendarIntegrationCard />);
    await screen.findByText('Google Meet transcripts');
  };

  it.each([
    ['off', 'Off on this server'],
    ['not_connected', 'Google not connected'],
    ['permission_missing', 'Reconnect needed'],
    ['ready', 'Permission granted'],
  ])('shows admins the setup steps when transcripts are %s', async (state, label) => {
    await showState(state, ['settings.manage']);
    expect(await screen.findByText('Setup steps')).toBeInTheDocument();
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /enable the Google Meet API/, hidden: true })).toHaveAttribute(
      'href',
      'https://console.cloud.google.com/apis/library/meet.googleapis.com',
    );
    expect(Boolean(screen.queryByText('MEET_TRANSCRIPTS_ENABLED=true'))).toBe(state === 'off');
    expect(Boolean(screen.queryByRole('button', { name: 'Reconnect Google' }))).toBe(state === 'permission_missing');
  });

  it('starts Google consent from the reconnect button', async () => {
    endpoints.getGoogleCalendarAuthUrl.mockRejectedValue(new Error('Stopped for the test'));
    await showState('permission_missing', ['settings.manage']);
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect Google' }));
    expect(await screen.findByText('Stopped for the test')).toBeInTheDocument();
    expect(endpoints.getGoogleCalendarAuthUrl).toHaveBeenCalledTimes(1);
  });

  it.each(['off', 'not_connected', 'permission_missing'])(
    'sends ordinary staff to their admin when transcripts are %s',
    async (state) => {
      await showState(state, ['crm.tasks.manage']);
      expect(screen.getByText(/ask your admin/i)).toBeInTheDocument();
      expect(screen.queryByText('Setup steps')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Reconnect Google' })).toBeNull();
    },
  );
});

