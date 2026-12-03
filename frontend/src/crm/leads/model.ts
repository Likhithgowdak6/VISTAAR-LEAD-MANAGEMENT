/**
 * What the lead screens read off a `Conversation`, in one place, so the table, the board, the
 * list and the detail panel always say the same thing about the same lead.
 *
 * NOTHING HERE INVENTS A FACT. Every signal is derived from a field the server sent; where the
 * field is absent the helper returns null and the screen shows nothing, rather than a
 * plausible-looking default.
 */
import type { Conversation, StageOption } from '../../components/types';
import type { AiResponseStatus, EnquiryClass } from '../../types/analytics';
import type { Tone } from '../ui/primitives';

// ---------------------------------------------------------------------------------------------
// Pipeline order and stage colour
// ---------------------------------------------------------------------------------------------

/**
 * Stages carry no stored position, so the pipeline is ordered here: the built-in open stages,
 * then the workspace's own active stages (in practice the steps a venue adds between proposal
 * and booking, such as a site visit), then Won. Lost and Closed are end states, not steps, and
 * sit outside the sequence. This is presentation only; it changes nothing on the server.
 */
const OPEN_BUILTINS = ['new', 'contacted', 'qualified', 'proposal'];
const TERMINAL = new Set(['lost', 'closed']);

export interface PipelineStage {
  key: string;
  label: string;
  color: string;
  /** Position in the sequence, or -1 for an end state / unknown stage. */
  index: number;
  total: number;
  terminal: boolean;
}

const STAGE_HUES = ['var(--stage-1)', 'var(--stage-2)', 'var(--stage-3)', 'var(--stage-4)', 'var(--stage-5)', 'var(--stage-6)', 'var(--stage-7)', 'var(--stage-8)'];

