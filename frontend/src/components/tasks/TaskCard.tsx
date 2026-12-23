import { type ReactNode } from 'react';

import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, Pill, Spinner, type Tone } from '../../crm/ui/primitives';
import { formatDueLabel, isTaskOverdue, taskStatusLabel } from '../../lib/task-grouping';
import { type TaskListItem } from '../types';

/**
 * One row of the Tasks screen.
 *
 * TWO TARGETS IN ONE CARD, and keeping them apart is the whole layout problem. The circle on
 * the left completes the task; everything else opens it. They are separate buttons rather than
 * one card with a nested control, so a tap near the circle can never be read as "open" and a
 * screen reader announces two distinct actions instead of a card that does something
 * mysterious depending on where you touched it.
 *
 * THE CARD IS NOT A LINK. Opening a task navigates the shell's own state - there is no router
 * here - so an anchor would promise a URL that does not exist.
 */

type Props = {
  task: TaskListItem;
  /** The clock the late/overdue wording is judged against. Passed so a list cannot self-disagree. */
  now: number;
  busy: boolean;
  onOpen: (task: TaskListItem) => void;
  onComplete: (task: TaskListItem) => void;
  /**
   * Reschedule and cancel live ON THE CARD rather than only inside the reminder dialog.
   *
   * The dialog is conversation-scoped - it finds a reminder by looking through its lead's list -
   * so a PERSONAL reminder cannot be opened in it at all. Leaving these there only would mean
   * half the rows on this screen could be completed but never moved or called off.
   */
  onReschedule: (task: TaskListItem) => void;
  onCancel: (task: TaskListItem) => void;
  onDelete: (task: TaskListItem) => void;
};

/**
 * The row is laid out by the room it has, measured in rem, not by the window: one line only when
 * the task's name still fits beside everything else, two lines below that, and with very large
 * text on a phone the actions move under it. The name is what the row is for, so it goes last.
 */
const BODY = 'min-w-0 flex-1 py-1.5 @max-[18rem]:basis-[70%]';

/** The tappable middle of a card, or just its text when there is nothing to open. */
const Body = ({
  openable,
  onOpen,
  children,
}: {
  openable: boolean;
  onOpen: () => void;
  children: ReactNode;
}) =>
  openable ? (
    <button type="button" onClick={onOpen} className={cx(BODY, 'focus-inset rounded-ctl text-left')}>
      {children}
    </button>
  ) : (
    <div className={BODY}>{children}</div>
  );

