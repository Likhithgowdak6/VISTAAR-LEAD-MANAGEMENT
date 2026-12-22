import { type ComponentProps, useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { Disclosure, Pane, PropRow } from '../../crm/lead-panel/ui';
import { IconButton } from '../../crm/ui/primitives';
import { useIsMobileViewport } from '../../hooks/useMobileBackLayer';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import { type AuthValue, type ConversationSummary } from '../types';
import CallDetailDialog from '../calls/CallDetailDialog';
import ActivitySection from './ActivitySection';
import CallAction from './CallAction';
import AiAutomationSection from './AiAutomationSection';
import AiStatusSection from './AiStatusSection';
import NurtureSection from './NurtureSection';
import AssignmentControl from './AssignmentControl';
import DeleteChatSection from './DeleteChatSection';
import EventDateSection from './EventDateSection';
import FollowUpsSection from './FollowUpsSection';
import LeadFormSection from './LeadFormSection';
import LeadScoreSection from './LeadScoreSection';
import NotesSection from './NotesSection';
import RevealPhone from './RevealPhone';
import ServiceSection from './ServiceSection';
import StageControl from './StageControl';
import TagsSection from './TagsSection';

type Props = {
  conversation: ConversationSummary;
  contactId?: string | null;
  onStageChange?: (stage: string) => void;
  onCategoryChange?: (aiCategory: string) => void;
  /** Bubbles up so the inbox can drop the now-hidden thread from its selection. */
  onDeleted?: () => void;
  /**
   * Returns to the messages. Rendered only below xl, which is exactly the range where this
   * panel replaces the thread instead of sitting beside it - and where, until this existed,
   * opening Details hid the only control that could close it again.
   */
  onClose?: () => void;
  /** Named in the mobile header, so the panel says which lead it belongs to. */
  leadName?: string | null;
  /** Re-arms device alarms after a reminder changes. See ConversationView. */
  onRemindersChanged?: () => void;
  /** Device-alarm health, shown in the reminder create form. */
  reminderAlarms?: ComponentProps<typeof FollowUpsSection>['alarms'];
  /** Bumped when a reminder changed outside this panel, so its list refetches. See AppShell. */
  remindersRefreshKey?: number;
};

const LeadPanel = ({
  conversation,
  contactId,
  onStageChange,
  onCategoryChange,
  onDeleted,
  onClose,
  leadName,
  onRemindersChanged,
  reminderAlarms,
  remindersRefreshKey,
}: Props) => {
  const { permissions } = useAuth() as AuthValue;
  // Below xl this panel is the whole screen; above it, a reference column beside the thread.
  const mobile = useIsMobileViewport();
  const canAssign = hasPermission(permissions, PERMISSIONS.CONVERSATIONS_ASSIGN);
  const canDelete = hasPermission(permissions, PERMISSIONS.CONVERSATIONS_DELETE);

  // Bumping this key re-fetches the activity timeline after a mutating action.
  const [activityKey, setActivityKey] = useState(0);
  /** The call whose detail is open, opened from a timeline entry. */
  const [openCallId, setOpenCallId] = useState<string | null>(null);
  const bumpActivity = () => setActivityKey((value) => value + 1);

  const handleStageChange = (stage: string) => {
    onStageChange?.(stage);
    bumpActivity();
  };

  const handleCategoryChange = (aiCategory: string) => {
    onCategoryChange?.(aiCategory);
    bumpActivity();
  };

  // Full width below xl, where it replaces the thread rather than sitting beside it. Above it,
  // 380px that grows with the desktop scale (95 spacing units) only while the viewport has room
  // for it - capped at 28vw like the inbox list - so the thread is not squeezed to pay for it.
  return (
    <aside
      aria-label="Lead details"
      className="flex h-full w-full shrink-0 flex-col bg-canvas xl:w-[clamp(380px,calc(var(--spacing)*95),28vw)] xl:border-l xl:border-line xl:bg-surface"
    >
      {/* xl:hidden, because above xl the thread is still on screen with its own Hide details
          button and a second back control would be noise. Outside the scroll area, so a long
          panel can be closed without scrolling back to the top of it.

          THE TOP INSET IS NOT OPTIONAL. With `viewport-fit=cover` the page paints under the
          status bar, and when this panel is open it IS the whole screen - the thread and its
          app bar are hidden behind it, so this header is the topmost thing drawn. Without the
          inset it sits under the clock, taking the one control that returns to the messages
          with it. */}
      {onClose ? (
        <header className="shrink-0 border-b border-line bg-surface pt-[env(safe-area-inset-top)] xl:hidden">
          <div className="flex h-12 items-center gap-1 px-2">
            <IconButton icon="chevronLeft" label="Back to messages" size="lg" onClick={onClose} />
            {/* The screen's heading, not decoration. When this panel is open on a phone it is the
                whole screen: the thread and the inbox are both behind `display: none`, so their
                headings are out of the accessibility tree and without this one the screen has no
                heading at all. Only rendered below xl - above it the thread's own h2 is still on
                screen and this header does not exist. */}
            {leadName ? (
              <h1 className="min-w-0 flex-1 truncate text-body font-semibold text-fg">{leadName}</h1>
            ) : null}
          </div>
        </header>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {/* THE SAME THIRTEEN SECTIONS, GROUPED ON A PHONE.
            Desktop keeps the flat column - it is a reference panel beside the thread, and
            collapsing it there would add a click to something already visible. On a phone this
            IS the screen, about two thousand pixels of it, so the four things reached for while
            talking to someone stay open at the top and the rest fold away. Nothing is removed
            and no section is rendered differently inside its group. */}
        {mobile ? (
          <div className="flex flex-col gap-3 p-3">
            {/* Open: who they are and what to send them. */}
            <div className="rounded-panel border border-line bg-surface px-4 py-2.5">
              {contactId ? (
                <PropRow label="Phone">
                  <RevealPhone key={contactId} contactId={contactId} />
                </PropRow>
              ) : null}

              {/* Beside the number, because revealing it and ringing it are the same
                  errand. Opens the system dialler - see CallAction.

                  EXACTLY ONE PER BREAKPOINT. This block briefly rendered CallAction twice - a
                  paste that landed above this comment rather than below it - which put two
                  identical Call buttons on every lead on a phone. lead-panel.test.tsx now counts
                  them, at both breakpoints, so a second one cannot come back unnoticed. */}
              <div className="py-1.5 empty:hidden">
                <CallAction
                  conversationId={conversation.id}
                  contactId={contactId ?? null}
                  onCallRecorded={bumpActivity}
                />
              </div>
              <StageControl
                conversationId={conversation.id}
                stage={conversation.stage}
                onStageChange={handleStageChange}
              />
              <EventDateSection eventDate={conversation.eventDate ?? null} />
            </div>

            {/* The template writer moved to the composer - see MessageTemplatesDialog. It belongs
                beside the message you are about to send, not in the reference panel: reaching it
                used to mean leaving the thread, and on a phone that is a whole screen away. */}
            <Disclosure
              title="AI assistant"
              hint={conversation.aiAutomationEnabled ? 'On' : 'Off'}
            >
              <Pane>
                <ServiceSection
                  conversationId={conversation.id}
                  aiCategory={conversation.aiCategory ?? null}
                  onCategoryChange={handleCategoryChange}
                />
              </Pane>
              <Pane>
                <AiStatusSection conversationId={conversation.id} refreshKey={activityKey} />
              </Pane>
              <Pane>
                <AiAutomationSection
                  conversationId={conversation.id}
                  aiAutomationEnabled={conversation.aiAutomationEnabled ?? false}
                  aiAutomationPausedReason={conversation.aiAutomationPausedReason ?? null}
                  optedOutAt={conversation.optedOutAt ?? null}
                  onAutomationChange={bumpActivity}
                />
              </Pane>
              {/* Beside the automation switch because they are the same kind of decision about
                  the same lead - and next to it precisely so the difference is visible: one
                  stops the AI speaking, the other only stops it chasing. */}
              <Pane>
                <NurtureSection
                  conversationId={conversation.id}
                  nurtureEnabled={conversation.nurtureEnabled ?? true}
                  optedOutAt={conversation.optedOutAt ?? null}
                  onNurtureChange={bumpActivity}
                />
              </Pane>
            </Disclosure>

            <Disclosure title="Lead score" hint={`${conversation.leadScore ?? 0}/100`}>
              <Pane>
                <LeadScoreSection
                  leadScore={conversation.leadScore ?? 0}
                  leadScoreBand={conversation.leadScoreBand ?? 'low_intent'}
                  leadScoreSignals={conversation.leadScoreSignals ?? []}
                />
              </Pane>
            </Disclosure>

            <Disclosure title="Enquiry & tags">
              <Pane>
                <LeadFormSection conversationId={conversation.id} />
              </Pane>
              <Pane>
                <TagsSection
                  conversationId={conversation.id}
                  tagIds={conversation.tags}
                  onTagsChange={bumpActivity}
                />
              </Pane>
            </Disclosure>

            <Disclosure title="Notes & follow-ups">
              <Pane>
                <NotesSection conversationId={conversation.id} />
              </Pane>
              <Pane>
                <FollowUpsSection
                  conversationId={conversation.id}
                  onRemindersChanged={onRemindersChanged}
                  refreshKey={remindersRefreshKey}
                  alarms={reminderAlarms}
                />
              </Pane>
            </Disclosure>

            {canAssign ? (
              <Disclosure title="Assignment">
                <Pane className="py-2.5">
                  <AssignmentControl
                    conversationId={conversation.id}
                    assignedTo={conversation.assignedTo}
                    onAssignmentChange={bumpActivity}
                  />
                </Pane>
              </Disclosure>
            ) : null}

            <Disclosure title="Activity">
              <Pane>
                <ActivitySection
                  conversationId={conversation.id}
                  refreshKey={activityKey}
                  onOpenCall={setOpenCallId}
                />
              </Pane>
            </Disclosure>

            {/* Outside the groups and last, so a destructive action is never one tap from a
                header someone opened looking for something else. */}
            {canDelete ? (
              <div className="rounded-panel border border-line bg-surface px-4 py-3.5">
                <DeleteChatSection
                  conversationId={conversation.id}
                  displayName={conversation.displayName}
                  onDeleted={onDeleted}
                />
              </div>
            ) : null}
          </div>
        ) : (
          <div className="divide-y divide-line">
            {/* The lead's properties, as rows: where it stands, who has it, and how to reach them. */}
            <Pane className="py-2.5">
              <StageControl
                conversationId={conversation.id}
                stage={conversation.stage}
                onStageChange={handleStageChange}
              />

              {/* Which playbook is driving this conversation - see ServiceSection on why `unknown` shows. */}
              <ServiceSection
                conversationId={conversation.id}
                aiCategory={conversation.aiCategory ?? null}
                onCategoryChange={handleCategoryChange}
              />

              {/* The template writer moved to the composer - see MessageTemplatesDialog. It belongs
                  beside the message you are about to send rather than in the reference panel.
                  MessageTemplatesSection itself is unchanged and is rendered there. */}
              {canAssign ? (
                <AssignmentControl
                  conversationId={conversation.id}
                  assignedTo={conversation.assignedTo}
                  onAssignmentChange={bumpActivity}
                />
              ) : null}

              {/* Renders nothing until the lead has given us a date we can read. */}
              <EventDateSection eventDate={conversation.eventDate ?? null} />

              {contactId ? (
                <PropRow label="Phone">
                  <RevealPhone key={contactId} contactId={contactId} />
                </PropRow>
              ) : null}

              {/* The desktop counterpart of the mobile block above, and for a while the only
                  breakpoint with NO Call button at all - the mobile branch had two and this had
                  none. Same component, same dialler handover; the panel is just a flat column here
                  rather than a set of disclosures. */}
              <div className="py-1.5 empty:hidden">
                <CallAction
                  conversationId={conversation.id}
                  contactId={contactId ?? null}
                  onCallRecorded={bumpActivity}
                />
              </div>
            </Pane>

            <Pane>
              <LeadScoreSection
                leadScore={conversation.leadScore ?? 0}
                leadScoreBand={conversation.leadScoreBand ?? 'low_intent'}
                leadScoreSignals={conversation.leadScoreSignals ?? []}
              />
            </Pane>

            <Pane>
              <TagsSection
                conversationId={conversation.id}
                tagIds={conversation.tags}
                onTagsChange={bumpActivity}
              />
            </Pane>

            <Pane>
              <AiStatusSection conversationId={conversation.id} refreshKey={activityKey} />
            </Pane>

            <Pane>
              <AiAutomationSection
                conversationId={conversation.id}
                aiAutomationEnabled={conversation.aiAutomationEnabled ?? false}
                aiAutomationPausedReason={conversation.aiAutomationPausedReason ?? null}
                optedOutAt={conversation.optedOutAt ?? null}
                onAutomationChange={bumpActivity}
              />
            </Pane>

            <Pane>
              <NurtureSection
                conversationId={conversation.id}
                nurtureEnabled={conversation.nurtureEnabled ?? true}
                optedOutAt={conversation.optedOutAt ?? null}
                onNurtureChange={bumpActivity}
              />
            </Pane>

            {/* Renders nothing unless this lead came in through a form. */}
            <Pane>
              <LeadFormSection conversationId={conversation.id} />
            </Pane>

            <Pane>
              <NotesSection conversationId={conversation.id} />
            </Pane>

            <Pane>
              <FollowUpsSection
                conversationId={conversation.id}
                onRemindersChanged={onRemindersChanged}
                refreshKey={remindersRefreshKey}
                alarms={reminderAlarms}
              />
            </Pane>

            <Pane>
              <ActivitySection
                conversationId={conversation.id}
                refreshKey={activityKey}
                onOpenCall={setOpenCallId}
              />
            </Pane>

            {/* Last, and only for roles that hold the permission - `staff` deliberately cannot delete. */}
            {canDelete ? (
              <Pane>
                <DeleteChatSection
                  conversationId={conversation.id}
                  displayName={conversation.displayName}
                  onDeleted={onDeleted}
                />
              </Pane>
            ) : null}
          </div>
        )}
      </div>
      {openCallId ? (
        <CallDetailDialog callId={openCallId} onClose={() => setOpenCallId(null)} />
      ) : null}
    </aside>
  );
};

export default LeadPanel;
