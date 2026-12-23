import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  cancelFollowUp,
  completeFollowUp,
  deleteFollowUp,
  listOrganizationTasks,
  rescheduleFollowUp,
} from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import ConfirmDialog from '../components/ConfirmDialog';
import RescheduleReminderDialog from '../components/reminders/RescheduleReminderDialog';
import CreateTaskDialog from '../components/tasks/CreateTaskDialog';
import TaskCard from '../components/tasks/TaskCard';
import {
  type AuthValue,
  errorMessage,
  type TaskCounts,
  type TaskListItem,
  type TaskScope,
  type TaskStatusFilter,
} from '../components/types';
import { cx } from '../crm/ui/cx';
import { Icon } from '../crm/ui/icons';
import { Button, EmptyState, ErrorState, Input, Skeleton } from '../crm/ui/primitives';
import { useIsMobileViewport } from '../hooks/useMobileBackLayer';
import { hasPermission, PERMISSIONS } from '../lib/permissions';
import { groupTasks } from '../lib/task-grouping';

/**
 * Every task in one place, instead of one lead at a time.
 *
 * WHY A SCREEN RATHER THAN A WIDER LEAD PANEL. Reminders live inside a conversation's Details
 * panel, which answers "what do I owe THIS customer". It cannot answer "what am I late on",
 * because that question spans leads - and the owner's actual morning is the second question.
 *
 * THE SERVER DOES THE WORK, DELIBERATELY. Scope, status, search, ordering, pagination and the
 * counts are all decided in one aggregation (see findOrganizationTasks). Fetching conversations
 * and stitching their reminders together here would be N+1, could not sort or count across the
 * whole set - so page 2 would be meaningless - and would quietly turn the Team tab into a
 * client-side filter, which is not a permission check.
 */

const PAGE_SIZE = 25;

/** The chips, in the order the reference layout shows them. */
const CHIPS: readonly { value: TaskStatusFilter; label: string; dot: string; count: keyof TaskCounts }[] =
  [
    { value: 'pending', label: 'Pending', dot: 'bg-brand', count: 'pending' },
    { value: 'late', label: 'Late', dot: 'bg-negative', count: 'overdue' },
    { value: 'completed', label: 'Done', dot: 'bg-positive', count: 'completed' },
    { value: 'cancelled', label: 'Cancelled', dot: 'bg-fg-subtle', count: 'cancelled' },
  ];

const EMPTY_COUNTS: TaskCounts = {
  total: 0,
  pending: 0,
  overdue: 0,
  completed: 0,
  cancelled: 0,
};

type Props = {
  /**
   * Opens the lead, and the exact reminder when there is one.
   *
   * The same path a tapped WhatsApp link takes - see AppShell - so a task opened here and a
   * reminder opened from a notification land identically. A personal reminder has no
   * conversation, so it passes null and the shell leaves the inbox where it is.
   */
  onOpenTask: (target: { conversationId: string | null; reminderId: string }) => void;
  onTaskDeleted?: () => void;
};

