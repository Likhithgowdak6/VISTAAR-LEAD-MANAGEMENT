import { type FormEvent, useCallback, useEffect, useState } from 'react';

import { createNote, deleteNote, listNotes } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { allowedNoteVisibilityForRole, NOTE_VISIBILITY } from '../../lib/permissions';
import { type NoteVisibility } from '../../types';
import { TAP, TAP_SELECT } from '../../crm/lead-panel/tap';
import { InlineError, QuietEmpty, SectionHeader, SkeletonRows } from '../../crm/lead-panel/ui';
import { cx } from '../../crm/ui/cx';
import { Button, IconButton, Select, Textarea } from '../../crm/ui/primitives';
import RelativeTime from '../RelativeTime';
import { type AuthValue, errorMessage, type Note } from '../types';

type Props = {
  conversationId: string;
};

const NotesSection = ({ conversationId }: Props) => {
  const { authedRequest, user } = useAuth() as AuthValue;
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const allowedVisibilities = allowedNoteVisibilityForRole(user?.role);
  const [visibility, setVisibility] = useState<NoteVisibility>(NOTE_VISIBILITY.SHARED);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => listNotes({ token, conversationId }));
      setNotes(payload.data ?? []);
      setError(null);
    } catch (loadError: unknown) {
      setError(errorMessage(loadError, 'Unable to load notes.'));
    } finally {
      setLoading(false);
    }
  }, [authedRequest, conversationId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const handleAdd = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = body.trim();
    if (!trimmed || saving) {
      return;
    }

    setSaving(true);
    setError(null);

    try {
      await authedRequest((token) =>
        createNote({ token, conversationId, body: trimmed, visibility }),
      );
      setBody('');
      await load();
    } catch (addError: unknown) {
      setError(errorMessage(addError, 'Unable to add note.'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (noteId: string) => {
    try {
      await authedRequest((token) => deleteNote({ token, conversationId, noteId }));
      await load();
    } catch (deleteError: unknown) {
      setError(errorMessage(deleteError, 'Unable to delete note.'));
    }
  };

  return (
    <section>
      <SectionHeader title="Notes" meta={!loading && notes.length > 0 ? notes.length : null} />

      <form onSubmit={handleAdd} aria-label="Add note" className="mb-3 space-y-2">
        <Textarea
          aria-label="Note"
          rows={2}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          placeholder="Add a note…"
          className="min-h-16 resize-none"
        />
        <div className="flex items-center justify-end gap-2">
          <Select
            aria-label="Note visibility"
            value={visibility}
            onChange={(event) => setVisibility(event.target.value as NoteVisibility)}
            className={cx('w-32 [&_select]:capitalize', TAP_SELECT)}
          >
            {allowedVisibilities.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </Select>
          <Button type="submit" variant="primary" disabled={saving || body.trim() === ''} className={TAP}>
            {saving ? 'Adding…' : 'Add'}
          </Button>
        </div>
      </form>

      {loading ? <SkeletonRows label="Loading notes…" /> : null}
      {error ? <InlineError className="mb-2">{error}</InlineError> : null}
      {!loading && notes.length === 0 ? <QuietEmpty>No notes yet. Add the first note above.</QuietEmpty> : null}

      <ul className="divide-y divide-line">
        {notes.map((note) => (
          <li key={note.id} className="group py-2.5 first:pt-0 last:pb-0">
            <p className="whitespace-pre-wrap break-words text-dense text-fg">{note.body}</p>
            <div className="mt-1 flex min-h-6 items-center justify-between gap-2 text-meta text-fg-subtle">
              <span className="capitalize">
                {note.visibility} · <RelativeTime value={note.createdAt} />
              </span>
              {note.createdBy === user?.id ? (
                <IconButton
                  icon="trash"
                  label="Delete"
                  size="xs"
                  onClick={() => handleDelete(note.id)}
                  className="max-sm:h-10 max-sm:w-10"
                />
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
};

export default NotesSection;
