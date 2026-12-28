/**
 * Says, where the reply is typed, that the AI is no longer answering this chat, why, and how to
 * bring it back. The same facts live in the lead panel, but that is closed on a phone and easily
 * missed on a desktop, so a chat could sit unanswered with both sides expecting the other to act.
 *
 * Shown only for a pause that carries a reason. Automation that was simply never switched on is
 * the workspace's choice, not something that happened to this chat. A lead who asked to stop is
 * never offered here: the server's opt-out is theirs to lift, not ours.
 */
import { useState } from 'react';

import { scheduleStaffResume, setAiAutomation } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Icon } from '../../crm/ui/icons';
import { Button } from '../../crm/ui/primitives';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import { type AuthValue, type ConversationSummary, errorMessage } from '../types';

/** Written by the server's loop guard (backend/src/modules/ai-brain/loop-guard.ts). */
const ENDLESS_CHAT_PREFIX = 'Stopped to avoid an endless chat: ';

type Props = {
  conversation: Pick<ConversationSummary, 'id' | 'kind' | 'aiAutomationEnabled' | 'aiAutomationPausedReason' | 'optedOutAt'> & { staffResumeAt?: string | null };
  onResumed: () => void;
};

const AiStoppedNotice = ({ conversation, onResumed }: Props) => {
  const { authedRequest, permissions } = useAuth() as AuthValue;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reason = conversation.aiAutomationPausedReason;
  if (conversation.aiAutomationEnabled !== false || !reason || conversation.optedOutAt || conversation.kind === 'owner_assistant') {
    return null;
  }

  const takeover = reason.startsWith('You replied here');
  const endlessChat = reason.startsWith(ENDLESS_CHAT_PREFIX);
  const detail = endlessChat ? reason.slice(ENDLESS_CHAT_PREFIX.length) : reason;

  const schedule = async (duration: string) => {
    setBusy(true);
    setError(null);
    try {
      await authedRequest((token) => scheduleStaffResume({ token, conversationId: conversation.id, duration }));
      onResumed();
    } catch (failure) {
      setError(errorMessage(failure, 'Unable to schedule AI resume.'));
    } finally {
      setBusy(false);
    }
  };

  const resume = async () => {
    setBusy(true);
    setError(null);
    try {
      await authedRequest((token) => setAiAutomation({ token, conversationId: conversation.id, enabled: true }));
      onResumed();
    } catch (resumeError: unknown) {
      setError(errorMessage(resumeError, 'Unable to turn the AI back on.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="AI replies stopped" className="crm flex shrink-0 items-start gap-3 border-t border-line bg-caution-soft px-4 py-2.5 sm:items-center">
      <Icon name="pause" size={16} className="mt-0.5 shrink-0 text-caution sm:mt-0" />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2 sm:flex-row sm:items-center sm:gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-dense font-semibold text-fg">
            {takeover ? 'AI paused — staff takeover' : endlessChat ? 'The AI stopped: this looks like another chatbot' : 'The AI is not replying in this chat'}
          </p>
          <p className="line-clamp-2 text-meta text-fg-muted" title={detail}>{detail.charAt(0).toUpperCase() + detail.slice(1)}</p>
          {error ? <p role="alert" className="mt-1 text-meta font-medium text-negative">{error}</p> : null}
        </div>
        {hasPermission(permissions, PERMISSIONS.AI_AUTOMATION_MANAGE) ? (
          <div className="flex flex-wrap items-center gap-2">
            {takeover ? (
              <select className="max-w-full rounded-ctl border border-line bg-surface p-2 text-meta text-fg"
                aria-label="Resume AI automatically" disabled={busy} value=""
                onChange={(event) => void schedule(event.target.value)}>
                <option value="" disabled>{conversation.staffResumeAt
                  ? 'Resumes ' + new Date(conversation.staffResumeAt).toLocaleString() : 'Resume manually'}</option>
                <option value="manual">Keep paused</option>
                <option value="15">In 15 minutes</option>
                <option value="30">In 30 minutes</option>
                <option value="60">In 1 hour</option>
                <option value="next">Next weekday at 9 am</option>
              </select>
            ) : null}
            <Button size="sm" variant="secondary" loading={busy} onClick={() => void resume()}>Resume AI</Button>
          </div>
        ) : null}
      </div>
    </section>
  );
};

export default AiStoppedNotice;
