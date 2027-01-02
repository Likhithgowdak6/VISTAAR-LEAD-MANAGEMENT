import { useCallback, useEffect, useRef, useState } from 'react';

import PullToRefreshIndicator from './PullToRefreshIndicator';
import { usePullToRefresh } from '../hooks/usePullToRefresh';

import { listConversations, listStages, listTags, setAiAutomation } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import { useIsMobileViewport } from '../hooks/useMobileBackLayer';
import { useScrollMemory } from '../hooks/useScrollMemory';
import { hasPermission, PERMISSIONS } from '../lib/permissions';
import { mergeStages } from '../lib/stages';
import { useRealtime } from '../realtime/RealtimeProvider';
import { type AiResponseStatus, type EnquiryClass } from '../types/analytics';
import AddLeadDialog from './AddLeadDialog';
import ConversationFilters, { ConversationClassChip } from './inbox/ConversationFilters';
import InboxFilters from './InboxFilters';
import MobileAppBar from './mobile/MobileAppBar';
import RelativeTime from './RelativeTime';
import ChannelBadge from './ChannelBadge';
import ToggleSwitch from './ToggleSwitch';
import { type AuthValue, type Conversation, type ConversationSummary, errorMessage, type RealtimeValue, type StageOption, type Tag } from './types';
import { describeStage } from '../crm/leads/model';
import { LeadAvatar, ScoreChip, UnreadBadge } from '../crm/leads/parts';
import { cx } from '../crm/ui/cx';
import { Icon } from '../crm/ui/icons';
import { EmptyState, IconButton, Skeleton } from '../crm/ui/primitives';

const POLL_INTERVAL_MS = 60000;

/**
 * A row, plus the two derived classifications and the attention flag.
 *
 * ALL THREE OPTIONAL, and that is the honest shape rather than a convenience. The shared
 * `ConversationSummary` pick does not list them yet, and more to the point a build talking to a
 * server that does not derive them sends rows without them - which is a different thing from
 * `needs_review`. `needs_review` means "we looked and could not tell"; absent means "we were
 * never told", and the chip below renders nothing for it instead of inventing a review backlog.
 */
type ClassifiedConversation = ConversationSummary & {
  enquiryClass?: EnquiryClass;
  aiResponseStatus?: AiResponseStatus;
  needsAttention?: boolean;
};

type Props = {
  selectedId?: string | null;
  channel?: 'whatsapp' | 'instagram';
  onChannelChange?: (channel: 'whatsapp' | 'instagram') => void;
  onSelect: (conversationId: string) => void;
  /**
   * Filters to open with, used by the analytics drill-down so a metric card lands on exactly
   * the conversations it counted.
   *
   * SEEDS the state rather than controlling it - once the inbox is open the owner is free to
   * change or clear these like any other filter. The caller forces a fresh seed by changing
   * this component's `key`, which is also what makes clicking the same card twice work.
   */
  initialFilters?: {
    enquiryClass?: EnquiryClass | null;
    aiStatus?: AiResponseStatus | null;
    needsAttention?: boolean;
  };
};

