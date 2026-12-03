import { useState } from 'react';

import { useAuthedMedia } from '../hooks/useAuthedMedia';
import { formatFileSize } from '../lib/format';
import { type Message } from './types';
import { cx } from '../crm/ui/cx';
import { Icon } from '../crm/ui/icons';

/*
 * The attachment sits inside a bubble whose colours differ by sender (a solid brand bubble for the
 * team, a neutral one for the customer, a violet tint for the AI), so everything here inherits the
 * bubble's text colour and draws its edges from that colour rather than from a fixed token.
 */
const PLACEHOLDER = 'flex flex-wrap items-baseline gap-x-0.5';
const FILE_ROW =
  'flex min-h-11 items-center gap-2 rounded-card border border-[color-mix(in_oklch,currentColor_22%,transparent)] px-2.5 py-1.5 transition-colors duration-150 hover:bg-[color-mix(in_oklch,currentColor_8%,transparent)]';

/**
 * The attachment inside a message bubble.
 *
 * WHAT IT DOES NOT DO: guess. If the row does not say `storageStatus: 'stored'` there are no
 * bytes to fetch - an older message from before attachments were downloaded, an inbound file
 * WhatsApp had already expired, a send that failed - and the bubble shows the same label it has
 * always shown rather than a spinner that never resolves or a broken image frame.
 *
 * IMAGES AND VIDEO LOAD ON SIGHT; a document does not. A thread is scrolled through quickly and
 * a photo that has to be clicked to appear is not a photo. A 2 MB PDF nobody opens is just 2 MB
 * of somebody's phone data, so documents fetch only when the owner asks.
 */
const MEDIA_TYPE_LABEL: Record<string, string> = {
  image: '📷 Photo',
  video: '🎥 Video',
  audio: '🎵 Audio',
  document: '📎 Document',
  sticker: '🌟 Sticker',
  contact: '👤 Contact',
  location: '📍 Location',
  unsupported: '📄 Attachment',
};

const describe = (message: Message) => {
  const media = message.media;
  const type = message.type ?? 'unsupported';
  const isVoiceNote = type === 'audio' && media?.isVoiceNote === true;
  const caption = media?.fileName ?? null;
  const size = typeof media?.sizeBytes === 'number' ? formatFileSize(media.sizeBytes) : null;

  return (
    <span className="min-w-0 break-words text-meta font-medium">
      {isVoiceNote ? '🎤 Voice note' : (MEDIA_TYPE_LABEL[type] ?? '📄 Attachment')}
      {caption && !isVoiceNote ? (
        <span className="font-normal"> · {caption}</span>
      ) : null}
      {size ? <span className="tnum font-normal opacity-75"> · {size}</span> : null}
    </span>
  );
};

type Props = {
  message: Message;
};

/**
 * The half that actually fetches. Split out so that the label-only path above never mounts it -
 * it reaches for the auth context, and a bubble with nothing to download has no business
 * needing a session to render.
 */
const MediaBody = ({ message }: Props) => {
  const state = useAuthedMedia(message.id);
  const type = message.type ?? 'unsupported';
  const caption = message.media?.fileName ?? null;

  if (state.status === 'error') {
    return (
      <p data-testid="media-placeholder" className={PLACEHOLDER}>
        {describe(message)}
        <span className="ml-1 text-meta opacity-75">· unavailable</span>
      </p>
    );
  }

  if (state.status !== 'ready') {
    return (
      <p data-testid="media-loading" aria-busy="true" className={PLACEHOLDER}>
        {describe(message)}
        <span className="ml-1 text-meta opacity-75">· loading…</span>
      </p>
    );
  }

  if (type === 'image') {
    return (
      <a href={state.url} target="_blank" rel="noreferrer" className="block rounded-card">
        <img
          src={state.url}
          alt={caption ?? 'Photo'}
          // Capped rather than natural size: a portrait photo at full height pushes the rest of
          // the thread off a phone screen entirely.
          className="max-h-72 w-auto max-w-full rounded-card object-contain"
        />
      </a>
    );
  }

  if (type === 'video') {
    return (
      <video
        src={state.url}
        controls
        preload="metadata"
        className="max-h-72 w-full rounded-card"
        aria-label={caption ?? 'Video'}
      />
    );
  }

  if (type === 'audio') {
    return (
      <div className="flex flex-col gap-1">
        {describe(message)}
        {/* The browser's own player: it already handles scrubbing, speed and the keyboard, and
            a hand-rolled one on top of the same <audio> element would do all of it worse. */}
        <audio src={state.url} controls preload="metadata" className="w-full max-w-[16rem]" />
      </div>
    );
  }

  return (
    <a
      href={state.url}
      download={caption ?? 'attachment'}
      className={FILE_ROW}
    >
      <Icon name="file" size={16} className="shrink-0 opacity-80" />
      {describe(message)}
      <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-meta font-medium">
        <Icon name="download" size={13} />
        Save
      </span>
    </a>
  );
};

const MediaAttachment = ({ message }: Props) => {
  const type = message.type ?? 'unsupported';
  const stored = message.media?.storageStatus === 'stored';

  // Documents wait to be asked for; everything else is part of reading the thread.
  const [documentRequested, setDocumentRequested] = useState(false);
  const inlineByDefault = type === 'image' || type === 'video' || type === 'audio';

  if (!stored) {
    return (
      <p data-testid="media-placeholder" className={PLACEHOLDER}>
        {describe(message)}
      </p>
    );
  }

  if (type === 'document' && !documentRequested) {
    return (
      <button
        type="button"
        onClick={() => setDocumentRequested(true)}
        className={cx(FILE_ROW, 'w-full text-left')}
      >
        <Icon name="file" size={16} className="shrink-0 opacity-80" />
        {describe(message)}
        <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-meta font-medium">
          Open
          <Icon name="arrowUpRight" size={13} />
        </span>
      </button>
    );
  }

  if (!inlineByDefault && !documentRequested) {
    return (
      <p data-testid="media-placeholder" className={PLACEHOLDER}>
        {describe(message)}
      </p>
    );
  }

  return <MediaBody message={message} />;
};

export default MediaAttachment;