const TaskCard = ({ task, now, busy, onOpen, onComplete, onReschedule, onCancel, onDelete }: Props) => {
  const late = isTaskOverdue(task, now);
  const pending = task.status === 'pending';
  const title = task.title?.trim() || task.note?.trim() || `${task.type} task`;
  const statusLabel = taskStatusLabel(task, now);
  const openTarget = task.lead?.conversationId ?? task.conversationId;
  const leadName = task.lead?.displayName ?? null;

  const statusTone: Tone = late
    ? 'negative'
    : task.status === 'completed'
      ? 'positive'
      : 'neutral';

  return (
    <li
      data-testid="task-card"
      data-status={task.status}
      data-late={late}
      className="@container transition-colors duration-100 hover:bg-surface-hover"
    >
      <div className="flex min-h-12 items-center gap-1.5 px-2 @max-[18rem]:flex-wrap sm:gap-2 sm:px-3">
        {/* Only pending work can be completed, so for closed rows this is a static marker rather
            than a dead button that looks tappable. */}
        {pending ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => onComplete(task)}
            aria-label={`Complete ${title}`}
            title="Mark complete"
            className="group/check grid h-10 w-10 shrink-0 place-items-center rounded-full disabled:cursor-not-allowed sm:h-8 sm:w-8"
          >
            {busy ? (
              <Spinner size={16} className="text-fg-subtle" />
            ) : (
              <span
                className={cx(
                  'grid h-4.5 w-4.5 place-items-center rounded-full border-[1.5px] transition-colors duration-150 group-hover/check:border-positive group-hover/check:bg-positive-soft',
                  late ? 'border-negative/70' : 'border-line-strong',
                )}
              >
                <Icon
                  name="check"
                  size={11}
                  strokeWidth={3}
                  className="text-positive opacity-0 transition-opacity duration-150 group-hover/check:opacity-100"
                />
              </span>
            )}
          </button>
        ) : (
          <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center sm:h-8 sm:w-8">
            <span
              className={cx(
                'grid h-4.5 w-4.5 place-items-center rounded-full',
                task.status === 'completed'
                  ? 'bg-positive text-fg-on-solid'
                  : 'border-[1.5px] border-line-strong text-fg-subtle',
              )}
            >
              <Icon name={task.status === 'completed' ? 'check' : 'x'} size={11} strokeWidth={3} />
            </span>
          </span>
        )}

        {/*
          A PERSONAL REMINDER HAS NOWHERE TO OPEN. It belongs to no lead, and the reminder-detail
          dialog finds a reminder by looking through its conversation's list - so there is no
          destination to send anybody to. Rendered as plain text rather than a button that looks
          tappable and then does nothing; its Complete, Reschedule and Cancel still work.
        */}
        <Body openable={Boolean(openTarget)} onOpen={() => onOpen(task)}>
          <span className="flex min-w-0 flex-col gap-0.5 @min-[62rem]:flex-row @min-[62rem]:items-center @min-[62rem]:gap-4">
            <span
              className={cx(
                'line-clamp-2 min-w-0 break-words text-dense font-medium @min-[62rem]:flex-1',
                pending ? 'text-fg' : 'text-fg-muted',
              )}
            >
              {title}
            </span>

            <span className="flex min-w-0 items-center gap-1.5 text-meta @min-[62rem]:contents @min-[62rem]:text-dense">
              {/* Null for a personal reminder, and then the line simply has no customer on it -
                  better than a blank where a name goes, which reads as a failed load. On a wide
                  screen the column stays, empty, so the due times below still line up. */}
              <span
                className={cx(
                  'min-w-0 truncate text-fg-muted @min-[62rem]:w-40 @min-[62rem]:shrink-0',
                  !leadName && 'hidden @min-[62rem]:block',
                )}
              >
                {leadName}
              </span>
              {leadName ? (
                <span aria-hidden="true" className="text-fg-subtle @min-[62rem]:hidden">
                  ·
                </span>
              ) : null}
              <span
                className={cx(
                  'tnum shrink-0 whitespace-nowrap @min-[62rem]:w-32 @min-[62rem]:text-right',
                  late ? 'font-medium text-negative' : 'text-fg-muted',
                )}
              >
                {formatDueLabel(task, now)}
              </span>
            </span>
          </span>
        </Body>

        {/* Visually dropped on a phone for room - overdue still reads in red on the due label -
            but kept for screen readers, since a closed row's check or cross is decorative. */}
        <Pill tone={statusTone} className="max-sm:sr-only">
          {statusLabel}
        </Pill>

        {/* Outside the "open" button, not nested in it: a button inside a button is invalid HTML
            and the browser's own fix-up moves it out of the card entirely. Only for pending
            work - a completed task has nothing left to move or call off. */}
        {pending ? (
          <div className="flex shrink-0 items-center">
            <Button
              variant="ghost"
              size="sm"
              icon="clock"
              disabled={busy}
              onClick={() => onReschedule(task)}
              aria-label={`Reschedule ${title}`}
              title="Reschedule"
              className="max-sm:h-10 max-sm:w-10 max-sm:px-0"
            >
              <span className="hidden sm:inline">Reschedule</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon="x"
              disabled={busy}
              onClick={() => onCancel(task)}
              aria-label={`Cancel ${title}`}
              title="Cancel task"
              className="hover:bg-negative-soft hover:text-negative max-sm:h-10 max-sm:w-10 max-sm:px-0"
            >
              <span className="hidden lg:inline">Cancel</span>
            </Button>
          </div>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          icon="trash"
          disabled={busy}
          onClick={() => onDelete(task)}
          aria-label={`Delete ${title}`}
          title="Delete task"
          className="shrink-0 hover:bg-negative-soft hover:text-negative max-sm:h-10 max-sm:w-10 max-sm:px-0"
        >
          <span className="hidden lg:inline">Delete</span>
        </Button>
      </div>
    </li>
  );
};

export default TaskCard;
