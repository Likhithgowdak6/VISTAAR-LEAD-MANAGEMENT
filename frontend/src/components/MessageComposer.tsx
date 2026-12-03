import { type ChangeEvent, type FormEvent, useEffect, useRef, useState } from 'react';

import { type UploadedMedia } from '../api/endpoints';
import { formatFileSize } from '../lib/format';
import { type MessageTemplate } from '../types';
import { formatWindowRemaining, resolveServiceWindow } from '../utils/serviceWindow';
import VoiceRecorder from './composer/VoiceRecorder';
import { cx } from '../crm/ui/cx';
import { Icon } from '../crm/ui/icons';
import { Button } from '../crm/ui/primitives';
import { errorMessage, type SendableAccount } from './types';

/**
 * What the file pickers will offer. Deliberately narrower than "any file": it matches the
 * server's allowlist, so the owner finds out a .heic will not send while they are still in the
 * file dialog rather than after a 4 MB upload.
 */
const PHOTO_VIDEO_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/3gpp,video/webm';
const DOCUMENT_ACCEPT =
  '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain,text/csv';

/** Mirrors MEDIA_MAX_UPLOAD_BYTES. Checked here only to fail fast; the server decides. */
const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;

const ATTACH_MENU_ITEM_CLASS =
  'flex h-9 w-full items-center gap-2.5 rounded-[6px] px-2.5 text-left text-dense text-fg transition-colors hover:bg-surface-hover';
/** The quiet buttons inside the composer box. Labels fold to icons when the thread is narrow. */
const TOOL_CLASS =
  'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[7px] px-2 text-meta font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-50';
const TOOL_LABEL = 'sr-only @min-[560px]:not-sr-only';

type StagedAttachment = {
  blob: Blob;
  fileName: string;
  kind: 'file' | 'voice';
  sizeBytes: number;
  /** Object URL for the thumbnail, when the staged file is an image. Revoked on removal. */
  previewUrl: string | null;
};

const generateIdempotencyKey = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return `msg-${Date.now()}-${Math.random().toString(16).slice(2)}`;
};

type SendArgs = {
  body: string;
  idempotencyKey: string;
  whatsappAccountId: string | null;
  /** Present only when an attachment was staged and uploaded first. */
  media?: UploadedMedia | null;
};

type Props = {
  onSend: (args: SendArgs) => Promise<void>;
  /**
   * Stores the bytes and returns the key the send will carry. Absent means this deployment or
   * this user cannot send attachments, and the attachment button is not rendered at all.
   */
  onUploadMedia?: (args: {
    blob: Blob;
    fileName: string;
    kind: 'file' | 'voice';
  }) => Promise<UploadedMedia>;
  /**
   * Opens the template writer for the open thread. Replaced "Suggest reply", which filled this
   * box with a single AI draft; the writer offers several versions, each editable and sendable
   * on its own, and lives in a dialog so it does not crowd the composer on a phone.
   */
  onOpenTemplates?: () => void;
  /** A reviewed AI reply can be inserted without changing the template writer. */
  onOpenSuggestion?: () => void;
  canUseTemplates?: boolean;
  /** Numbers with a live session that this user may send from. */
  sendableAccounts?: readonly SendableAccount[];
  /** The number the thread is currently on, pre-selected in the dropdown. */
  currentAccountId?: string | null;
  currentAccountName?: string | null;
  /**
   * Saved price messages, loaded by the parent. Picking one fills the box rather than sending it:
   * a quote goes out under the studio's name, so it gets the same human look as an AI draft.
   */
  templates?: readonly MessageTemplate[];
  /** Opens the user's own saved messages. Absent hides the button entirely. */
  onOpenStarred?: () => void;
  /**
   * Text to drop into the box, pushed down from the Starred panel.
   *
   * A PROP RATHER THAN LIFTED STATE. The composer owns `body` and a lot of behaviour hanging
   * off it - staged attachments, the sending lock, clearing after a send. Hoisting all of that
   * into ConversationView so an outside panel could write one string would be a large change
   * to the most load-bearing component here, for no other benefit.
   *
   * Each insert carries a `nonce` so that choosing the SAME saved message twice in a row still
   * registers: comparing the text alone would make the second pick a no-op.
   */
  starredInsert?: { body: string; nonce: number; source?: 'suggestion' } | null;
  /** Called once an insert has been applied or declined, so the parent can clear it. */
  onStarredInsertHandled?: () => void;
  /**
   * When the customer last wrote. Only meaningful on a Cloud API number, where it decides whether
   * WhatsApp will accept free text at all - see utils/serviceWindow.ts.
   */
  lastInboundAt?: string | null;
  /**
   * Opens the approved-template picker. Rendered only when the open thread is on a Cloud number;
   * outside the 24-hour window it becomes the only way to send anything at all.
   */
  onOpenWhatsAppTemplates?: (accountId: string) => void;
};

