/**
 * The AI activity rows on a lead: staff must be able to tell why a conversation is waiting without
 * asking anyone to read the server logs.
 */
import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as endpointsApi from '../api/endpoints';
import AiStatusSection from '../components/lead/AiStatusSection';
import type { ConversationAiStatus } from '../types';
import { AUTH_PAYLOAD, renderAuthed } from './lead-helpers';

// Tests may use `any` for Vitest mocks of untyped endpoint modules.
const endpoints = endpointsApi as any;
const realtime = vi.hoisted(() => ({ handlers: new Set<(event: unknown) => void>() }));

vi.mock('../api/endpoints');
vi.mock('../realtime/RealtimeProvider', () => {
  const subscribe = (handler: (event: unknown) => void) => {
    realtime.handlers.add(handler);
    return () => realtime.handlers.delete(handler);
  };
  return { useRealtime: () => ({ subscribe }) };
});

const status = (overrides: Partial<ConversationAiStatus> = {}): ConversationAiStatus => ({
  ai: { state: 'active', reason: null },
  lastReply: { at: new Date(Date.now() - 2 * 3_600_000).toISOString(), status: 'delivered', statusText: 'Delivered', reason: null },
  lastMessage: { status: 'replied', text: 'The AI replied.', at: null },
  followUp: {
    next: { at: '2026-12-23T04:30:00.000Z', timezone: 'Asia/Kolkata', kind: 'scheduled', step: 1, total: 3 },
    reason: null,
    last: null,
  },
  ...overrides,
});

const show = (value: ConversationAiStatus) => {
  endpoints.getConversationAiStatus.mockResolvedValue({ data: value });
  return renderAuthed(<AiStatusSection conversationId="c1" />);
};

beforeEach(() => {
  endpoints.refresh.mockResolvedValue(AUTH_PAYLOAD());
  endpoints.getMe.mockResolvedValue(AUTH_PAYLOAD());
});

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  realtime.handlers.clear();
});

describe('AiStatusSection', () => {
  it('shows that the AI is on, its last reply and the next follow-up on the business clock', async () => {
    show(status());

    expect(await screen.findByText('Active')).toBeInTheDocument();
    expect(screen.getByText(/Delivered/)).toHaveTextContent('Delivered · 2h ago');
    // 04:30 UTC is 10 in the morning in Kolkata, whatever zone this browser is in.
    expect(screen.getByText(/23 Dec/)).toHaveTextContent(/10:00 am/i);
    expect(screen.getByText(/1 of 3/)).toBeInTheDocument();
    expect(screen.queryByText('The AI replied.')).not.toBeInTheDocument();
    expect(screen.queryByText('Last follow-up')).not.toBeInTheDocument();
  });

  it.each([
    ['waiting', 'A drafted reply is waiting for your approval.'],
    ['failed', 'The AI service did not respond. Please reply yourself.'],
    ['skipped', 'This looks like an automated message or a code, so the AI stayed quiet.'],
  ] as const)('says why a %s message has no reply', async (state, text) => {
    show(status({ lastMessage: { status: state, text, at: null } }));

    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('says why no follow-up is planned and why the last one was not sent', async () => {
    show(status({
      ai: { state: 'paused', reason: 'You replied here, so the AI stepped back.' },
      lastReply: null,
      followUp: {
        next: null,
        reason: 'Follow-ups wait while the AI is off for this conversation.',
        last: { at: null, status: 'failed_permanent', statusText: 'Not sent', reason: 'They wrote back first.' },
      },
    }));

    expect(await screen.findByText('Paused')).toBeInTheDocument();
    expect(screen.getByText('None yet')).toBeInTheDocument();
    expect(screen.getByText('None planned')).toBeInTheDocument();
    expect(screen.getByText('Follow-ups wait while the AI is off for this conversation.')).toBeInTheDocument();
    expect(screen.getByText('Not sent')).toBeInTheDocument();
    expect(screen.getByText('They wrote back first.')).toBeInTheDocument();
  });

  it('keeps a planned follow-up visible beside what is holding it up', async () => {
    show(status({
      followUp: { ...status().followUp, reason: 'WhatsApp is disconnected.' },
    }));

    expect(await screen.findByText(/1 of 3/)).toBeInTheDocument();
    expect(screen.getByText('WhatsApp is disconnected.')).toBeInTheDocument();
  });

  it('reads again when this conversation changes, and not when another one does', async () => {
    show(status());
    await screen.findByText('Active');
    const calls = endpoints.getConversationAiStatus.mock.calls.length;

    act(() => realtime.handlers.forEach((handler) => handler({ conversationId: 'c2' })));
    expect(endpoints.getConversationAiStatus).toHaveBeenCalledTimes(calls);

    endpoints.getConversationAiStatus.mockResolvedValue({ data: status({ ai: { state: 'opted_out', reason: null } }) });
    act(() => realtime.handlers.forEach((handler) => handler({ conversationId: 'c1' })));
    expect(await screen.findByText('Opted out')).toBeInTheDocument();
  });

  it('checks back by itself while the AI is still working, then stops', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show(status({ lastMessage: { status: 'processing', text: 'The AI is working on a reply.', at: null } }));
    await screen.findByText('The AI is working on a reply.');
    endpoints.getConversationAiStatus.mockResolvedValue({ data: status() });

    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await waitFor(() => expect(screen.queryByText('The AI is working on a reply.')).not.toBeInTheDocument());
    const calls = endpoints.getConversationAiStatus.mock.calls.length;

    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(endpoints.getConversationAiStatus).toHaveBeenCalledTimes(calls);
  });

  it('shows nothing rather than an error when the status cannot be read', async () => {
    endpoints.getConversationAiStatus.mockRejectedValue(new Error('Network down'));
    const { container } = renderAuthed(<AiStatusSection conversationId="c1" />);

    await waitFor(() => expect(endpoints.getConversationAiStatus).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
