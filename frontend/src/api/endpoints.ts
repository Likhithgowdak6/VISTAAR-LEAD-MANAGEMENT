import { apiFetch, apiFetchBlob, apiUpload } from './client';
import {
  type AiResponseStatus,
  type AnalyticsAiPerformance,
  type AnalyticsAttentionList,
  type AnalyticsBreakdowns,
  type AnalyticsOverview,
  type AnalyticsQuery,
  type AnalyticsReminders,
  type AnalyticsTrends,
  type EnquiryClass,
} from '../types/analytics';
import {
  type AccountAccessMode,
  type AccountQrPayload,
  type AccountRemoval,
  type ActivityLog,
  type AiBrainApproval,
  type AiBrainApprovalResolution,
  type AiBrainOutcome,
  type AiBrainProposalContent,
  type AiBrainRenderedProposal,
  type AiDraft,
  type AiDraftOutcome,
  type AiKnowledge,
  type AiKnowledgeCategory,
  type ApiSuccessResponse,
  type AssignableRole,
  type AuthResponse,
  type AiMode,
  type CallOutcome,
  type CallRecord,
  type CallStatus,
  type ClearTestDataResult,
  type Conversation,
  type ConversationAiStatus,
  type ConversationAiSummary,
  type ConversationDetail,
  type ConversationTagsResult,
  type FollowUpPriority,
  type FollowUpTask,
  type FollowUpType,
  type GeneratedTemplate,
  type LeadSource,
  type LeadSourceStatus,
  type LeadSubmission,
  type Message,
  type MessageTemplate,
  type MessageTemplateKind,
  type StarredMessage,
  type MetaActivationResult,
  type MetaConnectedPage,
  type MetaConnectionState,
  type MetaConnectionTest,
  type MetaDiagnostics,
  type MetaFieldKey,
  type MetaFieldMapping,
  type MetaFormField,
  type MetaLeadFormSummary,
  type MetaOauthStart,
  type MetaSubscriptionResult,
  type Note,
  type NoteVisibility,
  type OrganizationSettings,
  type QueryParams,
  type RevealPhoneResult,
  type Role,
  type SendableAccount,
  type Stage,
  type StageKey,
  type StageStatus,
  type Tag,
  type TaskCounts,
  type TaskListItem,
  type TaskScope,
  type TaskStatusFilter,
  type TestModeStatus,
  type TestOwnerCall,
  type TestOwnerCallOutcome,
  type User,
  type UserStatus,
  type CloudConnectionTest,
  type WhatsAppAccount,
  type WhatsAppProviderKind,
  type WhatsAppTemplate,
  type WhatsAppTemplateSyncResult,
} from '../types';

// --- Auth (cookie-based refresh; no token needed for these three) ---

export interface LoginParams {
  organizationSlug?: string;
  email: string;
  password: string;
}

export const login = ({ organizationSlug, email, password }: LoginParams): Promise<AuthResponse> =>
  apiFetch('/auth/login', {
    method: 'POST',
    body: { organizationSlug, email, password },
  });

export const refresh = (): Promise<AuthResponse> => apiFetch('/auth/refresh', { method: 'POST' });

/** The signed-in profile, permissions and features, without rotating the session. */
export const getMe = ({ token }: { token: string | null }): Promise<AuthResponse> =>
  apiFetch('/auth/me', { token });

export const logout = (): Promise<ApiSuccessResponse<unknown>> =>
  apiFetch('/auth/logout', { method: 'POST' });

// --- CRM (Bearer token required) ---

const buildQuery = (params: QueryParams = {}): string => {
  const search = new URLSearchParams();

  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      search.set(key, String(value));
    }
  });

  const query = search.toString();

  return query ? `?${query}` : '';
};

export interface TokenParams {
  token?: string | null;
}

export interface ListConversationsParams extends TokenParams {
  kind?: 'lead' | 'owner_assistant';
  channel?: 'whatsapp' | 'instagram';
  stage?: StageKey | null;
  tagIds?: readonly string[] | null;
  status?: string | null;
  /**
   * The derived classification filters. Applied IN THE DATABASE, across every page - not over
   * the rows the inbox happens to be holding. Null or omitted means "do not filter on it".
   */
  enquiryClass?: EnquiryClass | null;
  aiStatus?: AiResponseStatus | null;
  /**
   * Only ever sent as `true`. The server reads an absent value as "do not filter on it", which
   * is a different request from `false` - asking for the threads that do NOT need attention is
   * not something the inbox offers, so a falsy value omits the parameter rather than inverting
   * the filter.
   */
  needsAttention?: boolean | null;
  /**
   * Free text matched against the lead's display name, IN THE DATABASE.
   *
   * The Leads screen's box, and deliberately not the inbox's: that one filters the fifty rows
   * already in hand and says "Search loaded leads" on its own label, so lead fifty-one is
   * unfindable by name. This one reaches every lead the caller is allowed to see. The server
   * applies it inside the same assignment scope as everything else, so it cannot widen that.
   */
  search?: string | null;
  /** Meta's own form id. Names are only labels: two forms can share one. */
  metaFormId?: string | null;
  limit?: number;
  skip?: number;
}

export const listConversations = ({
  token,
  kind,
  channel,
  stage,
  tagIds,
  status,
  enquiryClass,
  aiStatus,
  needsAttention,
  search,
  metaFormId,
  limit,
  skip,
}: ListConversationsParams = {}): Promise<ApiSuccessResponse<Conversation[]>> =>
  apiFetch(
    `/conversations${buildQuery({
      kind,
      channel,
      stage,
      // Match-ALL on the server; omitted entirely when nothing is selected.
      tagIds: tagIds?.length ? tagIds.join(',') : undefined,
      status,
      enquiryClass,
      aiStatus,
      needsAttention: needsAttention ? 'true' : undefined,
      // Trimmed to undefined rather than sent empty: the server rejects a blank `search`, and
      // an empty box means "no search", not "search for nothing".
      search: search?.trim() ? search.trim() : undefined,
      metaFormId,
      limit,
      skip,
    })}`,
    { token },
  );

/** One Meta lead form, with how many of the caller's visible leads came through it. */
export interface LeadFormOption {
  formId: string;
  formName: string | null;
  pageName: string | null;
  /** Ready to show: the server adds the page or id when two forms share a name. */
  label: string;
  count: number;
}

/**
 * The lead forms behind the leads the other filters match. Takes the list's own filters except
 * the form itself, so choosing one form still leaves the others to switch to.
 */
export type ListLeadFormsParams = Omit<ListConversationsParams, 'metaFormId' | 'limit' | 'skip'>;

export const listLeadForms = ({
  token,
  kind,
  channel,
  stage,
  tagIds,
  status,
  enquiryClass,
  aiStatus,
  needsAttention,
  search,
}: ListLeadFormsParams = {}): Promise<ApiSuccessResponse<LeadFormOption[]>> =>
  apiFetch(
    `/conversations/meta/lead-forms${buildQuery({
      kind,
      channel,
      stage,
      tagIds: tagIds?.length ? tagIds.join(',') : undefined,
      status,
      enquiryClass,
      aiStatus,
      needsAttention: needsAttention ? 'true' : undefined,
      search: search?.trim() ? search.trim() : undefined,
    })}`,
    { token },
  );

export interface ConversationIdParams extends TokenParams {
  conversationId: string;
}

export const getConversation = ({
  token,
  conversationId,
}: ConversationIdParams): Promise<ApiSuccessResponse<ConversationDetail>> =>
  apiFetch(`/conversations/${conversationId}`, { token });

/**
 * The AI's catch-up read, as stored. A GET never generates one - opening a thread must not cost
 * an ai-brain-service call - so `data` is null until someone has asked for a summary.
 */
export const getConversationSummary = ({
  token,
  conversationId,
}: ConversationIdParams): Promise<ApiSuccessResponse<ConversationAiSummary | null>> =>
  apiFetch(`/conversations/${conversationId}/summary`, { token });

/** Is the AI on, what did it last do, when is the next follow-up, and why is it waiting. */
export const getConversationAiStatus = ({
  token,
  conversationId,
}: ConversationIdParams): Promise<ApiSuccessResponse<ConversationAiStatus>> =>
  apiFetch(`/conversations/${conversationId}/ai-status`, { token });

export interface RegenerateConversationSummaryParams extends ConversationIdParams {
  /** Re-read the same messages anyway. Without it, a summary that is still current is served
   *  back untouched rather than spending a call. */
  force?: boolean;
}

export const regenerateConversationSummary = ({
  token,
  conversationId,
  force,
}: RegenerateConversationSummaryParams): Promise<
  ApiSuccessResponse<ConversationAiSummary | null>
> =>
  apiFetch(`/conversations/${conversationId}/summary`, {
    method: 'POST',
    token,
    body: { force: force ?? false },
  });

export interface GetMessagesParams extends ConversationIdParams {
  beforeSentAt?: string | null;
  beforeId?: string | null;
  limit?: number;
}

export const getMessages = ({
  token,
  conversationId,
  beforeSentAt,
  beforeId,
  limit,
}: GetMessagesParams): Promise<ApiSuccessResponse<Message[]>> =>
  apiFetch(
    `/conversations/${conversationId}/messages${buildQuery({ beforeSentAt, beforeId, limit })}`,
    { token },
  );

/** What the upload route hands back; passed straight to `sendMessage` as `media`. */
export interface UploadedMedia {
  objectKey: string;
  type: 'image' | 'video' | 'audio' | 'document';
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  isVoiceNote: boolean;
}

export interface UploadMediaParams extends ConversationIdParams {
  file: Blob;
  fileName: string;
  /** 'voice' asks the server to produce a real WhatsApp voice note; see media/voice-note.ts. */
  kind?: 'file' | 'voice';
  signal?: AbortSignal | null;
}