const MessageComposer = ({
  onSend,
  onUploadMedia,
  onOpenTemplates,
  onOpenSuggestion,
  canUseTemplates = false,
  sendableAccounts = [],
  currentAccountId = null,
  currentAccountName = null,
  templates = [],
  onOpenStarred,
  starredInsert = null,
  onStarredInsertHandled,
  lastInboundAt = null,
  onOpenWhatsAppTemplates,
}: Props) => {
  const [body, setBody] = useState('');
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attachment, setAttachment] = useState<StagedAttachment | null>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [recorderOpen, setRecorderOpen] = useState(false);

  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const documentInputRef = useRef<HTMLInputElement | null>(null);
  /**
   * A ref, not the `sending` state. Two clicks land in the same React batch and both read the
   * old state - the template writer learned this the hard way, with three clicks producing two
   * sends. An attachment makes it worse: the duplicate is a second upload as well.
   */
  const submittingRef = useRef(false);

  const clearAttachment = () => {
    setAttachment((current) => {
      if (current?.previewUrl) {
        URL.revokeObjectURL(current.previewUrl);
      }

      return null;
    });
  };

  const stageAttachment = (blob: Blob, fileName: string, kind: 'file' | 'voice') => {
    if (blob.size > MAX_ATTACHMENT_BYTES) {
      setError(`That file is too large. The limit is ${formatFileSize(MAX_ATTACHMENT_BYTES)}.`);
      return;
    }

    setError(null);
    clearAttachment();
    setAttachment({
      blob,
      fileName,
      kind,
      sizeBytes: blob.size,
      previewUrl: blob.type.startsWith('image/') ? URL.createObjectURL(blob) : null,
    });
  };

  /**
   * Closes the menu and opens the chosen source. The ref reads live in here, in an event
   * handler, rather than in objects built during render - a ref read on the render path is
   * both a lint error and a real hazard, because what it points at is not settled yet.
   */
  const chooseAttachmentSource = (source: 'photo' | 'document' | 'voice') => {
    setAttachMenuOpen(false);

    if (source === 'photo') {
      photoInputRef.current?.click();
      return;
    }

    if (source === 'document') {
      documentInputRef.current?.click();
      return;
    }

    setRecorderOpen(true);
  };

  const handleFilePicked = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];

    // Reset first: picking the same file twice in a row fires no change event otherwise, which
    // makes "remove, then re-add the same photo" silently do nothing.
    event.target.value = '';

    if (file) {
      stageAttachment(file, file.name, 'file');
    }
  };

  const handleBodyChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    setBody(event.target.value);
  };

  /**
   * Loads a saved quote into the box for editing, never straight out to the customer.
   *
   * Confirms before overwriting: a half-typed reply is work, and there is no undo on a textarea.
   */
  const handleTemplate = (templateId: string) => {
    const template = templates.find((candidate) => candidate.id === templateId);
    if (!template) {
      return;
    }

    if (body.trim() !== '' && !window.confirm('Replace what you have typed with this template?')) {
      return;
    }

    setBody(template.body);
  };

  /**
   * Applies a saved message pushed down from the Starred panel.
   *
   * SAME OVERWRITE RULE AS A TEMPLATE, for the same reason: a half-typed reply is work and a
   * textarea has no undo. Declining still reports the insert as handled, so the parent clears
   * it and the next pick is not swallowed by a stale value.
   *
   * INSERTS, NEVER SENDS. This only ever calls setBody. The user presses Send.
   */
  const lastInsertNonce = useRef<number | null>(null);

  useEffect(() => {
    if (!starredInsert || starredInsert.nonce === lastInsertNonce.current) {
      return;
    }

    lastInsertNonce.current = starredInsert.nonce;

    const accepted =
      body.trim() === '' ||
      window.confirm(starredInsert.source === 'suggestion'
        ? 'Replace what you have typed with this AI reply draft?'
        : 'Replace what you have typed with this saved message?');

    if (accepted) {
      // The insert itself. Synchronous by nature: the parent has handed down a one-shot
      // instruction to fill the box, and the nonce guard above means it runs once per pick.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setBody(starredInsert.body);
    }

    onStarredInsertHandled?.();
    // `body` is read for the confirm but must NOT retrigger this - the nonce decides when an
    // insert runs, and depending on body would re-prompt on every keystroke after one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [starredInsert, onStarredInsertHandled]);

  // Falls back to the thread's own number until the agent picks something else, so a stale
  // selection can never survive switching to a different lead.
  const activeAccountId = selectedAccountId ?? currentAccountId ?? null;

  // The thread's own number may not be sendable — disconnected, or outside this user's access.
  // It still gets an entry, disabled, so the dropdown never silently displays a different
  // number than the one the message would actually go out on.
  const currentIsSendable = sendableAccounts.some((account) => account.id === currentAccountId);
  const accountOptions = [
    ...(currentAccountId && !currentIsSendable
      ? [{ id: currentAccountId, name: currentAccountName ?? 'Current number', disabled: true }]
      : []),
    ...sendableAccounts.map((account) => ({ ...account, disabled: false })),
  ];

  const showAccountPicker = accountOptions.length > 1;
  const isSwitchingAccount =
    activeAccountId !== null && currentAccountId !== null && activeAccountId !== currentAccountId;

  /**
   * Whether the number this message would actually go out on is a Cloud API number.
   *
   * Resolved from `activeAccountId` rather than from the thread, so switching the send-from
   * dropdown to a Cloud number immediately shows the 24-hour rule - the agent should learn it
   * before they type, not after the send bounces.
   */
  const activeAccount = sendableAccounts.find((account) => account.id === activeAccountId);
  const isCloudAccount = activeAccount?.provider === 'cloud';

  const serviceWindow = resolveServiceWindow({ lastInboundAt: isSwitchingAccount ? null : lastInboundAt });

  // ONLY a Cloud number has a window. A Baileys thread can always send free text, and showing it
  // a countdown would be describing a rule that does not apply to it.
  const windowBlocksFreeText = isCloudAccount && !serviceWindow.canSendFreeText;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const trimmed = body.trim();

    /*
      Refuse a send WhatsApp is certain to reject.

      Not a substitute for the server's own check - the clock here is the browser's, and the real
      authority is Meta - but it turns "your message bounced" into "you need a template", at the
      moment the agent can still act on it. The message is deliberately left in the box so nothing
      they typed is lost.
    */
    if (windowBlocksFreeText) {
      setError(
        'WhatsApp will not deliver a free-form message to this lead right now. Choose an approved template instead.',
      );

      return;
    }

    // An attachment can travel with no caption; text alone still has to be text.
    if ((!trimmed && !attachment) || submittingRef.current) {
      return;
    }

    submittingRef.current = true;
    setSending(true);
    setError(null);

    try {
      // THE UPLOAD IS PART OF THE SEND, and happens first: a message row that pointed at bytes
      // which never arrived would be queued, claimed, and fail at the socket. One idempotency
      // key covers the whole action, so a retry after a failed upload is a fresh attempt rather
      // than a duplicate message.
      let media: UploadedMedia | null = null;

      if (attachment) {
        if (!onUploadMedia) {
          throw new Error('Attachments are not available here.');
        }

        media = await onUploadMedia({
          blob: attachment.blob,
          fileName: attachment.fileName,
          kind: attachment.kind,
        });
      }

      await onSend({
        body: trimmed,
        idempotencyKey: generateIdempotencyKey(),
        whatsappAccountId: activeAccountId,
        media,
      });

      setBody('');
      clearAttachment();
    } catch (sendError: unknown) {
      // The staged attachment is deliberately kept: the owner should be able to retry without
      // finding the file again.
      setError(errorMessage(sendError, 'Unable to send message.'));
    } finally {
      submittingRef.current = false;
      setSending(false);
    }
  };

  const hasTools = canUseTemplates || onOpenSuggestion || showAccountPicker || templates.length > 0 || onOpenStarred;

  return (
    <form
      onSubmit={handleSubmit}
      aria-label="Send a message"
      // The bottom inset ADDS to the padding so the send button clears the gesture bar; shrink-0
      // stops the composer being squeezed to nothing when the thread above it is long.
      className="crm @container shrink-0 border-t border-line bg-surface px-3 pb-[calc(var(--spacing)*2.5+env(safe-area-inset-bottom))] pt-2.5 lg:px-4"
    >
      <div className="mx-auto w-full max-w-3xl xl:max-w-4xl">
        {error ? (
          <p role="alert" className="mb-2 flex items-center gap-1.5 text-dense text-negative">
            <Icon name="alertCircle" size={14} />
            {error}
          </p>
        ) : null}

        {/*
          The 24-hour rule, stated where it is about to matter.

          Three distinct situations, because the right next action differs:
            - never messaged  → this is a Lead Ads lead; a template is the ONLY opening move;
            - closed          → they went quiet; a template is how to reopen the conversation;
            - closing         → still fine, but say so while there is time to act.
        */}
        {isCloudAccount && serviceWindow.state !== 'open' ? (
          <div
            role="status"
            className={cx(
              'mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-ctl px-3 py-2 text-meta',
              windowBlocksFreeText ? 'bg-caution-soft text-fg' : 'bg-surface-sunken text-fg-muted',
            )}
          >
            <Icon name="clock" size={14} className={windowBlocksFreeText ? 'text-caution' : 'text-fg-subtle'} />
            <span className="min-w-0 flex-1">
              {serviceWindow.state === 'never-opened' ? (
                <>This lead has never messaged you, so WhatsApp will only deliver an approved template.</>
              ) : serviceWindow.state === 'closed' ? (
                <>It has been more than 24 hours since they last wrote, so WhatsApp will only deliver an approved template.</>
              ) : (
                <>
                  {formatWindowRemaining(serviceWindow.remainingMs)} left to reply freely. After that only an approved
                  template will send.
                </>
              )}
            </span>
            {onOpenWhatsAppTemplates ? (
              <button
                type="button"
                onClick={() => activeAccountId && onOpenWhatsAppTemplates?.(activeAccountId)}
                className="font-medium text-brand underline-offset-2 hover:underline"
              >
                Choose a template
              </button>
            ) : null}
          </div>
        ) : null}

        {/* STAGED, NOT SENT. Shown above the input so it is between the thread and the words
            being typed - the order the message will actually arrive in. */}
        {attachment ? (
          <div data-testid="staged-attachment" className="mb-2 flex items-center gap-2.5 rounded-ctl border border-line bg-surface-sunken p-1.5 pr-1">
            {attachment.previewUrl ? (
              <img src={attachment.previewUrl} alt="" className="h-10 w-10 shrink-0 rounded-[6px] object-cover" />
            ) : (
              <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-[6px] bg-surface text-fg-muted ring-1 ring-inset ring-line">
                <Icon name={attachment.kind === 'voice' ? 'mic' : 'file'} size={16} />
              </span>
            )}
            <span className="min-w-0 flex-1 truncate text-dense text-fg">
              {attachment.fileName}
              <span className="ml-1 text-fg-subtle">· {formatFileSize(attachment.sizeBytes)}</span>
            </span>
            <button
              type="button"
              onClick={clearAttachment}
              disabled={sending}
              aria-label="Remove attachment"
              className="inline-flex h-8 items-center gap-1 rounded-ctl px-2 text-meta font-medium text-fg-muted hover:bg-surface-hover hover:text-negative disabled:opacity-50"
            >
              <Icon name="x" size={13} />
              Remove
            </button>
          </div>
        ) : null}

        {recorderOpen ? (
          <div className="mb-2">
            <VoiceRecorder
              disabled={sending}
              onCancel={() => setRecorderOpen(false)}
              onComplete={({ blob, mimeType }) => {
                // Named for the owner's benefit only - the server renames a voice note to match
                // the container it converts to.
                const extension = mimeType.includes('ogg') ? 'ogg' : 'webm';
                stageAttachment(blob, `voice-note.${extension}`, 'voice');
                setRecorderOpen(false);
              }}
            />
          </div>
        ) : null}

        {/* ONE FIELD. The words and every way of filling them sit in a single box, so the tools
            read as belonging to this message rather than as a second toolbar. */}
        <div className="rounded-[12px] border border-line-strong bg-surface shadow-[var(--shadow-1)] transition-[border-color,box-shadow] duration-150 focus-within:border-brand focus-within:shadow-[0_0_0_3px_var(--brand-soft)]">
          <textarea
            aria-label="Message"
            rows={1}
            value={body}
            onChange={handleBodyChange}
            placeholder="Type a reply…"
            className="block max-h-40 min-h-11 w-full resize-none !rounded-none !border-0 !bg-transparent px-3 pb-1 pt-2.5 text-body leading-[1.5] text-fg !shadow-none outline-none [field-sizing:content] placeholder:text-fg-subtle"
          />

          <div className="flex items-center gap-0.5 px-1.5 pb-1.5">
            {onUploadMedia ? (
              <div className="relative shrink-0">
                {/* Two inputs rather than one: `accept` is what makes a phone offer the camera roll
                    for photos and the file browser for documents, and it cannot be both at once. */}
                <input ref={photoInputRef} type="file" accept={PHOTO_VIDEO_ACCEPT} onChange={handleFilePicked} className="hidden" data-testid="photo-input" aria-hidden="true" tabIndex={-1} />
                <input ref={documentInputRef} type="file" accept={DOCUMENT_ACCEPT} onChange={handleFilePicked} className="hidden" data-testid="document-input" aria-hidden="true" tabIndex={-1} />

                <button
                  type="button"
                  onClick={() => setAttachMenuOpen((open) => !open)}
                  disabled={sending}
                  aria-label="Add attachment"
                  title="Add attachment"
                  aria-expanded={attachMenuOpen}
                  aria-haspopup="menu"
                  className={cx(TOOL_CLASS, 'w-8 justify-center px-0', attachMenuOpen && 'bg-surface-active text-fg')}
                >
                  <Icon name="paperclip" size={16} />
                </button>

                {attachMenuOpen ? (
                  <>
                    {/* A click anywhere else closes the menu. Rendered behind it, covering the
                        viewport, because a `blur` handler on the button fires before the menu's own
                        click lands and would swallow the choice. */}
                    <button type="button" aria-hidden="true" tabIndex={-1} onClick={() => setAttachMenuOpen(false)} className="fixed inset-0 z-10 cursor-default" />
                    <div
                      role="menu"
                      aria-label="Attachment type"
                      className="anim-pop absolute bottom-full left-0 z-20 mb-2 w-52 rounded-[10px] border border-line bg-surface-raised p-1 shadow-[var(--shadow-3)] [--origin:bottom_left]"
                    >
                      <button type="button" role="menuitem" onClick={() => chooseAttachmentSource('photo')} className={ATTACH_MENU_ITEM_CLASS}>
                        <Icon name="image" size={15} className="text-fg-subtle" /> Photo or video
                      </button>
                      <button type="button" role="menuitem" onClick={() => chooseAttachmentSource('document')} className={ATTACH_MENU_ITEM_CLASS}>
                        <Icon name="file" size={15} className="text-fg-subtle" /> Document
                      </button>
                      <button type="button" role="menuitem" onClick={() => chooseAttachmentSource('voice')} className={ATTACH_MENU_ITEM_CLASS}>
                        <Icon name="mic" size={15} className="text-fg-subtle" /> Voice message
                      </button>
                    </div>
                  </>
                ) : null}
              </div>
            ) : null}

            {hasTools ? (
              <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto no-scrollbar">
                {onOpenStarred ? (
                  <button type="button" onClick={onOpenStarred} disabled={sending} title="Starred messages" className={TOOL_CLASS}>
                    <Icon name="star" size={15} className="text-caution" />
                    <span className={TOOL_LABEL}>Starred</span>
                  </button>
                ) : null}
                {onOpenSuggestion ? (
                  <button type="button" onClick={onOpenSuggestion} disabled={sending} title="Suggest reply" className={TOOL_CLASS}>
                    <Icon name="sparkles" size={15} className="text-ai" />
                    <span className={TOOL_LABEL}>Suggest reply</span>
                  </button>
                ) : null}
                {canUseTemplates && onOpenTemplates ? (
                  <button type="button" onClick={onOpenTemplates} disabled={sending} title="Message templates" className={TOOL_CLASS}>
                    <Icon name="file" size={15} className="text-fg-subtle" />
                    <span className={TOOL_LABEL}>Message templates</span>
                  </button>
                ) : null}
                {templates.length > 0 ? (
                  /* Resets to the placeholder after each pick, so choosing the same template twice in
                     a row still fires a change event. */
                  <select
                    aria-label="Insert a template"
                    value=""
                    onChange={(event) => handleTemplate(event.target.value)}
                    disabled={sending}
                    className="crm-chip-select ml-1 disabled:opacity-50"
                  >
                    <option value="">Template…</option>
                    {templates.map((template) => (
                      <option key={template.id} value={template.id}>
                        {template.title}
                      </option>
                    ))}
                  </select>
                ) : null}
                {showAccountPicker ? (
                  <label className="ml-1 flex shrink-0 items-center gap-1.5 text-meta text-fg-subtle">
                    <span>From</span>
                    <select
                      aria-label="Send from"
                      value={activeAccountId ?? ''}
                      onChange={(event) => setSelectedAccountId(event.target.value || null)}
                      disabled={sending}
                      className="crm-chip-select disabled:opacity-50"
                      data-active={isSwitchingAccount ? 'true' : undefined}
                    >
                      {accountOptions.map((account) => (
                        <option key={account.id} value={account.id} disabled={account.disabled}>
                          {account.disabled ? `${account.name} (not connected)` : account.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </div>
            ) : (
              <span className="flex-1" />
            )}

            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={sending || (body.trim() === '' && !attachment)}
              iconRight={sending ? undefined : 'send'}
              loading={sending}
              className="ml-1"
            >
              {sending ? (attachment ? 'Uploading…' : 'Sending…') : 'Send'}
            </Button>
          </div>
        </div>

        {isSwitchingAccount ? (
          <p className="mt-1.5 text-meta text-caution">This lead will move to the selected number.</p>
        ) : null}
      </div>
    </form>
  );
};

export default MessageComposer;
