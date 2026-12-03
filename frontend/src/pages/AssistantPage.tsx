/**
 * The CRM assistant.
 *
 * ----------------------------------------------------------------------------------------------
 * WHAT THIS SCREEN IS CAREFUL ABOUT
 * ----------------------------------------------------------------------------------------------
 * **It never claims more than it can see.** Answers are computed under the asker's own
 * permissions, so a staff member's "how many hot leads" counts only their assigned ones. The
 * banner says so rather than leaving the number to be read as organisation-wide.
 *
 * **It never looks like it can act.** The assistant is strictly read-only, and a premium
 * assistant UI is exactly the kind of thing an owner would expect to be able to say "message
 * her" to. The read-only state is stated in the header, repeated under the composer, and comes
 * from the API rather than being hardcoded here — a frontend constant would keep claiming
 * read-only after that stopped being true.
 *
 * **The optimistic question stays on screen if the request fails.** Clearing the composer and
 * then losing the question to a network error is the one thing guaranteed to make someone
 * distrust the feature.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  askAssistant,
  deleteAssistantThread,
  getAssistantCapabilities,
  getAssistantThread,
  listAssistantThreads,
  type AssistantCapabilities,
  type AssistantStep,
  type AssistantThreadSummary,
} from '../api/endpoints';
import { ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import AssistantComposer from '../components/assistant/AssistantComposer';
import AssistantMessage from '../components/assistant/AssistantMessage';
import AssistantRateLimit from '../components/assistant/AssistantRateLimit';
import { cx } from '../crm/ui/cx';
import { Icon } from '../crm/ui/icons';
import { Button, ErrorState, IconButton, Pill } from '../crm/ui/primitives';
import { hasPermission, PERMISSIONS } from '../lib/permissions';

interface Turn {
  role: 'user' | 'assistant';
  content: string;
  steps?: AssistantStep[];
  stoppedEarly?: boolean;
  usedHistory?: boolean;
}

const SUGGESTIONS = [
  'Which leads need attention today?',
  'Who has gone quiet this week?',
  'Why is my hottest lead hot?',
  'What objections am I hearing most?',
];

const AssistantPage = () => {
  const { authedRequest, permissions } = useAuth();

  const [turns, setTurns] = useState<Turn[]>([]);
  const [threads, setThreads] = useState<AssistantThreadSummary[]>([]);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<AssistantCapabilities | null>(null);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rateLimit, setRateLimit] = useState<{
    message: string;
    retryAfterSeconds: number;
  } | null>(null);

  const bottomRef = useRef<HTMLDivElement | null>(null);

  // Staff see only their own assigned leads. Saying so up front is the difference between a
  // correct partial answer and a number the person reads as the whole pipeline.
  const seesEverything = hasPermission(permissions, PERMISSIONS.CONVERSATIONS_READ_ALL);

  const loadThreads = useCallback(async () => {
    try {
      const payload = await authedRequest((token) => listAssistantThreads({ token }));
      setThreads(payload.data ?? []);
    } catch {
      // The sidebar is a convenience. Failing to load it must not block asking a question.
    }
  }, [authedRequest]);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const payload = await authedRequest((token) => getAssistantCapabilities({ token }));

        if (!cancelled) {
          setCapabilities(payload.data ?? null);
        }
      } catch {
        // Falls back to showing no capability chips rather than blocking the screen.
      }
    };

    load();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadThreads();

    return () => {
      cancelled = true;
    };
  }, [authedRequest, loadThreads]);

  useEffect(() => {
    // Guarded, not assumed. `scrollIntoView` is absent in jsdom and in some embedded webviews,
    // and an unguarded call throws from inside an effect — which unmounts the whole screen
    // over a scroll nicety. Staying put is an acceptable outcome; a blank page is not.
    const bottom = bottomRef.current;

    if (typeof bottom?.scrollIntoView === 'function') {
      bottom.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [turns, busy]);

  const ask = useCallback(
    async (raw: string) => {
      const text = raw.trim();

      if (!text || busy) {
        return;
      }

      setBusy(true);
      setError(null);
      setRateLimit(null);
      setQuestion('');
      setTurns((current) => [...current, { role: 'user', content: text }]);

      try {
        const payload = await authedRequest((token) =>
          askAssistant({ token, question: text, threadId }),
        );
        const answer = payload.data;

        setThreadId(answer.threadId);
        setTurns((current) => [
          ...current,
          {
            role: 'assistant',
            content: answer.answer,
            steps: answer.steps,
            stoppedEarly: answer.stoppedEarly,
            usedHistory: answer.usedHistory,
          },
        ]);

        loadThreads();
      } catch (askError: unknown) {
        // A RATE LIMIT IS NOT AN ERROR AND MUST NOT LOOK LIKE ONE. "Something went wrong" in a
        // red box reads as a broken feature and invites an immediate retry — which is exactly
        // the behaviour the limit exists to stop. It gets its own amber state, the backend's
        // own wording, and a countdown so the wait is a known quantity.
        // 503 IS NOT 429 AND NOT A GENERIC ERROR. Nothing the user did caused it, nothing
        // else in the CRM is broken, and the wait is seconds rather than an hour. It reuses
        // the same calm amber treatment as the rate limit — both are "come back shortly",
        // and a red box would say "this is broken" about a feature that is merely paused.
        if (askError instanceof ApiError && askError.status === 503) {
          const retryAfter = Number(
            (askError.details as { retryAfterSeconds?: number } | null)?.retryAfterSeconds ?? 15,
          );

          setRateLimit({ message: askError.message, retryAfterSeconds: retryAfter });
        } else if (askError instanceof ApiError && askError.status === 429) {
          const retryAfter = Number(
            (askError.details as { retryAfterSeconds?: number } | null)?.retryAfterSeconds ?? 60,
          );

          setRateLimit({ message: askError.message, retryAfterSeconds: retryAfter });
        } else {
          setError(
            askError instanceof Error ? askError.message : 'The assistant could not answer that.',
          );
        }

        // The question goes back in the box. Losing what somebody typed to a network blip is
        // how a feature stops being trusted — and it matters more when they are being asked to
        // wait before retrying.
        setQuestion(text);
        setTurns((current) => current.slice(0, -1));
      } finally {
        setBusy(false);
      }
    },
    [authedRequest, busy, loadThreads, threadId],
  );

  const openThread = useCallback(
    async (id: string) => {
      setError(null);

      try {
        const payload = await authedRequest((token) =>
          getAssistantThread({ token, threadId: id }),
        );

        setThreadId(id);
        setTurns(
          (payload.data.turns ?? []).map((turn) => ({
            role: turn.role,
            content: turn.content,
          })),
        );
      } catch (openError: unknown) {
        setError(
          openError instanceof Error ? openError.message : 'Unable to open that conversation.',
        );
      }
    },
    [authedRequest],
  );

  const removeThread = useCallback(
    async (id: string) => {
      try {
        await authedRequest((token) => deleteAssistantThread({ token, threadId: id }));

        if (id === threadId) {
          setThreadId(null);
          setTurns([]);
        }

        loadThreads();
      } catch {
        setError('Unable to delete that conversation.');
      }
    },
    [authedRequest, loadThreads, threadId],
  );

  const startNew = () => {
    setThreadId(null);
    setTurns([]);
    setError(null);
    // NOT cleared on purpose would be wrong here: the limit is on the person, not the thread,
    // so a new conversation does not earn a fresh budget. It is cleared because the banner is
    // about the last attempt, and the countdown below keeps the real constraint visible.
    setRateLimit(null);
  };

  return (
    <div className="flex h-full min-h-0 bg-canvas">
      <aside className="hidden w-64 shrink-0 flex-col border-r border-line bg-surface lg:flex">
        <div className="p-3">
          <Button variant="secondary" icon="plus" onClick={startNew} className="w-full">
            New conversation
          </Button>
        </div>

        {threads.length > 0 ? (
          <span className="px-5 pb-1 pt-1 text-caption font-medium text-fg-subtle">
            Past conversations
          </span>
        ) : null}

        <nav aria-label="Past conversations" className="min-h-0 flex-1 space-y-px overflow-y-auto px-2 pb-3">
          {threads.map((thread) => (
            <div
              key={thread.id}
              className={cx(
                'group flex h-8 items-center gap-1 rounded-ctl pl-2.5 pr-1 text-dense transition-colors duration-150',
                thread.id === threadId
                  ? 'bg-surface-active text-fg'
                  : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
              )}
            >
              <button
                type="button"
                onClick={() => openThread(thread.id)}
                aria-current={thread.id === threadId ? 'true' : undefined}
                className="h-full min-w-0 flex-1 truncate text-left"
                title={thread.title}
              >
                {thread.title}
              </button>

              <IconButton
                icon="trash"
                size="xs"
                label={`Delete conversation: ${thread.title}`}
                onClick={() => removeThread(thread.id)}
                className="opacity-0 hover:text-negative focus-visible:opacity-100 group-hover:opacity-100"
              />
            </div>
          ))}
        </nav>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="shrink-0 border-b border-line bg-surface px-4 py-4 sm:px-6 lg:px-8">
          <div className="mx-auto flex w-full max-w-3xl items-start gap-3 xl:max-w-4xl">
            <div className="min-w-0 flex-1">
              <h1 className="text-title font-semibold tracking-[-0.01em] text-fg">Assistant</h1>
              <p className="mt-0.5 text-dense text-fg-muted">
                Ask about your pipeline. It reads your CRM to answer —{' '}
                {seesEverything
                  ? 'across the whole organisation.'
                  : 'limited to the leads assigned to you.'}
              </p>
            </div>

            {capabilities?.readOnly ? (
              <Pill
                tone="neutral"
                icon="lock"
                className="mt-1"
                title="The assistant can read your CRM. It cannot send messages or change anything."
              >
                Read-only
              </Pill>
            ) : null}
          </div>
        </header>

        {/* `max-w-3xl` on the transcript and the composer, while the pane itself stays wide. A
            chat whose turns start at the far left and end at the far right stops reading as a
            conversation. */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 xl:max-w-4xl px-4 py-6 sm:px-6">
            {turns.length === 0 && !busy ? (
              <div className="anim-fade pt-2 sm:pt-6">
                <span
                  aria-hidden="true"
                  className="grid h-9 w-9 place-items-center rounded-[10px] bg-ai-soft text-ai ring-1 ring-inset ring-[color-mix(in_oklch,var(--ai)_22%,transparent)]"
                >
                  <Icon name="sparkles" size={18} />
                </span>
                <p className="mt-4 text-heading font-semibold text-fg">
                  What would you like to know?
                </p>
                <p className="mt-1 max-w-[60ch] text-dense text-fg-muted">
                  It can search leads, read conversations, explain a lead score and find who has
                  gone quiet.
                </p>

                <ul className="mt-5 divide-y divide-line overflow-hidden rounded-panel border border-line bg-surface shadow-[var(--shadow-1)]">
                  {SUGGESTIONS.map((suggestion) => (
                    <li key={suggestion}>
                      <button
                        type="button"
                        onClick={() => ask(suggestion)}
                        className="focus-inset group flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left text-dense text-fg transition-colors duration-150 hover:bg-surface-hover"
                      >
                        <span className="min-w-0 flex-1">{suggestion}</span>
                        <Icon
                          name="arrowUpRight"
                          size={15}
                          className="shrink-0 text-fg-subtle transition-colors group-hover:text-fg"
                        />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {turns.map((turn, index) => (
              <AssistantMessage
                key={index}
                role={turn.role}
                content={turn.content}
                steps={turn.steps}
                stoppedEarly={turn.stoppedEarly}
                usedHistory={turn.usedHistory}
              />
            ))}

            {busy ? (
              <div className="anim-fade flex items-center gap-3 text-dense text-fg-muted">
                <span
                  aria-hidden="true"
                  className="grid h-7 w-7 shrink-0 place-items-center rounded-[8px] bg-ai-soft text-ai"
                >
                  <Icon name="sparkles" size={15} />
                </span>
                <span className="flex gap-1" aria-hidden="true">
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ai [animation-delay:-0.3s] motion-reduce:animate-none" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ai [animation-delay:-0.15s] motion-reduce:animate-none" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-ai motion-reduce:animate-none" />
                </span>
                <span role="status">Looking through your CRM…</span>
              </div>
            ) : null}

            {rateLimit ? (
              <AssistantRateLimit
                message={rateLimit.message}
                retryAfterSeconds={rateLimit.retryAfterSeconds}
              />
            ) : null}

            {error ? <ErrorState message={error} /> : null}

            <div ref={bottomRef} />
          </div>
        </div>

        <div className="shrink-0 px-4 pb-4 pt-1 sm:px-6">
          <div className="mx-auto w-full max-w-3xl xl:max-w-4xl">
            <AssistantComposer
              value={question}
              onChange={setQuestion}
              onSubmit={() => ask(question)}
              busy={busy}
            />
          </div>
        </div>
      </section>
    </div>
  );
};

export default AssistantPage;
