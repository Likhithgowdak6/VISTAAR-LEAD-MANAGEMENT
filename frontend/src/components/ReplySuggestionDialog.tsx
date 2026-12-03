import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { generateAiDraft } from '../api/endpoints';
import { useAuth } from '../auth/AuthContext';
import { useMobileBackLayer } from '../hooks/useMobileBackLayer';
import { DialogHeader, FormField } from '../crm/dialogs-extras/parts';
import { OVERLAY_ROOT, PANEL, PANEL_BODY, PANEL_FOOTER, SCRIM, TOUCH } from '../crm/dialogs-extras/styles';
import { cx } from '../crm/ui/cx';
import { Icon } from '../crm/ui/icons';
import { Button, Skeleton, Textarea } from '../crm/ui/primitives';
import { errorMessage } from './types';

type Props = {
  conversationId: string;
  onClose: () => void;
  onUse: (body: string) => void;
};

/** Generates only on request. Using a draft fills the composer; it never sends a message. */
const ReplySuggestionDialog = ({ conversationId, onClose, onUse }: Props) => {
  const { authedRequest } = useAuth();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  useMobileBackLayer({ active: true, onBack: onClose });

  useEffect(() => () => controller.current?.abort(), []);

  const generate = async () => {
    if (controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError(null);
    try {
      const payload = await authedRequest((token) => generateAiDraft({ token, conversationId, signal: request.signal }));
      if (request.signal.aborted) return;
      const draft = payload.data?.draftText?.trim();
      if (!draft) throw new Error('No reply draft was returned. Please try again.');
      setText(draft);
    } catch (failure) {
      if (!request.signal.aborted) setError(errorMessage(failure, 'Unable to suggest a reply.'));
    } finally {
      controller.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  };

  return createPortal(
    <div data-mobile-sheet-backdrop className={cx(OVERLAY_ROOT, 'z-[60]')} onClick={onClose}>
      <div className={SCRIM} aria-hidden="true" />
      <div role="dialog" aria-modal="true" aria-label="Suggest reply" onClick={(event) => event.stopPropagation()}
        className={cx(PANEL, 'lg:max-w-128')}>
        <DialogHeader
          title="Suggest reply"
          description="Draft a reply using this conversation and your business knowledge. Review it before using it."
          onClose={onClose}
        />
        <div className={cx(PANEL_BODY, 'grid gap-3')}>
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
          <Button variant="secondary" icon="sparkles" onClick={generate} loading={busy} className={TOUCH}>
            {busy ? 'Generating...' : text ? 'Generate another draft' : 'Generate draft'}
          </Button>
          <Button variant="primary" onClick={() => onUse(text.trim())} disabled={busy || !text.trim()} className={TOUCH}>Use draft</Button>
        </div>
      </div>
    </div>, document.body,
  );
};

export default ReplySuggestionDialog;
