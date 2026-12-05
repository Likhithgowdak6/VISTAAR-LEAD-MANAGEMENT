import { type HydratedDocument } from 'mongoose';

import { AI_DRAFT_OUTCOME_VALUES, type AiDraftOutcome } from '../../constants/ai-draft-outcomes.js';
import { type Permission } from '../../constants/permissions.js';
import { type ObjectIdLike } from '../../types/common.js';
import { type UserDocument } from '../users/user.model.js';
import { loadVisibleConversationForActor } from '../conversations/conversation.service.js';

import { findAiDraftById, updateAiDraftOutcome } from './ai-draft.repository.js';
import { serializeAiDraft, type SerializedAiDraft } from './ai-draft.serializer.js';

export interface RecordDraftOutcomeForActorParams {
  organizationId: ObjectIdLike;
  conversationId: ObjectIdLike;
  draftId: ObjectIdLike;
  outcome: AiDraftOutcome;
  permissions: readonly Permission[];
  actor: Pick<UserDocument, '_id'> | HydratedDocument<UserDocument>;
}

export const recordDraftOutcomeForActor = async ({
  organizationId,
  conversationId,
  draftId,
  outcome,
  permissions,
  actor,
}: RecordDraftOutcomeForActorParams): Promise<SerializedAiDraft | null> => {
  if (!AI_DRAFT_OUTCOME_VALUES.includes(outcome)) {
    throw new Error('AI_DRAFT_INVALID_OUTCOME');
  }

  await loadVisibleConversationForActor({
    organizationId,
    conversationId,
    permissions,
    actorId: actor._id,
  });

  const draft = await findAiDraftById({ draftId, organizationId });

  if (!draft || draft.conversationId.toString() !== conversationId.toString()) {
    throw new Error('AI_DRAFT_NOT_FOUND');
  }

  const updated = await updateAiDraftOutcome({ draftId, organizationId, outcome });

  return serializeAiDraft(updated);
};
