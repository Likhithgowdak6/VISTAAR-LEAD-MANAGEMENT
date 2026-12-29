/** Shared domain DTOs mirrored from backend serializers for UI consumption. */

import { type AiResponseStatus, type EnquiryClass } from './analytics';
export type Role = 'super_admin' | 'admin' | 'manager' | 'staff';
export type AssignableRole = 'admin' | 'manager' | 'staff';

export type AccountAccessMode = 'all' | 'selected';
export type UserStatus = 'active' | 'disabled';

export type ConversationStatus = 'open' | 'closed' | 'archived' | 'deleted';
export type BuiltinStageKey =
  'new' | 'contacted' | 'qualified' | 'proposal' | 'won' | 'lost' | 'closed';
/** Built-in stage keys plus org custom stage keys. */
export type StageKey = BuiltinStageKey | (string & {});

/** How warm a lead is, from the backend's conversations/lead-score.ts. */
export type LeadScoreBand = 'hot' | 'warm' | 'cold' | 'low_intent';
/** How recently the CUSTOMER last wrote. Distinct from LeadScoreBand, which measures intent. */
export type LeadTemperature = 'new' | 'hot' | 'cold';

/**
 * What the intent gate decided this conversation is. Distinct from `aiCategory`, which answers
 * the later question of WHICH kind of shoot. `unknown` means the gate has not run - a trusted
 * lead origin skips it entirely, so plenty of healthy conversations stay `unknown`.
 */
export type AiIntent = 'unknown' | 'sales_lead' | 'non_lead' | 'unclear';

export type TagStatus = 'active' | 'archived' | 'deleted';
export type StageStatus = 'active' | 'archived';

export type NoteVisibility = 'shared' | 'manager' | 'admin';

export type MessageDirection = 'in' | 'out' | 'system';
export type MessageType =
  | 'text'
  | 'image'
  | 'document'
  | 'audio'
  | 'video'
  | 'contact'
  | 'sticker'
  | 'location'
  | 'unsupported';
export type MessageStatus =
  | 'received'
  | 'created'
  | 'queued'
  | 'sending'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'
  | 'failed_permanent';

export type FollowUpType = 'call' | 'message' | 'proposal' | 'custom';
export type FollowUpPriority = 'low' | 'normal' | 'high' | 'urgent';
export type FollowUpStatus = 'pending' | 'completed' | 'cancelled' | 'missed';

export type AccountStatus =
  | 'pending'
  | 'connecting'
  | 'active'
  | 'reconnecting'
  | 'disconnected'
  | 'paused'
  | 'removed'
  | 'blocked';

export type AiDraftOutcome = 'approved_unedited' | 'approved_edited' | 'discarded';
export type AiKnowledgeStatus = 'active' | 'archived';
// All eight the API accepts. `company`, `services` and `rules` were missing here, so three
// categories the AI context builder reads were unreachable from the UI.
export type AiKnowledgeCategory =
  | 'company'
  | 'services'
  | 'pricing'
  | 'rules'
  | 'policy'
  | 'product'
  | 'faq'
  | 'other';

export type MessageTemplateKind = 'pricing';