const TasksPage = ({ onOpenTask, onTaskDeleted }: Props) => {
  const { authedRequest, permissions } = useAuth() as AuthValue;
  const canManage = hasPermission(permissions, PERMISSIONS.CRM_TASKS_MANAGE);
  /**
   * The Team tab, gated on the permission that already decides whether somebody may see work
   * that is not theirs. Hiding it is a COURTESY - the real gate is in followup.service.ts,
   * because `scope` travels in a query string and anyone can type one.
   */
  const canSeeTeam = hasPermission(permissions, PERMISSIONS.CONVERSATIONS_READ_ALL);
  /** Below the shell's own breakpoint the create button floats above the bottom bar. */
  const mobile = useIsMobileViewport();

  const [scope, setScope] = useState<TaskScope>('mine');
  const [status, setStatus] = useState<TaskStatusFilter | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);

  const [items, setItems] = useState<TaskListItem[]>([]);
  const [counts, setCounts] = useState<TaskCounts>(EMPTY_COUNTS);
  const [matched, setMatched] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [rescheduling, setRescheduling] = useState<TaskListItem | null>(null);
  const [deleting, setDeleting] = useState<TaskListItem | null>(null);
  /** Bumped after a mutation, to refetch from the first page rather than patch rows in place. */
  const [refreshKey, setRefreshKey] = useState(0);

  /**
   * The clock the whole list is judged against, stamped when a page arrives rather than read
   * during render - `Date.now()` in a render is impure, and would let two renders disagree
   * about whether the same task is late.
   */
  const [listLoadedAt, setListLoadedAt] = useState(() => Date.now());

  // Typing a customer's name should not fire a request per keystroke. 300ms is long enough to
  // collapse a word and short enough not to feel laggy.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput);
      setPage(0);
    }, 300);

    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (!canManage) {
      return;
    }

    let cancelled = false;
    const append = page > 0;

    if (append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }

    authedRequest((token) =>
      listOrganizationTasks({
        token,
        scope,
        status,
        search,
        limit: PAGE_SIZE,
        skip: page * PAGE_SIZE,
      }),
    )
      .then((payload) => {
        // A response that arrived after the filters changed would overwrite the newer list
        // with older rows, which looks exactly like the filter not working.
        if (cancelled) {
          return;
        }

        const rows = payload.data ?? [];
        const meta = (payload.meta ?? {}) as { matched?: number; counts?: TaskCounts };

        setItems((current) => (append ? [...current, ...rows] : rows));
        setCounts(meta.counts ?? EMPTY_COUNTS);
        setMatched(meta.matched ?? rows.length);
        setListLoadedAt(Date.now());
        setError(null);
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setError(errorMessage(loadError, 'Unable to load tasks.'));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setLoadingMore(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [authedRequest, canManage, scope, status, search, page, refreshKey]);

  const reload = useCallback(() => {
    // Back to the first page rather than patching the changed row: completing a task moves it
    // between sections and changes four counts, and a patched row would leave the chips lying.
    setPage(0);
    setRefreshKey((value) => value + 1);
  }, []);

  const transition = async (
    task: TaskListItem,
    makeRequest: (token: string | null) => Promise<unknown>,
  ) => {
    if (busyId) {
      return;
    }

    setBusyId(task.id);
    setError(null);

    try {
      await authedRequest(makeRequest);
      reload();
    } catch (actionError: unknown) {
      setError(errorMessage(actionError, 'Unable to update the task.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleComplete = (task: TaskListItem) =>
    void transition(task, (token) => completeFollowUp({ token, taskId: task.id }));

  const handleCancel = (task: TaskListItem) => {
    // The same confirmation the lead panel asks for, because it is the same irreversible
    // action: cancelling stops a reminder ringing and this API cannot undo it.
    if (!window.confirm('Cancel this task? Its reminder will not ring.')) {
      return;
    }

    void transition(task, (token) => cancelFollowUp({ token, taskId: task.id }));
  };

  const handleOpen = (task: TaskListItem) =>
    onOpenTask({ conversationId: task.lead?.conversationId ?? task.conversationId, reminderId: task.id });

  const grouped = useMemo(() => groupTasks(items, listLoadedAt), [items, listLoadedAt]);
  const hasMore = items.length < matched;

  if (!canManage) {
    return (
      <div className="px-4 py-5 sm:px-6 lg:px-8">
        <EmptyState
          icon="lock"
          title="Tasks are not available for your role"
          body="Ask an administrator for task management access."
        />
      </div>
    );
  }

  const selectScope = (next: TaskScope) => {
    setScope(next);
    setPage(0);
  };

  const selectStatus = (next: TaskStatusFilter) => {
    // Tapping the active chip clears it, which is the only way back to "everything" without a
    // fifth chip that says All.
    setStatus((current) => (current === next ? null : next));
    setPage(0);
  };

  const section = (label: string, tasks: TaskListItem[], tone: 'negative' | 'neutral') =>
    tasks.length === 0 ? null : (
      <section className="border-t border-line first:border-t-0">
        <h2 className="flex h-9 items-center gap-2 bg-surface-sunken px-4 text-meta font-semibold">
          <span className={tone === 'negative' ? 'text-negative' : 'text-fg-muted'}>{label}</span>
          <span className="tnum font-normal text-fg-subtle">{tasks.length}</span>
        </h2>
        <ul className="divide-y divide-line border-t border-line">
          {tasks.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              now={listLoadedAt}
              busy={busyId === task.id}
              onOpen={handleOpen}
              onComplete={handleComplete}
              onReschedule={setRescheduling}
              onCancel={handleCancel}
              onDelete={setDeleting}
            />
          ))}
        </ul>
      </section>
    );

  const firstLoad = loading && items.length === 0;

  return (
    <div className="relative mx-auto w-full max-w-5xl px-4 xl:max-w-6xl py-5 sm:px-6 sm:py-6 lg:px-8">
      {/* On a phone the app bar carries the title and the round button adds a task, so this row is
          empty there and takes no space. */}
      <header className="flex items-center gap-3 lg:min-h-8">
        <h1 className="flex min-w-0 items-baseline gap-2 text-title font-semibold tracking-[-0.01em] text-fg">
          Tasks
          {/* The total across every status, so the headline does not change meaning when a chip
              narrows the list below it. */}
          {!firstLoad ? (
            <span className="tnum text-dense font-normal text-fg-subtle">
              {counts.total} {counts.total === 1 ? 'task' : 'tasks'}
            </span>
          ) : null}
        </h1>
        {!mobile ? (
          <Button variant="primary" size="sm" icon="plus" onClick={() => setCreating(true)} className="ml-auto">
            New task
          </Button>
        ) : null}
      </header>

      <div className="flex flex-col gap-2.5 lg:mt-4 lg:flex-row lg:items-center">
        <div className="flex flex-wrap items-center gap-2">
          {/* Mine / Team. Only rendered when the permission allows it - see canSeeTeam. */}
          <div
            role="group"
            aria-label="Whose tasks"
            className="inline-flex rounded-[7px] bg-surface-sunken p-0.5 ring-1 ring-inset ring-line"
          >
            {(canSeeTeam ? (['mine', 'team'] as const) : (['mine'] as const)).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => selectScope(value)}
                aria-pressed={scope === value}
                className={cx(
                  'h-9 rounded-[5px] px-3 text-dense font-medium transition-[background-color,color,box-shadow] duration-150 sm:h-7',
                  scope === value
                    ? 'bg-surface text-fg shadow-[var(--shadow-1),0_0_0_1px_var(--line)]'
                    : 'text-fg-muted hover:text-fg',
                )}
              >
                {value === 'mine' ? 'Mine' : 'Team'}
              </button>
            ))}
          </div>

          <span aria-hidden="true" className="mx-0.5 hidden h-5 w-px bg-line sm:block" />

          {/* The counts ride on the chips rather than sitting in a separate stat row: a chip that
              says "Late 14" is both the number and the way to see those fourteen. */}
          {CHIPS.map((chip) => {
            const on = status === chip.value;

            return (
              <button
                key={chip.value}
                type="button"
                data-testid={`task-chip-${chip.value}`}
                onClick={() => selectStatus(chip.value)}
                aria-pressed={on}
                className={cx(
                  'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-ctl border px-2.5 text-dense transition-colors duration-100 sm:h-7 sm:px-2',
                  on
                    ? 'border-brand/40 bg-brand-soft font-medium text-brand-fg'
                    : 'border-line bg-surface text-fg-muted hover:border-line-strong hover:text-fg',
                )}
              >
                <span aria-hidden="true" className={cx('h-1.5 w-1.5 rounded-full', chip.dot)} />
                {chip.label}
                <span className={cx('tnum', on ? 'text-brand-fg' : 'text-fg-subtle')}>
                  {counts[chip.count]}
                </span>
              </button>
            );
          })}
        </div>

        <Input
          icon="search"
          type="search"
          aria-label="Search tasks"
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          placeholder="Search by customer or task…"
          className="w-full lg:ml-auto lg:w-72"
        />
      </div>

      <div className="mt-4 grid gap-3">
        {error ? <ErrorState message={error} onRetry={reload} /> : null}

        {firstLoad ? <LoadingRows /> : null}

        {!loading && !error && items.length === 0 ? (
          <div className="rounded-panel border border-line bg-surface">
            <EmptyState
              compact
              icon={search ? 'search' : 'tasks'}
              title={search ? 'Nothing matches that search' : 'No tasks here'}
              body={
                search
                  ? 'Try a customer’s name, or part of a task title.'
                  : scope === 'team'
                    ? 'Nobody on the team has tasks in this view.'
                    : 'Add one with New task, or from a lead’s Details panel.'
              }
            />
          </div>
        ) : null}

        {/* Sections describe the page that is loaded. With pagination a group can continue onto
            the next page - the server's ordering keeps that coherent (overdue first), and Load
            more appends rather than replacing. */}
        {items.length > 0 ? (
          <div
            className={cx(
              'overflow-hidden rounded-panel border border-line bg-surface shadow-[var(--shadow-1)] transition-opacity duration-150',
              loading && 'opacity-60',
            )}
            aria-busy={loading || undefined}
          >
            {section('Overdue', grouped.overdue, 'negative')}
            {section('Due today', grouped.today, 'neutral')}
            {section('Upcoming', grouped.upcoming, 'neutral')}
            {section('Closed', grouped.closed, 'neutral')}

            {hasMore && !loading ? (
              <div className="border-t border-line p-1.5">
                <Button
                  variant="ghost"
                  disabled={loadingMore}
                  onClick={() => setPage((value) => value + 1)}
                  className="w-full max-sm:h-10"
                >
                  {loadingMore ? 'Loading…' : `Load more (${matched - items.length} left)`}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* On a phone the create button is fixed and thumb-reachable, above the bottom bar, and in
          Vistaar's one accent rather than a second colour that would read as a different
          product. On a wide screen it sits in the page header instead. */}
      {mobile ? (
        <button
          type="button"
          onClick={() => setCreating(true)}
          aria-label="New task"
          className="pressable fixed bottom-20 right-5 z-10 grid h-14 w-14 place-items-center rounded-full bg-brand-solid text-fg-on-solid shadow-[var(--shadow-3)] hover:bg-brand-solid-hover"
        >
          <Icon name="plus" size={24} />
        </button>
      ) : null}

      {creating ? (
        <CreateTaskDialog onClose={() => setCreating(false)} onCreated={reload} />
      ) : null}

      {/* The same dialog the lead panel and the reminder detail use, so rescheduling behaves
          identically wherever it is reached from - including its past-time validation. */}
      {deleting ? (
        <ConfirmDialog
          title="Delete this task?"
          message="The task will disappear from the list. Any pending reminder will be cancelled."
          confirmLabel="Delete task"
          tone="danger"
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const { id } = deleting;
            setDeleting(null);
            void transition(deleting, async (token) => {
              await deleteFollowUp({ token, taskId: id });
              onTaskDeleted?.();
            });
          }}
        />
      ) : null}
      {rescheduling ? (
        <RescheduleReminderDialog
          title={rescheduling.title?.trim() || `${rescheduling.type} task`}
          dueAt={rescheduling.dueAt ?? ''}
          busy={busyId === rescheduling.id}
          error={error}
          onCancel={() => setRescheduling(null)}
          onSave={(dueAtIso: string) => {
            const task = rescheduling;
            setRescheduling(null);
            void transition(task, (token) =>
              rescheduleFollowUp({
                token,
                taskId: task.id,
                // The zone the new time was CHOSEN in, so the task is later displayed as what
                // the person actually typed rather than translated into its original zone.
                dueAt: dueAtIso,
                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              }),
            );
          }}
        />
      ) : null}
    </div>
  );
};

/** Placeholder rows shaped like the list: a section header, then a circle, a title and a due time. */
function LoadingRows() {
  return (
    <div
      role="status"
      className="overflow-hidden rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]"
    >
      <span className="sr-only">Loading tasks…</span>
      <div className="flex h-9 items-center border-b border-line bg-surface-sunken px-4">
        <Skeleton className="h-2.5 w-16 rounded" />
      </div>
      <div className="divide-y divide-line">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex h-12 items-center gap-3 px-4" style={{ opacity: 1 - index * 0.12 }}>
            <Skeleton className="h-4.5 w-4.5 rounded-full" />
            <Skeleton className="h-3 rounded" style={{ width: `${30 + ((index * 17) % 28)}%` }} />
            <Skeleton className="ml-auto hidden h-3 w-24 rounded md:block" />
            <Skeleton className="h-3 w-16 rounded" />
          </div>
        ))}
      </div>
    </div>
  );
}

export default TasksPage;
