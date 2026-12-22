/**
 * HTTP client for ai-brain-service - the pulled-out vistaar-agent "brain" (see
 * ai-brain-service/README.md in the project root for the full contract). This is the ONLY file
 * in wam-crm-ai that knows ai-brain-service's URL shape; everything else calls the functions
 * below.
 */
import { env } from '../../config/env.js';
import { type ObjectIdLike } from '../../types/common.js';
import { reserveWorkspaceAiRequest } from '../organizations/workspace-subscription.service.js';
import { currentAiAction } from './ai-action-context.js';

export class AiBrainNotConfiguredError extends Error {
  constructor() {
    super('AI_BRAIN_NOT_CONFIGURED');
    this.name = 'AiBrainNotConfiguredError';
  }
}

export class AiBrainRequestError extends Error {
  readonly statusCode: number;
  readonly body: unknown;

  constructor(message: string, statusCode: number, body: unknown) {
    super(message);
    this.name = 'AiBrainRequestError';
    this.statusCode = statusCode;
    this.body = body;
  }
}

const baseUrl = (): string => {
  if (!env.AI_BRAIN_ENABLED || !env.AI_BRAIN_SERVICE_URL) {
    throw new AiBrainNotConfiguredError();
  }

  return env.AI_BRAIN_SERVICE_URL.replace(/\/+$/, '');
};

/** crm-api's billing proxy for the same brain path. */
const billedUrl = (path: string): string => `${env.CRM_API_URL.replace(/\/+$/, '')}/internal/v1/ai-brain${path}`;

/**
 * Who pays and which action this is. The workspace comes from the caller or, for the inbound
 * pipeline, from the action context it opened; the action key makes a redelivered message the
 * same action rather than a second charge.
 */
const billingHeaders = (organizationId: ObjectIdLike | undefined, budget: number): Record<string, string> => {
  const action = currentAiAction();
  const workspace = organizationId ?? action?.organizationId;
  const serviceKey = env.WHATSAPP_GATEWAY_SERVICE_KEY || env.AI_BRAIN_SERVICE_KEY || '';
  return {
    ...(serviceKey ? { 'X-Service-Key': serviceKey } : {}),
    ...(workspace ? { 'X-AI-Organization': workspace.toString() } : {}),
    ...(action?.actionKey ? { 'X-AI-Action-Key': action.actionKey } : {}),
    ...(action?.trigger ? { 'X-AI-Trigger': action.trigger } : {}),
    'X-AI-Timeout-Ms': String(budget),
    'X-AI-Count-Request': '1',
  };
};

/**
 * `timeoutMs` is an override, not a new default. Every existing caller shares
 * AI_BRAIN_REQUEST_TIMEOUT_MS, which is sized for the slowest thing this service does; only the
 * intent gate passes its own, because it runs before a lead has been answered at all and must
 * give up in seconds rather than hold a real enquiry while a classifier thinks.
 */