/**
 * Stores an attachment against a conversation and returns a key. Nothing is sent to the lead by
 * this call - the key goes to `sendMessage`, which is the idempotent half.
 */
export const uploadConversationMedia = ({
  token,
  conversationId,
  file,
  fileName,
  kind = 'file',
  signal,
}: UploadMediaParams): Promise<ApiSuccessResponse<UploadedMedia>> =>
  apiUpload(`/conversations/${conversationId}/media`, file, fileName, {
    token,
    fields: { kind },
    signal,
  });

/** The bytes of an attachment on a message, fetched with the Bearer token like any other call. */
export const fetchMessageMedia = ({
  token,
  messageId,
  signal,
}: TokenParams & { messageId: string; signal?: AbortSignal | null }): Promise<Blob> =>
  apiFetchBlob(`/messages/${messageId}/media`, { token, signal });

export interface SendMessageParams extends ConversationIdParams {
  /** Empty when an attachment travels alone. */
  body?: string;
  idempotencyKey: string;
  /** Omit to send from the number the thread is already on. */
  whatsappAccountId?: string | null;
  /** An attachment already uploaded to this conversation. */
  media?: UploadedMedia | null;
  /**
   * Send an approved WhatsApp template instead of free text.
   *
   * Only the name, language and placeholder values travel. The approved WORDING is never sent
   * from here: the server looks it up from the synced cache, so the client cannot put words into
   * a customer's thread that Meta did not approve.
   */
  template?: {
    name: string;
    language: string;
    bodyParameters: string[];
    headerParameters: string[];
  } | null;
}

export const sendMessage = ({
  token,
  conversationId,
  body,
  idempotencyKey,
  whatsappAccountId,
  media,
  template,
}: SendMessageParams): Promise<ApiSuccessResponse<Message>> =>
  apiFetch(`/conversations/${conversationId}/messages`, {
    method: 'POST',
    token,
    body: {
      ...(body ? { body } : {}),
      idempotencyKey,
      ...(whatsappAccountId ? { whatsappAccountId } : {}),
      ...(media ? { media } : {}),
      ...(template ? { template } : {}),
    },
  });

export const listSendableAccounts = ({ token }: TokenParams = {}): Promise<
  ApiSuccessResponse<SendableAccount[]>
> => apiFetch('/whatsapp-accounts/sendable', { token });

export const getLeadSubmissions = ({
  token,
  conversationId,
}: ConversationIdParams): Promise<ApiSuccessResponse<LeadSubmission[]>> =>
  apiFetch(`/conversations/${conversationId}/lead-submissions`, { token });

// --- Lead CRM (Phase 9 surface) ---

export interface ChangeStageParams extends ConversationIdParams {
  stage: StageKey;
}

export const changeStage = ({
  token,
  conversationId,
  stage,
}: ChangeStageParams): Promise<ApiSuccessResponse<Conversation>> =>
  apiFetch(`/conversations/${conversationId}/stage`, {
    method: 'PATCH',
    token,
    body: { stage },
  });

export interface CreateManualLeadParams extends TokenParams {
  phone: string;
  whatsappAccountId: string;
  displayName?: string;
  aiCategory?: string;
  eventDate?: string;
  originNote?: string;
  /** Whether the AI may open the conversation. Never defaulted on by the caller. */
  greetNow: boolean;
}

/**
 * Adds a lead by hand. Resolves for both outcomes - `meta.outcome` is `created` for a new lead and
 * `existing` when that number already had a conversation, which is not an error and must not be
 * shown as one: the right response is to open the thread they already have.
 */
export const createManualLead = ({
  token,
  ...body
}: CreateManualLeadParams): Promise<ApiSuccessResponse<Conversation> & { meta?: { outcome?: string } }> =>
  apiFetch('/conversations', {
    method: 'POST',
    token,
    body,
  });

/**
 * Hides the chat and stops every automation on it, cancelling anything still queued to send.
 * A soft delete - the thread comes back if the lead messages again.
 */
export const deleteConversation = ({
  token,
  conversationId,
}: ConversationIdParams): Promise<ApiSuccessResponse<Conversation>> =>
  apiFetch(`/conversations/${conversationId}`, {
    method: 'DELETE',
    token,
  });

/** Brings a deleted chat back. The AI stays off until the owner turns it on. */
export const restoreConversation = ({
  token,
  conversationId,
}: ConversationIdParams): Promise<ApiSuccessResponse<Conversation>> =>
  apiFetch(`/conversations/${conversationId}/restore`, {
    method: 'POST',
    token,
  });

export interface ChangeAiCategoryParams extends ConversationIdParams {
  aiCategory: string;
}

/**
 * Overrides which service playbook the AI handles this lead under. The backend refuses a key it
 * has no playbook for rather than silently falling back to the generic one.
 */
export const changeAiCategory = ({
  token,
  conversationId,
  aiCategory,
}: ChangeAiCategoryParams): Promise<ApiSuccessResponse<Conversation>> =>
  apiFetch(`/conversations/${conversationId}/category`, {
    method: 'PATCH',
    token,
    body: { aiCategory },
  });

/** The playbook keys, served by the backend so this list can never drift from the real table. */
export const listAiCategories = ({ token }: TokenParams = {}): Promise<
  ApiSuccessResponse<string[]>
> => apiFetch('/conversations/meta/ai-categories', { token });

export interface AssignConversationParams extends ConversationIdParams {
  assignedTo: string | null;
}

export const assignConversation = ({
  token,
  conversationId,
  assignedTo,
}: AssignConversationParams): Promise<ApiSuccessResponse<Conversation>> =>
  apiFetch(`/conversations/${conversationId}/assignment`, {
    method: 'PATCH',
    token,
    body: { assignedTo },
  });

export interface GetActivityParams extends ConversationIdParams {
  limit?: number;
}

export const getActivity = ({
  token,
  conversationId,
  limit,
}: GetActivityParams): Promise<ApiSuccessResponse<ActivityLog[]>> =>
  apiFetch(`/conversations/${conversationId}/activity${buildQuery({ limit })}`, { token });

export const listNotes = ({
  token,
  conversationId,
}: ConversationIdParams): Promise<ApiSuccessResponse<Note[]>> =>
  apiFetch(`/conversations/${conversationId}/notes`, { token });

export interface CreateNoteParams extends ConversationIdParams {
  body: string;
  visibility: NoteVisibility;
}

export const createNote = ({
  token,
  conversationId,
  body,
  visibility,
}: CreateNoteParams): Promise<ApiSuccessResponse<Note>> =>
  apiFetch(`/conversations/${conversationId}/notes`, {
    method: 'POST',
    token,
    body: { body, visibility },
  });

export interface DeleteNoteParams extends ConversationIdParams {
  noteId: string;
}

export const deleteNote = ({
  token,
  conversationId,
  noteId,
}: DeleteNoteParams): Promise<ApiSuccessResponse<Note>> =>
  apiFetch(`/conversations/${conversationId}/notes/${noteId}`, { method: 'DELETE', token });

export const listTags = ({ token }: TokenParams = {}): Promise<ApiSuccessResponse<Tag[]>> =>
  apiFetch('/tags', { token });

export interface CreateTagParams extends TokenParams {
  name: string;
  slug?: string;
  color?: string | null;
  description?: string | null;
}

export const createTag = ({
  token,
  name,
  slug,
  color,
  description,
}: CreateTagParams): Promise<ApiSuccessResponse<Tag>> =>
  apiFetch('/tags', {
    method: 'POST',
    token,
    body: { name, slug, color, description },
  });

export interface TagIdParams extends TokenParams {
  tagId: string;
}

export const archiveTag = ({ token, tagId }: TagIdParams): Promise<ApiSuccessResponse<Tag>> =>
  apiFetch(`/tags/${tagId}/archive`, { method: 'PATCH', token });

export interface ConversationTagParams extends ConversationIdParams {
  tagId: string;
}

export const attachTag = ({
  token,
  conversationId,
  tagId,
}: ConversationTagParams): Promise<ApiSuccessResponse<ConversationTagsResult>> =>
  apiFetch(`/conversations/${conversationId}/tags`, {
    method: 'POST',
    token,
    body: { tagId },
  });

export const detachTag = ({
  token,
  conversationId,
  tagId,
}: ConversationTagParams): Promise<ApiSuccessResponse<ConversationTagsResult>> =>
  apiFetch(`/conversations/${conversationId}/tags/${tagId}`, { method: 'DELETE', token });

export interface ListStagesParams extends TokenParams {
  status?: StageStatus;
}

export const listStages = ({ token, status }: ListStagesParams = {}): Promise<
  ApiSuccessResponse<Stage[]>
> => apiFetch(`/stages${buildQuery({ status })}`, { token });

export interface CreateStageParams extends TokenParams {
  label: string;
  key?: string;
  color?: string | null;
}

export const createStage = ({
  token,
  label,
  key,
  color,
}: CreateStageParams): Promise<ApiSuccessResponse<Stage>> =>
  apiFetch('/stages', {
    method: 'POST',
    token,
    body: { label, key, color },
  });

export interface StageIdParams extends TokenParams {
  stageId: string;
}

export const archiveStage = ({
  token,
  stageId,
}: StageIdParams): Promise<ApiSuccessResponse<Stage>> =>
  apiFetch(`/stages/${stageId}/archive`, { method: 'PATCH', token });

export const deleteStage = ({
  token,
  stageId,
}: StageIdParams): Promise<ApiSuccessResponse<Stage>> =>
  apiFetch(`/stages/${stageId}`, { method: 'DELETE', token });

export const getSettings = ({
  token,
}: TokenParams = {}): Promise<ApiSuccessResponse<OrganizationSettings>> =>
  apiFetch('/settings', { token });

