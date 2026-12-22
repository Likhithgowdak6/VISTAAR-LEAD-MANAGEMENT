/** Thin re-exports and aliases over shared DTOs for component-local imports. */

import type { AuthContextValue, AuthUser } from '../auth/AuthContext';
import type { MergedStage } from '../lib/stages';
import type {
  AccountRemoval,
  ActivityLog,
  AiBrainApproval,
  AiBrainOutcome,
  AiBrainProposalContent,
  AiBrainRenderedProposal,
  AiKnowledge,
  AiMessageDelivery,
  AiMode,
  CallOutcome,
  CallRecord,
  CallStatus,
  Conversation,
  ConversationAiStatus,
  ConversationAiSummary,
  ConversationDetail,
  FollowUpTask,
  LeadSource,
  LeadSubmission,
  Message,
  MessageType,
  MetaConnectionTest,
  MetaLeadFormSummary,
  MetaPageSummary,
  Note,
  OrganizationSettings,
  SendableAccount,
  Stage,
  Tag,
  TaskCounts,
  TaskListItem,
  TaskScope,
  TaskStatusFilter,
  User,
  WhatsAppAccount,
} from '../types';

export type {
  AccountRemoval,
  ActivityLog,
  AiBrainApproval,
  AiBrainOutcome,
  AiBrainProposalContent,
  AiBrainRenderedProposal,
  AiKnowledge,
  AiMessageDelivery,
  AiMode,
  CallOutcome,
  CallRecord,
  CallStatus,
  Conversation,
  ConversationAiStatus,
  ConversationAiSummary,
  ConversationDetail,
  FollowUpTask,
  LeadSource,
  LeadSubmission,
  Message,
  MessageType,
  MetaConnectionTest,
  MetaLeadFormSummary,
  MetaPageSummary,
  Note,
  OrganizationSettings,
  SendableAccount,
  Stage,
  Tag,
  TaskCounts,
  TaskListItem,
  TaskScope,
  TaskStatusFilter,
  User,
  WhatsAppAccount,
};

export type { AuthUser };

export type ActivityEntry = ActivityLog;
export type TeamMember = User;
export type CustomStage = Stage;
/** Inbox / lead-panel view of a conversation — full DTO fields are optional for fixtures. */
export type ConversationSummary = Pick<
  Conversation,
  'id' | 'displayName' | 'leadId' | 'stage' | 'tags' | 'assignedTo'
> &
  Partial<
    Pick<
      Conversation,
      // Partial, not required: the field is absent on every customer thread and is never
      // backfilled, so a required `kind` would make the type a lie about existing data.
      | 'kind'
      // Same reasoning: a build talking to a server that predates channels gets rows without
      // one, and ChannelBadge renders nothing for undefined - which reads as WhatsApp, which is
      // what such a thread is.
      | 'channel'
      | 'lastMessageAt'
      | 'lastMessagePreview'
      | 'unreadCount'
      | 'status'
      | 'aiAutomationEnabled'
      | 'nurtureEnabled'
      | 'aiAutomationPausedReason'
      | 'optedOutAt'
      | 'eventDate'
      | 'aiCategory'
      | 'aiFacts'
      | 'leadScore'
      | 'leadScoreBand'
      | 'leadTemperature'
      | 'leadScoreSignals'
    >
  >;
export type StageOption = MergedStage;

export type AuthValue = AuthContextValue;
export type AuthedRequest = AuthContextValue['authedRequest'];

export type RealtimeEvent = {
  conversationId?: string;
  type?: string;
};

export type RealtimeValue = {
  subscribe: (handler: (event: RealtimeEvent) => void) => () => void;
};

export const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error ? error.message : fallback;