const request = async <T>(
  path: string,
  body: Record<string, unknown>,
  timeoutMs?: number,
  organizationId?: ObjectIdLike,
): Promise<T> => {
  const direct = `${baseUrl()}${path}`;
  const viaCrmApi = env.AI_BILLING_VIA_CRM_API === true;
  // Through crm-api, the plan's monthly AI request is counted THERE (X-AI-Count-Request), after
  // credits or the workspace's own key are confirmed and right before the brain is called, so a
  // request refused for credits or a missing key uses neither. Directly, it is counted here as
  // it always was.
  if (!viaCrmApi && path !== '/v1/proposals/render' &&
      !(path.endsWith('/owner-decision') && body.verdict !== 'edit')) {
    const conversationId = path.startsWith('/v1/conversations/')
      ? path.split('/')[3]
      : typeof body.conversation_id === 'string' ? body.conversation_id : undefined;
    await reserveWorkspaceAiRequest({ organizationId, conversationId });
  }
  const budget = timeoutMs ?? env.AI_BRAIN_REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  // Through crm-api, Node waits a little longer than the brain call itself, so crm-api can
  // record the timeout (and release the held credits) before this side gives up.
  const timeout = setTimeout(() => controller.abort(), viaCrmApi ? budget + 5_000 : budget);

  try {
    const response = await fetch(viaCrmApi ? billedUrl(path) : direct, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(viaCrmApi ? billingHeaders(organizationId, budget) : (
          env.AI_BRAIN_SERVICE_KEY ? { 'X-Service-Key': env.AI_BRAIN_SERVICE_KEY } : {}
        )),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const text = await response.text();
    const parsed: unknown = text ? JSON.parse(text) : null;

    if (!response.ok) {
      throw new AiBrainRequestError(
        `ai-brain-service returned ${response.status} for ${path}.`,
        response.status,
        parsed,
      );
    }

    return parsed as T;
  } finally {
    clearTimeout(timeout);
  }
};

const requestGet = async <T>(path: string): Promise<T> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), env.AI_BRAIN_REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(`${baseUrl()}${path}`, {
      method: 'GET',
      headers: env.AI_BRAIN_SERVICE_KEY ? { 'X-Service-Key': env.AI_BRAIN_SERVICE_KEY } : {},
      signal: controller.signal,
    });

    const text = await response.text();
    const parsed: unknown = text ? JSON.parse(text) : null;

    if (!response.ok) {
      throw new AiBrainRequestError(
        `ai-brain-service returned ${response.status} for ${path}.`,
        response.status,
        parsed,
      );
    }

    return parsed as T;
  } finally {
    clearTimeout(timeout);
  }
};

export interface AiBrainConversationContext {
  category: string;
  /**
   * What to call the lead, as WhatsApp reports it. Sent because the brain otherwise has no idea
   * who it is talking to until the lead says so themselves - which made an owner rule like
   * "greet the customer by their name" impossible to follow rather than merely ignored.
   */
  leadName?: string;
  facts: Record<string, unknown>;
  requiredFields: readonly string[];
  catalogText: string;
  knowledgeText: string;
  /** The knowledge base's RULES section, sent apart from the facts so the prompt can frame it
   *  as a constraint rather than as one more thing the AI may mention. */
  rulesText: string;
  /** The one service brief this conversation's category earns. Never all sixteen. */
  serviceBrief: string;
  styleExamples: string;
  /**
   * Today in the business's timezone, YYYY-MM-DD. The anchor the model needs to turn "10th next
   * month" into a real date - without it a relative date is stored as those literal words, and
   * conversations/event-date.ts parses only absolute forms, so eventDate silently stays null.
   */
  today?: string;
  /**
   * A live, one-turn-only directive from the owner (e.g. "ask about their budget"), separate
   * from `facts` for the same reason `rulesText` is separate from `knowledgeText`: mixed into
   * facts it would read as trivia about the lead rather than an order to follow. Cleared by
   * ai-brain-service after this one call - see qualify() in nodes.py.
   */
  ownerInstruction?: string;
  /**
   * Every category this repo has a playbook for, so ai-brain-service can classify an organic
   * WhatsApp chat into one. Sent rather than hardcoded over there because category-playbooks.ts
   * is the single source of truth for the list, and a category the brain invented would resolve
   * to the `unknown` fallback anyway.
   */
  categoryOptions?: readonly string[];
}

export interface AiBrainResult {
  status: 'asked' | 'awaiting_approval' | 'escalated' | 'sent' | 'skipped';
  message: string;
  facts: Record<string, unknown>;
  escalation_reason: string;
  /** What the enquiry was classified as, '' while still unknown. Absent from older responses. */
  category?: string;
}

export const sendLeadMessage = (
  conversationId: string,
  params: AiBrainConversationContext & { text?: string | null; recentTranscript?: readonly AiBrainIntentTurn[] },
): Promise<AiBrainResult> =>
  request(`/v1/conversations/${conversationId}/lead-message`, {
    text: params.text ?? null,
    category: params.category || 'unknown',
    recent_transcript: params.recentTranscript,
    lead_name: params.leadName ?? '',
    facts: params.facts,
    required_fields: params.requiredFields,
    catalog_text: params.catalogText,
    knowledge_text: params.knowledgeText,
    rules_text: params.rulesText,
    service_brief: params.serviceBrief,
    style_examples: params.styleExamples,
    today: params.today ?? '',
    owner_instruction: params.ownerInstruction ?? '',
    category_options: params.categoryOptions ?? [],
  });

