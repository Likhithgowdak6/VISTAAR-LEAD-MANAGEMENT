import { type FormEvent, useState } from 'react';

import { archiveAiKnowledge, deleteAiKnowledge, updateAiKnowledge } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, Field, Input, Pill, Select, Textarea } from '../../crm/ui/primitives';
import {
  AI_KNOWLEDGE_CATEGORIES,
  AI_KNOWLEDGE_CATEGORY_HINTS,
  KNOWLEDGE_CONTENT_MAX,
  knowledgeLengthHint,
} from '../../lib/ai-knowledge';
import { type AiKnowledgeCategory } from '../../types';
import { type AiKnowledge, type AuthValue, errorMessage } from '../types';

type Props = {
  knowledge: AiKnowledge;
  canManage: boolean;
  onChanged?: () => void;
};

const KnowledgeRow = ({ knowledge, canManage, onChanged }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isArchived = knowledge.status === 'archived';

  // Editing is inline rather than a modal: a fact is three short fields, and the point of the
  // page is comparing it against its neighbours while you correct it.
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(knowledge.label);
  const [content, setContent] = useState(knowledge.content);
  const [category, setCategory] = useState<AiKnowledgeCategory>(knowledge.category);

  const contentTooLong = content.trim().length > KNOWLEDGE_CONTENT_MAX;

  /** A pasted playbook would otherwise push every other entry off the page. */
  const isLong = knowledge.content.length > 600;
  const [expanded, setExpanded] = useState(false);

  const startEditing = () => {
    // Re-seed from the entry each time, so cancelling and reopening does not resurrect a
    // half-typed edit from before.
    setLabel(knowledge.label);
    setContent(knowledge.content);
    setCategory(knowledge.category);
    setError(null);
    setEditing(true);
  };

  /**
   * Offered alongside Archive rather than instead of it. Archive retires a fact - it stops
   * binding the AI but the record of what it was once told survives. This is for entries that
   * should never have existed, so it confirms first and cannot be undone.
   */
  const handleDelete = async () => {
    if (
      !window.confirm(
        `Delete "${knowledge.label}" permanently? Archive instead if you only want the AI to ` +
          'stop using it.',
      )
    ) {
      return;
    }

    setBusy(true);
    setError(null);

    try {
      await authedRequest((token) => deleteAiKnowledge({ token, knowledgeId: knowledge.id }));
      onChanged?.();
    } catch (deleteError: unknown) {
      setError(errorMessage(deleteError, 'Unable to delete.'));
      setBusy(false);
    }
  };

  const handleArchive = async () => {
    setBusy(true);
    setError(null);
    try {
      await authedRequest((token) => archiveAiKnowledge({ token, knowledgeId: knowledge.id }));
      onChanged?.();
    } catch (archiveError: unknown) {
      setError(errorMessage(archiveError, 'Unable to archive.'));
      setBusy(false);
    }
  };

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || label.trim() === '' || content.trim() === '' || contentTooLong) {
      return;
    }

    setBusy(true);
    setError(null);

    try {
      await authedRequest((token) =>
        updateAiKnowledge({
          token,
          knowledgeId: knowledge.id,
          label: label.trim(),
          content: content.trim(),
          category,
        }),
      );
      setEditing(false);
      onChanged?.();
    } catch (saveError: unknown) {
      setError(errorMessage(saveError, 'Unable to save changes.'));
    } finally {
      setBusy(false);
    }
  };

  if (editing) {
    return (
      <li className="bg-surface-sunken/40 px-4 py-4">
        <form onSubmit={handleSave} aria-label={`Edit ${knowledge.label}`} className="grid gap-3">
          <Field label="Label" htmlFor={`knowledge-label-${knowledge.id}`}>
            <Input
              id={`knowledge-label-${knowledge.id}`}
              required
              maxLength={120}
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              className="max-sm:h-10"
            />
          </Field>

          <Field
            label="Fact"
            htmlFor={`knowledge-content-${knowledge.id}`}
            hint={knowledgeLengthHint(content)}
          >
            <Textarea
              id={`knowledge-content-${knowledge.id}`}
              required
              rows={isLong ? 12 : 3}
              value={content}
              onChange={(event) => setContent(event.target.value)}
              className="resize-y"
            />
          </Field>

          <Field
            label="Category"
            htmlFor={`knowledge-category-${knowledge.id}`}
            hint={AI_KNOWLEDGE_CATEGORY_HINTS[category]}
          >
            <Select
              id={`knowledge-category-${knowledge.id}`}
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
          </Field>

          {error ? (
            <p role="alert" className="flex items-center gap-1 text-meta text-negative">
              <Icon name="alertCircle" size={13} />
              {error}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => setEditing(false)}
              disabled={busy}
              className="max-sm:h-10"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={busy}
              disabled={busy || label.trim() === '' || content.trim() === '' || contentTooLong}
              className="max-sm:h-10"
            >
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      </li>
    );
  }

  return (
    <li
      className={cx(
        'group flex flex-col gap-2 px-4 py-3 transition-colors duration-150 hover:bg-surface-hover sm:flex-row sm:items-start sm:gap-4',
        isArchived && 'text-fg-muted',
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span
            className={cx(
              'min-w-0 truncate text-dense font-medium',
              isArchived ? 'text-fg-muted' : 'text-fg',
            )}
          >
            {knowledge.label}
          </span>
          <Pill tone="neutral" className="capitalize" title={AI_KNOWLEDGE_CATEGORY_HINTS[knowledge.category]}>
            {knowledge.category}
          </Pill>
          {isArchived ? (
            <Pill tone="neutral" icon="archive">
              Archived
            </Pill>
          ) : null}
        </div>
        <p
          className={cx(
            'mt-1 whitespace-pre-wrap break-words text-dense leading-relaxed text-fg-muted',
            isLong && !expanded && 'line-clamp-6',
          )}
        >
          {knowledge.content}
        </p>
        {isLong ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setExpanded((open) => !open)}
            aria-expanded={expanded}
            className="-ml-2 mt-1 max-sm:h-10"
          >
            {expanded ? 'Show less' : 'Show all'}
          </Button>
        ) : null}
        {error ? (
          <p className="mt-1 flex items-center gap-1 text-meta text-negative">
            <Icon name="alertCircle" size={13} />
            {error}
          </p>
        ) : null}
      </div>

      {canManage ? (
        <div className="-ml-2 flex shrink-0 items-center gap-1 sm:ml-0">
          {/* Edit and Archive act on a live fact. Delete stays available on an archived one too -
              clearing out old entries is the main reason to reach for it. */}
          {!isArchived ? (
            <>
              <Button
                variant="ghost"
                size="sm"
                icon="pencil"
                onClick={startEditing}
                disabled={busy}
                className="max-sm:h-10"
              >
                Edit
              </Button>
              <Button
                variant="ghost"
                size="sm"
                icon="archive"
                onClick={handleArchive}
                disabled={busy}
                className="max-sm:h-10"
              >
                Archive
              </Button>
            </>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            icon="trash"
            onClick={handleDelete}
            disabled={busy}
            className="hover:text-negative max-sm:h-10"
          >
            Delete
          </Button>
        </div>
      ) : null}
    </li>
  );
};

export default KnowledgeRow;
