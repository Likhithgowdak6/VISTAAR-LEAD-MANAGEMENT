/**
 * One turn in the assistant conversation.
 *
 * THE TWO SIDES LOOK DELIBERATELY DIFFERENT. The owner's question is a compact right-aligned
 * bubble; the assistant's answer is a full-width block beside the AI mark. That asymmetry is not decoration — the
 * answers contain lead names, scores and quoted customer messages, and a transcript where both
 * sides look alike is one where a glance cannot tell what the business said from what the
 * assistant inferred.
 */
import { type ReactNode } from 'react';

import { type AssistantStep } from '../../api/endpoints';
import { Icon } from '../../crm/ui/icons';
import AssistantSteps from './AssistantSteps';

export interface AssistantMessageProps {
  role: 'user' | 'assistant';
  content: string;
  steps?: AssistantStep[];
  stoppedEarly?: boolean;
  usedHistory?: boolean;
}

/**
 * A SAFE SUBSET OF MARKDOWN, built as React elements — never `dangerouslySetInnerHTML`.
 *
 * The model writes markdown whether or not it is asked to: `**bold**`, bullet lists, and pipe
 * tables for anything comparative. The first version of this component rendered the text
 * verbatim, which was safe but looked broken — real answers came out reading
 * `**Ananya Reddy is hot (score 92)**`. Browser testing found that; the component tests did
 * not, because they asserted on text content, which matched either way.
 *
 * The answer is derived from attacker-controllable WhatsApp messages, so the escaping rule is
 * absolute: every fragment below becomes a React child, which React escapes. An HTML-injecting
 * markdown library here would turn a customer's message into a script tag.
 */
const BOLD = /\*\*(.+?)\*\*/g;

/** `**bold**` → <strong>, everything else left as escaped text. */
const inline = (text: string, keyPrefix: string) => {
  const parts: ReactNode[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(BOLD)) {
    const start = match.index ?? 0;

    if (start > lastIndex) {
      parts.push(text.slice(lastIndex, start));
    }

    parts.push(
      <strong key={`${keyPrefix}-b-${start}`} className="font-semibold text-fg">
        {match[1]}
      </strong>,
    );
    lastIndex = start + match[0].length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return parts.length > 0 ? parts : [text];
};

const isTableRow = (line: string) => line.startsWith('|') && line.endsWith('|');
const isTableDivider = (line: string) => /^\|[\s:|-]+\|$/.test(line);

const cells = (line: string) =>
  line.slice(1, -1).split('|').map((cell) => cell.trim());

const renderTable = (lines: string[], blockIndex: number) => {
  const [header, ...rest] = lines;
  const body = rest.filter((line) => !isTableDivider(line));

  return (
    /* `w-auto` inside an `inline-block` wrapper, NOT `w-full`. A two-column table stretched
       across a 1440px pane puts half a screen of whitespace between a lead's name and its
       score, which is harder to read than the markdown it replaced. Sizing to content keeps
       related values adjacent; the wrapper still scrolls when a wide table needs it. */
    <div key={blockIndex} className="-mx-1 overflow-x-auto px-1">
      <table className="tnum w-auto min-w-[16rem] max-w-full border-collapse overflow-hidden rounded-card bg-surface text-left text-dense ring-1 ring-inset ring-line">
        <thead>
          <tr className="bg-surface-sunken">
            {cells(header).map((cell, index) => (
              <th
                key={index}
                className="h-9 whitespace-nowrap px-3 text-meta font-medium text-fg-muted"
              >
                {inline(cell, `h${index}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((line, rowIndex) => (
            <tr
              key={rowIndex}
              className="border-t border-line"
            >
              {cells(line).map((cell, cellIndex) => (
                <td
                  key={cellIndex}
                  className="px-3 py-2 align-top text-fg"
                >
                  {inline(cell, `r${rowIndex}c${cellIndex}`)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const renderBody = (content: string) =>
  content
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block, blockIndex) => {
      const lines = block.split('\n').map((line) => line.trim()).filter(Boolean);

      // A table needs a header and at least one more row, or a stray pipe in prose becomes a
      // one-column table.
      if (lines.length >= 2 && lines.every(isTableRow)) {
        return renderTable(lines, blockIndex);
      }

      const isList = lines.length > 0 && lines.every((line) => /^[-*•]\s+/.test(line));

      if (isList) {
        return (
          <ul key={blockIndex} className="list-none space-y-1.5">
            {lines.map((line, lineIndex) => (
              <li key={lineIndex} className="flex gap-2.5">
                <span
                  aria-hidden="true"
                  className="mt-[0.6rem] h-1.5 w-1.5 shrink-0 rounded-full bg-fg-subtle"
                />
                <span>{inline(line.replace(/^[-*•]\s+/, ''), `l${blockIndex}-${lineIndex}`)}</span>
              </li>
            ))}
          </ul>
        );
      }

      return (
        <p key={blockIndex} className="whitespace-pre-wrap break-words">
          {inline(block, `p${blockIndex}`)}
        </p>
      );
    });

const AssistantMessage = ({
  role,
  content,
  steps,
  stoppedEarly,
  usedHistory,
}: AssistantMessageProps) => {
  if (role === 'user') {
    return (
      <div className="flex justify-end">
        <div
          data-testid="assistant-question"
          className="anim-rise max-w-[min(85%,46ch)] whitespace-pre-wrap break-words rounded-[14px] rounded-br-[5px] bg-brand-solid px-3.5 py-2 text-body leading-[1.55] text-fg-on-solid shadow-[var(--shadow-1)]"
        >
          {content}
        </div>
      </div>
    );
  }

  return (
    <div data-testid="assistant-answer" className="anim-rise flex gap-3">
      {/* The same ai tint and sparkles mark the inbox puts on an AI reply, so "the AI said this"
          reads the same everywhere in the CRM. */}
      <span
        aria-hidden="true"
        className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-[8px] bg-ai-soft text-ai ring-1 ring-inset ring-[color-mix(in_oklch,var(--ai)_22%,transparent)]"
      >
        <Icon name="sparkles" size={15} />
      </span>

      <div className="min-w-0 flex-1 space-y-3">
        {/* `max-w-[68ch]` is a reading measure, not an arbitrary width. Unconstrained, an
            answer on a wide monitor runs to 200 characters a line and the eye loses its place
            returning to the start. Tables sit outside the constraint via their own wrapper. */}
        <div className="max-w-[68ch] space-y-3 text-body leading-[1.65] text-fg">
          {renderBody(content)}
        </div>

        {stoppedEarly ? (
          <div className="flex items-start gap-2 rounded-ctl bg-caution-soft px-3 py-2 text-meta text-fg">
            <Icon name="alert" size={14} className="mt-px shrink-0 text-caution" />
            <span>This answer stopped at the step limit, so it may be incomplete.</span>
          </div>
        ) : null}

        {steps && steps.length > 0 ? (
          <AssistantSteps steps={steps} usedHistory={usedHistory} />
        ) : null}
      </div>
    </div>
  );
};

export default AssistantMessage;
