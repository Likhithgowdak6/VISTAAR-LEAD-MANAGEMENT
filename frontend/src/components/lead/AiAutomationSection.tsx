import { useCallback, useEffect, useState } from 'react';

import { checkAiOutcome, getAiApproval, resolveAiApproval, setAiAutomation } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import { useRealtime } from '../../realtime/RealtimeProvider';
import { TAP } from '../../crm/lead-panel/tap';
import { InlineError, SectionHeader, SwitchCheckbox } from '../../crm/lead-panel/ui';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, Pill, Textarea } from '../../crm/ui/primitives';
import AiCostNote from '../ai/AiCostNote';
import RelativeTime from '../RelativeTime';
import {
  type AiBrainApproval,
  type AiBrainOutcome,
  type AuthValue,
  errorMessage,
  type RealtimeEvent,
  type RealtimeValue,
} from '../types';

type Props = {
  conversationId: string;
  aiAutomationEnabled: boolean;
  aiAutomationPausedReason?: string | null;
  /** ISO timestamp of when this lead asked to stop being messaged, or null if they never did. */
  optedOutAt?: string | null;
  onAutomationChange?: () => void;
};

/**
 * The one piece of UI the AI-brain design actually depends on: without somewhere to approve,
 * revise, or skip a drafted reply, automation would stall forever the moment it needs a human
 * (which, by design, is every sales reply and every proposal - only the qualifying question is
 * ever auto-sent). Lives in the lead panel next to assignment/stage/tags.
 */
