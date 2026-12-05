/**
 * The question box.
 *
 * ENTER SENDS, SHIFT+ENTER ADDS A LINE. The same contract as every messaging surface the owner
 * already uses, including this CRM's own inbox composer — a feature that looks like a chat and
 * does not behave like one is worse than one that looks like a form.
 *
 * The textarea grows with its content up to a cap, so a long question is visible while being
 * typed without the composer swallowing the conversation above it.
 */
import { useEffect, useRef, type FormEvent, type KeyboardEvent } from 'react';

import { Button } from '../../crm/ui/primitives';
import AiCostNote from '../ai/AiCostNote';

const MAX_HEIGHT_PX = 160;

/** Mirrors the backend's `question` field cap, so the limit is visible before the 400 is. */
export const MAX_QUESTION_LENGTH = 2000;

export interface AssistantComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  busy: boolean;
  placeholder?: string;
}

const AssistantComposer = ({
  value,
  onChange,
  onSubmit,
  busy,
  placeholder = 'Ask about your leads…',
}: AssistantComposerProps) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const element = textareaRef.current;

    if (!element) {
      return;
    }

    // Reset before measuring: `scrollHeight` only ever grows while a height is already set, so
    // deleting text would otherwise leave the box permanently tall.
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT_PX)}px`;
  }, [value]);

  const canSend = value.trim().length > 0 && !busy;

  const submit = (event?: FormEvent) => {
    event?.preventDefault();

    if (canSend) {
      onSubmit();
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <form onSubmit={submit} className="relative">
      {/* ONE FIELD, the same shape as the inbox composer: the words and the send control sit in a
          single box, so the assistant reads as part of the CRM rather than a bolted-on widget. */}
      <div className="rounded-[12px] border border-line-strong bg-surface shadow-[var(--shadow-1)] transition-[border-color,box-shadow] duration-150 focus-within:border-brand focus-within:shadow-[0_0_0_3px_var(--brand-soft)]">
        <textarea
          ref={textareaRef}
          rows={1}
          value={value}
          onChange={(event) => onChange(event.target.value.slice(0, MAX_QUESTION_LENGTH))}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          aria-label="Ask the assistant"
          disabled={busy}
          className="block max-h-40 min-h-11 w-full resize-none !rounded-none !border-0 !bg-transparent px-3 pb-1 pt-2.5 text-body leading-[1.5] text-fg !shadow-none outline-none placeholder:text-fg-subtle disabled:opacity-60"
        />

        <div className="flex items-center justify-end gap-2 px-1.5 pb-1.5">
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={!canSend}
            loading={busy}
            iconRight={busy ? undefined : 'send'}
            aria-label="Send question"
            className="max-sm:h-10 max-sm:px-3.5"
          >
            Send
          </Button>
        </div>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-1">
        <p className="text-meta text-fg-subtle">
          Enter to send · Shift + Enter for a new line · read-only, it cannot message anyone
        </p>
        {/* Per question, from the server's rate card. Nothing shows for a pre-credits workspace. */}
        <AiCostNote feature="assistant_question" variant="line" />
      </div>
    </form>
  );
};

export default AssistantComposer;
