import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { canBuyCredits, pauseCopy as pauseCopyFor } from '../api/aiCredits';
import { ApiError } from '../api/client';
import { generateAiDraft } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import { useMobileBackLayer } from '../hooks/useMobileBackLayer';
import { DialogHeader, FormField } from '../crm/dialogs-extras/parts';
import { OVERLAY_ROOT, PANEL, PANEL_BODY, PANEL_FOOTER, SCRIM, TOUCH } from '../crm/dialogs-extras/styles';
import { cx } from '../crm/ui/cx';
import { Icon } from '../crm/ui/icons';
import { Button, Skeleton, Textarea } from '../crm/ui/primitives';
import { aiPauseCode, describeAiCost, useAiCredits } from '../lib/ai-credits';
import { errorMessage } from './types';

type Props = {
  conversationId: string;
  onClose: () => void;
  onUse: (body: string) => void;
};

/**
 * Generates only on request. Using a draft fills the composer; it never sends a message.
 *
 * The price is shown BEFORE the click, from the server's rate card, along with what is left. A
 * workspace on its own API key sees that no credits are used. When AI is paused the button is
 * held and the two ways out are offered; the server refuses the request either way, so this is
 * the explanation, not the guard.
 */
const ReplySuggestionDialog = ({ conversationId, onClose, onUse }: Props) => {
  const { authedRequest } = useAuth();
  const credits = useAiCredits();
  const { summary } = credits;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pausedByServer, setPausedByServer] = useState<string | null>(null);
  const cost = describeAiCost(summary, 'reply_suggestion');
  const keyProblem = cost?.keyProblem ?? false;
  const shortOfCredits = cost?.shortOfCredits ?? false;
  const blocked = keyProblem || shortOfCredits;
  const controller = useRef<AbortController | null>(null);
  useMobileBackLayer({ active: true, onBack: onClose });

  useEffect(() => () => controller.current?.abort(), []);

  const generate = async () => {
    if (controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError(null);
    setPausedByServer(null);
    try {
      const payload = await authedRequest((token) => generateAiDraft({ token, conversationId, signal: request.signal }));
      if (request.signal.aborted) return;
      const draft = payload.data?.draftText?.trim();
      if (!draft) throw new Error('No reply draft was returned. Please try again.');
      setText(draft);
    } catch (failure) {
      if (!request.signal.aborted) {
        if (failure instanceof ApiError && failure.code === 'AI_DISABLED') {
          setError('Reply drafts are disabled on this server. Ask the server administrator to enable AI_ENABLED. You can still write a reply here.');
        } else if (aiPauseCode(failure)) setPausedByServer(errorMessage(failure, 'AI is paused for this workspace.'));
        else setError(errorMessage(failure, 'Unable to suggest a reply.'));
      }
    } finally {
      controller.current = null;
      if (!request.signal.aborted) setBusy(false);
      // Charged, released or refused: the balance on screen is out of date either way.
      credits.reload();
    }
  };

  const buy = canBuyCredits(summary);
  const pauseCopy = keyProblem && summary?.paused ? pauseCopyFor(summary.paused, summary) : shortOfCredits ? pauseCopyFor('credits', summary) : null;
  const pauseMessage = pausedByServer ?? (pauseCopy ? pauseCopy.body : null);
  // The shared phrasing (lib/ai-credits describeAiCost). A key problem is already explained above.
  const costLine = cost && !cost.keyProblem ? cost.line : null;

  return createPortal(
    <div data-mobile-sheet-backdrop className={cx(OVERLAY_ROOT, 'z-[60]')} onClick={onClose}>
      <div className={SCRIM} aria-hidden="true" />
      <div role="dialog" aria-modal="true" aria-label="Draft a reply" onClick={(event) => event.stopPropagation()}
        className={cx(PANEL, 'lg:max-w-128')}>
        <DialogHeader
          title="Draft a reply"
          description="Draft a reply using this conversation and your business knowledge. Review it before using it."
          onClose={onClose}
        />
        <div className={cx(PANEL_BODY, 'grid gap-3')}>
          {pauseMessage && (blocked || pausedByServer) ? (
            <div role="alert" className="grid gap-2.5 rounded-card bg-caution-soft px-3 py-2.5 text-dense">
              <p className="flex items-start gap-2 text-fg">
                <Icon name="pause" size={15} className="mt-0.5 shrink-0 text-caution" />
                <span>{pauseMessage}</span>
              </p>
              {credits.canManage ? (
                <div className="flex flex-wrap gap-2 pl-6">
                  {keyProblem ? (
                    <Button size="sm" variant="primary" icon="key" onClick={() => { onClose(); credits.openSettings('key'); }}>Fix the API key</Button>
                  ) : (
                    <>
                      {buy ? <Button size="sm" variant="primary" icon="zap" onClick={() => { onClose(); credits.openSettings('credits'); }}>Buy credits</Button> : null}
                      <Button size="sm" variant={buy ? 'secondary' : 'primary'} icon="key" onClick={() => { onClose(); credits.openSettings('key'); }}>Use my API key</Button>
                    </>
                  )}
                </div>
              ) : (
                <p className="pl-6 text-meta text-fg-muted">{buy ? 'Ask a workspace admin to buy credits or connect an API key.' : 'Ask a workspace admin to connect an API key.'} You can still write the reply yourself.</p>
              )}
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="flex items-start gap-2 rounded-card bg-negative-soft px-3 py-2 text-dense text-fg">
              <Icon name="alertCircle" size={15} className="mt-0.5 shrink-0 text-negative" />
              {error}
            </p>
          ) : null}
          <FormField label="Reply draft" htmlFor="suggested-reply"
            hint="Use draft places it in the message box. You still choose when to send.">
            {busy && !text ? (
              <div aria-hidden="true" className="grid min-h-[9.5rem] content-start gap-2 rounded-ctl border border-line bg-surface-sunken px-2.5 py-3">
                <Skeleton className="h-3 w-[92%]" />
                <Skeleton className="h-3 w-[78%]" />
                <Skeleton className="h-3 w-[85%]" />
                <Skeleton className="h-3 w-[40%]" />
              </div>
            ) : null}
            <Textarea id="suggested-reply" value={text} onChange={(event) => setText(event.target.value)} disabled={busy} rows={6}
              className={cx('resize-y', busy && !text && 'sr-only')} />
          </FormField>
        </div>
        <div className={cx(PANEL_FOOTER, 'max-sm:[&>button]:flex-1')}>
          {costLine ? (
            <p className="mr-auto flex min-w-0 items-center gap-1.5 text-meta text-fg-muted max-sm:basis-full" data-testid="ai-cost">
              <Icon name="zap" size={13} className="shrink-0 text-ai" />
              <span className="tnum truncate">{costLine}</span>
            </p>
          ) : null}
          <Button variant="secondary" icon="sparkles" onClick={generate} loading={busy} disabled={blocked} className={TOUCH}>
            {busy ? 'Generating...' : text ? 'Generate another draft' : 'Generate draft'}
          </Button>
          <Button variant="primary" onClick={() => onUse(text.trim())} disabled={busy || !text.trim()} className={TOUCH}>Use draft</Button>
        </div>
      </div>
    </div>, document.body,
  );
};

export default ReplySuggestionDialog;