export interface AiBrainGreetingResult {
  message: string;
}

/**
 * A short welcome for somebody who has said hello, or something too vague to act on.
 *
 * NOT the sales conversation. It has no graph thread, extracts no facts and qualifies nobody: it
 * says hello in this workspace's own name and asks how it can help. `returning` is for a contact
 * we have already spoken to, who must not be introduced to the business a second time.
 */
export const getGreeting = (
  conversationId: string,
  params: {
    text: string;
    transcript: readonly AiBrainIntentTurn[];
    returning: boolean;
    leadName?: string;
    businessName?: string;
    knowledgeText?: string;
    rulesText?: string;
    styleExamples?: string;
    today?: string;
  },
): Promise<AiBrainGreetingResult> =>
  request(`/v1/conversations/${conversationId}/greeting`, {
    text: params.text,
    transcript: params.transcript,
    returning: params.returning,
    lead_name: params.leadName ?? '',
    business_name: params.businessName ?? '',
    knowledge_text: params.knowledgeText ?? '',
    rules_text: params.rulesText ?? '',
    style_examples: params.styleExamples ?? '',
    today: params.today ?? '',
  });

/**
 * One turn of context for the intent gate. Bounded by the caller, and again by the service.
 *
 * `role` is a plain string rather than a union so this accepts `buildTranscript`'s output
 * directly: the service normalises anything it does not recognise to "us", which is the safe
 * reading - a turn wrongly attributed to the studio cannot make a non-lead look like a lead.
 */
export interface AiBrainIntentTurn {
  role: string;
  text: string;
}

export interface AiBrainIntentResult {
  intent: 'sales_lead' | 'non_lead' | 'unclear';
  confidence: number;
  reason: string;
}

/**
 * Is this inbound a prospective customer at all?
 *
 * Classification only - this endpoint cannot produce anything that reaches the lead, and is
 * deliberately not under /v1/conversations/{id}: no graph thread, no checkpoint, nothing
 * created for a message we may be about to ignore.
 *
 * Its own short timeout, because it runs before a lead has been answered.
 */
export const classifyIntent = (params: {
  conversationId: string;
  message: string;
  transcript?: AiBrainIntentTurn[];
}): Promise<AiBrainIntentResult> =>
  request(
    '/v1/intent',
    {
      message: params.message,
      transcript: params.transcript ?? [],
      conversation_id: params.conversationId,
    },
    env.AI_BRAIN_INTENT_TIMEOUT_MS,
  );

export const sendOwnerDecision = (
  conversationId: string,
  verdict: 'approve' | 'edit' | 'skip',
  instruction = '',
): Promise<AiBrainResult> =>
  request(`/v1/conversations/${conversationId}/owner-decision`, { verdict, instruction });

export const getPending = (conversationId: string): Promise<{ pending: unknown }> =>
  requestGet(`/v1/conversations/${conversationId}/pending`);

export interface AiBrainOutcomeResult {
  decision: 'won' | 'lost' | 'answer' | 'reopen' | 'wait' | 'unclear';
  message: string;
  reasoning: string;
}

export const getOutcome = (
  conversationId: string,
  params: {
    facts: Record<string, unknown>;
    transcript: { role: string; text: string }[];
    knowledgeText?: string;
    styleExamples?: string;
    daysSilent?: number;
    whoSpokeLast?: string;
  },
): Promise<AiBrainOutcomeResult> =>
  request(`/v1/conversations/${conversationId}/outcome`, {
    facts: params.facts,
    transcript: params.transcript,
    knowledge_text: params.knowledgeText ?? '',
    style_examples: params.styleExamples ?? '',
    days_silent: params.daysSilent ?? 0,
    who_spoke_last: params.whoSpokeLast ?? 'unknown',
  });

export interface AiBrainFollowupResult {
  message: string;
}

