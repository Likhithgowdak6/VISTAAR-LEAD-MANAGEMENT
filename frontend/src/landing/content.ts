/**
 * Site copy that describes the product. Every capability claimed here exists in the CRM today;
 * anything that does not is marked `upcoming` and shown as such.
 */

export const NAV = [
  { id: 'product', label: 'Product', children: [
    { id: 'demo', label: 'Interactive demo', hint: 'Try the CRM with sample data' },
    { id: 'features', label: 'Features', hint: 'What it does, feature by feature' },
    { id: 'workflow', label: 'How it works', hint: 'From first message to booking' },
  ] },
  { id: 'features', label: 'Features' },
  { id: 'solutions', label: 'Solutions' },
  { id: 'integrations', label: 'Integrations' },
  // Prices are on their own page; the product tour links there instead of scrolling.
  { id: 'pricing', label: 'Pricing', href: '/pricing' },
  { id: 'demo', label: 'Interactive Demo' },
  { id: 'faq', label: 'FAQ' },
] as const;

export interface Integration {
  id: string;
  name: string;
  short: string;
  what: string;
  benefit: string;
  /** The plan feature it needs (lib/featureCatalog.ts), or null when it works on every plan. */
  feature: string | null;
  status: 'available' | 'upcoming';
  color: string;
}

export const INTEGRATIONS: Integration[] = [
  { id: 'whatsapp', name: 'WhatsApp', short: 'WA', status: 'available', feature: 'whatsapp', color: 'oklch(0.72 0.17 150)',
    what: 'Link a number by QR code or connect the official WhatsApp Cloud API. Every chat lands in one shared inbox, with several numbers per workspace.',
    benefit: 'Your team answers from one screen instead of passing a phone around, and nothing gets lost in a personal chat.' },
  { id: 'lead_ads', name: 'Facebook Lead Ads', short: 'f', status: 'available', feature: null, color: 'oklch(0.6 0.18 258)',
    what: 'Meta lead forms arrive as CRM leads seconds after they are submitted, mapped field by field, with duplicates matched by phone.',
    benefit: 'You call while the enquiry is still warm, not the next morning after a spreadsheet export.' },
  { id: 'instagram', name: 'Instagram DMs', short: 'IG', status: 'available', feature: 'instagram', color: 'oklch(0.66 0.21 340)',
    what: 'Instagram direct messages beside WhatsApp, with manual replies, optional welcome and keyword replies, and a human takeover switch.',
    benefit: 'One inbox for the two places your customers actually message you.' },
  { id: 'ai', name: 'AI models', short: 'AI', status: 'available', feature: 'ai_knowledge', color: 'oklch(0.66 0.21 292)',
    what: 'Large language models draft and send replies from your own knowledge base, summarise threads and classify leads. You choose what needs your approval.',
    benefit: 'Instant first replies at 11 PM, written from your real prices and policies rather than guesses.' },
  { id: 'sheets', name: 'Google Sheets', short: 'GS', status: 'available', feature: null, color: 'oklch(0.72 0.16 150)',
    what: 'Import leads from a Google Sheet or a CSV file, with columns mapped to CRM fields.',
    benefit: 'Bring the leads you already have without retyping them.' },
  { id: 'calendar', name: 'Google Calendar', short: 'GC', status: 'available', feature: null, color: 'oklch(0.68 0.16 245)',
    what: 'Two-way sync of site visits and meetings with your Google Calendar.',
    benefit: 'Appointments booked in a chat show up where you already plan your day.' },
  { id: 'razorpay', name: 'Razorpay', short: 'R', status: 'available', feature: 'billing', color: 'oklch(0.62 0.17 258)',
    what: 'GST invoices with Razorpay payment links, reconciled automatically when customers pay.',
    benefit: 'Deposits and invoices are collected from the same thread the deal was won in.' },
  { id: 'capi', name: 'Meta Conversions API', short: 'CAPI', status: 'available', feature: 'conversions_api', color: 'oklch(0.6 0.2 270)',
    what: 'Reports qualified leads, bookings and payments back to Meta for your ad account to optimise on.',
    benefit: 'Your ads learn which leads became customers, not just which filled a form.' },
  { id: 'android', name: 'Android app', short: 'APP', status: 'available', feature: null, color: 'oklch(0.78 0.16 150)',
    what: 'The CRM on Android, with reminder alarms and push notifications for new leads.',
    benefit: 'A follow-up rings like an alarm, even with the screen off.' },
  { id: 'voice', name: 'Voice call alerts', short: 'CALL', status: 'available', feature: 'reminders', color: 'oklch(0.82 0.14 75)',
    what: 'If a hot lead waits too long, the CRM can phone the owner so somebody answers.',
    benefit: 'The enquiries worth the most are the ones that never wait.' },
  { id: 'api', name: 'Public API & webhooks', short: 'API', status: 'upcoming', feature: null, color: 'oklch(0.7 0.02 268)',
    what: 'Programmatic access to leads and events for your own systems.',
    benefit: 'Planned. Not available yet - tell us what you would connect.' },
  { id: 'email', name: 'Email inbox', short: '@', status: 'upcoming', feature: null, color: 'oklch(0.7 0.02 268)',
    what: 'Customer emails alongside chats.',
    benefit: 'Planned. Not available yet.' },
];