export interface UpdateSettingsParams extends TokenParams {
  ownerWhatsappNumber: string | null;
}

export const updateSettings = ({
  token,
  ownerWhatsappNumber,
}: UpdateSettingsParams): Promise<ApiSuccessResponse<OrganizationSettings>> =>
  apiFetch('/settings', {
    method: 'PATCH',
    token,
    body: { ownerWhatsappNumber },
  });

// --- Dev tools (TEST-PHASE ONLY - delete before production) ---

export const getTestModeStatus = ({
  token,
}: TokenParams = {}): Promise<ApiSuccessResponse<TestModeStatus>> =>
  apiFetch('/dev-tools/test-mode', { token });

export const clearTestData = ({
  token,
}: TokenParams = {}): Promise<ApiSuccessResponse<ClearTestDataResult>> =>
  apiFetch('/dev-tools/clear-test-data', { method: 'POST', token });

export const callOwnerForTest = ({
  token,
}: TokenParams = {}): Promise<ApiSuccessResponse<TestOwnerCall>> =>
  apiFetch('/dev-tools/call-owner', { method: 'POST', token });

export interface TestCallOutcomeParams extends TokenParams {
  callId: string;
}

export const getTestCallOutcome = ({
  token,
  callId,
}: TestCallOutcomeParams): Promise<ApiSuccessResponse<TestOwnerCallOutcome>> =>
  apiFetch(`/dev-tools/call-outcome/${encodeURIComponent(callId)}`, { token });

export const listConversationFollowUps = ({
  token,
  conversationId,
}: ConversationIdParams): Promise<ApiSuccessResponse<FollowUpTask[]>> =>
  apiFetch(`/conversations/${conversationId}/follow-ups`, { token });

export interface CreateFollowUpParams extends ConversationIdParams {
  type: FollowUpType;
  note?: string | null;
  dueAt: string;
  priority?: FollowUpPriority;
}

export const createFollowUp = ({
  token,
  conversationId,
  type,
  note,
  dueAt,
  priority,
}: CreateFollowUpParams): Promise<ApiSuccessResponse<FollowUpTask>> =>
  apiFetch(`/conversations/${conversationId}/follow-ups`, {
    method: 'POST',
    token,
    body: { type, note, dueAt, priority },
  });

export interface FollowUpIdParams extends TokenParams {
  taskId: string;
}

export const completeFollowUp = ({
  token,
  taskId,
}: FollowUpIdParams): Promise<ApiSuccessResponse<FollowUpTask>> =>
  apiFetch(`/follow-ups/${taskId}/complete`, { method: 'PATCH', token });

export const cancelFollowUp = ({
  token,
  taskId,
}: FollowUpIdParams): Promise<ApiSuccessResponse<FollowUpTask>> =>
  apiFetch(`/follow-ups/${taskId}/cancel`, { method: 'PATCH', token });

export const getFollowUp = ({ token, taskId }: FollowUpIdParams): Promise<{ data: FollowUpTask }> =>
  apiFetch(`/follow-ups/${taskId}`, { token });

export const deleteFollowUp = ({ token, taskId }: FollowUpIdParams): Promise<void> =>
  apiFetch(`/follow-ups/${taskId}`, { method: 'DELETE', token });

// --- Calls (native cellular, tracked against a lead) ---

export interface StartCallParams extends ConversationIdParams {
  /**
   * One per tap, minted by the caller. A phone on a flaky connection retries, and two rows on
   * a lead's timeline for one tap is a mess somebody has to clean up by hand.
   */
  idempotencyKey?: string;
}

/**
 * Records that the dialler was opened. DOES NOT place a call and does not claim one happened.
 *
 * Note what is not in the body: no phone number. The client reveals the number through the
 * existing permissioned route and hands it to the dialler locally; the server never receives it
 * and nothing about it reaches a URL or a log.
 */
export const startCall = ({
  token,
  conversationId,
  idempotencyKey,
}: StartCallParams): Promise<ApiSuccessResponse<CallRecord>> =>
  apiFetch(`/conversations/${conversationId}/calls`, {
    method: 'POST',
    token,
    body: { idempotencyKey },
  });

export const listConversationCalls = ({
  token,
  conversationId,
}: ConversationIdParams): Promise<ApiSuccessResponse<CallRecord[]>> =>
  apiFetch(`/conversations/${conversationId}/calls`, { token });

export interface CallIdParams extends TokenParams {
  callId: string;
}

export const getCall = ({
  token,
  callId,
}: CallIdParams): Promise<ApiSuccessResponse<CallRecord>> =>
  apiFetch(`/calls/${callId}`, { token });

export interface RecordCallOutcomeParams extends CallIdParams {
  status: Exclude<CallStatus, 'initiated'>;
  /** Only meaningful with `completed`; the server refuses it on any other outcome. */
  durationSeconds?: number;
  /** How long the app was backgrounded. An upper bound on the call, never the call length. */
  awaySeconds?: number;
}

export const recordCallOutcome = ({
  token,
  callId,
  status,
  durationSeconds,
  awaySeconds,
}: RecordCallOutcomeParams): Promise<ApiSuccessResponse<CallRecord>> =>
  apiFetch(`/calls/${callId}/outcome`, {
    method: 'PATCH',
    token,
    body: { status, durationSeconds, awaySeconds },
  });

export interface RecordConversationCallOutcomeParams extends TokenParams {
  conversationId: string;
  outcome: CallOutcome;
  /** The owner's answer to "should AI messaging be enabled again?". Never defaulted. */
  resumeAi?: boolean;
  /** ISO. Required for the outcomes that are asking for another attempt. */
  callbackAt?: string;
  /** The call being reported on. Omitted when the owner dialled from their own handset. */
  callId?: string;
  /** The reminder this answer came from, which is then completed or moved. */
  reminderTaskId?: string;
  durationSeconds?: number;
  awaySeconds?: number;
}

export interface CallOutcomeResult {
  call: CallRecord | null;
  outcome: CallOutcome;
  stage: string | null;
  aiMode: AiMode;
  callbackAt: string | null;
}

/**
 * The owner's account of a call, and everything that follows from it.
 *
 * CONVERSATION-SCOPED, not call-scoped, because the owner often rings a lead straight from the
 * reminder notification without going through the app's dialler - in which case there is no
 * call record to attach the answer to. The server creates one. One request moves the call, the
 * sales stage, the AI mode and the reminder together, so none of them can be left behind.
 */
export const recordConversationCallOutcome = ({
  token,
  conversationId,
  ...body
}: RecordConversationCallOutcomeParams): Promise<ApiSuccessResponse<CallOutcomeResult>> =>
  apiFetch(`/conversations/${conversationId}/call-outcome`, {
    method: 'POST',
    token,
    body,
  });

export interface RevealPhoneParams extends TokenParams {
  contactId: string;
}

export const revealPhone = ({
  token,
  contactId,
}: RevealPhoneParams): Promise<ApiSuccessResponse<RevealPhoneResult>> =>
  apiFetch(`/contacts/${contactId}/reveal-phone`, { method: 'POST', token });

// --- WhatsApp accounts (Phase 13) ---

export const listAccounts = ({ token }: TokenParams = {}): Promise<
  ApiSuccessResponse<WhatsAppAccount[]>
> => apiFetch('/whatsapp-accounts', { token });

export interface AccountIdParams extends TokenParams {
  accountId: string;
}

export const getAccount = ({
  token,
  accountId,
}: AccountIdParams): Promise<ApiSuccessResponse<WhatsAppAccount>> =>
  apiFetch(`/whatsapp-accounts/${accountId}`, { token });

export interface CreateAccountParams extends TokenParams {
  name: string;
  brandKey?: string | null;
  description?: string | null;
  /** Omitted means Baileys, which is what the API defaults to and what every old client sends. */
  provider?: WhatsAppProviderKind;
}

export const createAccount = ({
  token,
  name,
  brandKey,
  description,
  provider,
}: CreateAccountParams): Promise<ApiSuccessResponse<WhatsAppAccount>> =>
  apiFetch('/whatsapp-accounts', {
    method: 'POST',
    token,
    body: { name, brandKey, description, ...(provider ? { provider } : {}) },
  });

export interface ConnectCloudAccountParams extends AccountIdParams {
  phoneNumberId: string;
  wabaId: string;
  accessToken: string;
}

export interface EmbeddedSignupCandidate {
  wabaId: string;
  phoneNumberId: string;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
}
export type EmbeddedSignupStatus = 'waiting' | 'connecting' | 'choose' | 'connected' | 'cancelled' | 'failed';
export interface EmbeddedSignupAttempt {
  status: EmbeddedSignupStatus;
  code?: string;
  message?: string;
  candidates?: EmbeddedSignupCandidate[];
}
type AttemptParams = AccountIdParams & { attemptId: string };
export const getEmbeddedSignupConfig = ({ token, accountId }: AccountIdParams): Promise<ApiSuccessResponse<{ available: boolean }>> =>
  apiFetch(`/whatsapp-accounts/${accountId}/cloud/signup`, { token });
/** The PIN travels once, in the body, and is held encrypted only until the number registers. */
export const startEmbeddedSignup = ({ token, accountId, pin, platform }: AccountIdParams & { pin: string; platform: 'web' | 'android' }):
  Promise<ApiSuccessResponse<{ attemptId: string; authorizeUrl: string }>> =>
  apiFetch(`/whatsapp-accounts/${accountId}/cloud/signup/start`, { method: 'POST', token, body: { pin, platform } });
export const getEmbeddedSignupAttempt = ({ token, accountId, attemptId }: AttemptParams): Promise<ApiSuccessResponse<EmbeddedSignupAttempt>> =>
  apiFetch(`/whatsapp-accounts/${accountId}/cloud/signup/${encodeURIComponent(attemptId)}`, { token });
