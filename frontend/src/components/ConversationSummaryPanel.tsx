import { type ReactNode, useCallback, useEffect, useState } from 'react';

import { getConversationSummary, regenerateConversationSummary } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import { hasPermission, PERMISSIONS } from '../lib/permissions';
import RelativeTime from './RelativeTime';
import AiCostNote from './ai/AiCostNote';
import { Icon } from '../crm/ui/icons';
import { Button, Dialog, Pill } from '../crm/ui/primitives';
import { useIsMobileViewport, useMobileBackLayer } from '../hooks/useMobileBackLayer';
import { type AuthValue, type ConversationAiSummary, errorMessage } from './types';

type Props = {
  conversationId: string;
  actions?: ReactNode;
};

/**
 * The catch-up read, above the thread: who this is, what they asked for, where it stands, what
 * is still open, and what to do next - so the owner does not have to scroll twenty messages the
 * AI already handled.
 *
 * It never generates on open. Opening a conversation must not cost an ai-brain-service call, so
 * the panel loads whatever is stored and offers the button; "Summarise this thread" is the only
 * thing here that spends one. A summary read before the latest messages is still shown - out of
 * date is more useful than blank - but it is labelled, and the button changes to "Update".
 */
const ConversationSummaryPanel = ({ conversationId, actions }: Props) => {
  const { authedRequest, permissions } = useAuth() as AuthValue;
  const canGenerate = hasPermission(permissions, PERMISSIONS.AI_GENERATE);

  const [summary, setSummary] = useState<ConversationAiSummary | null>(null);
  const [open, setOpen] = useState(true);
  const [readerOpen, setReaderOpen] = useState(false);
  const mobile = useIsMobileViewport();
  const closeReader = useCallback(() => setReaderOpen(false), []);
  useMobileBackLayer({ active: mobile && readerOpen, onBack: closeReader });

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const payload = await authedRequest((token) =>
        getConversationSummary({ token, conversationId }),
      );
      setSummary(payload?.data ?? null);
    } catch {
      // Non-fatal by design: a summary that will not load must never take the thread with it.
    }
  }, [authedRequest, conversationId]);

  useEffect(() => {
    // Fetch-on-mount: state updates happen after the awaited request resolves. ConversationView
    // keys this panel by conversation id, so switching threads remounts it rather than leaving
    // the previous lead's summary on screen while the new one loads.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const handleRegenerate = useCallback(async () => {
    setBusy(true);
    setError(null);

    try {
      const payload = await authedRequest((token) =>
        regenerateConversationSummary({ token, conversationId, force: true }),
      );
      const next = payload?.data ?? null;
      setSummary(next);
      if (next && mobile && !payload?.meta?.unavailable) setReaderOpen(true);

      if (payload?.meta?.unavailable) {
        setError(next ? 'The summariser is unavailable. Showing the last saved summary.' : 'The summariser is unavailable. Please try again.');
      } else if (!next) {
        setError('No summary could be written for this thread yet.');
      }
    } catch (regenerateError: unknown) {
      setError(errorMessage(regenerateError, 'Unable to summarise this thread right now.'));
    } finally {
      setBusy(false);
    }
  }, [authedRequest, conversationId, mobile]);

  const buttonLabel = busy ? 'Reading…' : summary ? 'Update summary' : 'Summarise this thread';

  const newer = summary ? summary.currentMessageCount - (summary.messageCount ?? 0) : 0;

  const summaryContent = summary ? (
    <div className="pb-1.5 pt-1 [overflow-wrap:anywhere]">
      {summary.headline ? <p className="text-body font-semibold text-fg [text-wrap:balance]">{summary.headline}</p> : null}

      <dl className="mt-2 grid gap-x-6 gap-y-2.5 text-dense sm:grid-cols-2">
        {summary.whatTheyAskedFor ? (
          <div>
            <dt className="text-meta font-medium text-fg-subtle">What they asked for</dt>
            <dd className="mt-0.5 leading-relaxed text-fg">{summary.whatTheyAskedFor}</dd>
          </div>
        ) : null}
        {summary.whereItStands ? (
          <div>
            <dt className="text-meta font-medium text-fg-subtle">Where it stands</dt>
            <dd className="mt-0.5 leading-relaxed text-fg">{summary.whereItStands}</dd>
          </div>
        ) : null}
        {/* An empty list is a correct answer, not a gap - so nothing is rendered for it. */}
        {summary.openQuestions.length > 0 ? (
          <div>
            <dt className="text-meta font-medium text-fg-subtle">Still open</dt>
            <dd className="mt-0.5">
              <ul className="space-y-0.5">
                {summary.openQuestions.map((question) => (
                  <li key={question} className="flex gap-2 leading-relaxed text-fg">
                    <span aria-hidden="true" className="mt-[0.6em] h-1 w-1 shrink-0 rounded-full bg-caution" />
                    {question}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        ) : null}
        {summary.suggestedNextStep ? (
          <div>
            <dt className="text-meta font-medium text-fg-subtle">Next step</dt>
            <dd className="mt-0.5 flex gap-1.5 leading-relaxed text-fg">
              <Icon name="arrowRight" size={13} className="mt-[0.3em] shrink-0 text-brand" />
              {summary.suggestedNextStep}
            </dd>
          </div>
        ) : null}
      </dl>

      {summary.stale ? (
        <p className="mt-2 text-meta font-medium text-caution">
          {newer > 0 ? `${newer} newer message(s) are not in this summary.` : 'Newer messages are not in this summary.'}
        </p>
      ) : null}
    </div>
  ) : null;

  return (
    <section aria-label="Conversation summary" className="crm shrink-0 border-b border-line bg-surface px-4 py-2">
      <div className="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="inline-flex items-center gap-1.5 text-dense font-medium text-fg">
          <span aria-hidden="true" className="grid h-5 w-5 place-items-center rounded-[6px] bg-ai-soft text-ai">
            <Icon name="sparkles" size={12} />
          </span>
          Summary
        </span>
        {summary ? (
          summary.stale ? <Pill tone="caution">Out of date</Pill> : <Pill tone="positive">Up to date</Pill>
        ) : null}
        {summary?.generatedAt ? (
          <RelativeTime value={summary.generatedAt} className="truncate text-meta text-fg-subtle tnum" />
        ) : null}
        {!summary ? (
          <span className="min-w-0 flex-1 truncate text-meta text-fg-subtle">
            {canGenerate
              ? 'No summary yet. Summarise the thread to see where it stands without reading it.'
              : 'No summary yet.'}
          </span>
        ) : null}

        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1">
          {actions}
          {canGenerate ? <AiCostNote feature="summary" className="mr-1" /> : null}
          {canGenerate ? (
            <Button size="xs" variant="ghost" icon={busy ? undefined : 'sparkles'} loading={busy} onClick={handleRegenerate} className="text-ai hover:text-ai">
              {buttonLabel}
            </Button>
          ) : null}
          {summary && mobile ? (
            <Button size="xs" variant="ghost" onClick={() => setReaderOpen(true)} aria-haspopup="dialog">
              View summary
            </Button>
          ) : null}
          {summary && !mobile ? (
            <Button size="xs" variant="ghost" iconRight={open ? 'chevronUp' : 'chevronDown'} onClick={() => setOpen((current) => !current)} aria-expanded={open}>
              {open ? 'Hide' : 'Show'}
            </Button>
          ) : null}
        </div>
      </div>

      {mobile ? (
        <Dialog open={readerOpen && Boolean(summary)} onClose={closeReader} title="Chat summary">
          {summaryContent}
        </Dialog>
      ) : open && summaryContent ? (
        <div className="max-h-[35dvh] overflow-y-auto overscroll-contain">{summaryContent}</div>
      ) : null}

      {error ? (
        <p role="alert" className="pb-1 text-meta font-medium text-negative">
          {error}
        </p>
      ) : null}
    </section>
  );
};

export default ConversationSummaryPanel;
