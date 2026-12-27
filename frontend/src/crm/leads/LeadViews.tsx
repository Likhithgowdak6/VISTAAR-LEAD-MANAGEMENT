/**
 * The three ways to look at the same page of leads.
 *
 * - TABLE: scanning many leads at once on a wide screen. Every column is a fact the server sent.
 * - PIPELINE: moving leads between stages, by dragging or with the keyboard-accessible select
 *   on each card (drag is never the only way).
 * - LIST: the phone, and anyone who prefers a narrow single column.
 *
 * Stage changes go through the existing `changeStage` endpoint and are shown only once the
 * server confirms them: a refused move leaves the card where it was and says why.
 */
import { useEffect, useRef, useState, type DragEvent } from 'react';

import { changeStage } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { errorMessage, type Conversation, type StageOption, type Tag } from '../../components/types';
import { cx } from '../ui/cx';
import { Icon } from '../ui/icons';
import { Spinner, StageMark, Tooltip } from '../ui/primitives';
import { describeStage, endStages, enquiryLine, isWaiting, pipelineOrder, relative } from './model';
import { AiChip, EventChip, LeadAvatar, ScoreChip, TagList, UnreadBadge, WaitingChip } from './parts';

export type LeadView = 'table' | 'board' | 'list';

interface ViewProps {
  rows: Conversation[];
  stages: StageOption[];
  tags: ReadonlyMap<string, Tag>;
  onOpen: (id: string) => void;
  activeId?: string | null;
}

const NO_DETAILS = 'No enquiry details yet';

function LeadName({ lead }: { lead: Conversation }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className={cx('truncate text-dense text-fg', lead.unreadCount ? 'font-semibold' : 'font-medium')}>{lead.displayName || 'Unnamed lead'}</span>
      <UnreadBadge count={lead.unreadCount} />
    </span>
  );
}

function Enquiry({ lead, lines = 1 }: { lead: Conversation; lines?: 1 | 2 }) {
  const text = enquiryLine(lead);
  return (
    <span className={cx('block text-meta', text ? 'text-fg-muted' : 'italic text-fg-subtle', lines === 1 ? 'truncate' : 'line-clamp-2')}>
      {text ?? NO_DETAILS}
    </span>
  );
}

function Activity({ lead, now }: { lead: Conversation; now: number }) {
  // Waiting already says how long ago they wrote; the plain time would repeat it.
  if (isWaiting(lead)) return <WaitingChip lead={lead} now={now} />;
  const last = relative(lead.lastMessageAt, now);
  return last ? <span className="tnum text-meta text-fg-subtle">{last}</span> : null;
}

// ---------------------------------------------------------------------------------------------
// Table
// ---------------------------------------------------------------------------------------------

/**
 * The clock the rows measure "waiting 3h" against. Read once on mount and then once a minute,
 * so renders stay pure and the relative times still move while the screen is left open.
 */
