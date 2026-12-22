/** How a plan's three limits read on a card, in the comparison and in the Basic offer. */
import type { LimitKey } from './plans';

export const LIMIT_ROWS: { key: LimitKey; label: string; unit: (n: number) => string }[] = [
  { key: 'users', label: 'Team members', unit: (n) => `${n.toLocaleString('en-IN')} team member${n === 1 ? '' : 's'}` },
  { key: 'whatsappAccounts', label: 'WhatsApp numbers', unit: (n) => `${n.toLocaleString('en-IN')} WhatsApp number${n === 1 ? '' : 's'}` },
  { key: 'aiRequests', label: 'AI requests a month', unit: (n) => `${n.toLocaleString('en-IN')} AI requests a month` },
];