/** "site_visit" → "Site visit", for a stage key the catalogue no longer describes. */
export const humanizeKey = (key: string) => {
  const words = key.replace(/[_-]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Unknown stage';
};

export function pipelineOrder(stages: readonly StageOption[]): StageOption[] {
  const active = stages.filter((stage) => stage.status === 'active');
  const open = OPEN_BUILTINS.flatMap((key) => active.filter((stage) => stage.key === key));
  const custom = active.filter((stage) => !OPEN_BUILTINS.includes(stage.key) && stage.key !== 'won' && !TERMINAL.has(stage.key));
  const won = active.filter((stage) => stage.key === 'won');
  return [...open, ...custom, ...won];
}

export function endStages(stages: readonly StageOption[]): StageOption[] {
  return stages.filter((stage) => stage.status === 'active' && TERMINAL.has(stage.key));
}

export function describeStage(stages: readonly StageOption[], key: string | null | undefined): PipelineStage {
  const order = pipelineOrder(stages);
  const index = order.findIndex((stage) => stage.key === key);
  const known = stages.find((stage) => stage.key === key);
  const label = known?.label ?? humanizeKey(key ?? '');
  let color = known?.color ?? null;
  if (!color) {
    if (key === 'won') color = 'var(--positive)';
    else if (key === 'lost') color = 'var(--negative)';
    else if (key === 'closed') color = 'var(--fg-subtle)';
    else color = index >= 0 ? STAGE_HUES[index % STAGE_HUES.length] : 'var(--fg-subtle)';
  }
  return { key: key ?? '', label, color, index, total: index >= 0 ? order.length : 0, terminal: TERMINAL.has(key ?? '') };
}

// ---------------------------------------------------------------------------------------------
// What the row says about the conversation
// ---------------------------------------------------------------------------------------------

/** The enquiry line: the summary first (what the lead is about), then the last message. */
export const enquiryLine = (lead: Pick<Conversation, 'summary' | 'lastMessagePreview'>) =>
  lead.summary?.trim() || lead.lastMessagePreview?.trim() || null;

const time = (value: string | null | undefined) => {
  if (!value) return null;
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? null : parsed;
};

/**
 * The customer wrote last and nobody has answered: the most important fact about a lead.
 * True only when the newest message IS the customer's (their last inbound is the last message).
 */
export function customerWroteLast(lead: Pick<Conversation, 'lastInboundAt' | 'lastMessageAt'>): boolean {
  const inbound = time(lead.lastInboundAt);
  const last = time(lead.lastMessageAt);
  return inbound !== null && last !== null && inbound >= last - 1000;
}

/**
 * The lead is waiting on us: they wrote last, and the thread is one the AI or a person still owes
 * an answer (never an opted-out lead, and never one the AI already handled).
 */
export function isWaiting(lead: Pick<Conversation, 'aiResponseStatus' | 'needsAttention' | 'optedOutAt' | 'lastInboundAt' | 'lastMessageAt'>): boolean {
  const owed = lead.aiResponseStatus === 'awaiting_ai_reply' || lead.aiResponseStatus === 'ai_reply_failed' || lead.needsAttention;
  return Boolean(owed && !lead.optedOutAt && customerWroteLast(lead));
}

/** "3h", "2d" - a compact duration since a timestamp, for "waiting 3h". */
export function since(value: string | null | undefined, now = Date.now()): string | null {
  const at = time(value);
  if (at === null) return null;
  const minutes = Math.max(0, Math.round((now - at) / 60000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d`;
  return `${Math.round(days / 30)}mo`;
}

export function relative(value: string | null | undefined, now = Date.now()): string | null {
  const span = since(value, now);
  if (!span) return null;
  return span === 'now' ? 'Just now' : `${span} ago`;
}

/** The event date is day-only, anchored at UTC midnight, so it is read back in UTC. */
export function eventDay(value: string | null | undefined, now = Date.now()): { label: string; distance: string | null; past: boolean } | null {
  const at = time(value);
  if (at === null) return null;
  const date = new Date(at);
  const label = date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC', ...(date.getUTCFullYear() !== new Date(now).getUTCFullYear() ? { year: 'numeric' } : {}) });
  const today = Date.UTC(new Date(now).getFullYear(), new Date(now).getMonth(), new Date(now).getDate());
  const days = Math.round((at - today) / 86400000);
  const distance = days === 0 ? 'today' : days === 1 ? 'tomorrow' : days > 1 ? `in ${days}d` : null;
  return { label, distance, past: days < 0 };
}

// ---------------------------------------------------------------------------------------------
// Score and AI status vocabularies
// ---------------------------------------------------------------------------------------------

export const SCORE_BANDS: Record<string, { label: string; color: string; handling: string }> = {
  hot: { label: 'Hot', color: 'var(--negative)', handling: 'Call this one yourself' },
  warm: { label: 'Warm', color: 'var(--caution)', handling: 'The AI keeps qualifying' },
  cold: { label: 'Cold', color: 'var(--notice)', handling: 'Automated nurture' },
  low_intent: { label: 'Low intent', color: 'var(--fg-subtle)', handling: 'Long-term nurture' },
};

/** The score, or null when the lead has told us nothing yet (score 0 is "unscored", not "cold"). */
export function scoreOf(lead: Pick<Conversation, 'leadScore' | 'leadScoreBand'>) {
  if (!lead.leadScore || lead.leadScore <= 0) return null;
  const band = SCORE_BANDS[lead.leadScoreBand] ?? null;
  return band ? { value: lead.leadScore, ...band } : null;
}

export const AI_STATUS: Record<AiResponseStatus, { label: string; tone: Tone; definition: string }> = {
  ai_replied: { label: 'AI replied', tone: 'ai', definition: 'A qualifying AI message was delivered, and nothing has come in since.' },
  awaiting_ai_reply: { label: 'Awaiting AI', tone: 'caution', definition: 'The newest message from the lead is newer than the last reply sent.' },
  ai_paused: { label: 'AI paused', tone: 'neutral', definition: 'Automation is off for this thread: paused, or a person took it over.' },
  ai_reply_failed: { label: 'AI send failed', tone: 'negative', definition: 'The latest AI send failed and nothing has succeeded after it.' },
  ai_not_needed: { label: 'No reply owed', tone: 'neutral', definition: 'Not a customer, or they asked us to stop.' },
  needs_review: { label: 'Needs review', tone: 'neutral', definition: 'Cannot be established from what is recorded.' },
};

export const ENQUIRY_CLASS: Record<EnquiryClass, { label: string; definition: string }> = {
  enquiry: { label: 'Enquiries', definition: 'Established as a genuine potential customer.' },
  not_enquiry: { label: 'Not an enquiry', definition: 'A vendor, a bank, a wrong number.' },
  needs_review: { label: 'Needs review', definition: 'Not enough evidence either way yet.' },
};

export const AI_STATUS_FILTERS: AiResponseStatus[] = ['awaiting_ai_reply', 'ai_reply_failed', 'ai_paused', 'ai_replied', 'ai_not_needed', 'needs_review'];
