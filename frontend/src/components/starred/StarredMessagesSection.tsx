import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

import {
  createStarredMessage,
  deleteStarredMessage,
  listStarredMessages,
  updateStarredMessage,
} from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { type StarredMessage } from '../../types';
import { type AuthValue, errorMessage } from '../types';
import { TOUCH } from '../../crm/dialogs-extras/styles';
import { cx } from '../../crm/ui/cx';
import { Icon } from '../../crm/ui/icons';
import { Button, Input, Skeleton, Textarea } from '../../crm/ui/primitives';

/**
 * One user's saved replies: create, search, edit, delete, and insert into the composer.
 *
 * INSERTING NEVER SENDS. `onUse` hands the text up to the composer and closes this panel; the
 * message then sits in the box exactly as if it had been typed, and the user presses Send
 * themselves. That is the whole point of the feature - a saved reply is a starting draft, and
 * the one before it on a lead is rarely word-for-word right for the next.
 *
 * SEARCH IS SERVER-SIDE AND DEBOUNCED. The list is capped at 200 rows, so filtering in the
 * browser would quietly stop finding things once somebody passes that - and the cap is the
 * sort of number nobody revisits. Debounced because this fires on every keystroke.
 *
 * DELETING ASKS FIRST. There is no undo, and the row is one click from the Use button.
 */

interface Props {
  /** Fills the composer with this text and closes the panel. Never sends. */
  onUse?: (body: string) => void;
  /** Lets the parent refresh the stars on the message bubbles after a change here. */
  onChanged?: () => void;
}

type Draft = { title: string; body: string };

const EMPTY_DRAFT: Draft = { title: '', body: '' };