const AiAutomationSection = ({
  conversationId,
  aiAutomationEnabled,
  aiAutomationPausedReason,
  optedOutAt,
  onAutomationChange,
}: Props) => {
  const { authedRequest, permissions } = useAuth() as AuthValue;
  const { subscribe } = useRealtime() as RealtimeValue;
  const canManage = hasPermission(permissions, PERMISSIONS.AI_AUTOMATION_MANAGE);
  const canResolve = hasPermission(permissions, PERMISSIONS.MESSAGES_SEND);

  /**
   * A lead who asked to stop is not a paused conversation someone forgot to resume - it is a
   * decision the lead made, and the ordinary toggle must never quietly undo it. So the toggle is
   * not rendered at all here: turning automation back on for this number is deliberately not
   * something this panel offers, and the banner below says so in as many words. A human can
   * still type to them in the composer, which is the one contact they did not opt out of.
   */
  const optedOut = Boolean(optedOutAt);

  const [enabled, setEnabled] = useState(aiAutomationEnabled);
  const [pausedReason, setPausedReason] = useState(aiAutomationPausedReason ?? null);
  const [lastStatus, setLastStatus] = useState({ enabled: aiAutomationEnabled, reason: aiAutomationPausedReason });
  if (lastStatus.enabled !== aiAutomationEnabled || lastStatus.reason !== aiAutomationPausedReason) {
    setLastStatus({ enabled: aiAutomationEnabled, reason: aiAutomationPausedReason });
    setEnabled(aiAutomationEnabled);
    setPausedReason(aiAutomationPausedReason ?? null);
  }
  const [toggling, setToggling] = useState(false);
  const [approval, setApproval] = useState<AiBrainApproval | null>(null);
  const [instruction, setInstruction] = useState('');
  const [showInstruction, setShowInstruction] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checkingOutcome, setCheckingOutcome] = useState(false);
  const [lastOutcome, setLastOutcome] = useState<AiBrainOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadApproval = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => getAiApproval({ token, conversationId }));
      setApproval(payload?.data ?? null);
    } catch {
      // Non-fatal - the review card just doesn't appear until the next refresh.
    }
  }, [authedRequest, conversationId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadApproval();
  }, [loadApproval]);

  // The backend pings realtime with reason "ai_pending" whenever a new draft opens or an
  // escalation pauses automation - refetch this conversation's approval on any such event.
  useEffect(
    () =>
      subscribe((event: RealtimeEvent) => {
        if (event?.conversationId === conversationId) {
          loadApproval();
        }
      }),
    [subscribe, conversationId, loadApproval],
  );

  const handleToggle = async () => {
    const next = !enabled;
    setToggling(true);
    setError(null);

    try {
      const payload = await authedRequest((token) =>
        setAiAutomation({ token, conversationId, enabled: next }),
      );
      const resolvedEnabled = payload?.data?.aiAutomationEnabled ?? next;
      setEnabled(resolvedEnabled);
      setPausedReason(payload?.data?.aiAutomationPausedReason ?? null);
      onAutomationChange?.();
    } catch (toggleError: unknown) {
      setError(errorMessage(toggleError, 'Unable to change AI automation.'));
    } finally {
      setToggling(false);
    }
  };

  const handleResolve = async (verdict: 'approve' | 'edit' | 'skip') => {
    setBusy(true);
    setError(null);

    try {
      const payload = await authedRequest((token) =>
        resolveAiApproval({
          token,
          conversationId,
          verdict,
          instruction: verdict === 'edit' ? instruction : undefined,
        }),
      );
      const nextApproval = payload?.data?.approval ?? null;
      setApproval(nextApproval && nextApproval.status === 'pending' ? nextApproval : null);
      setShowInstruction(false);
      setInstruction('');
      onAutomationChange?.();
    } catch (resolveError: unknown) {
      setError(errorMessage(resolveError, 'Unable to update the AI draft.'));
    } finally {
      setBusy(false);
    }
  };

  const handleCheckOutcome = async () => {
    setCheckingOutcome(true);
    setError(null);

    try {
      const payload = await authedRequest((token) => checkAiOutcome({ token, conversationId }));
      setLastOutcome(payload?.data ?? null);
      await loadApproval();
      onAutomationChange?.();
    } catch (outcomeError: unknown) {
      setError(errorMessage(outcomeError, 'Unable to check the outcome right now.'));
    } finally {
      setCheckingOutcome(false);
    }
  };

  return (
    <div>
      <SectionHeader
        title="AI assistant"
        actions={
          optedOut ? (
            <Pill tone="negative" icon="xCircle">Off — opted out</Pill>
          ) : canManage ? (
            <SwitchCheckbox checked={enabled} disabled={toggling} onChange={handleToggle} label="Auto-qualify" />
          ) : (
            <span className="text-meta font-medium text-fg-muted">{enabled ? 'On' : 'Off'}</span>
          )
        }
      />

      <p className="text-meta text-fg-subtle">
        Auto-sends greetings and qualifying questions only. Every sales reply and proposal still
        needs your approval below.
      </p>

      {optedOut ? (
        <div className="mt-2.5 rounded-card bg-negative-soft px-3 py-2.5">
          <p className="flex items-center gap-1.5 text-dense font-semibold text-negative">
            <Icon name="xCircle" size={14} className="shrink-0" />
            This lead asked to stop
          </p>
          <p className="mt-1 text-meta text-fg">
            They opted out{' '}
            {optedOutAt ? <RelativeTime value={optedOutAt} /> : null}. No automated message —
            qualifying question, follow-up or nudge — will ever go to them again, and this cannot
            be switched back on here.
          </p>
          <p className="mt-1 text-meta text-fg-muted">
            You can still reply to them yourself in the message box.
          </p>
        </div>
      ) : pausedReason ? (
        <p className="mt-2 flex items-start gap-1.5 text-meta text-caution">
          <Icon name="pause" size={13} className="mt-[2px] shrink-0" />
          <span>Paused: {pausedReason}</span>
        </p>
      ) : null}

      {approval ? (
        <div className="mt-3 rounded-card border border-line bg-surface-sunken p-3">
          <p className="flex items-center gap-1.5 text-meta font-semibold text-ai">
            <Icon name="sparkles" size={13} className="shrink-0" />
            AI drafted a reply — needs review
          </p>
          <p className="mt-1.5 whitespace-pre-wrap text-dense text-fg">{approval.draft}</p>

          {canResolve ? (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              <Button
                variant="primary"
                size="sm"
                icon="send"
                onClick={() => handleResolve('approve')}
                disabled={busy}
                className={TAP}
              >
                Approve &amp; send
              </Button>
              <Button
                variant="secondary"
                size="sm"
                icon="pencil"
                onClick={() => setShowInstruction((open) => !open)}
                disabled={busy}
                aria-expanded={showInstruction}
                className={TAP}
              >
                Ask AI to revise
              </Button>
              <Button variant="ghost" size="sm" onClick={() => handleResolve('skip')} disabled={busy} className={TAP}>
                Skip
              </Button>
            </div>
          ) : (
            <p className="mt-2 text-meta text-fg-subtle">
              You need message-sending permission to act on this.
            </p>
          )}

          {showInstruction ? (
            <div className="mt-2.5 space-y-1.5">
              <Textarea
                aria-label="Instruction for the AI"
                value={instruction}
                onChange={(event) => setInstruction(event.target.value)}
                placeholder="e.g. mention the festive discount"
                rows={2}
                className="min-h-16 resize-none"
              />
              <Button
                variant="primary"
                size="sm"
                onClick={() => handleResolve('edit')}
                disabled={busy || instruction.trim() === ''}
                className={TAP}
              >
                Send instruction
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {canManage ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-2">
          <Button
            variant="ghost"
            size="xs"
            icon="sparkles"
            onClick={handleCheckOutcome}
            disabled={checkingOutcome}
            className={cx('-ml-2', TAP)}
          >
            {checkingOutcome ? 'Checking…' : 'Ask AI: won, lost, or still open?'}
          </Button>
          <AiCostNote feature="outcome_check" />
        </div>
      ) : null}

      {lastOutcome ? (
        <p className="mt-1.5 text-meta text-fg-muted">
          AI read this as <span className="font-semibold text-fg">{lastOutcome.decision}</span>
          {lastOutcome.reasoning ? `: ${lastOutcome.reasoning}` : ''}
        </p>
      ) : null}

      {error ? <InlineError alert={false}>{error}</InlineError> : null}
    </div>
  );
};

export default AiAutomationSection;