export interface Industry {
  id: string;
  name: string;
  pains: string[];
  journey: string[];
  features: string[];
  automation: string;
  /** Plan features this kind of business relies on; the suggested plan is the smallest with all of them. */
  needs: string[];
  preview: { label: string; value: string }[];
}

export const INDUSTRIES: Industry[] = [
  { id: 'events', name: 'Event venues & banquets', needs: ['whatsapp', 'instagram', 'venue_bookings', 'quotes', 'ai_followups'],
    pains: ['Dozens of date enquiries a day, half of them on Instagram', 'Holds that expire without anyone noticing', 'Deposits chased across three apps'],
    journey: ['Instagram or Meta ad enquiry', 'AI asks date, guests and budget', 'Hall held for 48 hours', 'Quote with deposit link', 'Booking confirmed'],
    features: ['WhatsApp & Instagram inbox', 'Venue holds and quotes', 'Deposit payment links', 'AI follow-ups'],
    automation: 'When a hold has 6 hours left, remind the coordinator and nudge the customer on WhatsApp.',
    preview: [{ label: 'Date enquiries', value: '42' }, { label: 'Holds active', value: '9' }, { label: 'Deposits due', value: '3' }] },
  { id: 'realestate', name: 'Real estate', needs: ['whatsapp', 'team', 'reminders'],
    pains: ['Portal and ad leads in different places', 'Site visits that are never confirmed', 'Agents keeping leads on personal phones'],
    journey: ['Lead Ads form', 'Assigned to an agent instantly', 'AI shares the brochure', 'Site visit on the calendar', 'Booking amount via link'],
    features: ['Facebook Lead Ads', 'Lead assignment', 'Google Calendar sync', 'Per-number team access'],
    automation: 'A new lead from a project form goes to that project\'s agent and gets a reply within a minute.',
    preview: [{ label: 'New leads today', value: '27' }, { label: 'Site visits', value: '8' }, { label: 'Unassigned', value: '0' }] },
  { id: 'education', name: 'Education & coaching', needs: ['ai_knowledge', 'reminders', 'templates', 'billing'],
    pains: ['Admission season floods the counsellors', 'Parents ask the same fee questions', 'Leads go cold between demo class and payment'],
    journey: ['Course enquiry on WhatsApp', 'AI answers fees and batches', 'Demo class reminder', 'Counsellor call', 'Fee payment link'],
    features: ['AI knowledge base', 'Reminders', 'Message templates', 'Payment links'],
    automation: 'Two days after a demo class with no reply, send a friendly follow-up.',
    preview: [{ label: 'Enquiries', value: '156' }, { label: 'Demo classes', value: '23' }, { label: 'Admissions', value: '11' }] },
  { id: 'automotive', name: 'Automotive dealers', needs: ['whatsapp', 'ai_followups', 'sales_reports'],
    pains: ['Test-drive leads from several campaigns', 'No record of who followed up', 'Long decision cycles'],
    journey: ['Campaign lead form', 'Duplicate check by phone', 'Test drive scheduled', 'Follow-ups over weeks', 'Booking'],
    features: ['Lead Ads with duplicate detection', 'Pipeline stages', 'Long-cycle follow-ups', 'Analytics by source'],
    automation: 'Every test-drive lead gets a reminder for the sales executive the evening before.',
    preview: [{ label: 'Test drives', value: '14' }, { label: 'In negotiation', value: '19' }, { label: 'Won this month', value: '6' }] },
  { id: 'agencies', name: 'Marketing agencies', needs: ['conversions_api', 'sales_reports', 'full_reporting'],
    pains: ['Clients ask what happened to the leads', 'Leads from many ad accounts', 'Proving campaign quality'],
    journey: ['Client ad form', 'Lead routed to client team', 'Qualified in chat', 'Outcome sent to Meta via CAPI', 'Report'],
    features: ['Several lead sources', 'Conversions API', 'Sales reports', 'Exports'],
    automation: 'When a lead is marked qualified, report it back to Meta so the campaign optimises on quality.',
    preview: [{ label: 'Lead sources', value: '7' }, { label: 'Qualified rate', value: '31%' }, { label: 'Reported to Meta', value: '212' }] },
  { id: 'retail', name: 'Retail & D2C', needs: ['whatsapp', 'ai_knowledge', 'templates', 'billing'],
    pains: ['Product questions on WhatsApp all day', 'Orders confirmed by hand', 'No view of repeat customers'],
    journey: ['WhatsApp enquiry', 'AI answers stock and price', 'Order taken', 'Payment link', 'Repeat-order reminder'],
    features: ['WhatsApp inbox', 'AI replies', 'Templates', 'Payment links'],
    automation: 'Suggest a reorder to a customer 30 days after their last purchase.',
    preview: [{ label: 'Chats today', value: '64' }, { label: 'Answered by AI', value: '71%' }, { label: 'Orders', value: '18' }] },
  { id: 'travel', name: 'Travel agencies', needs: ['whatsapp', 'instagram', 'ai_knowledge', 'billing', 'reminders'],
    pains: ['Quotes revised five times', 'Travellers messaging at midnight', 'Deposits before bookings'],
    journey: ['Trip enquiry', 'AI collects dates and travellers', 'Itinerary and quote', 'Deposit link', 'Pre-trip reminders'],
    features: ['WhatsApp & Instagram', 'AI after-hours replies', 'Invoices', 'Reminders'],
    automation: 'Ask for missing travel dates automatically before a planner picks the lead up.',
    preview: [{ label: 'Trip enquiries', value: '38' }, { label: 'Quotes sent', value: '15' }, { label: 'Deposits paid', value: '7' }] },
  { id: 'services', name: 'Professional services', needs: ['reminders', 'billing'],
    pains: ['Consultations booked over chat', 'No-shows', 'Invoices sent late'],
    journey: ['Enquiry', 'Consultation booked', 'Reminder the day before', 'Proposal', 'Invoice'],
    features: ['Lead management', 'Reminders', 'Google Calendar', 'GST invoices'],
    automation: 'Send a reminder the evening before every consultation.',
    preview: [{ label: 'Consultations', value: '12' }, { label: 'Proposals', value: '5' }, { label: 'Invoices due', value: '2' }] },
  { id: 'smb', name: 'Small & medium businesses', needs: ['whatsapp', 'team'],
    pains: ['Leads in notebooks and phones', 'Nobody knows who replied', 'No idea which ads work'],
    journey: ['Any enquiry', 'One shared inbox', 'Assigned to someone', 'Followed up on time', 'Reported weekly'],
    features: ['Shared inbox', 'Pipeline', 'Team roles', 'Dashboard'],
    automation: 'Every unanswered lead older than an hour shows up on the needs-attention list.',
    preview: [{ label: 'Open leads', value: '48' }, { label: 'Needs attention', value: '4' }, { label: 'Won', value: '13' }] },
  { id: 'b2b', name: 'B2B sales teams', needs: ['team', 'sales_reports'],
    pains: ['Long cycles with many touchpoints', 'Managers lack pipeline visibility', 'Handover between reps'],
    journey: ['Inbound lead', 'Qualification', 'Proposal', 'Negotiation', 'Closed won'],
    features: ['Pipeline stages', 'Roles and permissions', 'Activity history', 'Sales conversion reports'],
    automation: 'When a deal sits in negotiation for a week, remind its owner.',
    preview: [{ label: 'Pipeline value', value: '₹48L' }, { label: 'In negotiation', value: '11' }, { label: 'Win rate', value: '24%' }] },
];