const StarredMessagesSection = ({ onUse, onChanged }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;

  const [items, setItems] = useState<StarredMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  /**
   * Bumped to force a refetch. Needed because the obvious "set the search to what it already
   * is" does nothing - React bails out of an identical state value, so the effect never reruns
   * and Try again would silently do nothing.
   */
  const [reloadKey, setReloadKey] = useState(0);

  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Draft>(EMPTY_DRAFT);
  const [savingId, setSavingId] = useState<string | null>(null);

  /**
   * Guards against a slow early response landing after a later one and replacing newer results
   * with older. Every load takes a ticket; only the newest is allowed to write state.
   */
  const loadTicket = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 250);

    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const ticket = loadTicket.current + 1;
    loadTicket.current = ticket;

    let active = true;

    // The spinner for the fetch this effect is about to start. Every other state write here
    // happens after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);

    authedRequest((token) =>
      listStarredMessages({ token, search: debouncedSearch || undefined }),
    )
      .then((payload) => {
        if (!active || loadTicket.current !== ticket) {
          return;
        }

        setItems(payload.data ?? []);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (!active || loadTicket.current !== ticket) {
          return;
        }

        setError(errorMessage(cause, 'Could not load your starred messages.'));
      })
      .finally(() => {
        if (active && loadTicket.current === ticket) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [authedRequest, debouncedSearch, reloadKey]);

  const reload = () => setReloadKey((previous) => previous + 1);

  const canCreate = useMemo(
    () => draft.title.trim() !== '' && draft.body.trim() !== '' && !creating,
    [draft, creating],
  );

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();

    if (!canCreate) {
      return;
    }

    setCreating(true);
    setError(null);

    try {
      const payload = await authedRequest((token) =>
        createStarredMessage({
          token,
          title: draft.title.trim(),
          body: draft.body.trim(),
        }),
      );

      // Prepended rather than refetched: the list is sorted newest-first, so this is the same
      // answer the server would give and it costs no round trip.
      if (payload.data) {
        setItems((previous) => [payload.data as StarredMessage, ...previous]);
      }

      setDraft(EMPTY_DRAFT);
      onChanged?.();
    } catch (cause: unknown) {
      setError(errorMessage(cause, 'Could not save that message.'));
    } finally {
      setCreating(false);
    }
  };

  const handleSaveEdit = async (id: string) => {
    if (editDraft.title.trim() === '' || editDraft.body.trim() === '') {
      return;
    }

    setSavingId(id);
    setError(null);

    try {
      const payload = await authedRequest((token) =>
        updateStarredMessage({
          token,
          starredMessageId: id,
          title: editDraft.title.trim(),
          body: editDraft.body.trim(),
        }),
      );

      setItems((previous) =>
        previous.map((item) => (item.id === id ? (payload.data as StarredMessage) ?? item : item)),
      );
      setEditingId(null);
      onChanged?.();
    } catch (cause: unknown) {
      setError(errorMessage(cause, 'Could not update that message.'));
    } finally {
      setSavingId(null);
    }
  };

  const handleDelete = async (item: StarredMessage) => {
    if (!window.confirm(`Delete the saved message "${item.title}"? This cannot be undone.`)) {
      return;
    }

    setSavingId(item.id);
    setError(null);

    try {
      await authedRequest((token) =>
        deleteStarredMessage({ token, starredMessageId: item.id }),
      );

      setItems((previous) => previous.filter((candidate) => candidate.id !== item.id));
      onChanged?.();
    } catch (cause: unknown) {
      setError(errorMessage(cause, 'Could not delete that message.'));
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="grid gap-4">
      <form
        onSubmit={handleCreate}
        aria-label="Save a new message"
        className="grid gap-2 rounded-card border border-line bg-surface-sunken p-3"
      >
        <Input
          aria-label="Title"
          value={draft.title}
          onChange={(event) => setDraft((previous) => ({ ...previous, title: event.target.value }))}
          placeholder="Title, e.g. Drone coverage"
          maxLength={120}
          className={TOUCH}
        />
        <Textarea
          aria-label="Message"
          value={draft.body}
          onChange={(event) => setDraft((previous) => ({ ...previous, body: event.target.value }))}
          placeholder="The message you want to reuse…"
          rows={3}
          maxLength={4000}
          className="resize-y"
        />
        <div className="flex justify-end">
          <Button type="submit" variant="primary" size="sm" icon="star" disabled={!canCreate} className={TOUCH}>
            {creating ? 'Saving…' : 'Save message'}
          </Button>
        </div>
      </form>

      <Input
        icon="search"
        type="search"
        aria-label="Search starred messages"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Search saved messages…"
        className={TOUCH}
      />

      {error ? (
        <p role="alert" className="flex items-start gap-2 rounded-card bg-negative-soft px-3 py-2 text-dense text-fg">
          <Icon name="alertCircle" size={15} className="mt-0.5 shrink-0 text-negative" />
          {error}
        </p>
      ) : null}

      {loading ? (
        <div role="status">
          <span className="sr-only">Loading…</span>
          <ul aria-hidden="true" className="divide-y divide-line rounded-card border border-line">
            {[0, 1, 2].map((row) => (
              <li key={row} className="grid gap-2 px-3 py-3">
                <Skeleton className="h-3.5 w-1/3" />
                <Skeleton className="h-3 w-11/12" />
                <Skeleton className="h-3 w-2/3" />
              </li>
            ))}
          </ul>
        </div>
      ) : error ? (
        // Deliberately NOT the empty state. A failed load with "No saved messages yet" under
        // it tells the user their saved replies are gone, which is both alarming and false.
        null
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-card border border-dashed border-line-strong px-4 py-8 text-center">
          <Icon name={debouncedSearch === '' ? 'star' : 'search'} size={18} className="text-fg-subtle" />
          <p className="max-w-xs text-dense text-fg-muted">
            {debouncedSearch === ''
              ? 'No saved messages yet. Star one in a chat, or write one above.'
              : 'Nothing matches that search.'}
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">
          {items.map((item) => (
            <li key={item.id} className="px-3 py-2.5">
              {editingId === item.id ? (
                <div className="grid gap-2">
                  <Input
                    aria-label={`Edit title for ${item.title}`}
                    value={editDraft.title}
                    onChange={(event) =>
                      setEditDraft((previous) => ({ ...previous, title: event.target.value }))
                    }
                    maxLength={120}
                    className={TOUCH}
                  />
                  <Textarea
                    aria-label={`Edit message for ${item.title}`}
                    value={editDraft.body}
                    onChange={(event) =>
                      setEditDraft((previous) => ({ ...previous, body: event.target.value }))
                    }
                    rows={3}
                    maxLength={4000}
                    className="resize-y"
                  />
                  <div className="flex justify-end gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setEditingId(null)}
                      className={TOUCH}
                    >
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => void handleSaveEdit(item.id)}
                      disabled={savingId === item.id}
                      className={TOUCH}
                    >
                      {savingId === item.id ? 'Saving…' : 'Save'}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-dense font-medium text-fg">{item.title}</p>
                    {/* Clamped: a saved quote can run to several hundred characters, and the list
                        is for choosing between them, not reading them. */}
                    <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap break-words text-dense text-fg-muted">
                      {item.body}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    {onUse ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon="reply"
                        onClick={() => onUse(item.body)}
                        className={TOUCH}
                      >
                        Use
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="pencil"
                      onClick={() => {
                        setEditingId(item.id);
                        setEditDraft({ title: item.title, body: item.body });
                      }}
                      className={TOUCH}
                    >
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="trash"
                      onClick={() => void handleDelete(item)}
                      disabled={savingId === item.id}
                      className={cx('hover:bg-negative-soft hover:text-negative', TOUCH)}
                    >
                      Delete
                    </Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {/* Kept so a failed load has a way back that is not "close and reopen". */}
      {error && !loading ? (
        <div>
          <Button size="sm" variant="secondary" icon="refresh" onClick={reload} className={TOUCH}>
            Try again
          </Button>
        </div>
      ) : null}
    </div>
  );
};

export default StarredMessagesSection;
