import { type FormEvent, useEffect, useRef, useState } from 'react';

import { createAiKnowledge, optimizeAiKnowledge } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Icon } from '../../crm/ui/icons';
import { Button, Dialog, Field, Input, Pill, Select, Textarea } from '../../crm/ui/primitives';
import {
  AI_KNOWLEDGE_CATEGORIES,
  AI_KNOWLEDGE_CATEGORY_HINTS,
  KNOWLEDGE_CONTENT_MAX,
  KNOWLEDGE_OPTIMIZE_MAX,
  knowledgeLengthHint,
} from '../../lib/ai-knowledge';
import { type AiKnowledgeCategory } from '../../types';
import { type AuthValue, errorMessage } from '../types';
import { useMobileBackLayer } from '../../hooks/useMobileBackLayer';
import AiCostNote from '../ai/AiCostNote';

/**
 * How the owner programs the agent.
 *
 * He types the way he speaks - "always greet the customer when u r chating with a new customer" -
 * and that is deliberately all this asks for. The old form wanted a label, a fact and a category
 * up front, which is three decisions about filing before he has said the one thing he wanted to
 * say, and it is why the knowledge base sat empty.
 *
 * So: one box, then an optional AI pass that turns the note into an instruction a model follows
 * consistently and proposes where to file it. The rewrite always comes back for approval and is
 * fully editable - whatever is saved here is read into every future conversation, so a rewrite
 * nobody looked at would be an unapproved change to how the agent behaves.
 *
 * Saving the raw note without optimizing stays a first-class path. It is what makes the AI pass
 * an offer rather than a toll, and it is the fallback when the brain service is off.
 */

type Phase = 'writing' | 'reviewing';

type Props = {
  onClose: () => void;
  onSaved: () => void;
};

const EXAMPLE = 'always greet the customer when u r chatting with a new customer';

