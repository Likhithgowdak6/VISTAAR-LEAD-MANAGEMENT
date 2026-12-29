import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as endpointsApi from '../api/endpoints';
import AiStoppedNotice from '../components/lead/AiStoppedNotice';
import { PERMISSIONS } from '../lib/permissions';
import { AUTH_PAYLOAD, renderAuthed } from './lead-helpers';

const endpoints = endpointsApi as any;
vi.mock('../api/endpoints');

const LOOP = 'Stopped to avoid an endless chat: the same message arrived 3 times.';
const paused = { id: 'c1', kind: null, aiAutomationEnabled: false, aiAutomationPausedReason: LOOP, optedOutAt: null } as const;

const signIn = (permissions: string[]) => endpoints.refresh.mockResolvedValue(AUTH_PAYLOAD({ permissions }));
const show = (conversation: object = paused, onResumed = vi.fn()) => {
  // The marker proves the session has settled, so "nothing shown" is not just "not shown yet".
  renderAuthed(<><p>thread</p><AiStoppedNotice conversation={conversation as any} onResumed={onResumed} /></>);
  return onResumed;
};

afterEach(() => { vi.clearAllMocks(); });

describe('AiStoppedNotice', () => {
  it('keeps takeover controls in an on-demand dialog on phones', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true, media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
      addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    }));
    try {
      signIn([PERMISSIONS.AI_AUTOMATION_MANAGE]);
      endpoints.scheduleStaffResume.mockResolvedValue({ data: {} });
      const onResumed = show({ ...paused, aiAutomationPausedReason: 'You replied here, so the AI stepped back.' });
      expect(screen.queryByLabelText('Resume AI automatically')).not.toBeInTheDocument();
      fireEvent.click(await screen.findByRole('button', { name: 'AI options' }));
      const dialog = screen.getByRole('dialog');
      fireEvent.change(within(dialog).getByLabelText('Resume AI automatically'), { target: { value: '30' } });
      await waitFor(() => expect(onResumed).toHaveBeenCalledOnce());
      expect(endpoints.scheduleStaffResume).toHaveBeenCalledWith(expect.objectContaining({
        conversationId: 'c1', duration: '30',
      }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('offers a scoped, optional takeover timer', async () => {
    signIn([PERMISSIONS.AI_AUTOMATION_MANAGE]);
    endpoints.scheduleStaffResume.mockResolvedValue({ data: {} });
    const onResumed = show({ ...paused, aiAutomationPausedReason: 'You replied here, so the AI stepped back.' });
    fireEvent.change(await screen.findByLabelText('Resume AI automatically'), { target: { value: '15' } });
    expect(endpoints.scheduleStaffResume).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'c1', duration: '15' }));
    await waitFor(() => expect(onResumed).toHaveBeenCalledOnce());
  });

  it('says the other side looks like a chatbot, and turns the AI back on', async () => {
    signIn([PERMISSIONS.AI_AUTOMATION_MANAGE]);
    endpoints.setAiAutomation.mockResolvedValue({ data: {} });
    const onResumed = show();

    expect(await screen.findByText(/looks like another chatbot/)).toBeInTheDocument();
    expect(screen.getByText('The same message arrived 3 times.')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Resume AI' }));

    await waitFor(() => expect(onResumed).toHaveBeenCalledOnce());
    expect(endpoints.setAiAutomation).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'c1', enabled: true }));
  });

  it('keeps the notice and says so when turning it on fails', async () => {
    signIn([PERMISSIONS.AI_AUTOMATION_MANAGE]);
    endpoints.setAiAutomation.mockRejectedValue(new Error('Server is busy.'));
    const onResumed = show();

    fireEvent.click(await screen.findByRole('button', { name: 'Resume AI' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Server is busy.');
    expect(onResumed).not.toHaveBeenCalled();
  });

  it('explains the pause without the button for someone who may not change it', async () => {
    signIn([]);
    show({ ...paused, aiAutomationPausedReason: 'They asked for a call.' });

    expect(await screen.findByText('They asked for a call.')).toBeInTheDocument();
    await waitFor(() => expect(endpoints.refresh).toHaveBeenCalled());
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it.each([
    ['a lead who asked to stop', { optedOutAt: '2026-12-01T00:00:00Z' }],
    ['the owner’s own assistant chat', { kind: 'owner_assistant' }],
    ['automation that was never switched on', { aiAutomationPausedReason: null }],
    ['a chat the AI is answering', { aiAutomationEnabled: true }],
  ])('shows nothing for %s', async (_what, change) => {
    signIn([PERMISSIONS.AI_AUTOMATION_MANAGE]);
    show({ ...paused, ...change });
    expect(await screen.findByText('thread')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'AI replies stopped' })).not.toBeInTheDocument();
  });
});
