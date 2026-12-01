/**
 * Sample data for the public demo. Invented names and numbers: nothing here comes from, or is
 * sent to, a real workspace.
 */

export const STAGES = ['New Lead', 'Contacted', 'Interested', 'Negotiation', 'Converted'] as const;
export type Stage = (typeof STAGES)[number];

export const TEAM = ['Unassigned', 'Meera', 'Kabir', 'Sana'] as const;

export interface DemoLead {
  id: string;
  name: string;
  phone: string;
  source: 'Facebook Lead Ads' | 'WhatsApp' | 'Instagram' | 'Website' | 'Google Sheets';
  stage: Stage;
  owner: (typeof TEAM)[number];
  valuePaise: number;
  interest: string;
  temperature: 'Hot' | 'Warm' | 'Cold';
  lastActivity: string;
  followUp?: string;
}

export const SEED_LEADS: DemoLead[] = [
  { id: 'l1', name: 'Priya Nair', phone: '+91 98•••• 4521', source: 'Facebook Lead Ads', stage: 'New Lead', owner: 'Unassigned', valuePaise: 2_40_000_00, interest: 'Reception, 300 guests', temperature: 'Hot', lastActivity: '2 min ago' },
  { id: 'l2', name: 'Rahul Mehta', phone: '+91 99•••• 1180', source: 'WhatsApp', stage: 'Contacted', owner: 'Meera', valuePaise: 1_80_000_00, interest: 'Engagement, Feb', temperature: 'Warm', lastActivity: '18 min ago', followUp: 'Today, 5:00 PM' },
  { id: 'l3', name: 'Ananya Sharma', phone: '+91 97•••• 7734', source: 'Instagram', stage: 'Interested', owner: 'Kabir', valuePaise: 1_20_000_00, interest: 'Sangeet, 150 guests', temperature: 'Hot', lastActivity: '1 h ago', followUp: 'Tomorrow, 11:00 AM' },
  { id: 'l4', name: 'Kapoor Family', phone: '+91 98•••• 0092', source: 'Website', stage: 'Negotiation', owner: 'Meera', valuePaise: 4_50_000_00, interest: 'Wedding, Dec', temperature: 'Hot', lastActivity: '3 h ago' },
  { id: 'l5', name: 'Vikram Rao', phone: '+91 90•••• 6610', source: 'Google Sheets', stage: 'New Lead', owner: 'Unassigned', valuePaise: 90_000_00, interest: 'Corporate offsite', temperature: 'Cold', lastActivity: 'Yesterday' },
  { id: 'l6', name: 'Sneha Iyer', phone: '+91 96•••• 3349', source: 'Facebook Lead Ads', stage: 'Converted', owner: 'Sana', valuePaise: 3_10_000_00, interest: 'Wedding, March', temperature: 'Hot', lastActivity: 'Yesterday' },
  { id: 'l7', name: 'Imran Khan', phone: '+91 93•••• 8812', source: 'WhatsApp', stage: 'Interested', owner: 'Sana', valuePaise: 75_000_00, interest: 'Birthday, 80 guests', temperature: 'Warm', lastActivity: '2 days ago', followUp: 'Overdue' },
  { id: 'l8', name: 'Deepa Menon', phone: '+91 95•••• 2207', source: 'Instagram', stage: 'Contacted', owner: 'Kabir', valuePaise: 1_60_000_00, interest: 'Anniversary', temperature: 'Warm', lastActivity: '2 days ago' },
];

export interface ChatMessage {
  id: string;
  from: 'customer' | 'ai' | 'human' | 'automated';
  text: string;
  time: string;
}