function useNow(intervalMs = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function LeadTable({ rows, stages, tags, onOpen, activeId }: ViewProps) {
  const now = useNow();
  return (
    <div className="@container">
    <table className="w-full table-fixed border-separate border-spacing-0 text-left" aria-label="Lead directory">
      <colgroup>
        <col />
        {/* Spacing units, not px: the chips in these cells grow with the desktop type scale. */}
        <col className="w-37" />
        {/* Intent folds away in a narrow container (a lead docked beside the table on a laptop) so the
            Lead column keeps room for names. */}
        <col className="hidden w-31 @min-[37.5rem]:table-column" />
        <col className="hidden w-41 @min-[67.5rem]:table-column" />
        <col className="hidden w-34 @min-[53.75rem]:table-column" />
        <col className="w-29" />
      </colgroup>
      <thead className="sticky top-0 z-[2] bg-surface">
        <tr className="text-caption font-medium text-fg-subtle">
          {['Lead', 'Stage', 'Intent', 'Event', 'AI', 'Activity'].map((label, index) => (
            <th key={label} scope="col"
              className={cx('h-8 border-b border-line px-3 font-medium first:pl-5 last:pr-5',
                index === 2 && 'hidden @min-[37.5rem]:table-cell', index === 3 && 'hidden @min-[67.5rem]:table-cell', index === 4 && 'hidden @min-[53.75rem]:table-cell', index === 5 && 'text-right')}>
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((lead) => {
          const stage = describeStage(stages, lead.stage);
          const open = () => onOpen(lead.id);
          return (
            <tr key={lead.id} onClick={open}
              className={cx('group cursor-default transition-colors duration-100 [&>td]:border-b [&>td]:border-line',
                activeId === lead.id ? 'bg-brand-soft' : 'hover:bg-surface-hover')}>
              <td className="py-2.5 pl-5 pr-3">
                <div className="flex min-w-0 items-center gap-3">
                  <LeadAvatar lead={lead} size={30} />
                  <div className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <button type="button" onClick={(event) => { event.stopPropagation(); open(); }}
                        className="-my-0.5 min-w-0 max-w-full shrink-0 rounded-[4px] py-0.5 text-left outline-offset-2 hover:underline hover:decoration-line-strong hover:underline-offset-2">
                        <LeadName lead={lead} />
                      </button>
                      <TagList ids={lead.tags ?? []} tags={tags} />
                    </span>
                    <Enquiry lead={lead} />
                  </div>
                </div>
              </td>
              <td className="px-3 py-2.5">
                <StageMark name={stage.label} index={stage.index} total={stage.total} color={stage.color} />
              </td>
              <td className="hidden px-3 py-2.5 @min-[37.5rem]:table-cell"><ScoreChip lead={lead} /></td>
              <td className="hidden px-3 py-2.5 @min-[67.5rem]:table-cell"><EventChip value={lead.eventDate} now={now} /></td>
              <td className="hidden px-3 py-2.5 @min-[53.75rem]:table-cell"><AiChip lead={lead} /></td>
              <td className="py-2.5 pl-3 pr-5 text-right"><Activity lead={lead} now={now} /></td>
            </tr>
          );
        })}
      </tbody>
    </table>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// List (phones, narrow panes)
// ---------------------------------------------------------------------------------------------

export function LeadList({ rows, stages, tags, onOpen, activeId }: ViewProps) {
  const now = useNow();
  return (
    <ul className="grid gap-3 bg-canvas p-3" aria-label="Leads">
      {rows.map((lead) => {
        const stage = describeStage(stages, lead.stage);
        const last = relative(lead.lastMessageAt, now);
        return (
          <li key={lead.id} className="overflow-hidden rounded-card border border-line border-l-4 bg-surface" style={{ borderLeftColor: stage.color }}>
            <button type="button" onClick={() => onOpen(lead.id)}
              className={cx('flex w-full items-start gap-3 px-4 py-3 text-left transition-colors duration-100 active:bg-surface-active',
                activeId === lead.id ? 'bg-brand-soft' : 'hover:bg-surface-hover')}>

              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1"><LeadName lead={lead} /></span>
                  {last ? <span className="tnum shrink-0 text-meta text-fg-subtle">{last}</span> : null}
                </span>
                <Enquiry lead={lead} />
                <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-fg-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-[3px]" style={{ background: stage.color }} aria-hidden="true" />
                    {stage.label}
                  </span>
                  <ScoreChip lead={lead} />
                  <WaitingChip lead={lead} now={now} />
                  <TagList ids={lead.tags ?? []} tags={tags} max={1} />
                  {lead.nextFollowUpAt ? (
                    <time dateTime={lead.nextFollowUpAt} className="w-full border-t border-line pt-2">
                      Follow-up · {new Date(lead.nextFollowUpAt).toLocaleString()}
                    </time>
                  ) : null}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// ---------------------------------------------------------------------------------------------
// Pipeline board
// ---------------------------------------------------------------------------------------------

const DRAG_TYPE = 'application/x-vistaar-lead';

function BoardCard({ lead, stages, moveTargets, saving, onOpen, onMove, now }: {
  lead: Conversation; stages: StageOption[]; moveTargets: StageOption[]; saving: boolean;
  onOpen: (id: string) => void; onMove: (lead: Conversation, stage: string) => void; now: number;
}) {
  const [dragging, setDragging] = useState(false);
  const current = describeStage(stages, lead.stage);
  return (
    <li draggable={!saving}
      onDragStart={(event) => { event.dataTransfer.setData(DRAG_TYPE, lead.id); event.dataTransfer.effectAllowed = 'move'; setDragging(true); }}
      onDragEnd={() => setDragging(false)}
      className={cx('group relative rounded-card border border-line bg-surface p-3 shadow-[var(--shadow-1)] transition-[box-shadow,opacity,transform] duration-150',
        'hover:border-line-strong hover:shadow-[var(--shadow-2)]', dragging && 'rotate-[0.6deg] opacity-50', saving && 'opacity-70')}>
      <button type="button" onClick={() => onOpen(lead.id)} className="flex w-full min-w-0 items-start gap-2.5 text-left after:absolute after:inset-0 after:content-['']">
        <LeadAvatar lead={lead} size={26} />
        <span className="min-w-0 flex-1">
          <LeadName lead={lead} />
          <Enquiry lead={lead} lines={2} />
        </span>
      </button>
      <div className="mt-2.5 flex items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
          <ScoreChip lead={lead} showLabel={false} />
          <WaitingChip lead={lead} now={now} />
          <EventChip value={lead.eventDate} now={now} />
        </div>
        {saving ? <Spinner size={13} className="text-fg-subtle" /> : null}
        {/* The keyboard and screen-reader way to move a lead; dragging is a shortcut, never the only route. */}
        <Tooltip label="Move to stage">
          <span className="relative z-[1] inline-grid h-6 w-6 place-items-center rounded-[5px] text-fg-subtle opacity-60 transition-opacity duration-100 focus-within:opacity-100 focus-within:ring-2 focus-within:ring-brand hover:bg-surface-hover hover:text-fg group-hover:opacity-100">
            <Icon name="arrowRight" size={13} className="pointer-events-none" />
            {/* A real select: the keyboard and screen-reader way to move a lead. The chosen option
                text is hidden because the lane heading already says which stage it is in. */}
            <select aria-label={`Stage for ${lead.displayName || 'unnamed lead'}`} value={lead.stage} disabled={saving}
              onChange={(event) => onMove(lead, event.target.value)}
              className="absolute inset-0 h-full w-full min-w-0 cursor-pointer appearance-none bg-transparent bg-none p-0 text-transparent outline-none focus-visible:shadow-none">
              {!moveTargets.some((stage) => stage.key === lead.stage) ? <option value={lead.stage}>{current.label}</option> : null}
              {moveTargets.map((stage) => <option key={stage.key} value={stage.key}>{stage.label}</option>)}
            </select>
          </span>
        </Tooltip>
      </div>
    </li>
  );
}

function Lane({ stage, leads, stages, moveTargets, saving, accepts, onOpen, onMove, onDropLead, now, muted }: {
  stage: { key: string; label: string }; leads: Conversation[]; stages: StageOption[]; moveTargets: StageOption[];
  saving: string[]; accepts: boolean; onOpen: (id: string) => void; onMove: (lead: Conversation, stage: string) => void;
  onDropLead: (id: string, stage: string) => void; now: number; muted?: boolean;
}) {
  const [over, setOver] = useState(false);
  const meta = describeStage(stages, stage.key);
  const onDragOver = (event: DragEvent) => {
    if (!accepts || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (!over) setOver(true);
  };
  return (
    <section aria-label={stage.label} onDragOver={onDragOver} onDragLeave={() => setOver(false)}
      onDrop={(event) => { event.preventDefault(); setOver(false); if (accepts) onDropLead(event.dataTransfer.getData(DRAG_TYPE), stage.key); }}
      className={cx('flex w-72 shrink-0 flex-col rounded-panel transition-[background-color,box-shadow] duration-150',
        over ? 'bg-brand-soft shadow-[inset_0_0_0_1.5px_var(--brand)]' : 'bg-surface-sunken', muted && 'w-62')}>
      <header className="flex h-10 shrink-0 items-center gap-2 px-3">
        <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: muted ? 'var(--fg-subtle)' : meta.color }} aria-hidden="true" />
        <h2 className="min-w-0 flex-1 truncate text-dense font-semibold text-fg">{stage.label}</h2>
        <span className="tnum text-meta text-fg-subtle">{leads.length}</span>
      </header>
      {leads.length ? (
        <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
          {leads.map((lead) => (
            <BoardCard key={lead.id} lead={lead} stages={stages} moveTargets={moveTargets} saving={saving.includes(lead.id)}
              onOpen={onOpen} onMove={onMove} now={now} />
          ))}
        </ul>
      ) : (
        <p className={cx('mx-2 mb-2 grid min-h-18 place-items-center rounded-card border border-dashed text-meta text-fg-subtle',
          over ? 'border-brand' : 'border-line-strong')}>
          {accepts ? 'Drop a lead here' : 'No leads on this page'}
        </p>
      )}
    </section>
  );
}

export function LeadBoard({ rows, stages, onOpen, onUpdated }: Omit<ViewProps, 'tags' | 'activeId'> & { onUpdated: (lead: Conversation) => void }) {
  const { authedRequest } = useAuth();
  const [saving, setSaving] = useState<string[]>([]);
  const pending = useRef(new Set<string>());
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const now = useNow();

  const sequence = pipelineOrder(stages);
  const ends = endStages(stages);
  const moveTargets = [...sequence, ...ends];
  const placed = new Set(moveTargets.map((stage) => stage.key));
  const unplaced = rows.filter((lead) => !placed.has(lead.stage));

  async function move(lead: Conversation, key: string) {
    if (key === lead.stage || pending.current.has(lead.id)) return;
    const destination = moveTargets.find((stage) => stage.key === key);
    if (!destination) return;
    pending.current.add(lead.id);
    setSaving([...pending.current]);
    setNotice(null);
    try {
      const response = await authedRequest((token) => changeStage({ token, conversationId: lead.id, stage: key }));
      if (!response.data) throw new Error('Stage change was not confirmed.');
      onUpdated(response.data);
      setNotice({ text: `${lead.displayName || 'Lead'} moved to ${destination.label}.`, error: false });
    } catch (error) {
      setNotice({ text: errorMessage(error, 'Couldn’t change the lead stage.'), error: true });
    } finally {
      pending.current.delete(lead.id);
      setSaving([...pending.current]);
    }
  }

  const drop = (id: string, key: string) => {
    const lead = rows.find((row) => row.id === id);
    if (lead) void move(lead, key);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto px-5 pb-4 pt-1" aria-label="Lead pipeline">
        {sequence.map((stage) => (
          <Lane key={stage.key} stage={stage} leads={rows.filter((lead) => lead.stage === stage.key)} stages={stages}
            moveTargets={moveTargets} saving={saving} accepts onOpen={onOpen} onMove={move} onDropLead={drop} now={now} />
        ))}
        {ends.map((stage) => (
          <Lane key={stage.key} stage={stage} leads={rows.filter((lead) => lead.stage === stage.key)} stages={stages}
            moveTargets={moveTargets} saving={saving} accepts onOpen={onOpen} onMove={move} onDropLead={drop} now={now} muted />
        ))}
        {unplaced.length ? (
          <Lane stage={{ key: 'other', label: 'Other stages' }} leads={unplaced} stages={stages} moveTargets={moveTargets}
            saving={saving} accepts={false} onOpen={onOpen} onMove={move} onDropLead={drop} now={now} muted />
        ) : null}
      </div>
      {notice ? (
        <div role={notice.error ? 'alert' : 'status'}
          className={cx('anim-rise pointer-events-auto fixed bottom-5 left-1/2 z-[70] flex -translate-x-1/2 items-center gap-2 rounded-card px-3.5 py-2.5 text-dense shadow-[var(--shadow-3)]',
            notice.error ? 'bg-negative text-fg-on-solid' : 'bg-fg text-surface')}>
          <Icon name={notice.error ? 'alertCircle' : 'checkCircle'} size={15} />
          {notice.text}
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="-mr-1 ml-1 grid h-6 w-6 place-items-center rounded-[5px] opacity-70 hover:opacity-100">
            <Icon name="x" size={13} />
          </button>
        </div>
      ) : null}
    </div>
  );
}
