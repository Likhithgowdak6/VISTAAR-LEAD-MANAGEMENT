import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { type LeadFormOption, listConversations, listLeadForms, listStages, listTags } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import PullToRefreshIndicator from '../components/PullToRefreshIndicator';
import { AI_STATUS, AI_STATUS_FILTERS, ENQUIRY_CLASS } from '../crm/leads/model';
import { LeadBoard, LeadList, LeadTable, type LeadView } from '../crm/leads/LeadViews';
import { cx } from '../crm/ui/cx';
import { Icon } from '../crm/ui/icons';
import { Button, EmptyState, ErrorState, IconButton, Input, Menu, type MenuItem, Skeleton, Tooltip } from '../crm/ui/primitives';
import { mergeStages } from '../lib/stages';
import { usePullToRefresh } from '../hooks/usePullToRefresh';
import { useIsMobileViewport } from '../hooks/useMobileBackLayer';
import {
  type AuthValue,
  type Conversation,
  errorMessage,
  type StageOption,
  type Tag,
} from '../components/types';
import { type AiResponseStatus, type EnquiryClass } from '../types/analytics';

/**
 * Every lead this user may see: a table to scan, a pipeline to move, a list for the phone.
 *
 * HOW THIS DIFFERS FROM THE INBOX, which is the first thing to answer since both list the same
 * records. The inbox is a WORK QUEUE, sorted by what happened last and worked top to bottom.
 * This is a DIRECTORY: you arrive knowing whose name you want, or wanting to see the pipeline.
 * Same `Conversation` records, same endpoint, same permissions - a different question asked of
 * them. There is no second source of truth for a lead.
 *
 * SEARCH RUNS IN THE DATABASE, so every lead the caller may see is reachable by name, not only
 * the fifty on screen. Typing refetches from page one with `search`, debounced at 250ms so a
 * five-letter name is one request rather than five.
 *
 * FILTERS ALSO RUN ON THE SERVER and combine with each other and with search (AND), so
 * "Priya, among the enquiries" means both.
 */

/** Matches the inbox. One page is plenty to browse; search reaches past it. */
const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 250;
const VIEW_KEY = 'vistaar-leads-view';

interface Props {
  /** Opens the lead's profile. The shell owns which lead is open, as it does for the inbox. */
  onOpenLead: (conversationId: string) => void;
  onCreateLead?: () => void;
  /** Opens the setup steps on Home, offered while there are no leads at all. */
  onOpenSetup?: () => void;
  /** The lead whose profile is open beside the list, highlighted in it. */
  activeLeadId?: string | null;
  /** Bumped by the shell when the open lead changed something its row shows. */
  refreshKey?: number;
}

const readView = (): LeadView | null => {
  try {
    const stored = localStorage.getItem(VIEW_KEY);
    return stored === 'table' || stored === 'board' || stored === 'list' ? stored : null;
  } catch {
    return null;
  }
};

const VIEWS: { value: LeadView; label: string; icon: 'table' | 'kanban' | 'list' }[] = [
  { value: 'table', label: 'Table view', icon: 'table' },
  { value: 'board', label: 'Pipeline view', icon: 'kanban' },
  { value: 'list', label: 'List view', icon: 'list' },
];

function FilterButton({ label, value, active }: { label: string; value?: string; active: boolean }) {
  return (
    <span className={cx('inline-flex h-7 items-center gap-1.5 rounded-ctl border px-2 text-dense transition-colors duration-100',
      active ? 'border-brand/40 bg-brand-soft text-brand-fg' : 'border-line bg-surface text-fg-muted hover:border-line-strong hover:text-fg')}>
      {label}{value ? <span title={value} className="max-w-[min(45vw,16rem)] truncate font-medium text-fg">{value}</span> : null}
      <Icon name="chevronDown" size={13} className="opacity-60" />
    </span>
  );
}