export const completeEmbeddedSignup = ({ token, accountId, attemptId, phoneNumberId, wabaId }: AttemptParams & { phoneNumberId: string; wabaId: string }):
  Promise<ApiSuccessResponse<EmbeddedSignupAttempt>> =>
  apiFetch(`/whatsapp-accounts/${accountId}/cloud/signup/${encodeURIComponent(attemptId)}/complete`, { method: 'POST', token, body: { phoneNumberId, wabaId } });
export const cancelEmbeddedSignup = ({ token, accountId, attemptId }: AttemptParams): Promise<ApiSuccessResponse<EmbeddedSignupAttempt>> =>
  apiFetch(`/whatsapp-accounts/${accountId}/cloud/signup/${encodeURIComponent(attemptId)}/cancel`, { method: 'POST', token });

/**
 * Connects a number through Meta's official Cloud API.
 *
 * The token is sent once and never comes back: the response carries only its last four
 * characters. Rotating a credential means pasting a new one, which is the only arrangement where
 * a stolen dashboard session cannot walk off with a customer's WhatsApp credentials.
 */
export const connectCloudAccount = ({
  token,
  accountId,
  phoneNumberId,
  wabaId,
  accessToken,
}: ConnectCloudAccountParams): Promise<ApiSuccessResponse<WhatsAppAccount>> =>
  apiFetch(`/whatsapp-accounts/${accountId}/cloud`, {
    method: 'POST',
    token,
    body: { phoneNumberId, wabaId, accessToken },
  });

/** Re-checks stored credentials against Meta, and refreshes the quality rating. */
export const testCloudAccount = ({
  token,
  accountId,
}: AccountIdParams): Promise<ApiSuccessResponse<CloudConnectionTest>> =>
  apiFetch(`/whatsapp-accounts/${accountId}/cloud/test`, { method: 'POST', token });

export const disconnectCloudAccount = ({
  token,
  accountId,
}: AccountIdParams): Promise<ApiSuccessResponse<WhatsAppAccount>> =>
  apiFetch(`/whatsapp-accounts/${accountId}/cloud`, { method: 'DELETE', token });

/**
 * Deliberately NOT `ListTemplatesParams`, which already belongs to the CRM's own saved replies
 * at `/templates`. The two are different things - one is the owner's text, the other is Meta's -
 * and a shared name there would be an easy mistake to make and a confusing one to find.
 */
export interface ListWhatsAppTemplatesParams extends AccountIdParams {
  /** Only what WhatsApp will actually accept. The composer asks for this; the admin page does not. */
  approvedOnly?: boolean;
}

export const listAccountTemplates = ({
  token,
  accountId,
  approvedOnly = false,
}: ListWhatsAppTemplatesParams): Promise<ApiSuccessResponse<WhatsAppTemplate[]>> =>
  apiFetch(
    `/whatsapp-accounts/${accountId}/templates${approvedOnly ? '?approvedOnly=true' : ''}`,
    { token },
  );

export const syncAccountTemplates = ({
  token,
  accountId,
}: AccountIdParams): Promise<ApiSuccessResponse<WhatsAppTemplateSyncResult>> =>
  apiFetch(`/whatsapp-accounts/${accountId}/templates/sync`, { method: 'POST', token });

export interface ConnectAccountParams extends AccountIdParams {
  pairingPhoneNumber?: string | null;
}

export const connectAccount = ({
  token,
  accountId,
  pairingPhoneNumber,
}: ConnectAccountParams): Promise<ApiSuccessResponse<WhatsAppAccount>> =>
  apiFetch(`/whatsapp-accounts/${accountId}/connect`, {
    method: 'POST',
    token,
    body: pairingPhoneNumber ? { pairingPhoneNumber } : {},
  });

export const getAccountQr = ({
  token,
  accountId,
}: AccountIdParams): Promise<ApiSuccessResponse<AccountQrPayload>> =>
  apiFetch(`/whatsapp-accounts/${accountId}/qr`, { token });

export const pauseAccount = ({
  token,
  accountId,
}: AccountIdParams): Promise<ApiSuccessResponse<WhatsAppAccount>> =>
  apiFetch(`/whatsapp-accounts/${accountId}/pause`, { method: 'POST', token });

export const resumeAccount = ({
  token,
  accountId,
}: AccountIdParams): Promise<ApiSuccessResponse<WhatsAppAccount>> =>
  apiFetch(`/whatsapp-accounts/${accountId}/resume`, { method: 'POST', token });

export const resetAccount = ({
  token,
  accountId,
}: AccountIdParams): Promise<ApiSuccessResponse<WhatsAppAccount>> =>
  apiFetch(`/whatsapp-accounts/${accountId}/reset`, { method: 'POST', token });

export const disconnectAccount = ({
  token,
  accountId,
}: AccountIdParams): Promise<ApiSuccessResponse<WhatsAppAccount>> =>
  apiFetch(`/whatsapp-accounts/${accountId}/disconnect`, { method: 'POST', token });

/**
 * Remove is not always a delete: the API deletes a number that has no history and soft-removes
 * (and hides) one that still owns conversations, messages or a lead source, and says which.
 */
export interface RemoveAccountParams extends AccountIdParams {
  /** Opt-in only. Deletes the number's conversations, messages and lead sources with it. */
  purgeHistory?: boolean;
}

export const removeAccount = ({
  token,
  accountId,
  purgeHistory = false,
}: RemoveAccountParams): Promise<ApiSuccessResponse<AccountRemoval>> =>
  apiFetch(
    `/whatsapp-accounts/${accountId}${purgeHistory ? '?purgeHistory=true' : ''}`,
    { method: 'DELETE', token },
  );

// --- Team / users (Phase 15) ---

export interface ListUsersParams extends TokenParams {
  role?: Role | null;
  status?: UserStatus | null;
  limit?: number;
  skip?: number;
}

export const listUsers = ({ token, role, status, limit, skip }: ListUsersParams = {}): Promise<
  ApiSuccessResponse<User[]>
> => apiFetch(`/users${buildQuery({ role, status, limit, skip })}`, { token });

export interface CreateUserParams extends TokenParams {
  name: string;
  email: string;
  password: string;
  role: AssignableRole;
  accountAccessMode?: AccountAccessMode;
  mustChangePassword?: boolean;
}

export const createUser = ({
  token,
  name,
  email,
  password,
  role,
  accountAccessMode = 'all',
  mustChangePassword = true,
}: CreateUserParams): Promise<ApiSuccessResponse<User>> =>
  apiFetch('/users', {
    method: 'POST',
    token,
    body: { name, email, password, role, accountAccessMode, mustChangePassword },
  });

export interface UpdateUserChanges {
  permissionOverrides?: User['permissionOverrides'];
  name?: string;
  email?: string;
  role?: AssignableRole;
  accountAccessMode?: AccountAccessMode;
  accountAccess?: string[];
  status?: UserStatus;
  mustChangePassword?: boolean;
}

export interface UpdateUserParams extends TokenParams, UpdateUserChanges {
  userId: string;
}

export const updateUser = ({
  token,
  userId,
  ...changes
}: UpdateUserParams): Promise<ApiSuccessResponse<User>> =>
  apiFetch(`/users/${userId}`, { method: 'PATCH', token, body: changes });

export interface UserIdParams extends TokenParams {
  userId: string;
}

export const disableUser = ({ token, userId }: UserIdParams): Promise<ApiSuccessResponse<User>> =>
  apiFetch(`/users/${userId}/disable`, { method: 'PATCH', token });

export const enableUser = ({ token, userId }: UserIdParams): Promise<ApiSuccessResponse<User>> =>
  apiFetch(`/users/${userId}/enable`, { method: 'PATCH', token });

export const removeUser = ({ token, userId }: UserIdParams): Promise<ApiSuccessResponse<{ removed: boolean }>> =>
  apiFetch(`/users/${userId}`, { method: 'DELETE', token });

export interface ResetUserPasswordParams extends UserIdParams {
  password: string;
  mustChangePassword?: boolean;
}

export const resetUserPassword = ({
  token,
  userId,
  password,
  mustChangePassword = true,
}: ResetUserPasswordParams): Promise<ApiSuccessResponse<User>> =>
  apiFetch(`/users/${userId}/reset-password`, {
    method: 'PATCH',
    token,
    body: { password, mustChangePassword },
  });

export interface ChangePasswordParams extends TokenParams {
  currentPassword: string;
  newPassword: string;
}

export const changePassword = ({
  token,
  currentPassword,
  newPassword,
}: ChangePasswordParams): Promise<ApiSuccessResponse<{ passwordChanged?: boolean; user?: User }>> =>
  apiFetch('/auth/change-password', {
    method: 'POST',
    token,
    body: { currentPassword, newPassword },
  });

// --- AI reply assistant + knowledge base (Phase 17) ---

export const generateAiDraft = ({
  token,
  conversationId,
  signal,
}: ConversationIdParams & { signal?: AbortSignal }): Promise<ApiSuccessResponse<AiDraft>> =>
  apiFetch(`/conversations/${conversationId}/ai-draft`, { method: 'POST', token, signal });

export interface RecordAiDraftOutcomeParams extends ConversationIdParams {
  draftId: string;
  outcome: AiDraftOutcome;
}

export const recordAiDraftOutcome = ({
  token,
  conversationId,
  draftId,
  outcome,
}: RecordAiDraftOutcomeParams): Promise<ApiSuccessResponse<AiDraft>> =>
  apiFetch(`/conversations/${conversationId}/ai-draft/${draftId}/outcome`, {
    method: 'PATCH',
    token,
    body: { outcome },
  });

export const listAiKnowledge = ({ token }: TokenParams = {}): Promise<
  ApiSuccessResponse<AiKnowledge[]>
> => apiFetch('/ai/knowledge', { token });

