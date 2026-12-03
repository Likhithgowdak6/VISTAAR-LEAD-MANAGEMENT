import { useState } from 'react';

import { deleteConversation } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { TAP } from '../../crm/lead-panel/tap';
import { InlineError } from '../../crm/lead-panel/ui';
import { Button, Dialog } from '../../crm/ui/primitives';
import { useMobileBackLayer } from '../../hooks/useMobileBackLayer';
import { type AuthValue, errorMessage } from '../types';

type Props = {
  conversationId: string;
  displayName?: string | null;
  /** Called once the chat is hidden, so the inbox can drop its selection. */
  onDeleted?: () => void;
};

/**
 * Deleting a chat from the inbox.
 *
 * The copy is deliberately literal about what happens, because "delete" sets an expectation this
 * feature does not meet and should not pretend to. It hides the thread, stops every automation on
 * it, and cancels anything still queued to send - it does not erase the lead from WhatsApp, and the
 * thread returns if the lead writes in again. An owner who deletes a chat believing the customer
 * can never reach them again would be wrong in a way that matters.
 */
const DeleteChatSection = ({ conversationId, displayName, onDeleted }: Props) => {
  const { authedRequest } = useAuth() as AuthValue;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The confirmation is a modal layer like any other: on a phone, back cancels it rather than
  // leaving the app. Deliberately not disabled while `busy` - a delete in flight should still
  // let the sheet close; the request completes and `onDeleted` clears the selection either way.
  useMobileBackLayer({ active: confirming, onBack: () => setConfirming(false) });

  const handleConfirm = async () => {
    setBusy(true);
    setError(null);

    try {
      await authedRequest((token) => deleteConversation({ token, conversationId }));
      setConfirming(false);
      onDeleted?.();
    } catch (deleteError: unknown) {
      setError(errorMessage(deleteError, 'Unable to delete this chat.'));
    } finally {
      setBusy(false);
    }
  };

  const name = displayName ?? 'this lead';

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-56">
          <h3 className="text-dense font-semibold text-fg">Delete chat</h3>
          <p className="mt-0.5 text-meta text-fg-muted">
            Hides this chat and stops the AI. It comes back if they message you again.
          </p>
        </div>
        <Button variant="secondary" size="sm" icon="trash" onClick={() => setConfirming(true)} className={TAP}>
          Delete chat
        </Button>
      </div>

      {error && !confirming ? <InlineError>{error}</InlineError> : null}

      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={`Delete chat with ${name}?`}
        width={440}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirming(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="danger" icon="trash" onClick={handleConfirm} disabled={busy}>
              {busy ? 'Deleting…' : 'Delete chat'}
            </Button>
          </>
        }
      >
        <div className="space-y-2 text-dense">
          <p className="text-fg">
            It disappears from your inbox, the AI stops handling it, and any reply still waiting
            to send is <strong className="font-semibold">cancelled</strong>.
          </p>
          <p className="text-fg-muted">
            This does not delete anything on WhatsApp, and the chat reappears if they message you
            again — so nothing they send is ever lost.
          </p>
          {error ? <InlineError>{error}</InlineError> : null}
        </div>
      </Dialog>
    </div>
  );
};

export default DeleteChatSection;