/** A message the owner approved for sending, kept so he does not write it again. */
export interface MessageTemplate {
  id: string;
  title: string;
  body: string;
  kind: MessageTemplateKind;
  /** What he typed to get this, so he can regenerate from it later. */
  sourceDetails: string;
  createdBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/**
 * A message ONE USER kept for themselves, to send again without retyping it.
 *
 * Deliberately not a MessageTemplate. A template is the studio's - shared, approved, gated on
 * TEMPLATES_MANAGE because it goes out verbatim under the business's name. This is personal:
 * invisible to colleagues, editable by its owner alone, and available to anyone who can send.
 *
 * `sourceMessageId` is set when it was starred from a bubble rather than typed, and is what
 * lets that bubble show a filled star. The body is a COPY - editing this never touches history.
 */
export interface StarredMessage {
  id: string;
  title: string;
  body: string;
  sourceMessageId: string | null;
  sourceConversationId: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/** One of the four the AI proposed. Not stored until the owner picks it. */
export interface GeneratedTemplate {
  title: string;
  body: string;
}

export type OrganizationStatus = 'active' | 'disabled';

export interface Organization {
  id: string;
  name: string;
  slug: string;
  status: OrganizationStatus;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface User {
  id: string;
  organizationId: string | null;
  name: string;
  email: string;
  role: Role;
  permissionOverrides: {
    allow: string[];
    deny: string[];
  };
  accountAccessMode: AccountAccessMode;
  accountAccess: string[];
  status: UserStatus;
  mustChangePassword: boolean;
  passwordChangedAt: string | null;
  lastLoginAt: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface Contact {
  id: string;
  organizationId: string | null;
  leadId: string;
  displayName: string | null;
  profileName: string | null;
  source: string | null;
  status: string;
  createdAt: string | null;
  updatedAt: string | null;
}

// --- Billing -----------------------------------------------------------------------------
//
// MONEY ARRIVES TWICE ON EVERY FIGURE: `somethingPaise` as an integer, and `something` as a
// formatted decimal string. The integer is authoritative - compare, sum and decide with it.
// The string is for rendering. Dividing paise by 100 in JavaScript reintroduces exactly the
// floating-point drift the backend's integer arithmetic exists to remove, so nothing in the UI
// ever does.

export type InvoiceStatus = 'draft' | 'issued' | 'sent' | 'paid' | 'cancelled';

export interface InvoiceBillTo {
  name: string | null;
  state: string | null;
  gstin: string | null;
  address: string | null;
}

export interface InvoiceItem {
  description: string | null;
  hsnSacCode: string | null;
  quantity: string | null;
  unit: string | null;
  ratePaise: number;
  rate: string;
  discountPercent: string | null;
  taxRate: string | null;
  subtotalPaise: number;
  subtotal: string;
  taxPaise: number;
  tax: string;
  totalPaise: number;
  total: string;
}

/** Where the automated chase has got to. Read-only: the UI never starts or advances it. */
export interface InvoicePaymentFollowUp {
  state: string | null;
  remindersSent: number;
  nextAt: string | null;
}

export interface Invoice {
  id: string;
  organizationId: string | null;
  contactId: string | null;
  conversationId: string | null;
  invoiceNumber: string | null;
  status: InvoiceStatus;
  archivedAt?: string | null;
  /** Derived server-side from the due date and the balance, never stored. */
  isOverdue: boolean;
  billTo: InvoiceBillTo;
  items: InvoiceItem[];
  subtotalPaise: number;
  subtotal: string;
  discountPaise: number;
  discount: string;
  taxablePaise: number;
  taxable: string;
  taxPaise: number;
  tax: string;
  cgstPaise: number;
  cgst: string;
  sgstPaise: number;
  sgst: string;
  igstPaise: number;
  igst: string;
  /** Signed; negative when the total rounded down. Shown so the figures visibly add up. */
  roundOffPaise: number;
  roundOff: string;
  totalPaise: number;
  total: string;
  amountPaidPaise: number;
  amountPaid: string;
  balancePaise: number;
  balance: string;
  isInterstate: boolean;
  dueDate: string | null;
  /** A date the client promised to pay, extracted from the conversation. Not set by this UI. */
  promiseDate: string | null;
  paymentFollowUp: InvoicePaymentFollowUp;
  issuedAt: string | null;
  paidAt: string | null;
  notes: string | null;
  terms: string | null;
  remindersSentCount: number;
  lastReminderAt: string | null;
  razorpayLinkUrl: string | null;
  hasPdf: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

export type PaymentMode = 'online' | 'cash' | 'bank_transfer' | 'upi' | 'cheque' | 'other';

export interface Payment {
  id: string;
  invoiceId: string | null;
  contactId: string | null;
  amountPaise: number;
  amount: string;
  mode: PaymentMode | null;
  paidAt: string | null;
  reference: string | null;
  notes: string | null;
  /** A voided row stays in the ledger and is shown struck through, not hidden. */
  isVoided: boolean;
  voidedAt: string | null;
  voidReason: string | null;
  isProviderPayment: boolean;
  recordedBy: string | null;
  createdAt: string | null;
}

export interface InvoiceReconciliation {
  invoiceId: string;
  ledgerPaise: number;
  storedPaise: number;
  driftPaise: number;
  consistent: boolean;
  repaired: boolean;
}

export interface BillingProfile {
  companyName: string | null;
  gstin: string | null;
  /** Decides CGST+SGST versus IGST on every invoice. Not cosmetic. */
  state: string | null;
  address: string | null;
  bankName: string | null;
  bankAccountName: string | null;
  bankAccountNumber: string | null;
  bankIfsc: string | null;
  upiId: string | null;
  invoicePrefix: string | null;
}

/**
 * The Razorpay connection as the browser may see it.
 *
 * NEITHER SECRET IS PRESENT IN ANY FORM - not even a last-four. A key secret can move money,
 * and rotating one means pasting a new pair anyway.
 */
export interface RazorpayConnection {
  connected: boolean;
  keyId: string | null;
  isLive: boolean;
  webhookUrl: string | null;
  webhookPath: string | null;
  connectedAt: string | null;
}

export type PaymentLinkState = string;

export interface PaymentLink {
  id: string;
  invoiceId: string;
  amountPaise: number;
  currency: string;
  state: PaymentLinkState;
  url: string | null;
  providerLinkId: string | null;
  isLive: boolean;
  lastError: string | null;
  createdAt: string | null;
}

export interface RecurringTemplate {
  id: string;
  contactId: string | null;
  conversationId: string | null;
  name: string | null;
  items: unknown[];
  discountPaise: number;
  discount: string;
  billTo: InvoiceBillTo;
  intervalMonths: number;
  intervalLabel: string;
  dayOfMonth: number;
  dueInDays: number;
  /** `draft` means a human issues each generated invoice; `issued` is unattended. */
  generateAs: 'draft' | 'issued';
  active: boolean;
  nextRunAt: string | null;
  nextPeriod: string | null;
  lastGeneratedAt: string | null;
  lastInvoiceId: string | null;
  lastPeriod: string | null;
  generatedCount: number;
  lastError: string | null;
  lastErrorAt: string | null;
  notes: string | null;
  terms: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/**
 * Which messaging surface a thread lives on.
 *
 * The SERVER resolves this, including for the many conversations written before the field
 * existed — it reports `whatsapp` for those rather than null. So this is never optional here, and
 * the dashboard never has to decide what a missing channel means.
 */
export type ConversationChannel = 'whatsapp' | 'instagram';

export interface Conversation {
  channel: ConversationChannel;
  /** Set only on Instagram threads. */
  instagramAccountId: string | null;
  id: string;
  organizationId: string | null;
  whatsappAccountId: string | null;
  contactId: string | null;
  leadId: string;
  displayName: string;
  /**
   * What the conversation IS, as distinct from its state.
   *
   * `null` on every customer thread — the field is not backfilled, so absence is the normal
   * case and must never be treated as missing data. `'owner_assistant'` marks the studio
   * owner's own thread with the AI, which is excluded from every analytic server-side.
   */
  kind: 'owner_assistant' | null;
  assignedTo: string | null;
  assignedTeam: string | null;
  lastHandledBy: string | null;
  lastHandledAt: string | null;
  stage: StageKey;
  /** Tag ids attached to the conversation. */
  tags: string[];
  summary: string | null;
  unreadCount: number;
  lastMessageAt: string | null;
  /**
   * When the CUSTOMER last wrote, as distinct from `lastMessageAt`, which mixes both directions.
   *
   * On a Cloud API thread this is what decides whether WhatsApp will accept free text at all:
   * the 24-hour service window is measured from here. See utils/serviceWindow.ts.
   */
  lastInboundAt: string | null;
  lastMessagePreview: string | null;
  nextFollowUpAt: string | null;
  status: ConversationStatus;
  /** Whether ai-brain-service may auto-run the qualifying chat for this conversation. */
  aiAutomationEnabled: boolean;
  /** Set when the AI escalated and stopped automating; cleared when a human re-enables it. */
  staffResumeAt?: string | null;
  aiAutomationPausedReason: string | null;
  /** What the agent is for here. `post_booking` never sells; `off` is silent. */
  aiMode: AiMode;
  /**
   * Whether the AI may CHASE this lead when they go quiet.
   *
   * Separate from `aiAutomationEnabled`, which decides whether it may speak at all. Turning
   * this off stops the follow-up sequence and leaves replies working - "stop pestering them,
   * but still answer if they write back". The global nurture switch still outranks it.
   */
  nurtureEnabled: boolean;
  /** When this lead asked to stop being contacted. Non-null means no automation may ever message
   *  them again - unlike a paused conversation, this is not a state a human can simply toggle off. */
  optedOutAt: string | null;
  /** The day the lead's event happens, read off their answers by the backend's event-date parser.
   *  Null until they give a date we can read - the normal state of a fresh enquiry. Day-only,
   *  anchored at UTC midnight, so it must be read back in UTC. */
  eventDate: string | null;
  aiCategory: string;
  aiIntent: AiIntent;
  openRequest?: 'callbackRequest' | 'bookingRequest' | null;
  aiFacts: Record<string, unknown>;
  /** 0-100, built from what this lead has told us and done. 0 until they tell us something. */
  leadScore: number;
  /** Which band that score falls in - 80+ HOT, 50+ WARM, 20+ COLD, else LOW INTENT. BUYING
   *  INTENT, not recency: see `leadTemperature` for how warm the lead actually is. */
  leadScoreBand: LeadScoreBand;
  /** `new` / `hot` / `cold`, from how long ago the CUSTOMER last wrote. Derived server-side on
   *  every read, so it is never stale. */
  leadTemperature: LeadTemperature;
  /** "Is this a potential customer?" - the established qualification, mapped for the UI.
   *  Derived server-side on every read, like leadTemperature above. */
  enquiryClass: EnquiryClass;
  /** "Do they need a reply right now?" - a different question from the class, and it flips
   *  back to awaiting the moment the customer sends something new. */
  aiResponseStatus: AiResponseStatus;
  /** Whether a human should look at this thread, whatever the AI made of it. */
  needsAttention: boolean;
  /** The signal keys that fired (see lib/lead-score.ts). The six minus these are what is still
   *  worth asking about. */
  leadScoreSignals: string[];
  createdAt: string | null;
  updatedAt: string | null;
}

export interface ConversationAccountSummary {
  id: string;
  name: string;
  brandKey: string | null;
  status: AccountStatus;
}

export interface ConversationDetail {
  conversation: Conversation;
  contact: Contact | null;
  whatsappAccount: ConversationAccountSummary | null;
}

export interface MessageMedia {
  mimeType: string | null;
  fileName: string | null;
  sizeBytes: number | null;
  /** 'stored' is the only value for which the bytes can actually be fetched. */
  storageStatus: string;
  /** A recorded voice note rather than an attached audio file. */
  isVoiceNote: boolean;
}

export interface Message {
  id: string;
  organizationId: string | null;
  whatsappAccountId: string | null;
  conversationId: string | null;
  contactId: string | null;
  providerMessageId: string | null;
  direction: MessageDirection;
  type: MessageType;
  body: string | null;
  mediaObjectKey: string | null;
  media: MessageMedia;
  authoredBy?: 'ai' | 'human' | null;
  sentByUserId: string | null;
  status: MessageStatus;
  sentAt: string | null;
  receivedAt: string | null;
  providerTimestamp: string | null;
  statusUpdatedAt: string | null;
  deliveryAttempts: number;
  lastDeliveryError: string | null;
  nextAttemptAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface Tag {
  id: string;
  organizationId: string | null;
  whatsappAccountId: string | null;
  name: string;
  slug: string;
  color: string | null;
  description: string | null;
  status: TagStatus;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface Stage {
  id: string;
  organizationId: string | null;
  key: string;
  label: string;
  color: string | null;
  status: StageStatus;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface Note {
  id: string;
  organizationId: string | null;
  whatsappAccountId: string | null;
  conversationId: string | null;
  body: string;
  visibility: NoteVisibility;
  createdBy: string | null;
  updatedBy: string | null;
  deletedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export type ReminderSource = 'manual' | 'lead_commitment' | 'owner_command';

export interface FollowUpTask {
  id: string;
  organizationId: string | null;
  whatsappAccountId: string | null;
  conversationId: string | null;
  assignedTo: string | null;
  createdBy: string | null;
  /** What the reminder is about. Null on rows written before titles existed. */
  title: string | null;
  type: FollowUpType;
  note: string | null;
  /** Who or what created it. Null on legacy rows, which is why the UI says "unknown origin". */
  source: ReminderSource | null;
  /** The customer's own words behind a lead_commitment reminder, when there were any. */
  sourceQuote: string | null;
  dueAt: string | null;
  priority: FollowUpPriority;
  status: FollowUpStatus;
  completedAt: string | null;
  cancelledAt: string | null;
  missedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export type CallDirection = 'outbound' | 'inbound';

/**
 * `initiated` is the only status Vistaar writes by itself.
 *
 * The app opens the phone's dialler and Android tells it nothing more - not whether the green
 * button was pressed, not whether anyone answered, not how long they spoke. Everything beyond
 * `initiated` is a human's account, collected by CallOutcomeDialog.
 */
export type CallStatus = 'initiated' | 'completed' | 'failed' | 'cancelled' | 'unknown';

/**
 * What the owner reports after ringing a lead.
 *
 * SIX OPTIONS ACROSS TWO AXES, which is why this is not the same type as CallStatus. Whether
 * the phone connected and where the sale now stands are different questions - a customer who
 * answers and says "let me think" is a completed call and a qualified lead, and conflating the
 * two would mark somebody booked for picking up. The server owns the mapping; see
 * backend/src/constants/call-outcomes.ts.
 */
export type CallOutcome =
  | 'contacted'
  | 'not_received'
  | 'call_later'
  | 'interested'
  | 'booking_confirmed'
  | 'not_interested';

/**
 * What the AI is FOR on a conversation - a different question from whether it may speak.
 *
 * `aiAutomationEnabled` answers "at all?" and carries every existing pause. Both must allow a
 * send, so a mode can only ever make the agent quieter.
 */
export type AiMode = 'qualifying' | 'post_booking' | 'off';

/**
 * One tracked cellular call.
 *
 * NO PHONE NUMBER. It lives on the contact, encrypted, behind `client_pii.reveal` - a call
 * list is exactly the wrong place to hand numbers out in bulk.
 */
export interface CallRecord {
  id: string;
  organizationId: string | null;
  conversationId: string | null;
  contactId: string | null;
  initiatedBy: string | null;
  direction: CallDirection;
  status: CallStatus;
  startedAt: string | null;
  endedAt: string | null;
  /** A human's answer, never a measurement. Null unless somebody said the call connected. */
  durationSeconds: number | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/** Which slice of the Tasks screen. `team` is refused server-side without conversations.read_all. */
export type TaskScope = 'mine' | 'team';

/** The Tasks screen's chips. `late` is derived (pending + past due), not a stored status. */
export type TaskStatusFilter = 'pending' | 'late' | 'completed' | 'cancelled';

/**
 * One row of the centralised Tasks list.
 *
 * The follow-up task plus just enough of its lead to draw a card. `lead` is null for a personal
 * reminder, which has no customer - not an empty object, so the card renders no customer line
 * rather than a blank one.
 */
export interface TaskListItem extends FollowUpTask {
  lead: {
    conversationId: string | null;
    displayName: string | null;
    leadId: string | null;
  } | null;
}

/**
 * Counts across EVERY status, regardless of which chip is selected.
 *
 * That is what lets a chip read "Done 112" while the pending list is on screen. `overdue` is
 * computed server-side against one clock so the chips and the list cannot disagree.
 */
export interface TaskCounts {
  total: number;
  pending: number;
  overdue: number;
  completed: number;
  cancelled: number;
}

export interface ActivityLog {
  id: string;
  organizationId: string | null;
  whatsappAccountId: string | null;
  conversationId: string | null;
  actorId: string | null;
  eventType: string;
  summary: string;
  metadata: Record<string, unknown>;
  createdAt: string | null;
}

/**
 * How a number is connected, which changes what the UI may offer.
 *
 *   baileys — QR scan, a live socket, free text at any time, no Meta approval.
 *   cloud   — Meta's official API. No QR. Free text only within 24 hours of the customer's last
 *             message; outside that, an approved template is the only thing that will send.
 */
export type WhatsAppProviderKind = 'baileys' | 'cloud';

/**
 * The Cloud connection, as the dashboard is allowed to see it.
 *
 * `tokenLast4` is the ONLY part of the access token that ever crosses the API boundary, and it
 * exists so an admin rotating a credential can tell the old one from the new one. There is no
 * endpoint that returns the token itself.
 */
export interface WhatsAppCloudConfig {
  phoneNumberId: string | null;
  wabaId: string | null;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  /** Meta's GREEN / YELLOW / RED rating. RED is the warning before Meta limits the number. */
  qualityRating: string | null;
  tokenLast4: string | null;
  verifiedAt: string | null;
  templatesSyncedAt: string | null;
}

export interface WhatsAppAccount {
  id: string;
  organizationId: string | null;
  name: string;
  description: string | null;
  brandKey: string | null;
  status: AccountStatus;
  provider: WhatsAppProviderKind;
  /** Null on a Baileys number, which has no such thing. */
  cloud: WhatsAppCloudConfig | null;
  ownerUserId: string | null;
  settings: {
    outboundIntervalMs: number | null;
    aiEnabled: boolean;
  };
  lastConnectedAt: string | null;
  lastDisconnectedAt: string | null;
  disconnectCode: string | number | null;
  disconnectReason: string | null;
  removedAt: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/**
 * What the API did when Remove was pressed. `deleted` means the number and its stored WhatsApp
 * credentials are gone for good; `hidden` means it still owns history, so it was disconnected
 * and dropped out of the list instead, and `references` says what that history is.
 */
/**
 * `purged` is `deleted` with the history destroyed on purpose - the admin ticked the box that
 * says delete the conversations too, rather than the number simply having none.
 */
export type AccountRemovalOutcome = 'deleted' | 'hidden' | 'purged';

export interface AccountRemovalReferences {
  conversations: number;
  messages: number;
  leadSources: number;
  total: number;
}

export interface AccountRemoval {
  outcome: AccountRemovalOutcome;
  account: WhatsAppAccount | null;
  references: AccountRemovalReferences;
  /** Per-collection counts of what a `purged` removal destroyed. Null on any other outcome. */
  purged: AccountPurgeCounts | null;
}

/** What the purge deleted. The only record of it left, since the documents themselves are gone. */
export interface AccountPurgeCounts {
  conversations: number;
  messages: number;
  leadSources: number;
  leadSubmissions: number;
  activityLogs: number;
  followUpTasks: number;
  notes: number;
  tags: number;
  aiApprovals: number;
  aiDrafts: number;
  realtimeOutbox: number;
  total: number;
}

export interface AccountQrPayload {
  qrDataUrl: string | null;
  pairingCode: string | null;
}

export type AiBrainApprovalResolution = 'approve' | 'edit' | 'skip';
export type AiBrainOutcomeDecision = 'won' | 'lost' | 'answer' | 'reopen' | 'wait' | 'unclear';

/** A reply ai-brain-service drafted and is waiting on a human to approve, revise, or skip. */
export interface AiBrainApproval {
  id: string;
  conversationId: string | null;
  draft: string;
  facts: Record<string, unknown>;
  status: 'pending' | 'resolved';
  resolution: AiBrainApprovalResolution | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/**
 * The AI's catch-up read of a whole thread - what the owner sees instead of scrolling twenty
 * messages. `stale` is worked out by the backend at read time by comparing `messageCount` (what
 * the summary was read from) against `currentMessageCount` (what the thread holds now).
 */
export interface ConversationAiSummary {
  /** One line: who this is and what they want. */
  headline: string;
  whatTheyAskedFor: string;
  /** What has actually happened, what was quoted or promised and by whom. */
  whereItStands: string;
  /** What is still unanswered, from either side. Empty is a correct answer, not a gap. */
  openQuestions: string[];
  suggestedNextStep: string;
  generatedAt: string | null;
  messageCount: number | null;
  currentMessageCount: number;
  stale: boolean;
}

export interface AiMessageDelivery {
  at: string | null;
  status: string;
  /** In words, e.g. "Delivered" or "Not sent". */
  statusText: string;
  /** Why it was not sent. Null when it was. */
  reason: string | null;
}

/** What the AI is doing on one conversation and why it is waiting. Every text is written for staff. */
export interface ConversationAiStatus {
  ai: { state: 'active' | 'paused' | 'off' | 'opted_out'; reason: string | null };
  lastReply: AiMessageDelivery | null;
  /** What the AI did about the customer's latest message. */
  lastMessage: {
    status: 'pending' | 'processing' | 'retry' | 'replied' | 'waiting' | 'skipped' | 'failed';
    text: string;
    at: string | null;
  } | null;
  followUp: {
    next: {
      at: string;
      timezone: string;
      kind: 'scheduled' | 'promised';
      step: number | null;
      total: number | null;
    } | null;
    /** Why none is planned, or what is holding the next one up. */
    reason: string | null;
    last: AiMessageDelivery | null;
  };
}

export interface AiBrainOutcome {
  decision: AiBrainOutcomeDecision;
  message: string;
  reasoning: string;
}

/**
 * A proposal's content is decided by ai-brain-service's own prompt schema (title, sections,
 * pricing, etc.) - the frontend round-trips it (generate -> revise -> render) without needing
 * to know every field, the same way the backend does.
 */
export type AiBrainProposalContent = Record<string, unknown>;

export interface AiBrainRenderedProposal {
  docx_base64: string;
  pdf_base64: string | null;
}

export interface AiDraft {
  id: string;
  conversationId: string | null;
  draftText: string;
  contextMessageCount: number;
  outcome: AiDraftOutcome | null;
  createdAt: string | null;
}

export interface AiKnowledge {
  id: string;
  organizationId: string | null;
  label: string;
  content: string;
  category: AiKnowledgeCategory;
  status: AiKnowledgeStatus;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export type LeadSourceStatus = 'active' | 'paused';
/**
 * `needs_attention` is not just a louder `failed`: it means every future poll will fail the same
 * way until a person does something (today, pastes a fresh Meta token).
 */
export type LeadSourceSyncStatus = 'pending' | 'ok' | 'failed' | 'needs_attention';
/** Where a source pulls from. Absent on the wire for sources created before Meta support. */
export type LeadSourceKind = 'google_sheet' | 'meta_lead_ads';

/**
 * The Meta half of a lead source. There is deliberately no token field: the API reports only that
 * one is stored and its last four characters.
 */
export interface LeadSourceMeta {
  pageId: string | null;
  pageName: string | null;
  /** `null` means every lead form on the page. */
  formId: string | null;
  formName: string | null;
  hasAccessToken: boolean;
  accessTokenLast4: string | null;
  accessTokenSetAt: string | null;
  lastLeadCreatedAt: string | null;
  /**
   * When the Page was subscribed to leadgen webhooks. Null on a manually-tokened source, which
   * has no subscription at all and relies entirely on the poll — absence is not a fault there.
   */
  webhookSubscribedAt?: string | null;
  /** Why the last subscribe attempt failed. Present only when one failed. */
  webhookError?: string | null;
  /**
   * True when this source came from Facebook Login. Absent on a source serialized before the
   * field existed, which is by definition a manually-tokened one.
   */
  usesFacebookLogin?: boolean;
}

/** A Facebook page a pasted token can act for. */
export interface MetaPageSummary {
  id: string;
  name: string | null;
}

/** A lead form on a page, for the form picker. */
export interface MetaLeadFormSummary {
  id: string;
  name: string | null;
  status: string | null;
}

/** What the "test this token" probe reports back. */
export interface MetaConnectionTest {
  identity: MetaPageSummary;
  pages: MetaPageSummary[];
  /** True when the token is already page-scoped, so `pages` holds exactly that one page. */
  pageScoped: boolean;
}

/* --- Facebook Login (the OAuth wizard). The manual-token types above stay as they are: both
   routes into Meta remain supported, and neither is expressed in the other's shapes. --- */

/** `needs_attention` means the stored credential is there but no longer usable. */
export type MetaConnectionStatus = 'active' | 'needs_attention' | 'disconnected';

/**
 * The organisation's Facebook authorisation. There is no token field, by design: the API reports
 * the last four characters so a person can tell two credentials apart, and nothing more.
 */
export interface MetaConnection {
  id: string | null;
  metaUserId: string | null;
  metaUserName: string | null;
  status: MetaConnectionStatus;
  grantedScopes: string[];
  accessTokenLast4: string | null;
  accessTokenSetAt: string | null;
  /** Null when Meta returned a long-lived token without an expiry. */
  accessTokenExpiresAt: string | null;
  lastError: string | null;
  lastCheckedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/** `configured` is about the SERVER's Meta credentials, not the org's — it gates the button. */
export interface MetaConnectionState {
  connection: MetaConnection | null;
  configured: boolean;
}

export interface MetaOauthStart {
  authorizeUrl: string;
  scopes: string[];
}

/** A Page the connected Facebook account manages. The Page token is never included. */
export interface MetaConnectedPage {
  id: string;
  name: string | null;
  pictureUrl: string | null;
}

/** One question on a lead form, with the mapping the importer would choose unaided. */
export interface MetaFormField {
  key: string;
  label: string;
  type: string | null;
  /** Null when no rule matched: the answer would be kept as free text under its own label. */
  suggestedFactKey: string | null;
}

/** A canonical fact key the mapping step can be pointed at. */
export interface MetaFieldKey {
  key: string;
  /** Identity (name/email/phone): stored on the contact and never sent to the AI. */
  isContact: boolean;
}

/** An owner's decision about one question. `factKey: null` means "drop this answer". */
export interface MetaFieldMapping {
  metaKey: string;
  metaLabel?: string | null;
  factKey?: string | null;
}

/**
 * Activation's answer. `webhookSubscribed: false` is NOT a failed request — the source exists and
 * the poller will use it; only the instant delivery is missing, and `webhookError` says why.
 */
export interface MetaActivationResult {
  leadSource: LeadSource;
  webhookSubscribed: boolean;
  webhookError: string | null;
}

/** Retry answers the same shape, minus the guarantee that the source still exists. */
export interface MetaSubscriptionResult {
  leadSource: LeadSource | null;
  webhookSubscribed: boolean;
  webhookError: string | null;
}

export interface MetaDiagnosticCheck {
  key: string;
  ok: boolean;
  detail: string;
}

export interface MetaDiagnostics {
  ok: boolean;
  checks: MetaDiagnosticCheck[];
}

export interface LeadSource {
  id: string;
  organizationId: string | null;
  name: string;
  kind: LeadSourceKind;
  /** Google Sheet sources only; null on a Meta source. */
  sheetUrl: string | null;
  gid: string | null;
  meta: LeadSourceMeta;
  whatsappAccountId: string | null;
  defaultCountryCode: string;
  status: LeadSourceStatus;
  aiContextEnabled: boolean;
  /** Whether the AI sends the first message to new leads from this form. Off by default. */
  autoGreetEnabled: boolean;
  /** Meta sources only: ask new leads for a call time and chase once if nobody answers. */
  callSchedulingEnabled: boolean;
  columnMapping: {
    externalId: string | null;
    createdTime: string | null;
    fullName: string | null;
    phone: string | null;
    email: string | null;
  };
  importFromTime: string | null;
  lastSyncedAt: string | null;
  lastSyncStatus: LeadSourceSyncStatus;
  lastError: string | null;
  lastSyncCounts: {
    imported: number;
    duplicates: number;
    skipped: number;
    failed: number;
  };
  totalImported: number;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface LeadSubmissionField {
  key: string;
  label: string;
  value: string;
}

/** Privacy-safe view of a lead-form submission: answers only, never name/email/phone. */
export interface LeadSubmission {
  id: string;
  status: 'imported' | 'skipped' | 'failed';
  skipReason: string | null;
  submittedAt: string | null;
  platform: string | null;
  isOrganic: boolean;
  leadStatus: string | null;
  campaignName: string | null;
  adName: string | null;
  adsetName: string | null;
  formName: string | null;
  fields: LeadSubmissionField[];
  hasEmail: boolean;
  hasPhone: boolean;
}

/** A number the current user may send from right now. */
export interface SendableAccount {
  id: string;
  name: string;
  brandKey: string | null;
  /**
   * Which API this number sends through. The composer needs it: a Cloud number cannot send free
   * text outside the 24-hour window, and without this the only way an agent would find out is a
   * message that bounces.
   */
  provider: WhatsAppProviderKind;
}

/** A WhatsApp message template, as Meta approved it. See whatsapp-template.model.ts. */
export type WhatsAppTemplateStatus =
  | 'APPROVED'
  | 'PENDING'
  | 'REJECTED'
  | 'PAUSED'
  | 'DISABLED'
  | 'UNKNOWN';

export interface WhatsAppTemplate {
  id: string;
  whatsappAccountId: string | null;
  name: string;
  language: string;
  status: WhatsAppTemplateStatus;
  category: string | null;
  /** The approved wording, placeholders and all. Shown so an agent reads what they will send. */
  bodyText: string | null;
  headerText: string | null;
  footerText: string | null;
  /** How many values the body needs. The composer refuses to send with the wrong number. */
  bodyVariableCount: number;
  headerVariableCount: number;
  syncedAt: string | null;
}

export interface WhatsAppTemplateSyncResult {
  synced: number;
  removed: number;
  syncedAt: string;
}

export interface CloudConnectionTest {
  ok: boolean;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  qualityRating: string | null;
}

export interface RevealPhoneResult {
  contactId: string;
  leadId: string;
  phone: string | null;
}

export interface ConversationTagsResult {
  conversationId: string;
  tags: string[];
}

/** Organization-level settings an admin edits on the Settings page. */
export interface OrganizationSettings {
  /** The owner's own phone, digits only, or null when the server default is in charge. */
  ownerWhatsappNumber: string | null;
}

/** TEST-PHASE ONLY. Whether WHATSAPP_TEST_ALLOWED_NUMBERS is configured, and for whom. */
export interface TestModeStatus {
  active: boolean;
  allowedNumbers: string[];
}

/** TEST-PHASE ONLY. Result of wiping this organization's lead/conversation data. */
export interface ClearTestDataResult {
  totalDeleted: number;
  deletedByCollection: Array<{ name: string; count: number }>;
}

/** TEST-PHASE ONLY. A call placed to the owner from the dashboard. */
export interface TestOwnerCall {
  callId: string;
  status: string | null;
  /** The line it dialled, masked - enough to spot a stale owner number. */
  dialed: string;
}

/** TEST-PHASE ONLY. What became of that call, once it has ended. */
export interface TestOwnerCallOutcome {
  status: string | null;
  endedReason: string | null;
  durationSeconds: number | null;
  /** False while it is still queued, ringing or talking. */
  settled: boolean;
  /** True only with connected audio: a call can end with no error and zero seconds. */
  connected: boolean;
}

export interface AuthSessionData {
  accessToken: string;
  tokenType?: 'Bearer';
  user: User;
  organization: Organization;
  permissions: string[];
  session?: unknown;
}