const KnowledgeDialog = ({ onClose, onSaved }: Props) => {
  // Mounted only while open, so `active: true` is the whole condition. On a phone the back
  // gesture dismisses this layer instead of leaving the app.
  useMobileBackLayer({ active: true, onBack: onClose });
  const { authedRequest } = useAuth() as AuthValue;
  const noteRef = useRef<HTMLTextAreaElement>(null);

  const [phase, setPhase] = useState<Phase>('writing');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<'optimize' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The reviewed entry. Seeded by the optimize pass, then owned by the owner.
  const [label, setLabel] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<AiKnowledgeCategory>('rules');
  const [notes, setNotes] = useState('');

  /**
   * Filing is the AI's job, not the owner's - he should be saying what he wants, not learning
   * what the sections mean. So the category arrives decided and is shown as a fact; the picker
   * only appears if he asks for it. It stays reachable because the AI can be wrong and he is
   * the one who knows which of these is a hard limit.
   */
  const [categoryOpen, setCategoryOpen] = useState(false);

  useEffect(() => {
    noteRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const noteTooLong = note.trim().length > KNOWLEDGE_CONTENT_MAX;
  const canOptimize = note.trim() !== '' && note.trim().length <= KNOWLEDGE_OPTIMIZE_MAX;
  const contentTooLong = content.trim().length > KNOWLEDGE_CONTENT_MAX;

  const handleOptimize = async () => {
    if (busy || !canOptimize) {
      return;
    }

    setBusy('optimize');
    setError(null);

    try {
      const payload = await authedRequest((token) =>
        optimizeAiKnowledge({ token, rawText: note.trim() }),
      );
      const draft = payload.data;

      // Falls back to his own words rather than to empty fields: a thin response should cost him
      // nothing he has already typed.
      setLabel(draft?.label ?? note.trim().slice(0, 60));
      setContent(draft?.content ?? note.trim());
      setCategory(draft?.category ?? 'rules');
      setNotes(draft?.notes ?? '');
      // A fresh classification is presented as decided again, even if he opened the picker last time.
      setCategoryOpen(false);
      setPhase('reviewing');
    } catch (optimizeError: unknown) {
      setError(
        errorMessage(
          optimizeError,
          'Could not rewrite that note. You can still save it as you wrote it.',
        ),
      );
    } finally {
      setBusy(null);
    }
  };

  /**
   * Skips the rewrite entirely. Nothing classifies the note on this path, so it is filed as a
   * rule: most of what an owner types here is behavioural, and `rules` is the safe wrong answer -
   * treated as more binding than it needed to be, rather than as ignorable trivia.
   */
  const handleSaveRaw = () => {
    const trimmed = note.trim();
    if (trimmed === '') {
      return;
    }

    setLabel(trimmed.slice(0, 60));
    setContent(trimmed);
    setCategory('rules');
    setNotes('');
    setCategoryOpen(false);
    setError(null);
    setPhase('reviewing');
  };

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || label.trim() === '' || content.trim() === '' || contentTooLong) {
      return;
    }

    setBusy('save');
    setError(null);

    try {
      await authedRequest((token) =>
        createAiKnowledge({
          token,
          label: label.trim(),
          content: content.trim(),
          category,
        }),
      );
      onSaved();
      onClose();
    } catch (saveError: unknown) {
      setError(errorMessage(saveError, 'Unable to save this.'));
    } finally {
      setBusy(null);
    }
  };

  // The dialog keeps one accessible name across both phases; the phase itself is said in the
  // description, so a screen reader hears the same dialog moving from writing to review.
  const reviewFormId = 'knowledge-review-form';

  return (
    <Dialog
      open
      onClose={onClose}
      title="Tell the AI what to do"
      width={576}
      description={
        phase === 'writing'
          ? 'Write it however you would say it. The agent reads everything saved here before every reply.'
          : 'Review before saving. Edit anything here. This is what the agent will read.'
      }
      footer={
        phase === 'writing' ? (
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            <Button variant="ghost" onClick={onClose} className="mr-auto max-sm:h-10">
              Cancel
            </Button>
            <Button
              variant="secondary"
              onClick={handleSaveRaw}
              disabled={busy !== null || note.trim() === '' || noteTooLong}
              className="max-sm:h-10"
            >
              Use my words
            </Button>
            <AiCostNote feature="knowledge_optimize" className="max-sm:order-first max-sm:basis-full max-sm:justify-end" />
            <Button
              variant="primary"
              icon="sparkles"
              loading={busy === 'optimize'}
              onClick={handleOptimize}
              disabled={busy !== null || !canOptimize}
              className="max-sm:h-10"
            >
              {busy === 'optimize' ? 'Optimizing…' : 'Optimize the prompt'}
            </Button>
          </div>
        ) : (
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            <Button
              variant="secondary"
              icon="arrowLeft"
              onClick={() => {
                setPhase('writing');
                setError(null);
              }}
              disabled={busy !== null}
              className="mr-auto max-sm:h-10"
            >
              Back to my note
            </Button>
            <Button
              type="submit"
              form={reviewFormId}
              variant="primary"
              loading={busy === 'save'}
              disabled={busy !== null || label.trim() === '' || content.trim() === '' || contentTooLong}
              className="max-sm:h-10"
            >
              {busy === 'save' ? 'Saving…' : 'Save'}
            </Button>
          </div>
        )
      }
    >
      {phase === 'writing' ? (
        <div className="grid gap-3">
          <Field
            label="Your instruction"
            htmlFor="knowledge-note"
            hint={
              note.trim().length > KNOWLEDGE_OPTIMIZE_MAX && !noteTooLong
                ? `${knowledgeLengthHint(note)}. Long instructions are saved exactly as written: press “Use my words”.`
                : knowledgeLengthHint(note)
            }
          >
            <Textarea
              id="knowledge-note"
              ref={noteRef}
              data-autofocus
              rows={4}
              placeholder={EXAMPLE}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              className="resize-y"
            />
          </Field>

          {error ? (
            <p role="alert" className="flex items-start gap-1.5 text-meta text-negative">
              <Icon name="alertCircle" size={13} className="mt-px shrink-0" />
              {error}
            </p>
          ) : null}
        </div>
      ) : (
        <form
          id={reviewFormId}
          onSubmit={handleSave}
          aria-label="Review this instruction"
          className="grid gap-4"
        >
          {/* What the model changed and what it could not resolve. Shown because the owner is
              approving a rewrite of his own words and deserves to know what moved. */}
          {notes ? (
            <div className="flex items-start gap-2 rounded-ctl bg-ai-soft px-3 py-2 text-meta text-fg">
              <Icon name="sparkles" size={13} className="mt-px shrink-0 text-ai" />
              <p>{notes}</p>
            </div>
          ) : null}

          <Field label="Label" htmlFor="knowledge-review-label">
            <Input
              id="knowledge-review-label"
              required
              maxLength={120}
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              className="max-sm:h-10"
            />
          </Field>

          <Field
            label="Fact or instruction"
            htmlFor="knowledge-review-content"
            hint={knowledgeLengthHint(content)}
          >
            <Textarea
              id="knowledge-review-content"
              required
              rows={4}
              value={content}
              onChange={(event) => setContent(event.target.value)}
              className="resize-y"
            />
          </Field>

          <div className="grid gap-1.5">
            {categoryOpen ? (
              <>
                <label
                  htmlFor="knowledge-review-category"
                  className="text-meta font-medium text-fg-muted"
                >
                  Category
                </label>
                <Select
                  id="knowledge-review-category"
                  value={category}
                  onChange={(event) => setCategory(event.target.value as AiKnowledgeCategory)}
                  className="w-full max-w-80 [&_select]:capitalize max-sm:[&_select]:h-10"
                >
                  {AI_KNOWLEDGE_CATEGORIES.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </Select>
              </>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-meta font-medium text-fg-muted">Filed under</span>
                <Pill tone="neutral" className="capitalize">
                  {category}
                </Pill>
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setCategoryOpen(true)}
                  className="max-sm:h-10"
                >
                  Change
                </Button>
              </div>
            )}
            <p className="text-meta text-fg-subtle">{AI_KNOWLEDGE_CATEGORY_HINTS[category]}</p>
          </div>

          {error ? (
            <p role="alert" className="flex items-start gap-1.5 text-meta text-negative">
              <Icon name="alertCircle" size={13} className="mt-px shrink-0" />
              {error}
            </p>
          ) : null}
        </form>
      )}
    </Dialog>
  );
};

export default KnowledgeDialog;