export interface CreateAiKnowledgeParams extends TokenParams {
  label: string;
  content: string;
  category: AiKnowledgeCategory;
}

export const createAiKnowledge = ({
  token,
  label,
  content,
  category,
}: CreateAiKnowledgeParams): Promise<ApiSuccessResponse<AiKnowledge>> =>
  apiFetch('/ai/knowledge', {
    method: 'POST',
    token,
    body: { label, content, category },
  });

export interface OptimizeAiKnowledgeParams extends TokenParams {
  rawText: string;
}

export interface OptimizedAiKnowledge {
  label: string;
  content: string;
  category: AiKnowledgeCategory;
  notes: string;
  rawText: string;
}

/**
 * Rewrites a rough note into an instruction the agent will follow. Saves nothing — the result is
 * a proposal for the owner to approve, edit or throw away.
 */
export const optimizeAiKnowledge = ({
  token,
  rawText,
}: OptimizeAiKnowledgeParams): Promise<ApiSuccessResponse<OptimizedAiKnowledge>> =>
  apiFetch('/ai/knowledge/optimize', {
    method: 'POST',
    token,
    body: { rawText },
  });

export interface UpdateAiKnowledgeParams extends TokenParams {
  knowledgeId: string;
  label?: string;
  content?: string;
  category?: AiKnowledgeCategory;
}

/**
 * Edits a fact in place. Omitted fields are left untouched by the API, so this can change just
 * the category. The API rejects a body with none of the three.
 */
export const updateAiKnowledge = ({
  token,
  knowledgeId,
  label,
  content,
  category,
}: UpdateAiKnowledgeParams): Promise<ApiSuccessResponse<AiKnowledge>> =>
  apiFetch(`/ai/knowledge/${knowledgeId}`, {
    method: 'PATCH',
    token,
    body: { label, content, category },
  });

export interface ArchiveAiKnowledgeParams extends TokenParams {
  knowledgeId: string;
}

export const archiveAiKnowledge = ({
  token,
  knowledgeId,
}: ArchiveAiKnowledgeParams): Promise<ApiSuccessResponse<AiKnowledge>> =>
  apiFetch(`/ai/knowledge/${knowledgeId}/archive`, { method: 'PATCH', token });

export interface DeleteAiKnowledgeParams extends TokenParams {
  knowledgeId: string;
}

/** Gone for good, unlike archive. The caller confirms first. */
export const deleteAiKnowledge = ({
  token,
  knowledgeId,
}: DeleteAiKnowledgeParams): Promise<ApiSuccessResponse<AiKnowledge>> =>
  apiFetch(`/ai/knowledge/${knowledgeId}`, { method: 'DELETE', token });

// --- Lead sources (Meta lead-ads sheet import) ---

export const listLeadSources = ({ token }: TokenParams = {}): Promise<
  ApiSuccessResponse<LeadSource[]>
> => apiFetch('/lead-sources', { token });

export interface CreateLeadSourceParams extends TokenParams {
  name: string;
  sheetUrl: string;
  whatsappAccountId: string;
  defaultCountryCode?: string;
  aiContextEnabled?: boolean;
  importExisting?: boolean;
}

/** Connects a Google Sheet. `kind` is omitted; the API defaults it, as it does for older clients. */
export const createLeadSource = ({
  token,
  name,
  sheetUrl,
  whatsappAccountId,
  defaultCountryCode,
  aiContextEnabled,
  importExisting,
}: CreateLeadSourceParams): Promise<ApiSuccessResponse<LeadSource>> =>
  apiFetch('/lead-sources', {
    method: 'POST',
    token,
    body: { name, sheetUrl, whatsappAccountId, defaultCountryCode, aiContextEnabled, importExisting },
  });

export interface CreateMetaLeadSourceParams extends TokenParams {
  name: string;
  /** The Page access token. Sent once, stored encrypted, never returned by any endpoint. */
  accessToken: string;
  pageId: string;
  pageName?: string | null;
  /** Omit or pass null for every lead form on the page. */
  formId?: string | null;
  formName?: string | null;
  whatsappAccountId: string;
  defaultCountryCode?: string;
  aiContextEnabled?: boolean;
  importExisting?: boolean;
}

export const createMetaLeadSource = ({
  token,
  ...body
}: CreateMetaLeadSourceParams): Promise<ApiSuccessResponse<LeadSource>> =>
  apiFetch('/lead-sources', {
    method: 'POST',
    token,
    body: { kind: 'meta_lead_ads', ...body },
  });

export interface TestMetaConnectionParams extends TokenParams {
  accessToken: string;
}

/**
 * Checks a pasted token before anything is saved, and reports the pages it can reach.
 * POST, not GET: a token in a query string would be written to every access log on the way.
 */
export const testMetaLeadSourceConnection = ({
  token,
  accessToken,
}: TestMetaConnectionParams): Promise<ApiSuccessResponse<MetaConnectionTest>> =>
  apiFetch('/lead-sources/meta/test-connection', {
    method: 'POST',
    token,
    body: { accessToken },
  });

export interface ListMetaLeadFormsParams extends TokenParams {
  accessToken: string;
  pageId: string;
}

export const listMetaLeadForms = ({
  token,
  accessToken,
  pageId,
}: ListMetaLeadFormsParams): Promise<ApiSuccessResponse<MetaLeadFormSummary[]>> =>
  apiFetch('/lead-sources/meta/forms', {
    method: 'POST',
    token,
    body: { accessToken, pageId },
  });

// --- Lead sources (Facebook Login) ---
//
// The manual-token calls above are untouched and still supported. These are the OAuth route: no
// token ever crosses this boundary in either direction. The browser asks the server to mint a
// Facebook URL, Facebook redirects back to the SERVER, and everything afterwards is the server
// using a credential the browser has never seen.

/** Whether this org has authorised Facebook, and whether the server can even offer to ask. */
export const getMetaConnection = ({ token }: TokenParams = {}): Promise<
  ApiSuccessResponse<MetaConnectionState>
> => apiFetch('/lead-sources/meta/connection', { token });

/**
 * Mints the Facebook consent URL. The `state` inside it is signed with the org and user, so the
 * URL is specific to whoever asked and cannot be replayed against another tenant — which is also
 * why it is short-lived and must be followed promptly.
 */
export const startMetaOauth = ({ token }: TokenParams = {}): Promise<
  ApiSuccessResponse<MetaOauthStart>
> => apiFetch('/lead-sources/meta/oauth/start', { token });

/** Destroys the stored credential. Existing lead sources keep their own Page tokens. */
export const disconnectMeta = ({ token }: TokenParams = {}): Promise<
  ApiSuccessResponse<unknown>
> => apiFetch('/lead-sources/meta/connection', { method: 'DELETE', token });

export const listConnectedMetaPages = ({ token }: TokenParams = {}): Promise<
  ApiSuccessResponse<MetaConnectedPage[]>
> => apiFetch('/lead-sources/meta/pages', { token });

export interface MetaPageParams extends TokenParams {
  pageId: string;
}

export const listConnectedMetaForms = ({
  token,
  pageId,
}: MetaPageParams): Promise<ApiSuccessResponse<MetaLeadFormSummary[]>> =>
  apiFetch(`/lead-sources/meta/pages/${encodeURIComponent(pageId)}/forms`, { token });

export interface MetaFormParams extends MetaPageParams {
  formId: string;
}

/** Each question with the mapping the importer would choose, so the step is a review. */
export const listConnectedMetaFormFields = ({
  token,
  pageId,
  formId,
}: MetaFormParams): Promise<ApiSuccessResponse<MetaFormField[]>> =>
  apiFetch(
    `/lead-sources/meta/pages/${encodeURIComponent(pageId)}/forms/${encodeURIComponent(formId)}/fields`,
    { token },
  );

/** The canonical keys an override can point at, straight from the importer's own rule table. */
export const listMetaFieldKeys = ({ token }: TokenParams = {}): Promise<
  ApiSuccessResponse<MetaFieldKey[]>
> => apiFetch('/lead-sources/meta/field-keys', { token });

export interface CreateMetaOauthLeadSourceParams extends TokenParams {
  name: string;
  pageId: string;
  pageName?: string | null;
  formId: string;
  formName?: string | null;
  whatsappAccountId: string;
  defaultCountryCode: string;
  aiContextEnabled?: boolean;
  autoGreetEnabled?: boolean;
  importExisting?: boolean;
  fieldMappings?: MetaFieldMapping[];
  defaultStage?: string | null;
  defaultTagIds?: string[];
  defaultAssigneeId?: string | null;
  subscribeWebhook?: boolean;
}

/**
 * Creates the source, subscribes the Page and activates — server-side, in that order.
 *
 * Resolves for a partial success too: a 201 whose `webhookSubscribed` is false means the source
 * was created and left paused with the mapping intact, and the caller should offer Retry rather
 * than make someone rebuild it.
 */
export const createMetaOauthLeadSource = ({
  token,
  ...body
}: CreateMetaOauthLeadSourceParams): Promise<ApiSuccessResponse<MetaActivationResult>> =>
  apiFetch('/lead-sources/meta/sources', { method: 'POST', token, body });

/** Idempotent at Meta's end, so this is safe to press twice. */
export const retryMetaWebhookSubscription = ({
  token,
  leadSourceId,
}: TokenParams & { leadSourceId: string }): Promise<
  ApiSuccessResponse<MetaSubscriptionResult>
> =>
  apiFetch(`/lead-sources/meta/sources/${encodeURIComponent(leadSourceId)}/subscribe`, {
    method: 'POST',
    token,
  });

export interface MetaDiagnosticsParams extends TokenParams {
  pageId: string;
  formId?: string | null;
}