export const getFollowup = (
  conversationId: string,
  params: {
    facts: Record<string, unknown>;
    transcript: { role: string; text: string }[];
    step: number;
    total: number;
    daysSilent: number;
    knowledgeText?: string;
    styleExamples?: string;
    /**
     * Set only when this follow-up KEEPS A PROMISE rather than chasing silence - a one-line
     * description of what was promised and by whom. Its presence switches the prompt on the
     * service side, because "still there?" graded as step N of M is the wrong message for
     * somebody who is waiting for the thing we said we would send. Omitted by the nurture
     * sweep, so that path is unchanged. See followups/promise-follow-up.service.ts.
     */
    promiseContext?: string;
  },
): Promise<AiBrainFollowupResult> =>
  request(`/v1/conversations/${conversationId}/followup`, {
    facts: params.facts,
    transcript: params.transcript,
    step: params.step,
    total: params.total,
    days_silent: params.daysSilent,
    knowledge_text: params.knowledgeText ?? '',
    style_examples: params.styleExamples ?? '',
    promise_context: params.promiseContext ?? '',
  });

export interface AiBrainSummaryResult {
  headline: string;
  what_they_asked_for: string;
  where_it_stands: string;
  open_questions: string[];
  suggested_next_step: string;
}

/**
 * The owner's catch-up read of a whole thread. Called on demand only - see
 * conversation-summary.service.ts for the "regenerate when new messages have arrived, serve the
 * stored one otherwise" policy that keeps this off the per-message path and inside the token
 * budget.
 */
export const getSummary = (
  conversationId: string,
  params: {
    facts: Record<string, unknown>;
    transcript: { role: string; text: string }[];
    category?: string;
    knowledgeText?: string;
  },
): Promise<AiBrainSummaryResult> =>
  request(`/v1/conversations/${conversationId}/summary`, {
    facts: params.facts,
    transcript: params.transcript,
    category: params.category ?? 'unknown',
    knowledge_text: params.knowledgeText ?? '',
  });

export interface AiBrainOptimizedKnowledge {
  label: string;
  content: string;
  category: string;
  notes: string;
}

/**
 * Rewrites the owner's rough note into an instruction the agent will follow.
 *
 * `categoryOptions` is sent for the same reason it is sent on every conversation call: this repo
 * owns the list of sections, so the brain classifies into ours rather than inventing one that
 * would fail the API's enum on save.
 *
 * Saves nothing. The result comes back for the owner to approve, because whatever is stored here
 * is read into every future conversation.
 */
export const optimizeKnowledge = (params: {
  rawText: string;
  categoryOptions: readonly string[];
}): Promise<AiBrainOptimizedKnowledge> =>
  request('/v1/knowledge/optimize', {
    raw_text: params.rawText,
    category_options: [...params.categoryOptions],
  });

export type AiBrainAssistantAction = 'count' | 'list' | 'breakdown' | 'lead_instruction' | 'chat';

export interface AiBrainAssistantPlan {
  action: AiBrainAssistantAction;
  restated: string;
  group_by: string;
  filters: {
    stages?: string[];
    categories?: string[];
    score_bands?: string[];
    since_days?: number;
    event_within_days?: number;
  };
}

/**
 * Decides what the owner's WhatsApp message means and what to look up. Answers nothing.
 *
 * The stage/category/band lists are sent for the same reason categoryOptions is on every
 * conversation call: this repo owns them, and a value the model invented would match nothing and
 * turn a real question into a silent zero.
 */
export const planAssistantAction = (params: {
  organizationId?: ObjectIdLike;
  question: string;
  stages: readonly string[];
  categories: readonly string[];
  scoreBands: readonly string[];
  parkedLeadName?: string;
}): Promise<AiBrainAssistantPlan> =>
  request('/v1/assistant/plan', {
    question: params.question,
    stages: [...params.stages],
    categories: [...params.categories],
    score_bands: [...params.scoreBands],
    parked_lead_name: params.parkedLeadName ?? '',
  }, undefined, params.organizationId);