export const CHATS = [
  {
    id: 'c1', name: 'Rahul Mehta', preview: 'Thanks, what about decor?', unread: 2,
    messages: [
      { id: 'm1', from: 'customer', text: 'Hi, do you have availability on 14 Feb evening?', time: '10:02' },
      { id: 'm2', from: 'ai', text: 'Hi Rahul! 14 Feb has an evening slot from 7 PM. How many guests are you expecting?', time: '10:02' },
      { id: 'm3', from: 'customer', text: 'Around 180. Thanks, what about decor?', time: '10:05' },
      { id: 'm4', from: 'human', text: 'Hi Rahul, Meera here. Decor packages start at ₹40,000 - I can share photos.', time: '10:11' },
    ] as ChatMessage[],
  },
  {
    id: 'c2', name: 'Imran Khan', preview: 'Following up on your birthday enquiry', unread: 0,
    messages: [
      { id: 'm1', from: 'customer', text: 'Price for a birthday party, 80 people?', time: 'Mon' },
      { id: 'm2', from: 'ai', text: 'For 80 guests our Garden Lawn package is ₹75,000 including catering. Which date?', time: 'Mon' },
      { id: 'm3', from: 'automated', text: 'Hi Imran, just checking in - shall I hold a date for the birthday party?', time: 'Wed' },
    ] as ChatMessage[],
  },
  {
    id: 'c3', name: 'Deepa Menon', preview: 'Can we visit on Saturday?', unread: 1,
    messages: [
      { id: 'm1', from: 'customer', text: 'Can we visit the venue on Saturday?', time: '09:40' },
    ] as ChatMessage[],
  },
];

/** Sample questions a visitor can "send" in the WhatsApp demo, with the AI's answer. */
export const SAMPLE_INCOMING = [
  { q: 'Is 14 March free for a reception?', a: '14 March is open in the Grand Hall. For how many guests should I check?' },
  { q: 'What is your price per plate?', a: 'Veg starts at ₹950 and non-veg at ₹1,150 per plate, minimum 100 guests. Would you like the full menu?' },
  { q: 'Can I visit on Saturday?', a: 'Of course! Saturday has 11 AM and 4 PM site-visit slots. Which suits you?' },
] as const;

export const ASSISTANT_QUESTIONS = [
  'Who needs a follow-up today?',
  'Which hot leads are unassigned?',
  'How much is in negotiation?',
] as const;

export const FB_FORM = {
  formName: 'Wedding Enquiry - Winter',
  fields: [
    { form: 'full_name', crm: 'Name', value: 'Kavya Reddy' },
    { form: 'phone_number', crm: 'Phone', value: '+91 98••••• 6612' },
    { form: 'event_date', crm: 'Event date', value: '22 Jan 2027' },
    { form: 'guest_count', crm: 'Guests', value: '250' },
    { form: 'city', crm: 'City', value: 'Bengaluru' },
  ],
};

export const ANALYTICS = {
  '7d': { leads: [18, 22, 19, 27, 31, 24, 29], replyMinutes: 3.1, aiShare: 64, conversion: 18, sources: { 'Lead Ads': 61, WhatsApp: 52, Instagram: 34, Website: 13 } },
  '30d': { leads: [82, 95, 88, 104, 117, 99, 126], replyMinutes: 3.8, aiShare: 61, conversion: 21, sources: { 'Lead Ads': 248, WhatsApp: 214, Instagram: 131, Website: 38 } },
  '90d': { leads: [260, 291, 310, 285, 334, 352, 371], replyMinutes: 4.4, aiShare: 57, conversion: 19, sources: { 'Lead Ads': 702, WhatsApp: 655, Instagram: 402, Website: 116 } },
} as const;

export const REMINDERS = [
  { id: 'r1', title: 'Call Rahul about decor photos', lead: 'Rahul Mehta', due: 'Today, 5:00 PM', channel: 'WhatsApp + phone alarm', state: 'due' },
  { id: 'r2', title: 'Hold expires: Kapoor Family, Grand Hall', lead: 'Kapoor Family', due: 'Today, 8:00 PM', channel: 'WhatsApp + phone alarm', state: 'due' },
  { id: 'r3', title: 'Send menu to Ananya', lead: 'Ananya Sharma', due: 'Tomorrow, 11:00 AM', channel: 'Phone alarm', state: 'upcoming' },
  { id: 'r4', title: 'Follow up birthday enquiry', lead: 'Imran Khan', due: 'Yesterday', channel: 'WhatsApp', state: 'overdue' },
] as const;