/** Re-checks connection, page, form and subscription against Meta rather than against our copy. */
export const runMetaDiagnostics = ({
  token,
  pageId,
  formId,
}: MetaDiagnosticsParams): Promise<ApiSuccessResponse<MetaDiagnostics>> =>
  apiFetch(`/lead-sources/meta/diagnostics${buildQuery({ pageId, formId })}`, { token });

export interface UpdateLeadSourceParams extends TokenParams {
  leadSourceId: string;
  name?: string;
  whatsappAccountId?: string;
  defaultCountryCode?: string;
  aiContextEnabled?: boolean;
  /** Whether the AI opens the chat with new leads from this form. */
  autoGreetEnabled?: boolean;
  callSchedulingEnabled?: boolean;
  status?: LeadSourceStatus;
  /** Meta sources only: rotate the token, or repoint at a different form. */
  accessToken?: string;
  formId?: string | null;
  formName?: string | null;
  /**
   * Which form question holds each identity field.
   *
   * Only `phone` is settable from the UI today: a form that asks for a number in its own words
   * produces a machine name the importer's automatic rules do not recognise, and every lead is
   * skipped `no_phone`. Null restores the automatic behaviour. The PATCH route has always
   * accepted this; nothing in the UI could send it until now.
   */
  columnMapping?: { phone?: string | null };
}

export const updateLeadSource = ({
  token,
  leadSourceId,
  ...changes
}: UpdateLeadSourceParams): Promise<ApiSuccessResponse<LeadSource>> =>
  apiFetch(`/lead-sources/${leadSourceId}`, { method: 'PATCH', token, body: changes });

export interface LeadSourceIdParams extends TokenParams {
  leadSourceId: string;
}

export const syncLeadSource = ({
  token,
  leadSourceId,
}: LeadSourceIdParams): Promise<ApiSuccessResponse<LeadSource>> =>
  apiFetch(`/lead-sources/${leadSourceId}/sync`, { method: 'POST', token });

export const deleteLeadSource = ({
  token,
  leadSourceId,
}: LeadSourceIdParams): Promise<ApiSuccessResponse<unknown>> =>
  apiFetch(`/lead-sources/${leadSourceId}`, { method: 'DELETE', token });

// --- AI brain automation (qualifying chat, human-review approvals, won/lost, proposals) ---

export const listPendingAiApprovals = ({
  token,
  limit,
  skip,
}: TokenParams & { limit?: number; skip?: number } = {}): Promise<
  ApiSuccessResponse<AiBrainApproval[]>
> => apiFetch(`/ai-brain/approvals${buildQuery({ limit, skip })}`, { token });

export const getAiApproval = ({
  token,
  conversationId,
}: ConversationIdParams): Promise<ApiSuccessResponse<AiBrainApproval | null>> =>
  apiFetch(`/ai-brain/conversations/${conversationId}/approval`, { token });

export interface ResolveAiApprovalParams extends ConversationIdParams {
  verdict: AiBrainApprovalResolution;
  instruction?: string;
}

export const resolveAiApproval = ({
  token,
  conversationId,
  verdict,
  instruction,
}: ResolveAiApprovalParams): Promise<
  ApiSuccessResponse<{ approval: AiBrainApproval | null; sent: boolean }>
> =>
  apiFetch(`/ai-brain/conversations/${conversationId}/approval/resolve`, {
    method: 'POST',
    token,
    body: { verdict, instruction },
  });

export interface SetAiAutomationParams extends ConversationIdParams {
  enabled: boolean;
}

export const scheduleStaffResume = ({ token, conversationId, duration }: ConversationIdParams & { duration: string }) =>
  apiFetch(`/ai-brain/conversations/${conversationId}/staff-resume`, {
    method: 'POST', token, body: { duration },
  });

export const setAiAutomation = ({
  token,
  conversationId,
  enabled,
}: SetAiAutomationParams): Promise<ApiSuccessResponse<Conversation>> =>
  apiFetch(`/ai-brain/conversations/${conversationId}/automation`, {
    method: 'POST',
    token,
    body: { enabled },
  });

export interface SetNurtureParams extends ConversationIdParams {
  enabled: boolean;
}

/**
 * The per-lead chasing switch.
 *
 * Its own endpoint rather than a field on `setAiAutomation`: that one decides whether the AI
 * may speak at all, and an owner needs to stop the chasing without silencing replies. Enabling
 * re-anchors the sequence server-side, so a lead paused for a week resumes at +2h from now
 * rather than replaying every missed step.
 */
export const setNurture = ({
  token,
  conversationId,
  enabled,
}: SetNurtureParams): Promise<ApiSuccessResponse<Conversation>> =>
  apiFetch(`/ai-brain/conversations/${conversationId}/nurture`, {
    method: 'POST',
    token,
    body: { enabled },
  });

export const checkAiOutcome = ({
  token,
  conversationId,
}: ConversationIdParams): Promise<ApiSuccessResponse<AiBrainOutcome>> =>
  apiFetch(`/ai-brain/conversations/${conversationId}/outcome/check`, {
    method: 'POST',
    token,
  });

export interface GenerateAiProposalParams extends ConversationIdParams {
  clientName?: string;
}

export const generateAiProposal = ({
  token,
  conversationId,
  clientName,
}: GenerateAiProposalParams): Promise<ApiSuccessResponse<AiBrainProposalContent>> =>
  apiFetch(`/ai-brain/conversations/${conversationId}/proposal/generate`, {
    method: 'POST',
    token,
    body: { clientName },
  });

export interface ReviseAiProposalParams extends TokenParams {
  content: AiBrainProposalContent;
  instruction: string;
}

export const reviseAiProposal = ({
  token,
  content,
  instruction,
}: ReviseAiProposalParams): Promise<ApiSuccessResponse<AiBrainProposalContent>> =>
  apiFetch('/ai-brain/proposal/revise', {
    method: 'POST',
    token,
    body: { content, instruction },
  });

export interface RenderAiProposalParams extends ConversationIdParams {
  content: AiBrainProposalContent;
  version?: number;
}

export const renderAiProposal = ({
  token,
  conversationId,
  content,
  version,
}: RenderAiProposalParams): Promise<ApiSuccessResponse<AiBrainRenderedProposal>> =>
  apiFetch(`/ai-brain/conversations/${conversationId}/proposal/render`, {
    method: 'POST',
    token,
    body: { content, version },
  });

// --- Message templates (owner-approved messages, today all price quotes) ---

export interface ListTemplatesParams extends TokenParams {
  kind?: MessageTemplateKind;
}

export const listTemplates = ({
  token,
  kind,
}: ListTemplatesParams = {}): Promise<ApiSuccessResponse<MessageTemplate[]>> =>
  apiFetch(`/templates${buildQuery({ kind })}`, { token });

export interface GenerateTemplatesParams extends TokenParams {
  rawDetails: string;
  /** Bodies already turned down, so a regenerate returns genuinely different versions. */
  rejected?: string[];
}

/** Writes four versions and returns them. Saves nothing until one is chosen. */
export const generateTemplates = ({
  token,
  rawDetails,
  rejected,
}: GenerateTemplatesParams): Promise<
  ApiSuccessResponse<{ templates: GeneratedTemplate[] }>
> =>
  apiFetch('/templates/generate', {
    method: 'POST',
    token,
    body: { rawDetails, rejected },
  });

export interface CreateTemplateParams extends TokenParams {
  title: string;
  body: string;
  kind?: MessageTemplateKind;
  sourceDetails?: string;
}

export const createTemplate = ({
  token,
  title,
  body,
  kind,
  sourceDetails,
}: CreateTemplateParams): Promise<ApiSuccessResponse<MessageTemplate>> =>
  apiFetch('/templates', {
    method: 'POST',
    token,
    body: { title, body, kind, sourceDetails },
  });

export interface DeleteTemplateParams extends TokenParams {
  templateId: string;
}

export const deleteTemplate = ({
  token,
  templateId,
}: DeleteTemplateParams): Promise<ApiSuccessResponse<MessageTemplate>> =>
  apiFetch(`/templates/${templateId}`, { method: 'DELETE', token });

/**
 * Starred messages: one user's own saved replies.
 *
 * Note there is no userId anywhere in this surface. The server takes the owner from the token
 * and never from the request, so there is no shape in which this client can ask for somebody
 * else's saved messages - see starred-message.controller.ts.
 */
export interface ListStarredMessagesParams extends TokenParams {
  /** Free text over title and body. The server escapes it before it becomes a RegExp. */
  search?: string;
}

export const listStarredMessages = ({
  token,
  search,
}: ListStarredMessagesParams = {}): Promise<ApiSuccessResponse<StarredMessage[]>> =>
  apiFetch(`/starred-messages${buildQuery({ search })}`, { token });

export interface CreateStarredMessageParams extends TokenParams {
  title: string;
  body: string;
  /** Set when starring an existing bubble; omitted when typing a new one. */
  sourceMessageId?: string;
  sourceConversationId?: string;
}

export const createStarredMessage = ({
  token,
  title,
  body,
  sourceMessageId,
  sourceConversationId,
}: CreateStarredMessageParams): Promise<ApiSuccessResponse<StarredMessage>> =>
  apiFetch('/starred-messages', {
    method: 'POST',
    token,
    body: { title, body, sourceMessageId, sourceConversationId },
  });

export interface UpdateStarredMessageParams extends TokenParams {
  starredMessageId: string;
  title?: string;
  body?: string;
}

export const updateStarredMessage = ({
  token,
  starredMessageId,
  title,
  body,
}: UpdateStarredMessageParams): Promise<ApiSuccessResponse<StarredMessage>> =>
  apiFetch(`/starred-messages/${starredMessageId}`, {
    method: 'PATCH',
    token,
    body: { title, body },
  });

export interface DeleteStarredMessageParams extends TokenParams {
  starredMessageId: string;
}

