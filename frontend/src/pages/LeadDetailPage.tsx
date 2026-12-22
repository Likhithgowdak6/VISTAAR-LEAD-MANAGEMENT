import { useCallback, useEffect, useState } from 'react';

import { changeStage, getConversation, listStages } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import CallDetailDialog from '../components/calls/CallDetailDialog';
import ActivitySection from '../components/lead/ActivitySection';
import AiAutomationSection from '../components/lead/AiAutomationSection';
import AiStatusSection from '../components/lead/AiStatusSection';
import AssignmentControl from '../components/lead/AssignmentControl';
import CallAction from '../components/lead/CallAction';
import DeleteChatSection from '../components/lead/DeleteChatSection';
import FollowUpsSection from '../components/lead/FollowUpsSection';
import LeadFormSection from '../components/lead/LeadFormSection';
import LeadScoreSection from '../components/lead/LeadScoreSection';
import NotesSection from '../components/lead/NotesSection';
import NurtureSection from '../components/lead/NurtureSection';
import RevealPhone from '../components/lead/RevealPhone';
import ServiceSection from '../components/lead/ServiceSection';
import TagsSection from '../components/lead/TagsSection';
import MobileAppBar from '../components/mobile/MobileAppBar';
import { describeStage, endStages, enquiryLine, eventDay, pipelineOrder, relative } from '../crm/leads/model';
import { AiChip, LeadAvatar, ScoreChip, WaitingChip } from '../crm/leads/parts';
import { cx } from '../crm/ui/cx';
import { Icon, type IconName } from '../crm/ui/icons';
import { Button, ErrorState, IconButton, Menu, Skeleton, StageMark } from '../crm/ui/primitives';
import { useEdgeSwipeBack } from '../hooks/useEdgeSwipeBack';
import { useIsMobileViewport } from '../hooks/useMobileBackLayer';
import { hasPermission, PERMISSIONS } from '../lib/permissions';
import { mergeStages } from '../lib/stages';
import {
  type AuthValue,
  type Conversation,
  errorMessage,
  type StageOption,
} from '../components/types';
import { type Contact } from '../types/models';

/**
 * One lead's record: who they are, where they stand, and everything you can do about them.
 *
 * NOTHING ON THIS SCREEN IS GENERATED FOR IT. `summary` is what the CRM has written down about
 * the lead, `lastMessagePreview` is the newest thing said, and LeadFormSection renders the
 * answers they typed into a Meta form. When all of those are empty the screen says so rather
 * than inventing a plausible sentence.
 *
 * THE SECTIONS ARE THE INBOX'S OWN (components/lead/*), not copies: notes, follow-ups, tags, AI
 * automation, nurture, assignment and activity talk to the same endpoints and enforce the same
 * permissions whether the lead is opened here or beside its conversation. Turning the AI on or
 * off here is the same switch with the same server-side rules, not a second path.
 *
 * "Open conversation" hands back to the shell, which opens the inbox on this exact thread - the
 * same call the inbox's own list makes.
 */

interface Props {
  conversationId: string;
  /** Opens the inbox on THIS conversation. Owned by the shell, as every lead open is. */
  onMessage: (conversationId: string) => void;
  onBack: () => void;
  /** Called after the lead's stage or other list-visible fields change, so the list can refresh. */
  onChanged?: (conversation: Conversation) => void;
  onDeleted?: () => void;
}

type Tab = 'overview' | 'notes' | 'ai' | 'activity';
const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: 'overview', label: 'Overview', icon: 'user' },
  { id: 'notes', label: 'Notes & follow-ups', icon: 'note' },
  { id: 'ai', label: 'AI', icon: 'sparkles' },
  { id: 'activity', label: 'Activity', icon: 'history' },
];

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-9 items-center gap-3 py-1">
      <dt className="w-26 shrink-0 text-meta text-fg-subtle">{label}</dt>
      <dd className="min-w-0 flex-1 text-dense text-fg">{children}</dd>
    </div>
  );
}