/** Writes the reply from data this repo has already fetched. That data is all it may state. */
export const answerAssistantQuestion = (params: {
  organizationId?: ObjectIdLike;
  question: string;
  restated: string;
  data: string;
}): Promise<{ message: string }> =>
  request('/v1/assistant/answer', {
    question: params.question,
    restated: params.restated,
    data: params.data,
  }, undefined, params.organizationId);

export interface AiBrainPriceTemplate {
  title: string;
  body: string;
}

/**
 * Four ways of presenting the owner's prices. Saves nothing, sends nothing.
 *
 * `rejected` carries the bodies he already turned down so a regenerate returns something
 * genuinely different rather than the same four with the sentences moved around.
 */
export const generatePriceTemplates = (params: {
  rawDetails: string;
  rejected?: readonly string[];
}): Promise<{ templates: AiBrainPriceTemplate[] }> =>
  request('/v1/templates/price', {
    raw_details: params.rawDetails,
    rejected: [...(params.rejected ?? [])],
  });

export interface AiBrainProposalContent {
  [key: string]: unknown;
}

export const generateProposal = (params: {
  category: string;
  facts: Record<string, unknown>;
  transcript: { role: string; text: string }[];
  pricingJson: string;
  clientName?: string;
}): Promise<AiBrainProposalContent> =>
  request('/v1/proposals/generate', {
    category: params.category,
    facts: params.facts,
    transcript: params.transcript,
    pricing_json: params.pricingJson,
    client_name: params.clientName ?? '',
  });

export const reviseProposal = (
  content: AiBrainProposalContent,
  instruction: string,
): Promise<AiBrainProposalContent> =>
  request('/v1/proposals/revise', { content, instruction });

export const renderProposal = (params: {
  content: AiBrainProposalContent;
  templateBase64: string;
  version?: number;
}): Promise<{ docx_base64: string; pdf_base64: string | null }> =>
  request('/v1/proposals/render', {
    content: params.content,
    template_base64: params.templateBase64,
    version: params.version ?? 1,
  });

export interface AiBrainCommitmentResult {
  action: 'contact_lead' | 'await_lead' | 'none';
  /** A PHRASE - "tomorrow at 5 pm" - never a timestamp. The caller resolves it. */
  when: string;
  task: string;
  quote: string;
  confidence: number;
}

/**
 * Does this lead message contain a follow-up commitment worth reminding the owner about?
 *
 * Extraction only, and it cannot produce anything the lead receives. Shares the intent gate's
 * short timeout rather than the 90s proposal budget: this runs on the inbound hot path, and a
 * slow classifier must not hold up a message's ingestion.
 */
export const classifyCommitment = (params: {
  conversationId: string;
  message: string;
  transcript: AiBrainIntentTurn[];
}): Promise<AiBrainCommitmentResult> =>
  request<AiBrainCommitmentResult>(
    '/v1/commitment',
    {
      message: params.message,
      transcript: params.transcript,
      conversation_id: params.conversationId,
    },
    env.AI_BRAIN_INTENT_TIMEOUT_MS,
  );

export interface AiBrainRejectionResult {
  verdict: 'firm_rejection' | 'none';
  quote: string;
  confidence: number;
}

/**
 * Has this lead decided not to go ahead?
 *
 * Classification only - it cannot produce anything the lead receives, and it cannot write
 * anything. The caller applies MIN_SALES_REJECTION_CONFIDENCE on top of whatever comes back,
 * so a model that returns `firm_rejection` with low confidence still closes nobody out.
 *
 * NOT the opt-out path. "Stop messaging me" is matched deterministically before this is ever
 * called - an explicit instruction from a customer must never depend on a model. Same short
 * inbound-hot-path timeout as the intent and commitment gates beside it.
 */
export const classifyRejection = (params: {
  conversationId: string;
  message: string;
  transcript: AiBrainIntentTurn[];
}): Promise<AiBrainRejectionResult> =>
  request<AiBrainRejectionResult>(
    '/v1/rejection',
    {
      message: params.message,
      transcript: params.transcript,
      conversation_id: params.conversationId,
    },
    env.AI_BRAIN_INTENT_TIMEOUT_MS,
  );

