import { useState } from 'react';
import { ApiError } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';
import { type AuthValue, errorMessage } from '../types';

type Help = { title: string; text: string; admin?: string; staff?: string; retry?: boolean };

const SETUP = 'Open Calendar, find Google Meet transcripts, and follow the steps there.';
const ASK = 'Ask your admin to set up Google Meet transcripts on the Calendar page.';

/** What to do next for each code the server can answer with. The wording lives here only. */
const HELP: Record<string, Help> = {
  MEET_OFF: {
    title: 'Transcript import is switched off',
    text: 'Meet transcripts have not been turned on for this server.',
    admin: SETUP,
    staff: ASK,
  },
  MEET_RECONNECT: {
    title: 'Google needs to be reconnected',
    text: 'The CRM can no longer reach the Google account this meeting was booked with.',
    admin: 'Open Calendar and reconnect Google, then try again.',
    staff: 'Ask your admin to reconnect Google on the Calendar page.',
    retry: true,
  },
  MEET_PERMISSION: {
    title: 'Transcript permission is missing',
    text: 'Google Calendar is connected, but Google was not asked for, or was not given, permission to read Meet transcripts.',
    admin: 'Open Calendar, choose Reconnect Google under Google Meet transcripts, and tick the Google Meet permission.',
    staff: ASK,
    retry: true,
  },
  MEET_API_DISABLED: {
    title: 'The Google Meet API is not switched on',
    text: 'The permission is there, but the Google Cloud project behind this CRM does not have the Google Meet API turned on.',
    admin: 'Follow step 1 under Google Meet transcripts on the Calendar page, wait a few minutes, then try again.',
    staff: ASK,
    retry: true,
  },
  MEET_ACCESS_DENIED: {
    title: 'This Google account cannot read the transcript',
    text: 'Google refused access. The account may not be the meeting organiser, or its company may block other apps from reading Meet data.',
    admin: 'Check that the connected account organised the meeting, and that your Google Workspace admin allows this app.',
    staff: 'Ask your admin to check the connected Google account.',
  },
  MEET_NO_LINK: {
    title: 'No Google Meet link yet',
    text: 'Choose Refresh link on this meeting first. If a link appears, import the transcript after the call.',
  },
  MEET_NOT_FINISHED: {
    title: 'The meeting has not finished',
    text: 'Come back once everyone has left the call. Someone in the call must turn transcription on in Google Meet; the CRM cannot do that.',
    retry: true,
  },
  MEET_PROCESSING: {
    title: 'Google is still preparing the transcript',
    text: 'Long meetings take longer. Try again in a few minutes.',
    retry: true,
  },
  MEET_NO_TRANSCRIPT: {
    title: 'This meeting has no transcript',
    text: 'Transcription was probably not turned on during the call, or nothing was said. If the call ended only a few minutes ago, Google may still be adding it.',
    retry: true,
  },
  MEET_NOT_FOUND: {
    title: 'Google has no record of this call',
    text: 'The call may not have taken place, may have started more than an hour away from the booked time, or may belong to a different Google account from the one connected.',
    retry: true,
  },
  MEET_EXPIRED: {
    title: 'This transcript is no longer available here',
    text: 'Google removes it from Meet 30 days after the call. A copy may still be in the organiser’s Google Drive, in the Google Meet folder.',
  },
  MEET_MULTIPLE: {
    title: 'There is more than one transcript',
    text: 'The Meet link was used for several transcribed calls around this time, so the CRM will not guess. Open the right one from the organiser’s Google Drive and paste it.',
  },
  MEET_TOO_LONG: {
    title: 'The transcript is too long to import at once',
    text: 'Open it in Google Docs and paste it in parts of up to 32,000 characters. Summarise each part separately.',
  },
  MEET_BUSY: { title: 'Google Meet is busy', text: 'Wait a minute, then try again.', retry: true },
  MEET_UNAVAILABLE: {
    title: 'Google Meet did not answer',
    text: 'Nothing was imported. Try again in a few minutes.',
    retry: true,
  },
};

const documentLink = (details: unknown): string => {
  const link = (details as { document?: unknown } | null)?.document;
  return typeof link === 'string' && link.startsWith('https://docs.google.com/') ? link : '';
};

/** Import button for one finished meeting, with the next step whenever there is nothing to import. */
export function MeetTranscriptImport({
  load,
  hasNotes,
  onText,
  onPaste,
}: {
  load: () => Promise<{ text: string }>;
  hasNotes: boolean;
  onText: (text: string) => void;
  onPaste: () => void;
}) {
  const { permissions } = useAuth() as AuthValue;
  const [busy, setBusy] = useState(false);
  const [help, setHelp] = useState<Help & { link?: string }>();
  const admin = hasPermission(permissions, PERMISSIONS.SETTINGS_MANAGE);
  const next = admin ? help?.admin : help?.staff;

  const run = async () => {
    setBusy(true);
    try {
      const { text } = await load();
      setHelp(undefined);
      onText(text);
    } catch (e) {
      const known = e instanceof ApiError ? HELP[e.code] : undefined;
      setHelp(
        known
          ? { ...known, link: documentLink((e as ApiError).details) }
          : {
              title: 'The transcript could not be imported',
              text: errorMessage(e, 'Try again in a few minutes.'),
              retry: true,
            },
      );
    } finally {
      setBusy(false);
    }
  };

  const ask = () => {
    const warning = hasNotes ? ' It will replace the unsaved notes you have typed.' : '';
    if (window.confirm('Do you have permission to use this meeting’s transcript?' + warning)) void run();
  };

  return (
    <>
      <button disabled={busy} onClick={ask}>
        {busy ? 'Checking Google Meet…' : 'Import Meet notes'}
      </button>
      {help && (
        <article className="basis-full" role="status">
          <strong>{help.title}</strong>
          <p>{help.text}</p>
          {next && <p>{next}</p>}
          {help.link && (
            <a className="text-brand underline" href={help.link} target="_blank" rel="noopener noreferrer">
              Open the transcript in Google Docs
            </a>
          )}
          <div className="actions">
            {help.retry && (
              <button disabled={busy} onClick={() => void run()}>
                Try again
              </button>
            )}
            <button onClick={onPaste}>Paste or type notes instead</button>
          </div>
        </article>
      )}
    </>
  );
}