const ConversationList = ({ selectedId, onSelect, initialFilters, channel, onChannelChange }: Props) => {
  const { authedRequest, permissions } = useAuth() as AuthValue;
  const { subscribe } = useRealtime() as RealtimeValue;
  // Same gate as the route: adding a lead creates a contact and can send an unsolicited opening
  // message, so it belongs with the permissions that reach a customer, not with reading.
  const canAddLead = channel !== 'instagram' && hasPermission(permissions, PERMISSIONS.MESSAGES_SEND);
  const [addingLead, setAddingLead] = useState(false);
  const [conversations, setConversations] = useState<ClassifiedConversation[]>([]);
  const [ownerAssistant, setOwnerAssistant] = useState<ClassifiedConversation | null>(null);
  const [assistantLoading, setAssistantLoading] = useState(true);
  const [assistantError, setAssistantError] = useState(false);
  const [stages, setStages] = useState<StageOption[]>(mergeStages());
  const [tags, setTags] = useState<Tag[]>([]);
  const [stageFilter, setStageFilter] = useState<string | null>(null);
  const [tagFilterIds, setTagFilterIds] = useState<string[]>([]);
  // The derived classifications. Server-side filters, unlike `query` below - see the note on
  // the fetch for why that distinction decides how a change to one of them behaves.
  const [enquiryClassFilter, setEnquiryClassFilter] = useState<EnquiryClass | null>(
    initialFilters?.enquiryClass ?? null,
  );
  const [aiStatusFilter, setAiStatusFilter] = useState<AiResponseStatus | null>(
    initialFilters?.aiStatus ?? null,
  );
  const [needsAttentionFilter, setNeedsAttentionFilter] = useState(
    initialFilters?.needsAttention === true,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Conversation id -> the value the user just chose, held until the refetch confirms it.
  const [pending, setPending] = useState<Record<string, boolean>>({});
  /**
   * On a phone this list is hidden rather than unmounted while a thread is open, so everything
   * above survives on its own - but `display: none` resets scrollTop. This puts the owner back
   * where they were reading instead of at the top of the inbox.
   */
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollMemory(scrollRef);

  const isMobile = useIsMobileViewport();
  /** Narrows the loaded page only - see the note beside the input on why there is no server query. */
  const [query, setQuery] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) =>
        listConversations({
          token,
          kind: 'lead',
          ...(channel ? { channel } : {}),
          limit: 50,
          /**
           * PAGE ONE, ALWAYS - and this is where the classification filters differ from the
           * search box. Every filter in this call is applied by the database over the whole
           * org, so changing one has to ask for a fresh first page: narrowing the fifty rows
           * already in hand would silently drop every match sitting at row fifty-one. The
           * filter values are dependencies of this callback, so a change refetches rather
           * than re-rendering what is loaded.
           */
          skip: 0,
          stage: stageFilter,
          tagIds: tagFilterIds,
          enquiryClass: enquiryClassFilter,
          aiStatus: aiStatusFilter,
          // Sent only when switched on; `false` would be a request for the threads that do
          // NOT need attention, which is not what an unticked box means.
          needsAttention: needsAttentionFilter ? true : undefined,
        }),
      );
      setConversations((payload.data ?? []).filter((conversation) => conversation.kind !== 'owner_assistant'));
      setError(null);
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Unable to load conversations.'));
    } finally {
      setLoading(false);
    }
  }, [
    authedRequest,
    channel,
    stageFilter,
    tagFilterIds,
    enquiryClassFilter,
    aiStatusFilter,
    needsAttentionFilter,
  ]);

  const loadAssistant = useCallback(async () => {
    try {
      const payload = await authedRequest((token) =>
        listConversations({ token, kind: 'owner_assistant', limit: 1, skip: 0 }),
      );
      setOwnerAssistant(payload.data?.find((conversation) => conversation.kind === 'owner_assistant') ?? null);
      setAssistantError(false);
    } catch {
      setAssistantError(true);
    } finally {
      setAssistantLoading(false);
    }
  }, [authedRequest]);

  const refresh = useCallback(async () => {
    await Promise.all([load(), loadAssistant()]);
  }, [load, loadAssistant]);

  // Independent of lead filters and pagination, including when the assistant is old.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadAssistant();
    const timer = setInterval(loadAssistant, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [loadAssistant]);

  useEffect(() => subscribe(() => loadAssistant()), [subscribe, loadAssistant]);

  /**
   * Pull down at the top of the inbox to refetch it.
   *
   * Refresh both the filtered customer list and the independent assistant entry. Each
   * reports its own error, so a failed assistant request does not hide customer chats.
   */
  const pull = usePullToRefresh({ scrollRef, onRefresh: refresh });

  useEffect(() => {
    // Fetch-on-mount + slow fallback poll: state updates happen after each request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    const timer = setInterval(load, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    // Needed to resolve a custom stage's label/color for the badge below, and to populate the
    // filter pickers. The built-ins alone already render correctly, so failures are non-fatal.
    authedRequest((token) => listStages({ token }))
      .then((payload) => setStages(mergeStages(payload.data ?? [])))
      .catch(() => {});
    authedRequest((token) => listTags({ token }))
      .then((payload) => setTags(payload.data ?? []))
      .catch(() => {});
  }, [authedRequest]);

  // Realtime: refetch the inbox whenever any conversation changes.
  useEffect(() => subscribe(() => load()), [subscribe, load]);

  const classificationFilterCount =
    (enquiryClassFilter ? 1 : 0) + (aiStatusFilter ? 1 : 0) + (needsAttentionFilter ? 1 : 0);
  const hasFilters =
    Boolean(stageFilter) || tagFilterIds.length > 0 || classificationFilterCount > 0;
  const activeFilterCount = (stageFilter ? 1 : 0) + tagFilterIds.length + classificationFilterCount;

  /**
   * The rows actually rendered.
   *
   * GATED ON `isMobile`, NOT JUST ON THE QUERY, and the difference is a bug that was shipped
   * once. The search input renders only on a phone, but this component is NOT remounted when
   * the viewport crosses the breakpoint - its key is the refresh counter - so `query` survives
   * into the desktop layout while the box that set it unmounts. Widening a browser window
   * after searching left the desktop inbox filtered to a handful of rows with no visible
   * search field and no way to clear it.
   *
   * Deriving it here rather than clearing `query` in an effect keeps the typed text for when
   * the viewport narrows again, and costs no extra render.
   *
   * Matches the name and the last-message preview, which together are what someone is
   * scanning for. Case-insensitive and trimmed, because nobody types a lead's name with the
   * capitalisation WhatsApp gave it.
   */
  const needle = isMobile ? query.trim().toLowerCase() : '';
  const visible =
    needle === ''
      ? conversations
      : conversations.filter((conversation) =>
          `${conversation.displayName ?? ''} ${conversation.lastMessagePreview ?? ''}`
            .toLowerCase()
            .includes(needle),
        );

  /**
   * Optimistic, and deliberately so: the whole point is that switching the AI off feels immediate,
   * because the reason you are reaching for it is that you want it to stop NOW. The server is the
   * source of truth - a failure puts the switch back and says why.
   */
  const toggleAutomation = async (conversationId: string, next: boolean) => {
    setBusyId(conversationId);
    setPending((current) => ({ ...current, [conversationId]: next }));
    setError(null);

    try {
      await authedRequest((token) => setAiAutomation({ token, conversationId, enabled: next }));
      await load();
    } catch (toggleError: unknown) {
      setPending((current) => {
        const { [conversationId]: _discarded, ...rest } = current;
        return rest;
      });
      setError(errorMessage(toggleError, 'Could not change the AI for that lead.'));
    } finally {
      setBusyId(null);
    }
  };

  /**
   * The optimistic value while a change is in flight, otherwise whatever the server last said.
   *
   * Falls back to ON, because that is the resting state: the AI works every lead until the owner
   * says otherwise. This only applies when the field is absent from the payload - an explicit
   * `false`, including the one an escalation writes, still reads as off.
   */
  const automationFor = (conversation: ConversationSummary): boolean =>
    pending[conversation.id] ?? conversation.aiAutomationEnabled ?? true;

  // Width is the shell's decision now - full bleed on a phone, a fixed rail from lg - so this no
  // longer pins itself to max-w-sm and eats half a laptop viewport.
  const channelLabel = channel === 'instagram' ? 'Instagram' : 'WhatsApp';

  return (
    <aside className="crm flex h-full w-full flex-col bg-surface" aria-label="Conversations">
      {isMobile ? (
        <>
          <MobileAppBar
            asHeading
            title="Inbox"
            subtitle={`${visible.length} of ${conversations.length} leads`}
            actions={
              <>
                {canAddLead ? (
                  <button type="button" onClick={() => setAddingLead(true)} aria-label="Add a lead" className="m-appbar-action">
                    <Icon name="plus" size={20} />
                  </button>
                ) : null}
                <button type="button" onClick={refresh} aria-label="Refresh the list" className="m-appbar-action">
                  <Icon name="refresh" size={19} />
                </button>
              </>
            }
          />

          {/* SEARCH FILTERS WHAT IS ALREADY LOADED, and says so. The conversations endpoint takes
              no free-text query here, and inventing one would be an API change. Narrowing the page
              in hand is still what you want nine times out of ten - finding the lead you were just
              reading - so it is offered, labelled honestly, with the count in the bar above. */}
          <div className="flex items-center gap-2 border-b border-line px-3 py-2">
            <div className="relative min-w-0 flex-1">
              <Icon name="search" size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-subtle" />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search loaded leads…"
                aria-label="Search the leads already loaded"
                className="h-10 w-full rounded-ctl border border-line bg-surface-sunken pl-8 pr-3 text-dense text-fg placeholder:text-fg-subtle"
              />
            </div>
            <button
              type="button"
              onClick={() => setFiltersOpen((open) => !open)}
              aria-expanded={filtersOpen}
              className={cx('flex h-10 shrink-0 items-center gap-1.5 rounded-ctl border px-3 text-dense font-medium',
                hasFilters ? 'border-brand/40 bg-brand-soft text-brand-fg' : 'border-line text-fg-muted')}
            >
              Filters
              {activeFilterCount > 0 ? (
                <span className="tnum grid h-[18px] min-w-[18px] place-items-center rounded-full bg-brand-solid px-1 text-[10.5px] text-fg-on-solid">{activeFilterCount}</span>
              ) : null}
            </button>
          </div>
        </>
      ) : (
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line pl-3 pr-2">
          {onChannelChange ? (
            <div role="group" aria-label="Inbox channel" className="grid min-w-0 flex-1 grid-cols-2 rounded-[7px] bg-surface-sunken p-0.5 ring-1 ring-inset ring-line">
              {(['whatsapp', 'instagram'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={channel === option}
                  onClick={() => onChannelChange(option)}
                  className={cx('inline-flex h-7 min-w-0 items-center justify-center gap-1.5 rounded-[5px] px-1.5 text-dense transition-[background-color,color,box-shadow] duration-150',
                    channel === option ? 'bg-surface font-medium text-fg shadow-[var(--shadow-1),0_0_0_1px_var(--line)]' : 'text-fg-muted hover:text-fg')}
                >
                  <Icon name={option} size={14} className={channel === option ? (option === 'whatsapp' ? 'text-wa' : 'text-ig') : ''} />
                  {option === 'whatsapp' ? 'WhatsApp' : 'Instagram'}
                </button>
              ))}
            </div>
          ) : (
            <h2 className="flex items-center gap-1.5 text-dense font-semibold text-fg">
              <Icon name="whatsapp" size={15} className="text-wa" /> {channelLabel}
            </h2>
          )}
          <output className="tnum text-meta text-fg-subtle" aria-label="Conversation count">{conversations.length}</output>
          <div className="flex shrink-0 items-center">
            {canAddLead ? <IconButton icon="userPlus" label="Add a lead" size="sm" onClick={() => setAddingLead(true)} /> : null}
            <IconButton icon="refresh" label="Refresh the list" size="sm" onClick={refresh} />
          </div>
        </header>
      )}

      {isMobile && onChannelChange ? (
        <div role="group" aria-label="Inbox channel" className="grid shrink-0 grid-cols-2 gap-1 border-b border-line p-2">
          {(['whatsapp', 'instagram'] as const).map((option) => (
            <button key={option} type="button" aria-pressed={channel === option} onClick={() => onChannelChange(option)}
              className={cx('inline-flex h-9 items-center justify-center gap-1.5 rounded-ctl text-dense font-medium',
                channel === option ? 'bg-brand-soft text-brand-fg' : 'text-fg-muted')}>
              <Icon name={option} size={15} /> {option === 'whatsapp' ? 'WhatsApp' : 'Instagram'}
            </button>
          ))}
        </div>
      ) : null}

      {channel !== 'instagram' ? (
        <section aria-label="Owner Assistant" className="shrink-0 border-b border-line p-1.5">
          <button
            type="button"
            aria-label="Open Owner Assistant"
            aria-current={Boolean(ownerAssistant && selectedId === ownerAssistant.id)}
            disabled={!ownerAssistant && !assistantError}
            onClick={() => (ownerAssistant ? onSelect(ownerAssistant.id) : loadAssistant())}
            className="flex w-full items-center gap-3 rounded-card px-2 py-2 text-left transition-colors duration-100 hover:bg-surface-hover disabled:cursor-default disabled:hover:bg-transparent aria-[current=true]:bg-brand-soft"
          >
            <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-ai-soft text-ai">
              <Icon name="bot" size={18} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-dense font-medium text-fg">Owner Assistant</span>
              <span className={cx('block truncate text-meta', assistantError ? 'text-negative' : 'text-fg-subtle')}>
                {ownerAssistant
                  ? 'Updates and reminders'
                  : assistantError
                    ? 'Could not load. Click to retry.'
                    : assistantLoading
                      ? 'Loading assistant...'
                      : 'No assistant messages yet'}
              </span>
            </span>
            <UnreadBadge count={ownerAssistant?.unreadCount ?? 0} />
            <Icon name="chevronRight" size={14} className="text-fg-subtle" />
          </button>
        </section>
      ) : null}

      {addingLead ? (
        <AddLeadDialog
          onClose={() => setAddingLead(false)}
          onCreated={(conversationId) => {
            setAddingLead(false);
            load();
            onSelect(conversationId);
          }}
        />
      ) : null}

      {/* FILTERS: always visible on a desktop, where they are one compact row; folded behind the
          Filters button on a phone, where a permanent filter block costs more leads than it finds.
          All of them run on the server and combine (AND). */}
      {!isMobile || filtersOpen ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-3 py-2">
          <InboxFilters
            stages={stages}
            tags={tags}
            stage={stageFilter}
            tagIds={tagFilterIds}
            onStageChange={setStageFilter}
            onTagsChange={setTagFilterIds}
          />
          <ConversationFilters
            enquiryClass={enquiryClassFilter}
            aiStatus={aiStatusFilter}
            needsAttention={needsAttentionFilter}
            onEnquiryClassChange={setEnquiryClassFilter}
            onAiStatusChange={setAiStatusFilter}
            onNeedsAttentionChange={setNeedsAttentionFilter}
          />
        </div>
      ) : null}

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <PullToRefreshIndicator distance={pull.pullDistance} armed={pull.armed} refreshing={pull.refreshing} />

        {loading ? (
          <div className="divide-y divide-line" role="status" aria-label="Loading conversations…">
            {Array.from({ length: 7 }, (_, index) => (
              <div key={index} className="flex gap-3 px-3 py-3" style={{ opacity: 1 - index * 0.11 }}>
                <Skeleton className="h-9 w-9 rounded-full" />
                <div className="flex-1 space-y-1.5 pt-0.5">
                  <Skeleton className="h-3 w-2/5 rounded" />
                  <Skeleton className="h-2.5 w-4/5 rounded" />
                </div>
              </div>
            ))}
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="m-3 rounded-card bg-negative-soft px-3 py-2 text-dense text-negative">
            {error}
          </p>
        ) : null}

        {/* Two empties, worded apart: nothing in the loaded page matches the phone's search, versus
            nothing came back at all. "Try another word" and "nothing has come in" differ. */}
        {!loading && !error && conversations.length > 0 && visible.length === 0 ? (
          <EmptyState icon="search" compact title="No leads match that search"
            body={`Nothing in the ${conversations.length} loaded leads matches “${query.trim()}”. Older leads are not searched.`} />
        ) : null}

        {!loading && !error && conversations.length === 0 ? (
          <EmptyState icon={hasFilters ? 'filter' : 'inbox'} compact
            title={hasFilters ? 'No matching conversations' : 'No conversations yet'}
            body={hasFilters ? 'No lead matches every filter. Try removing one.' : 'Inbound messages will appear here.'} />
        ) : null}

        <ul className="py-1">
          {visible.map((conversation) => {
            const isSelected = conversation.id === selectedId;
            const stage = describeStage(stages, conversation.stage);
            const unread = (conversation.unreadCount ?? 0) > 0;
            const showScore = conversation.leadScoreBand === 'hot' || conversation.leadScoreBand === 'warm';

            return (
              <li key={conversation.id} className="relative px-1.5">
                <button
                  type="button"
                  onClick={() => onSelect(conversation.id)}
                  aria-current={isSelected}
                  className={cx('flex w-full gap-3 rounded-card px-2 py-2.5 text-left transition-colors duration-100',
                    isSelected ? 'bg-brand-soft' : 'hover:bg-surface-hover')}
                >
                  <LeadAvatar lead={conversation as Conversation} size={36} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className={cx('min-w-0 flex-1 truncate text-dense text-fg', unread ? 'font-semibold' : 'font-medium')}>
                        {conversation.displayName}
                      </span>
                      <RelativeTime value={conversation.lastMessageAt} className={cx('shrink-0 text-caption tnum', unread ? 'font-medium text-brand' : 'text-fg-subtle')} />
                    </span>
                    <span className="mt-0.5 flex items-center gap-2">
                      <span className={cx('min-w-0 flex-1 truncate text-meta', unread ? 'text-fg' : 'text-fg-muted')}>
                        {conversation.lastMessagePreview?.trim() ||
                          (conversation.lastMessageAt ? 'Message can’t be shown here' : 'No messages yet')}
                      </span>
                      <UnreadBadge count={conversation.unreadCount ?? 0} />
                    </span>
                    <span className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pr-14">
                      <span className="inline-flex items-center gap-1.5 text-caption text-fg-muted">
                        <span className="h-2 w-2 rounded-[3px]" style={{ background: stage.color }} aria-hidden="true" />
                        {stage.label}
                      </span>
                      {/* Hot and warm only: a row of "low intent" tags tells the owner nothing. */}
                      {showScore ? <ScoreChip lead={conversation as Conversation} /> : null}
                      <ConversationClassChip
                        enquiryClass={conversation.enquiryClass}
                        aiResponseStatus={conversation.aiResponseStatus}
                        needsAttention={conversation.needsAttention}
                      />
                      {/* Instagram's hard 24-hour window, on the row; renders nothing for WhatsApp. */}
                      <ChannelBadge channel={conversation.channel} />
                    </span>
                  </span>
                </button>

                <span className="absolute bottom-2.5 right-3.5 flex items-center gap-1.5">
                  <span className={cx('text-caption font-medium', automationFor(conversation) ? 'text-ai' : 'text-fg-subtle')} aria-hidden="true">AI</span>
                  <ToggleSwitch
                    size="sm"
                    checked={automationFor(conversation)}
                    disabled={busyId === conversation.id}
                    label={
                      automationFor(conversation)
                        ? `Turn the AI off for ${conversation.displayName}`
                        : `Turn the AI on for ${conversation.displayName}`
                    }
                    onChange={(next) => toggleAutomation(conversation.id, next)}
                  />
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </aside>
  );
};

export default ConversationList;