export const deleteStarredMessage = ({
  token,
  starredMessageId,
}: DeleteStarredMessageParams): Promise<ApiSuccessResponse<StarredMessage>> =>
  apiFetch(`/starred-messages/${starredMessageId}`, { method: 'DELETE', token });

export interface DeviceReminderPayload {
  id: string;
  version: number;
  /** Already carries the lead's name: "Rahul: Call back about the album". */
  title: string;
  leadName?: string | null;
  leadId?: string | null;
  dueAt: string;
  timezone: string | null;
  status: string;
  conversationId: string | null;
  schedulable: boolean;
}

export interface SyncRemindersResponse {
  pushManaged?: boolean;
  reminders: DeviceReminderPayload[];
  syncedAt: string;
}

export interface SyncRemindersParams extends TokenParams {
  /** The `syncedAt` from the previous sync, for an incremental pull. */
  since?: string | null;
  /** Reminder ids this device currently has armed locally. */
  pushToken?: string;
  acknowledgedIds?: string[];
}

/**
 * Pulls this owner's reminders so the device can arm local alarms.
 *
 * POST rather than GET because the acknowledged ids are a write - they stamp when the handset
 * last took delivery. Nothing identifying the owner is sent; the server reads that from the
 * session, so one device can never pull another owner's reminders.
 */
export const syncReminders = ({
  token,
  since = null,
  pushToken,
  acknowledgedIds = [],
}: SyncRemindersParams = {}): Promise<ApiSuccessResponse<SyncRemindersResponse>> =>
  apiFetch('/follow-ups/sync', {
    method: 'POST',
    token,
    body: { since: since ?? undefined, acknowledgedIds, ...(pushToken ? { pushToken } : {}) },
  });

export interface CreatePersonalReminderParams extends TokenParams {
  title: string;
  dueAt: string;
  timezone?: string;
}

/** A reminder about nothing in particular - no lead, no conversation. */
export interface ListOrganizationTasksParams extends TokenParams {
  scope: TaskScope;
  status?: TaskStatusFilter | null;
  search?: string | null;
  dueFrom?: string | null;
  dueTo?: string | null;
  limit?: number;
  skip?: number;
}

export interface OrganizationTasksMeta {
  scope: TaskScope;
  limit: number;
  skip: number;
  count: number;
  /** Rows matching AFTER the status chip - what pagination counts against. */
  matched: number;
  counts: TaskCounts;
}

/**
 * The centralised Tasks screen.
 *
 * ONE REQUEST FOR THE LIST AND THE COUNTS. They describe the same dataset, and fetching them
 * separately is how a chip ends up reporting a number the list below it contradicts.
 *
 * `scope: 'team'` is REFUSED server-side (403) without conversations.read_all. The UI hides the
 * tab too, but that is a courtesy - the gate is in followup.service.ts.
 */
export const listOrganizationTasks = ({
  token,
  scope,
  status,
  search,
  dueFrom,
  dueTo,
  limit,
  skip,
}: ListOrganizationTasksParams): Promise<ApiSuccessResponse<TaskListItem[]>> =>
  apiFetch(
    `/follow-ups/tasks${buildQuery({
      scope,
      status: status ?? undefined,
      // Omitted rather than sent empty: the server reads an absent term as "do not filter",
      // which is a different request from searching for the empty string.
      search: search?.trim() ? search.trim() : undefined,
      dueFrom: dueFrom ?? undefined,
      dueTo: dueTo ?? undefined,
      limit,
      skip,
    })}`,
    { token },
  );

export const createPersonalReminder = ({
  token,
  title,
  dueAt,
  timezone,
}: CreatePersonalReminderParams): Promise<ApiSuccessResponse<FollowUpTask>> =>
  apiFetch('/follow-ups', { method: 'POST', token, body: { title, dueAt, timezone } });

export interface RescheduleFollowUpParams extends TokenParams {
  taskId: string;
  dueAt: string;
  /** The zone the new time was chosen in, so the list shows what the owner actually typed. */
  timezone?: string;
}

/**
 * Moves a reminder. Goes through its own endpoint rather than a status patch because the
 * server has to clear the delivery stamp and bump the version too - otherwise the reminder
 * never fires again and the handset keeps the alarm it armed for the old time.
 */
export const rescheduleFollowUp = ({
  token,
  taskId,
  dueAt,
  timezone,
}: RescheduleFollowUpParams): Promise<ApiSuccessResponse<FollowUpTask>> =>
  apiFetch(`/follow-ups/${taskId}/reschedule`, {
    method: 'PATCH',
    token,
    body: { dueAt, timezone },
  });

/**
 * Analytics. Every endpoint takes the SAME query shape, so a drill-down can hand the inbox
 * the exact filters a card was computed under and get a matching list back.
 */
const analyticsQuery = (query: AnalyticsQuery = {}): Record<string, string> =>
  Object.fromEntries(
    Object.entries(query).filter(([, value]) => value !== undefined && value !== ''),
  ) as Record<string, string>;

export const getAnalyticsOverview = ({
  token,
  query,
}: TokenParams & { query?: AnalyticsQuery } = {}): Promise<ApiSuccessResponse<AnalyticsOverview>> =>
  apiFetch(`/analytics/overview${buildQuery(analyticsQuery(query))}`, { token });

export const getAnalyticsTrends = ({
  token,
  query,
}: TokenParams & { query?: AnalyticsQuery } = {}): Promise<ApiSuccessResponse<AnalyticsTrends>> =>
  apiFetch(`/analytics/trends${buildQuery(analyticsQuery(query))}`, { token });

export const getAnalyticsAiPerformance = ({
  token,
  query,
}: TokenParams & { query?: AnalyticsQuery } = {}): Promise<
  ApiSuccessResponse<AnalyticsAiPerformance>
> => apiFetch(`/analytics/ai-performance${buildQuery(analyticsQuery(query))}`, { token });

export const getAnalyticsBreakdowns = ({
  token,
  query,
}: TokenParams & { query?: AnalyticsQuery } = {}): Promise<
  ApiSuccessResponse<AnalyticsBreakdowns>
> => apiFetch(`/analytics/breakdowns${buildQuery(analyticsQuery(query))}`, { token });

/**
 * The reminders overview. `limit` caps only the next-reminders preview - the counts beside it
 * are the full outstanding totals and are not affected by it.
 */
export const getAnalyticsReminders = ({
  token,
  query,
  limit = 5,
}: TokenParams & { query?: AnalyticsQuery; limit?: number } = {}): Promise<
  ApiSuccessResponse<AnalyticsReminders>
> =>
  apiFetch(`/analytics/reminders${buildQuery({ ...analyticsQuery(query), limit })}`, {
    token,
  });

export const getAnalyticsAttention = ({
  token,
  query,
  limit = 25,
  skip = 0,
}: TokenParams & { query?: AnalyticsQuery; limit?: number; skip?: number } = {}): Promise<
  ApiSuccessResponse<AnalyticsAttentionList>
> =>
  apiFetch(`/analytics/attention${buildQuery({ ...analyticsQuery(query), limit, skip })}`, {
    token,
  });

/** The attention list as CSV. Same filters, same permissions, streamed as a Blob. */
export const downloadAttentionCsv = ({
  token,
  query,
}: TokenParams & { query?: AnalyticsQuery } = {}): Promise<Blob> =>
  apiFetchBlob(`/analytics/attention.csv${buildQuery(analyticsQuery(query))}`, { token });

export interface SalesReport {
  leads: number;
  paidLeads: number;
  collected: string;
  unlinkedCollections: string;
  sources: Array<{
    sourceId: string | null;
    sourceName: string;
    leads: number;
    paidLeads: number;
    collected: string;
  }>;
  stages: Array<{ stage: string; label: string; openLeads: number; stalledLeads: number }>;
}

export const getSalesReport = ({
  token, query,
}: TokenParams & { query: AnalyticsQuery }): Promise<ApiSuccessResponse<SalesReport>> =>
  apiFetch(`/analytics/sales${buildQuery(analyticsQuery(query))}`, { token });

// ---------------------------------------------------------------------------
// Push notifications.
//
// The handset's FCM token, registered against the signed-in session. The body carries only
// the token and the platform: who owns a device is decided by the server from the session,
// never by the client, so there is nothing here to get wrong.
// ---------------------------------------------------------------------------
export interface RegisterPushDeviceParams {
  token?: string | null;
  deviceToken: string;
  platform?: 'android' | 'ios' | 'web';
}

export const registerPushDevice = ({
  token,
  deviceToken,
  platform = 'android',
}: RegisterPushDeviceParams): Promise<ApiSuccessResponse<{ registered: boolean }>> =>
  apiFetch('/push/devices', {
    method: 'POST',
    token,
    body: { token: deviceToken, platform },
  });

/** Sign-out, or the owner removing this handset. Scoped server-side to the caller. */
export const removePushDevice = ({
  token,
  deviceToken,
}: {
  token?: string | null;
  deviceToken: string;
}): Promise<ApiSuccessResponse<{ removed: boolean }>> =>
  apiFetch('/push/devices', {
    method: 'DELETE',
    token,
    body: { token: deviceToken },
  });

// ---------------------------------------------------------------------------------------
// Google Calendar Two-Way Integration & Reminders
// ---------------------------------------------------------------------------------------

export interface GoogleCalendarConnectionInfo {
  id: string;
  organizationId: string;
  userId: string;
  accountEmail: string;
  status: string;
  scopes: string[];
  lastSyncAt: string | null;
  lastSyncError: string | null;
  defaultReminderMinutes: number;
  customReminderMinutes: number;
  ownerAlarmEnabled: boolean;
  ownerNotificationEnabled: boolean;
}

export interface GoogleCalendarItem {
  id: string;
  connectionId: string;
  calendarId: string;
  summary: string;
  description: string;
  timeZone: string;
  isPrimary: boolean;
  syncEnabled: boolean;
  lastSyncedAt: string | null;
}