export const WORKFLOW = [
  { id: 'capture', title: 'Capture', text: 'Leads arrive from Facebook Lead Ads, WhatsApp, Instagram, your website form and imported sheets - each tagged with where it came from.' },
  { id: 'organize', title: 'Organize', text: 'Every lead becomes one record: contact, source, stage, owner, notes and the whole conversation, with duplicates matched by phone.' },
  { id: 'engage', title: 'Engage', text: 'Your team replies from a shared inbox, and the AI drafts or sends answers from your knowledge base - with your approval where you want it.' },
  { id: 'followup', title: 'Follow up', text: 'Quiet leads get a gentle AI nudge, and reminders ring your team on WhatsApp and on their phone, so nothing waits too long.' },
  { id: 'convert', title: 'Convert', text: 'Move qualified leads through your own stages, send quotes and payment links, and mark the booking won.' },
  { id: 'analyze', title: 'Analyze', text: 'See where leads come from, how fast you answer, what the AI handled and which sources turn into sales.' },
] as const;

/** The product tour's questions (/demo). Questions about prices are on /pricing. */
export const FAQS: { q: string; a: string }[] = [
  { q: 'What is Aiware Os?', a: 'A CRM built around WhatsApp. It brings leads from Facebook Lead Ads, WhatsApp, Instagram, your website and spreadsheets into one place, helps you answer them with AI, reminds your team to follow up, and tracks every lead through your pipeline to a sale.' },
  { q: 'Who is it designed for?', a: 'Businesses that sell through conversations: event venues, real estate, education, automotive, agencies, travel, retail and service businesses - from a single owner to sales teams with several WhatsApp numbers.' },
  { q: 'Does Aiware Os support WhatsApp?', a: 'Yes. You can link a WhatsApp number by QR code or connect the official WhatsApp Cloud API, and work several numbers from one shared inbox.' },
  { q: 'Can I connect Facebook Lead Ads?', a: 'Yes. Connect your Facebook Page and choose which lead forms to bring in. New submissions arrive as leads within seconds, with fields mapped and duplicates matched by phone number.' },
  { q: 'How does the AI assistant work?', a: 'It writes replies from the knowledge base you control - your services, prices and policies. You decide whether it sends on its own or waits for your approval, and you can take over any conversation at any time. It also summarises threads and helps classify leads.' },
  { q: 'Can multiple team members use the CRM?', a: 'Yes. Invite your team with owner, admin, manager or staff roles, assign leads, and limit who can see which WhatsApp numbers.' },
  { q: 'Can I request a personalised demonstration?', a: 'Yes. Book a demo below and we will walk you through the CRM with your own use case.' },
  { q: 'Can my business request custom integrations?', a: 'Yes - tell us what you need in the contact form. A public API and webhooks are planned but not available yet.' },
];

