/**
 * The plan finder: seven questions that become the same requirements the builder uses, so both
 * give the same answer. Deterministic - the same answers always give the same recommendation.
 */
import type { Requirements } from './engine';

export interface Question {
  id: 'team' | 'whatsapp' | 'instagram' | 'ai' | 'followups' | 'money' | 'reports';
  text: string;
  options: { label: string; value: number }[];
}

export const QUESTIONS: Question[] = [
  { id: 'team', text: 'How many people will use the CRM?', options: [{ label: 'Just me', value: 1 }, { label: '2-5', value: 5 }, { label: '6-10', value: 10 }, { label: '11-25', value: 25 }, { label: 'More than 25', value: 40 }] },
  { id: 'whatsapp', text: 'How many WhatsApp numbers do you sell from?', options: [{ label: 'None', value: 0 }, { label: 'One', value: 1 }, { label: 'Two', value: 2 }, { label: 'Three to five', value: 5 }, { label: 'More than five', value: 8 }] },
  { id: 'instagram', text: 'Do customers message you on Instagram?', options: [{ label: 'No', value: 0 }, { label: 'Yes', value: 1 }] },
  { id: 'ai', text: 'Do you want AI to help reply to customers?', options: [{ label: 'No', value: 0 }, { label: 'Yes, for some chats', value: 1_000 }, { label: 'Yes, for most chats', value: 5_000 }, { label: 'Yes, at high volume', value: 20_000 }] },
  { id: 'followups', text: 'Should the AI follow up with leads that go quiet?', options: [{ label: 'No', value: 0 }, { label: 'Yes', value: 1 }] },
  { id: 'money', text: 'Do you send invoices, quotes or take bookings?', options: [{ label: 'No', value: 0 }, { label: 'Invoices and payment links', value: 1 }, { label: 'Venue bookings and quotes too', value: 2 }, { label: 'Recurring invoices too', value: 3 }] },
  { id: 'reports', text: 'How much reporting do you need?', options: [{ label: 'The dashboard is enough', value: 0 }, { label: 'Sales conversion reports', value: 1 }, { label: 'Full reporting and exports', value: 2 }] },
];

export type Answers = Partial<Record<Question['id'], number>>;

/** Answers as builder requirements. Prerequisites are added by normalizeRequirements. */
export function answersToRequirements(answers: Answers): Partial<Requirements> {
  const features: string[] = [];
  const whatsapp = answers.whatsapp ?? 0;
  if (whatsapp > 0) features.push('whatsapp');
  if (answers.instagram) features.push('instagram');
  if ((answers.ai ?? 0) > 0) features.push('ai_knowledge');
  if (answers.followups) features.push('ai_followups');
  const money = answers.money ?? 0;
  if (money >= 1) features.push('billing');
  if (money === 2 || money === 3) features.push('venue_bookings', 'quotes');
  if (money === 3) features.push('recurring_invoices');
  if (answers.reports === 1) features.push('sales_reports');
  if (answers.reports === 2) features.push('full_reporting');
  if ((answers.team ?? 1) > 1) features.push('team');
  return { users: answers.team ?? 1, whatsappAccounts: whatsapp, aiRequests: answers.ai ?? 0, features };
}

export function explain(answers: Answers): string[] {
  const reasons: string[] = [];
  if (answers.team) reasons.push(answers.team === 1 ? 'Room for one person.' : `Seats for about ${answers.team} people, with team management.`);
  if (answers.whatsapp) reasons.push(answers.whatsapp > 1 ? `${answers.whatsapp} WhatsApp numbers in one shared inbox.` : 'A shared WhatsApp inbox.');
  if (answers.instagram) reasons.push('Instagram DMs beside WhatsApp.');
  if (answers.ai) reasons.push(`About ${answers.ai.toLocaleString('en-IN')} AI requests a month, from your own knowledge base.`);
  if (answers.followups) reasons.push('AI follow-ups for quiet leads, which run over WhatsApp.');
  if (answers.money) reasons.push(['', 'Invoices and payment links.', 'Venue bookings, quotes and invoices.', 'Bookings, quotes, invoices and recurring invoices.'][answers.money]);
  if (answers.reports) reasons.push(answers.reports === 2 ? 'Full reporting and exports.' : 'Sales conversion reports.');
  return reasons;
}
