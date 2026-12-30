/** The owner is answered when they write, never hours later because WhatsApp was disconnected. */
import { expect, it, vi } from 'vitest';

vi.mock('../../../config/env.js', () => ({
  env: { NODE_ENV: 'test', LOG_LEVEL: 'silent', WHATSAPP_BUSINESS_TIMEZONE: 'Asia/Kolkata' },
}));

const { handleOwnerSelfChatReply } = await import('./owner-reply.service.js');

const NOW = new Date('2026-12-23T15:19:00.000Z');

it.each([
  ['two hours old', new Date('2026-12-23T13:21:00.000Z'), true],
  ['just written', new Date('2026-12-23T15:18:50.000Z'), false],
  ['of unknown age', null, false],
])('tells both handlers about a message that is %s', async (_label, sentAt, arrivedLate) => {
  const handleOwnerReminderCommand = vi.fn().mockResolvedValue({ handled: false });
  const handleOwnerApprovalReply = vi.fn().mockResolvedValue(undefined);

  await handleOwnerSelfChatReply({
    organizationId: 'org-1',
    whatsappAccountId: 'account-1',
    text: 'Where can we mention this?',
    messageId: 'm1',
    sentAt,
    now: () => NOW,
    handleOwnerReminderCommand,
    handleOwnerApprovalReply,
  });

  expect(handleOwnerReminderCommand).toHaveBeenCalledWith(expect.objectContaining({ arrivedLate }));
  expect(handleOwnerApprovalReply).toHaveBeenCalledWith(expect.objectContaining({ arrivedLate }));
});

it.each([
  ['one of our buttons', '3', { text: '3', tapped: true }],
  ['a button on somebody else’s message', 'BUY_NOW', { text: 'Finished, close it' }],
  ['typed words', null, { text: 'Finished, close it' }],
])('reads %s', async (_label, tappedButtonId, expected) => {
  const handleOwnerApprovalReply = vi.fn().mockResolvedValue(undefined);

  await handleOwnerSelfChatReply({
    organizationId: 'org-1',
    text: 'Finished, close it',
    tappedButtonId,
    quotedMessageId: 'CARD-1',
    handleOwnerReminderCommand: vi.fn().mockResolvedValue({ handled: false }),
    handleOwnerApprovalReply,
  });

  const [params] = handleOwnerApprovalReply.mock.calls[0]!;
  expect(params).toMatchObject({ ...expected, quotedMessageId: 'CARD-1' });
  expect(Boolean(params.tapped)).toBe('tapped' in expected);
});