export interface GoogleCalendarStatusResponse {
  connected: boolean;
  connection: GoogleCalendarConnectionInfo | null;
  calendars: GoogleCalendarItem[];
  uncertainCount: number;
  /** Whether Meet transcripts can be imported. Missing from servers older than the feature. */
  meetTranscripts?: 'off' | 'not_connected' | 'permission_missing' | 'ready';
}

export interface UncertainEventItem {
  id: string;
  googleCalendarId: string;
  googleEventId: string;
  summary: string;
  description: string;
  startTime: string;
  endTime: string;
  classification: string;
  classificationReason: string;
  matchMethod: string;
  matchConfidence: number;
  candidateContacts: Array<{
    conversationId: string;
    contactId: string | null;
    displayName: string;
    leadId?: string;
    confidence: number;
    reason: string;
  }>;
  reviewStatus: string;
}

export const getGoogleCalendarStatus = ({
  token,
}: {
  token?: string | null;
}): Promise<ApiSuccessResponse<GoogleCalendarStatusResponse>> =>
  apiFetch('/integrations/google-calendar/status', { token });

export const getGoogleCalendarAuthUrl = ({
  token,
}: {
  token?: string | null;
}): Promise<ApiSuccessResponse<{ authUrl: string }>> =>
  apiFetch('/integrations/google-calendar/auth-url', { token });

export const listGoogleCalendars = ({
  token,
}: {
  token?: string | null;
}): Promise<ApiSuccessResponse<{ calendars: GoogleCalendarItem[] }>> =>
  apiFetch('/integrations/google-calendar/calendars', { token });

export const updateGoogleCalendars = ({
  token,
  calendars,
  defaultReminderMinutes,
  customReminderMinutes,
  ownerAlarmEnabled,
  ownerNotificationEnabled,
}: {
  token?: string | null;
  calendars: Array<{ calendarId: string; syncEnabled: boolean }>;
  defaultReminderMinutes?: number;
  customReminderMinutes?: number;
  ownerAlarmEnabled?: boolean;
  ownerNotificationEnabled?: boolean;
}): Promise<ApiSuccessResponse<{ success: boolean; stats: Record<string, number> }>> =>
  apiFetch('/integrations/google-calendar/calendars', {
    method: 'POST',
    token,
    body: {
      calendars,
      defaultReminderMinutes,
      customReminderMinutes,
      ownerAlarmEnabled,
      ownerNotificationEnabled,
    },
  });

export const syncGoogleCalendarNow = ({
  token,
}: {
  token?: string | null;
}): Promise<ApiSuccessResponse<{ success: boolean; stats: Record<string, number> }>> =>
  apiFetch('/integrations/google-calendar/sync-now', {
    method: 'POST',
    token,
  });

export const disconnectGoogleCalendar = ({
  token,
}: {
  token?: string | null;
}): Promise<ApiSuccessResponse<{ success: boolean }>> =>
  apiFetch('/integrations/google-calendar/disconnect', {
    method: 'POST',
    token,
  });

export const listUncertainEvents = ({
  token,
}: {
  token?: string | null;
}): Promise<ApiSuccessResponse<{ events: UncertainEventItem[] }>> =>
  apiFetch('/integrations/google-calendar/uncertain-events', { token });

export const confirmUncertainEvent = ({
  token,
  eventSyncId,
  classification,
  conversationId,
  contactId,
}: {
  token?: string | null;
  eventSyncId: string;
  classification: string;
  conversationId?: string | null;
  contactId?: string | null;
}): Promise<ApiSuccessResponse<{ success: boolean; event: UncertainEventItem }>> =>
  apiFetch(`/integrations/google-calendar/events/${eventSyncId}/confirm`, {
    method: 'POST',
    token,
    body: { classification, conversationId, contactId },
  });

/* ---------------------------------------------------------------------------------------------
 * The CRM assistant.
 *
 * Read-only throughout: these call the assistant's own endpoints, which answer questions using
 * the same permission-checked tools the rest of the UI uses. The only thing any of them mutates
 * is the caller's own assistant thread.
 * ------------------------------------------------------------------------------------------- */

export interface AssistantStep {
  tool: string;
  arguments?: Record<string, unknown>;
  ok: boolean;
  error?: string | null;
  resultSummary?: string;
}

export interface AssistantAnswer {
  threadId: string;
  answer: string;
  steps: AssistantStep[];
  stoppedEarly: boolean;
  usedHistory: boolean;
}

export interface AssistantThreadSummary {
  id: string;
  title: string;
  createdAt: string | null;
  updatedAt: string | null;
  messageCount: number;
}

export interface AssistantTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AssistantThreadDetail extends AssistantThreadSummary {
  turns: AssistantTurn[];
}

export interface AssistantCapabilities {
  tools: { name: string; description: string }[];
  maxSteps: number;
  readOnly: boolean;
}

export const getAssistantCapabilities = ({
  token,
}: TokenParams = {}): Promise<ApiSuccessResponse<AssistantCapabilities>> =>
  apiFetch('/assistant/tools', { token });

export const listAssistantThreads = ({
  token,
}: TokenParams = {}): Promise<ApiSuccessResponse<AssistantThreadSummary[]>> =>
  apiFetch('/assistant/threads', { token });

export const getAssistantThread = ({
  token,
  threadId,
}: TokenParams & { threadId: string }): Promise<ApiSuccessResponse<AssistantThreadDetail>> =>
  apiFetch(`/assistant/threads/${threadId}`, { token });

export const deleteAssistantThread = ({
  token,
  threadId,
}: TokenParams & { threadId: string }): Promise<ApiSuccessResponse<{ deleted: boolean }>> =>
  apiFetch(`/assistant/threads/${threadId}`, { method: 'DELETE', token });

export const askAssistant = ({
  token,
  question,
  threadId,
  useHistory = true,
}: TokenParams & {
  question: string;
  threadId?: string | null;
  useHistory?: boolean;
}): Promise<ApiSuccessResponse<AssistantAnswer>> =>
  apiFetch('/assistant/ask', {
    method: 'POST',
    token,
    body: { question, threadId: threadId ?? null, useHistory },
  });

// Workspace lifecycle uses the same API client and session as the CRM.
export interface RegistrationParams extends LoginParams {
  organizationName: string;
  name: string;
  inviteCode?: string;
}
export const registerWorkspace = (body: RegistrationParams): Promise<AuthResponse> =>
  apiFetch('/auth/register', { method: 'POST', body });
export const getSignupOptions = (): Promise<ApiSuccessResponse<{ enabled: boolean; inviteRequired: boolean; googleClientId?: string }>> =>
  apiFetch('/auth/signup-options');
export type WorkspacePlanName = 'basic' | 'mid' | 'max';
export interface AvailablePlan {
  key: WorkspacePlanName;
  name: string;
  tagline: string;
  prices: { monthlyPaise?: number | null; yearlyPaise?: number | null };
  limits: { users?: number; whatsappAccounts?: number; aiRequests?: number };
  features: string[];
}
export type WorkspacePlanInterval = 'monthly' | 'yearly';
export interface WorkspaceDetails {
  id: string;
  name: string;
  slug: string;
  plan: string;
  planName?: string;
  availablePlans?: AvailablePlan[];
  features?: string[];
  billingStatus: string;
  subscription?: {
    interval: WorkspacePlanInterval;
    amount: string;
    paidUntil: string;
    aiRequestsUsed: number;
    aiRequestsLimit: number;
    usageMonth: string;
  } | null;
  planRequest?: { plan: WorkspacePlanName; interval: WorkspacePlanInterval } | null;
  salesSetup?: { template: 'banquet'; appliedAt: string } | null;
  limits: { users: number; whatsappAccounts: number } | null;
  usage: { users: number; whatsappAccounts: number };
  profile: { industry?: string; timezone?: string };
  onboarding: { businessProfile: boolean; whatsappConnected: boolean; knowledgeAdded: boolean };
}
export const getWorkspace = ({ token }: { token: string | null }): Promise<ApiSuccessResponse<WorkspaceDetails>> =>
  apiFetch('/workspace', { token });
export const updateWorkspace = ({ token, ...body }: {
  token: string | null; name: string; industry: string; timezone: string;
}): Promise<ApiSuccessResponse<WorkspaceDetails>> => apiFetch('/workspace', { method: 'PATCH', token, body });

export const requestWorkspacePlan = ({
  token, plan, interval,
}: TokenParams & { plan: WorkspacePlanName; interval: WorkspacePlanInterval }): Promise<ApiSuccessResponse<WorkspaceDetails>> =>
  apiFetch('/workspace/plan-request', { token, method: 'PUT', body: { plan, interval } });

export const installBanquetSetup = ({ token }: TokenParams): Promise<ApiSuccessResponse<WorkspaceDetails>> =>
  apiFetch('/workspace/sales-setup/banquet', { token, method: 'POST' });

export interface WorkspaceOperationsData {
  report: {
    month: string;
    timeZone: string;
    newLeads: number;
    automatedMessagesSent: number;
    automatedMessagesFailed: number;
    conversionEventsFailed: number;
    collected: string | null;
  };
  attentionAccounts: Array<{ channel: 'WhatsApp' | 'Instagram'; name: string; status: string }>;
}

export const getWorkspaceOperations = ({
  token, month,
}: TokenParams & { month?: string }): Promise<ApiSuccessResponse<WorkspaceOperationsData>> =>
  apiFetch(`/workspace/operations${buildQuery({ month: month || undefined })}`, { token });

export const downloadWorkspaceReport = ({ token, month }: TokenParams & { month: string }): Promise<Blob> =>
  apiFetchBlob(`/workspace/operations/report.csv${buildQuery({ month })}`, { token });