const LeadsPage = ({ onOpenLead, onCreateLead, onOpenSetup, activeLeadId, refreshKey = 0 }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [stages, setStages] = useState<StageOption[]>(mergeStages());
  const [tags, setTags] = useState<Tag[]>([]);

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [stage, setStage] = useState<string | null>(null);
  const [enquiryClass, setEnquiryClass] = useState<EnquiryClass | null>(null);
  const [aiStatus, setAiStatus] = useState<AiResponseStatus | null>(null);
  const [needsAttention, setNeedsAttention] = useState(false);
  /** The chosen Meta lead form. The label is kept so it can still be named when the other
   *  filters leave it with no leads and the server stops listing it. */
  const [leadForm, setLeadForm] = useState<{ id: string; label: string } | null>(null);
  const [leadForms, setLeadForms] = useState<{ key: string; forms: LeadFormOption[]; failed: boolean } | null>(null);
  const [formsRetry, setFormsRetry] = useState(0);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [page, setPage] = useState(0);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [preferredView, setPreferredView] = useState<LeadView | null>(readView);
  const mobile = useIsMobileViewport();
  // The board needs width; on a phone it is a list, whatever was chosen on the desktop.
  const view: LeadView = mobile ? 'list' : preferredView ?? 'table';

  const chooseView = (next: LeadView) => {
    setPreferredView(next);
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* Storage is optional. */ }
  };

  /**
   * Guards against a slow early response landing after a later one and replacing newer results
   * with older - on a search box, the difference between showing what was typed and showing what
   * was typed three letters ago. Every load takes a ticket; only the newest writes.
   */
  const loadTicket = useRef(0);
  /** The element that actually scrolls, which pull-to-refresh watches. */
  const scrollRef = useRef<HTMLDivElement>(null);
  /** Resolves the pull gesture once the refetch it triggered has landed, so the spinner does
   *  not retract while the old rows are still on screen. */
  const refreshResolveRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(0);
    }, SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [search]);

  /** The stage and tag vocabularies. Fetched once for the page, not per row. */
  useEffect(() => {
    let active = true;

    Promise.all([
      authedRequest((token) => listStages({ token })).catch(() => null),
      authedRequest((token) => listTags({ token })).catch(() => null),
    ])
      .then(([stagePayload, tagPayload]) => {
        if (!active) return;
        setStages(mergeStages(stagePayload?.data ?? []));
        setTags(tagPayload?.data ?? []);
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, [authedRequest]);

  /** What the form counts depend on: every other filter, never the chosen form or the page. */
  const formsKey = JSON.stringify([debouncedSearch, stage, enquiryClass, aiStatus, needsAttention, reloadKey, refreshKey, formsRetry]);

  useEffect(() => {
    let active = true;

    // Kept apart from the list below: if the counts fail, the leads must still load.
    authedRequest((token) =>
      listLeadForms({
        token,
        kind: 'lead',
        stage,
        search: debouncedSearch || undefined,
        enquiryClass,
        aiStatus,
        needsAttention,
      }),
    )
      .then((payload) => {
        if (active) setLeadForms({ key: formsKey, forms: payload?.data ?? [], failed: false });
      })
      .catch(() => {
        if (active) setLeadForms({ key: formsKey, forms: [], failed: true });
      });

    return () => {
      active = false;
    };
  }, [authedRequest, debouncedSearch, stage, enquiryClass, aiStatus, needsAttention, formsKey]);

  const leadFormId = leadForm?.id ?? null;

  useEffect(() => {
    const ticket = loadTicket.current + 1;
    loadTicket.current = ticket;

    let active = true;

    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);

    authedRequest((token) =>
      listConversations({
        token,
        kind: 'lead',
        stage,
        search: debouncedSearch || undefined,
        enquiryClass,
        aiStatus,
        needsAttention,
        ...(leadFormId ? { metaFormId: leadFormId } : {}),
        limit: PAGE_SIZE,
        skip: page * PAGE_SIZE,
      }),
    )
      .then((payload) => {
        if (!active || loadTicket.current !== ticket) return;

        const rows = payload?.data ?? [];
        setConversations(rows.filter((conversation) => conversation.kind !== 'owner_assistant'));
        setHasNextPage(rows.length === PAGE_SIZE);
        setError(null);
      })
      .catch((loadError: unknown) => {
        if (!active || loadTicket.current !== ticket) return;
        setError(errorMessage(loadError, 'Unable to load leads.'));
      })
      .finally(() => {
        if (active && loadTicket.current === ticket) setLoading(false);
        // Always settled, even for a superseded or failed load: a pull whose promise never
        // resolves leaves the spinner on screen forever.
        refreshResolveRef.current?.();
        refreshResolveRef.current = null;
      });

    return () => {
      active = false;
    };
  }, [authedRequest, debouncedSearch, stage, enquiryClass, aiStatus, needsAttention, leadFormId, reloadKey, refreshKey, page]);

  const tagsById = useMemo(() => new Map(tags.map((tag) => [tag.id, tag])), [tags]);

  const searching = debouncedSearch.length > 0;
  const otherFilters = Boolean(stage) || Boolean(enquiryClass) || Boolean(aiStatus) || needsAttention;
  const filtering = otherFilters || Boolean(leadForm);
  const firstLoad = loading && conversations.length === 0;

  const retry = useCallback(() => setReloadKey((key) => key + 1), []);
  const clearFilters = () => { setPage(0); setStage(null); setEnquiryClass(null); setAiStatus(null); setNeedsAttention(false); setLeadForm(null); };

  /** Pull down to refetch, through `reloadKey` so the effect above stays the one path to the server. */
  const pull = usePullToRefresh({
    scrollRef,
    onRefresh: useCallback(
      () =>
        new Promise<void>((resolve) => {
          setReloadKey((key) => key + 1);
          refreshResolveRef.current = resolve;
        }),
      [],
    ),
  });

  const enquiryItems = [
    { label: 'All leads', checked: !enquiryClass, onSelect: () => { setPage(0); setEnquiryClass(null); } },
    ...(Object.keys(ENQUIRY_CLASS) as EnquiryClass[]).map((value) => ({
      label: ENQUIRY_CLASS[value].label, description: ENQUIRY_CLASS[value].definition, checked: enquiryClass === value,
      onSelect: () => { setPage(0); setEnquiryClass(value); },
    })),
  ];
  const aiItems = [
    { label: 'Any AI status', checked: !aiStatus, onSelect: () => { setPage(0); setAiStatus(null); } },
    ...AI_STATUS_FILTERS.map((value) => ({
      label: AI_STATUS[value].label, description: AI_STATUS[value].definition, checked: aiStatus === value,
      onSelect: () => { setPage(0); setAiStatus(value); },
    })),
  ];

  const formsLoading = leadForms?.key !== formsKey;
  const formOptions = leadForms?.forms ?? [];
  const chosenOption = leadForm ? formOptions.find((form) => form.formId === leadForm.id) : undefined;
  const chosenFormLabel = chosenOption?.label ?? leadForm?.label;
  const nothing = () => undefined;
  const formItems: MenuItem[] = [
    { id: 'any', label: 'Any form', checked: !leadForm, onSelect: () => { setPage(0); setLeadForm(null); } },
    // Counts belong to the filters they were made for, so they are left out until new ones land.
    ...formOptions.map((form) => ({
      id: `form:${form.formId}`, label: form.label, wrap: true, checked: leadForm?.id === form.formId,
      count: formsLoading ? undefined : form.count,
      onSelect: () => { setPage(0); setLeadForm({ id: form.formId, label: form.label }); },
    })),
    ...(leadForm && !chosenOption ? [{
      id: `form:${leadForm.id}`, label: leadForm.label, wrap: true, checked: true,
      count: formsLoading || leadForms?.failed ? undefined : 0, onSelect: nothing,
    }] : []),
  ];
  if (formsLoading) {
    if (formOptions.length === 0) formItems.push({ id: 'loading', label: 'Loading lead forms…', disabled: true, onSelect: nothing });
  } else if (leadForms?.failed) {
    formItems.push({ id: 'retry', label: 'Unable to load lead forms', description: 'Tap to try again.', icon: 'refresh', keepOpen: true,
      onSelect: () => setFormsRetry((key) => key + 1) });
  } else if (formOptions.length === 0) {
    formItems.push({ id: 'empty', disabled: true, wrap: true, onSelect: nothing,
      label: otherFilters || searching ? 'No lead forms match these filters' : 'No lead forms yet' });
  }

  return (
    <div className="crm flex h-full min-h-0 flex-1 flex-col bg-surface">
      <div className={cx('flex shrink-0 flex-col gap-3 border-b border-line', mobile ? 'px-4 pb-3 pt-3' : 'px-5 pb-3 pt-4')}>
        <div className="flex items-center gap-3">
          {mobile ? <h1 className="sr-only">Leads</h1> : null}
          {!mobile ? (
            <h1 className="flex min-w-0 items-baseline gap-2 text-title font-semibold tracking-[-0.01em] text-fg">
              Leads
              {!firstLoad ? <span className="tnum text-dense font-normal text-fg-subtle">{conversations.length}{hasNextPage ? '+' : ''}</span> : null}
            </h1>
          ) : null}
          <div className={cx('min-w-0', mobile ? 'flex-1' : 'ml-4 w-[min(calc(var(--spacing)*80),32vw)]')}>
            <Input icon="search" type="search" value={search} onChange={(event) => setSearch(event.target.value)}
              placeholder="Search leads by name" aria-label="Search leads by name" />
          </div>
          <div className="ml-auto flex items-center gap-2">
            {!mobile ? (
              <div role="group" aria-label="Lead view" className="inline-flex rounded-[7px] bg-surface-sunken p-0.5 ring-1 ring-inset ring-line">
                {VIEWS.map((option) => (
                  <Tooltip key={option.value} label={option.label.replace(' view', '')} side="bottom">
                    <button type="button" aria-label={option.label} aria-pressed={view === option.value} onClick={() => chooseView(option.value)}
                      className={cx('grid h-7 w-8 place-items-center rounded-[5px] transition-[background-color,color,box-shadow] duration-150',
                        view === option.value ? 'bg-surface text-fg shadow-[var(--shadow-1),0_0_0_1px_var(--line)]' : 'text-fg-subtle hover:text-fg')}>
                      <Icon name={option.icon} size={15} />
                    </button>
                  </Tooltip>
                ))}
              </div>
            ) : null}
            {onCreateLead ? (
              mobile
                ? <IconButton icon="plus" label="New lead" variant="primary" onClick={onCreateLead} />
                : <Button variant="primary" size="sm" icon="plus" onClick={onCreateLead}>New lead</Button>
            ) : null}
          </div>
        </div>

        <nav aria-label="Sales pipeline" className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {[{ key: null, label: 'All stages', color: null }, ...stages].map((option) => (
            <button type="button" key={option.key ?? 'all-stages'} aria-pressed={stage === option.key}
              onClick={() => { setPage(0); setStage(option.key); }}
              className={cx('inline-flex shrink-0 items-center gap-1.5 rounded-ctl border px-3 py-2 text-dense font-medium',
                stage === option.key ? 'border-brand bg-brand-soft text-brand-fg' : 'border-line text-fg-muted hover:bg-surface-hover')}>
              {option.color ? <span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: option.color }} /> : null}
              {option.label}
            </button>
          ))}
        </nav>
        <div className="flex flex-wrap items-center gap-1.5">
          <Menu label="Enquiry type" width={280} items={enquiryItems}
            trigger={({ toggle, ref, ...aria }) => (
              <button ref={ref} type="button" onClick={toggle} {...aria} className="shrink-0 rounded-ctl">
                <FilterButton label="Type" value={enquiryClass ? ENQUIRY_CLASS[enquiryClass].label : undefined} active={Boolean(enquiryClass)} />
              </button>
            )} />
          <Menu label="AI reply status" width={300} items={aiItems}
            trigger={({ toggle, ref, ...aria }) => (
              <button ref={ref} type="button" onClick={toggle} {...aria} className="shrink-0 rounded-ctl">
                <FilterButton label="AI" value={aiStatus ? AI_STATUS[aiStatus].label : undefined} active={Boolean(aiStatus)} />
              </button>
            )} />
          <Menu label="Lead form" width={300} sections={[{ title: 'Meta ads', items: formItems }]}
            trigger={({ toggle, ref, ...aria }) => (
              <button ref={ref} type="button" onClick={toggle} {...aria} className="max-w-full shrink-0 rounded-ctl">
                <FilterButton label="Lead form" value={chosenFormLabel} active={Boolean(leadForm)} />
              </button>
            )} />
          <button type="button" aria-pressed={needsAttention} onClick={() => { setPage(0); setNeedsAttention(!needsAttention); }}
            title="A person should look at this: waiting on us, a failed send, or a follow-up that has come due."
            className={cx('inline-flex h-7 shrink-0 items-center gap-1.5 rounded-ctl border px-2 text-dense transition-colors duration-100 max-lg:h-10',
              needsAttention ? 'border-caution/40 bg-caution-soft font-medium text-caution' : 'border-line bg-surface text-fg-muted hover:border-line-strong hover:text-fg')}>
            <span className={cx('h-1.5 w-1.5 rounded-full', needsAttention ? 'bg-caution' : 'bg-fg-subtle')} aria-hidden="true" />
            Needs attention
          </button>
          {filtering ? (
            <button type="button" onClick={clearFilters} className="ml-1 inline-flex h-7 shrink-0 items-center gap-1 rounded-ctl px-1.5 text-dense text-fg-subtle hover:text-fg">
              <Icon name="x" size={13} /> Clear
            </button>
          ) : null}
          {loading && !firstLoad ? <span className="ml-auto shrink-0 text-meta text-fg-subtle" role="status">Updating…</span> : null}
        </div>
      </div>

      <div ref={scrollRef} data-testid="leads-scroll"
        className={cx('relative min-h-0 flex-1 overscroll-contain', view === 'board' ? 'overflow-hidden pt-3' : 'overflow-y-auto')}>
        <PullToRefreshIndicator distance={pull.pullDistance} armed={pull.armed} refreshing={pull.refreshing} />

        {firstLoad ? <LoadingRows mobile={mobile} /> : null}

        {error && !loading ? (
          <div className="p-5"><ErrorState message={error} onRetry={retry} /></div>
        ) : null}

        {/* THREE DIFFERENT EMPTIES, worded differently on purpose: a search that matched nothing,
            filters that matched nothing, and no leads at all lead to different next actions. */}
        {!loading && !error && conversations.length === 0 ? (
          searching ? (
            <EmptyState icon="search" title="No leads match that search"
              body={`No lead's name matches “${debouncedSearch}”.`}
              actions={<Button size="sm" variant="secondary" onClick={() => setSearch('')}>Clear search</Button>} />
          ) : filtering ? (
            <EmptyState icon="filter" title="No leads match these filters" body="No lead matches every filter. Try removing one."
              actions={<Button size="sm" variant="secondary" onClick={clearFilters}>Clear filters</Button>} />
          ) : (
            <EmptyState icon="users" title="No leads yet" body="New WhatsApp and Instagram enquiries appear here as they arrive."
              actions={<>
                {onCreateLead ? <Button size="sm" variant="primary" icon="plus" onClick={onCreateLead}>Add a lead</Button> : null}
                {onOpenSetup ? <Button size="sm" variant="secondary" onClick={onOpenSetup}>See setup steps</Button> : null}
              </>} />
          )
        ) : null}

        {!firstLoad && !error && conversations.length > 0 ? (
          <div className={cx('transition-opacity duration-150', view === 'board' && 'h-full', loading && 'opacity-60')}>
            {view === 'table' ? (
              <LeadTable rows={conversations} stages={stages} tags={tagsById} onOpen={onOpenLead} activeId={activeLeadId} />
            ) : view === 'board' ? (
              <LeadBoard rows={conversations} stages={stages} onOpen={onOpenLead}
                onUpdated={(updated) => setConversations((current) => current.map((row) => (row.id === updated.id ? updated : row)))} />
            ) : (
              <LeadList rows={conversations} stages={stages} tags={tagsById} onOpen={onOpenLead} activeId={activeLeadId} />
            )}
          </div>
        ) : null}
      </div>

      <footer className="flex h-10 shrink-0 items-center gap-3 border-t border-line px-5 text-meta text-fg-subtle">
        <span>
          <span aria-label="Lead count" className="tnum font-medium text-fg-muted">{conversations.length}</span> shown
          {page > 0 || hasNextPage ? <> · page {page + 1}</> : null}
          {searching ? <> · matching “{debouncedSearch}”</> : null}
        </span>
        {page > 0 || hasNextPage ? (
          <div className="ml-auto flex items-center gap-1">
            <IconButton icon="chevronLeft" label="Previous page" size="sm" disabled={loading || page === 0} onClick={() => setPage((current) => current - 1)} />
            <IconButton icon="chevronRight" label="Next page" size="sm" disabled={loading || !hasNextPage} onClick={() => setPage((current) => current + 1)} />
          </div>
        ) : null}
      </footer>
    </div>
  );
};

function LoadingRows({ mobile }: { mobile: boolean }) {
  return (
    <div className="divide-y divide-line" role="status" aria-label="Loading leads">
      {Array.from({ length: mobile ? 7 : 9 }, (_, index) => (
        <div key={index} className="flex items-center gap-3 px-5 py-3" style={{ opacity: 1 - index * 0.09 }}>
          <Skeleton className="h-7.5 w-7.5 rounded-full" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3 rounded" style={{ width: `${28 + ((index * 17) % 30)}%` }} />
            <Skeleton className="h-2.5 rounded" style={{ width: `${45 + ((index * 23) % 35)}%` }} />
          </div>
          {!mobile ? <Skeleton className="h-3 w-24 rounded" /> : null}
          {!mobile ? <Skeleton className="h-3 w-16 rounded" /> : null}
        </div>
      ))}
    </div>
  );
}

export default LeadsPage;