function Block({ title, children, className }: { title?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cx('px-5 py-4', className)}>
      {title ? <h3 className="mb-2.5 text-meta font-semibold text-fg-muted">{title}</h3> : null}
      {children}
    </section>
  );
}

const LeadDetailPage = ({ conversationId, onMessage, onBack, onChanged, onDeleted }: Props) => {
  const { authedRequest, permissions } = useAuth() as AuthValue;
  const mobile = useIsMobileViewport();
  const canAssign = hasPermission(permissions, PERMISSIONS.CONVERSATIONS_ASSIGN);
  const canDelete = hasPermission(permissions, PERMISSIONS.CONVERSATIONS_DELETE);

  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [contact, setContact] = useState<Contact | null>(null);
  const [stages, setStages] = useState<StageOption[]>(mergeStages());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [activityKey, setActivityKey] = useState(0);
  const [openCallId, setOpenCallId] = useState<string | null>(null);
  const [stageSaving, setStageSaving] = useState(false);
  const [stageError, setStageError] = useState<string | null>(null);
  const bumpActivity = () => setActivityKey((value) => value + 1);

  const { style: swipeStyle, isSwiping } = useEdgeSwipeBack({ onBack, enabled: mobile });

  const load = useCallback(async () => {
    try {
      const [detail, stagePayload] = await Promise.all([
        authedRequest((token) => getConversation({ token, conversationId })),
        authedRequest((token) => listStages({ token })).catch(() => null),
      ]);
      setConversation(detail?.data?.conversation ?? null);
      setContact(detail?.data?.contact ?? null);
      setStages(mergeStages(stagePayload?.data ?? []));
      setError(null);
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Unable to load this lead.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest, conversationId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  /** Refetches after a section changes something the header shows (AI state, tags, score). */
  const refresh = () => { bumpActivity(); void load(); };

  async function moveTo(key: string) {
    if (!conversation || key === conversation.stage || stageSaving) return;
    setStageSaving(true);
    setStageError(null);
    try {
      const response = await authedRequest((token) => changeStage({ token, conversationId: conversation.id, stage: key }));
      if (!response.data) throw new Error('Stage change was not confirmed.');
      setConversation(response.data);
      onChanged?.(response.data);
      bumpActivity();
    } catch (moveError) {
      setStageError(errorMessage(moveError, 'Couldn’t change the stage.'));
    } finally {
      setStageSaving(false);
    }
  }

  const stage = conversation ? describeStage(stages, conversation.stage) : null;
  const stageItems = [...pipelineOrder(stages), ...endStages(stages)].map((option) => ({
    label: option.label,
    swatch: describeStage(stages, option.key).color,
    checked: option.key === conversation?.stage,
    onSelect: () => void moveTo(option.key),
  }));
  const enquiry = conversation ? enquiryLine(conversation) : null;
  const event = eventDay(conversation?.eventDate ?? null);
  const followUp = conversation?.nextFollowUpAt ? new Date(conversation.nextFollowUpAt) : null;

  return (
    <div className={cx('crm flex h-full min-h-0 flex-col bg-surface', isSwiping && 'pointer-events-none select-none')} style={mobile ? swipeStyle : undefined}>
      {mobile ? (
        <MobileAppBar onBack={onBack} backLabel="Back to leads" title={conversation?.displayName ?? 'Lead'} asHeading />
      ) : (
        <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line px-3">
          <span className="flex items-center gap-1.5 pl-1 text-meta text-fg-subtle"><Icon name="users" size={13} /> Lead</span>
          <div className="ml-auto flex items-center gap-0.5">
            {conversation ? <IconButton icon="message" label="Open conversation" size="sm" onClick={() => onMessage(conversation.id)} /> : null}
            <IconButton icon="x" label="Close lead" size="sm" onClick={onBack} />
          </div>
        </div>
      )}

      <div className={cx('min-h-0 flex-1 overflow-y-auto overscroll-contain', mobile && 'm-nav-clearance')}>
        {loading ? (
          <div className="space-y-4 p-5" role="status" aria-label="Loading lead">
            <div className="flex items-center gap-3"><Skeleton className="h-11 w-11 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className="h-4 w-40 rounded" /><Skeleton className="h-3 w-28 rounded" /></div></div>
            <Skeleton className="h-9 w-full rounded-ctl" />
            {[0, 1, 2, 3].map((index) => <Skeleton key={index} className="h-3 rounded" style={{ width: `${80 - index * 12}%` }} />)}
          </div>
        ) : null}

        {error && !loading ? <div className="p-5"><ErrorState message={error} onRetry={() => { setLoading(true); void load(); }} /></div> : null}

        {!loading && !conversation && !error ? (
          <div className="p-8 text-center text-dense text-fg-muted">This lead is no longer here. It may have been deleted.</div>
        ) : null}

        {conversation && stage ? (
          <div className="anim-fade">
            <header className="px-5 pb-4 pt-5">
              <div className="flex items-start gap-3.5">
                <LeadAvatar lead={conversation} size={44} />
                <div className="min-w-0 flex-1 pt-0.5">
                  {!mobile ? <h2 className="truncate text-heading font-semibold tracking-[-0.01em] text-fg">{conversation.displayName || 'Unnamed lead'}</h2> : null}
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-meta text-fg-subtle">
                    <span>{conversation.channel === 'instagram' ? 'Instagram' : 'WhatsApp'}</span>
                    {conversation.createdAt ? <><span aria-hidden="true">·</span><span>Lead since {new Date(conversation.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</span></> : null}
                    {conversation.lastMessageAt ? <><span aria-hidden="true">·</span><span>Last message {relative(conversation.lastMessageAt)?.toLowerCase()}</span></> : null}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <WaitingChip lead={conversation} />
                    <AiChip lead={conversation} />
                    {conversation.needsAttention && conversation.aiResponseStatus !== 'awaiting_ai_reply' ? (
                      <span className="inline-flex items-center gap-1 text-meta font-medium text-caution"><Icon name="alertCircle" size={12} /> Needs attention</span>
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Button variant="primary" size="sm" icon="message" onClick={() => onMessage(conversation.id)}>Open conversation</Button>
                {/* The existing call path, unchanged: dialler handover, call record, outcome prompt.
                    Renders nothing without the permission that also reveals the number. */}
                <CallAction conversationId={conversation.id} contactId={contact?.id ?? null} onCallRecorded={bumpActivity} />
              </div>
            </header>

            <dl className="border-y border-line px-5 py-2">
              <Fact label="Stage">
                <Menu label="Change stage" width={220} items={stageItems}
                  trigger={({ toggle, ref, ...aria }) => (
                    <button ref={ref} type="button" onClick={toggle} {...aria} disabled={stageSaving}
                      className="-mx-1.5 inline-flex max-w-full items-center gap-2 rounded-ctl px-1.5 py-1 hover:bg-surface-hover disabled:opacity-60">
                      <StageMark name={stage.label} index={stage.index} total={stage.total} color={stage.color} />
                      <Icon name="chevronsUpDown" size={13} className="text-fg-subtle" />
                    </button>
                  )} />
                {stageError ? <p role="alert" className="mt-1 text-meta text-negative">{stageError}</p> : null}
              </Fact>
              <Fact label="Intent">
                {conversation.leadScore > 0 ? <ScoreChip lead={conversation} /> : <span className="text-fg-subtle">Not scored yet</span>}
              </Fact>
              <Fact label="Event date">
                {event ? (
                  <span className="tnum">{event.label}{event.distance ? <span className="ml-1.5 text-fg-subtle">{event.distance}</span> : null}{event.past ? <span className="ml-1.5 text-fg-subtle">passed</span> : null}</span>
                ) : <span className="text-fg-subtle">Not given yet</span>}
              </Fact>
              {followUp && !Number.isNaN(followUp.getTime()) ? (
                <Fact label="Next follow-up">
                  <span className="tnum">{followUp.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>
                </Fact>
              ) : null}
              {contact?.id ? (
                <Fact label="Phone"><RevealPhone key={contact.id} contactId={contact.id} /></Fact>
              ) : null}
            </dl>

            <div role="tablist" aria-label="Lead sections" className="no-scrollbar sticky top-0 z-[2] flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line bg-surface px-4">
              {TABS.map((item) => (
                <button key={item.id} type="button" role="tab" id={`lead-tab-${item.id}`} aria-selected={tab === item.id} aria-controls={`lead-panel-${item.id}`}
                  onClick={() => setTab(item.id)}
                  className={cx('relative inline-flex h-10 shrink-0 items-center gap-1.5 px-2 text-dense transition-colors duration-100',
                    tab === item.id ? 'font-medium text-fg' : 'text-fg-muted hover:text-fg')}>
                  <Icon name={item.icon} size={14} className={tab === item.id ? 'text-brand' : 'text-fg-subtle'} />
                  {item.label}
                  {tab === item.id ? <span className="absolute inset-x-1.5 bottom-0 h-[2px] rounded-full bg-brand" aria-hidden="true" /> : null}
                </button>
              ))}
            </div>

            <div role="tabpanel" id={`lead-panel-${tab}`} aria-labelledby={`lead-tab-${tab}`} className="crm-classic-sections divide-y divide-line">
              {tab === 'overview' ? (
                <>
                  <Block title="Enquiry">
                    {/* Stored text, verbatim. Never a generated sentence - see the note at the top. */}
                    <p className={cx('whitespace-pre-wrap text-body leading-relaxed', enquiry ? 'text-fg' : 'italic text-fg-subtle')}>
                      {enquiry ?? 'No enquiry details available'}
                    </p>
                  </Block>
                  <Block><LeadScoreSection leadScore={conversation.leadScore ?? 0} leadScoreBand={conversation.leadScoreBand ?? 'low_intent'} leadScoreSignals={conversation.leadScoreSignals ?? []} /></Block>
                  <Block><TagsSection conversationId={conversation.id} tagIds={conversation.tags} onTagsChange={refresh} /></Block>
                  {/* Renders nothing unless this lead came in through a Meta form. */}
                  <Block className="empty:hidden"><LeadFormSection conversationId={conversation.id} /></Block>
                  {canAssign ? <Block><AssignmentControl conversationId={conversation.id} assignedTo={conversation.assignedTo} onAssignmentChange={refresh} /></Block> : null}
                </>
              ) : tab === 'notes' ? (
                <>
                  <Block><NotesSection conversationId={conversation.id} /></Block>
                  <Block><FollowUpsSection conversationId={conversation.id} onRemindersChanged={refresh} /></Block>
                </>
              ) : tab === 'ai' ? (
                <>
                  <Block><ServiceSection conversationId={conversation.id} aiCategory={conversation.aiCategory ?? null} onCategoryChange={(aiCategory) => {
                    setConversation((current) => current && { ...current, aiCategory });
                    bumpActivity();
                  }} /></Block>
                  <Block><AiStatusSection conversationId={conversation.id} refreshKey={activityKey} /></Block>
                  <Block>
                    <AiAutomationSection conversationId={conversation.id} aiAutomationEnabled={conversation.aiAutomationEnabled ?? false}
                      aiAutomationPausedReason={conversation.aiAutomationPausedReason ?? null} optedOutAt={conversation.optedOutAt ?? null} onAutomationChange={refresh} />
                  </Block>
                  <Block>
                    <NurtureSection conversationId={conversation.id} nurtureEnabled={conversation.nurtureEnabled ?? true} optedOutAt={conversation.optedOutAt ?? null} onNurtureChange={refresh} />
                  </Block>
                </>
              ) : (
                <>
                  <Block><ActivitySection conversationId={conversation.id} refreshKey={activityKey} onOpenCall={setOpenCallId} /></Block>
                  {canDelete ? (
                    <Block><DeleteChatSection conversationId={conversation.id} displayName={conversation.displayName} onDeleted={onDeleted ?? onBack} /></Block>
                  ) : null}
                </>
              )}
            </div>
          </div>
        ) : null}
      </div>
      {openCallId ? <CallDetailDialog callId={openCallId} onClose={() => setOpenCallId(null)} /> : null}
    </div>
  );
};

export default LeadDetailPage;