/** Questions about prices, billing and charges (/pricing). */
export const PRICING_FAQS: { q: string; a: string }[] = [
  { q: 'How is pricing decided?', a: 'There are three plans - Basic, Mid and Max - each with its own features and limits on team members, WhatsApp numbers and AI requests. Where a plan shows a price, that is its current price; where it says Contact us, tell us about your business and we will send it. The plan builder shows which plan covers what you need.' },
  { q: 'Do prices include GST?', a: 'No. Prices exclude GST and are confirmed during setup. A plan with a one-time implementation fee shows it beside the price.' },
  { q: 'Can I choose the features I need?', a: 'Yes. Pick them in the plan builder and it shows the smallest plan that includes all of them - and why the smaller plans fall short. A few features need others (AI follow-ups need WhatsApp, quotes need bookings and billing), and the builder adds those for you. If you need more than Max, we can set up a custom plan.' },
  { q: 'Can I upgrade my subscription later?', a: 'Yes. Plans and capacity can be changed as your team grows. Your leads, conversations, invoices and team stay exactly as they are when you move between plans.' },
  { q: 'Are WhatsApp messaging charges included?', a: 'No. If you use the official WhatsApp Cloud API, Meta charges for some conversations separately from your subscription.' },
  { q: 'Are AI usage charges included?', a: 'Each plan includes a monthly allowance of AI requests, shown on the plan. If you need more, a larger plan or a custom limit can be arranged.' },
  { q: 'Is yearly billing available?', a: 'Where a plan shows a yearly price, yes. Otherwise ask us about it when you enquire.' },
];

export const BUSINESS_TYPES = [
  { id: 'events', label: 'Events & venues' },
  { id: 'realestate', label: 'Real estate' },
  { id: 'education', label: 'Education' },
  { id: 'retail', label: 'Retail & D2C' },
  { id: 'services', label: 'Services' },
  { id: 'agency', label: 'Agency' },
  { id: 'other', label: 'Other' },
];
