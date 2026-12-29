import { type ReactNode } from 'react';

import type { GoogleCalendarStatusResponse } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthContext';
import { Button, Pill, type Tone } from '../../crm/ui/primitives';
import { hasPermission, PERMISSIONS } from '../../lib/permissions';

export type MeetTranscriptState = NonNullable<GoogleCalendarStatusResponse['meetTranscripts']>;

const SCOPE = 'https://www.googleapis.com/auth/meetings.space.readonly';

const STATE: Record<MeetTranscriptState, { tone: Tone; label: string; admin: string; staff: string }> = {
  off: {
    tone: 'neutral',
    label: 'Off on this server',
    admin: 'Complete the steps below to turn it on. Google Calendar keeps working as it does now.',
    staff: 'Transcript import is not turned on. Ask your admin to set it up. You can still type or paste notes.',
  },
  not_connected: {
    tone: 'neutral',
    label: 'Google not connected',
    admin: 'The server is ready. Connect Google Calendar above and tick the Google Meet permission.',
    staff: 'Ask your admin to connect Google Calendar. You can still type or paste notes.',
  },
  permission_missing: {
    tone: 'caution',
    label: 'Reconnect needed',
    admin:
      'Google Calendar is working, but it has no permission to read transcripts. Reconnect Google and tick the Google Meet permission. Your calendars and reminder times are kept.',
    staff: 'Google has not given permission to read transcripts. Ask your admin to reconnect Google. You can still type or paste notes.',
  },
  ready: {
    tone: 'positive',
    label: 'Permission granted',
    admin: 'After a meeting, open the lead, choose Meet, then Import Meet notes. If that says the Google Meet API is not switched on, finish step 1 below.',
    staff: 'After a meeting, open the lead, choose Meet, then Import Meet notes.',
  },
};

const Step = ({ children }: { children: ReactNode }) => <li className="pl-1">{children}</li>;

/** Whether Meet transcripts can be imported, and what is left to do. */
export function MeetTranscriptSetup({
  state,
  connecting,
  onReconnect,
}: {
  state: MeetTranscriptState;
  connecting: boolean;
  onReconnect: () => void;
}) {
  const { permissions } = useAuth();
  const admin = hasPermission(permissions, PERMISSIONS.SETTINGS_MANAGE);
  const view = STATE[state];

  return (
    <div className="border-t border-line px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-dense font-semibold text-fg">Google Meet transcripts</h3>
        <Pill tone={view.tone}>{view.label}</Pill>
      </div>
      <p className="mt-0.5 text-dense text-fg-muted">
        Import a transcript that Google Meet has already made into a lead&rsquo;s notes. Aiware Os never joins,
        records or transcribes a meeting.
      </p>
      <p className="mt-1.5 text-dense text-fg">{admin ? view.admin : view.staff}</p>
      {admin && state === 'permission_missing' && (
        <Button
          variant="primary"
          loading={connecting}
          disabled={connecting}
          onClick={onReconnect}
          className="mt-2.5 max-sm:h-10"
        >
          Reconnect Google
        </Button>
      )}
      {admin && (
        <details className="mt-2.5 text-dense text-fg-muted" open={state === 'off'}>
          <summary className="cursor-pointer font-medium text-brand">Setup steps</summary>
          <ol className="mt-2 grid list-decimal gap-2 pl-5">
            <Step>
              In Google Cloud, open the project that holds this CRM&rsquo;s Google Calendar client, then{' '}
              <a
                href="https://console.cloud.google.com/apis/library/meet.googleapis.com"
                target="_blank"
                rel="noopener noreferrer"
                className="text-brand underline underline-offset-2"
              >
                enable the Google Meet API
              </a>
              .
            </Step>
            <Step>
              In the same project, open Google Auth platform, Data Access, Add or remove scopes. Add this one and
              save: <code className="break-all text-fg">{SCOPE}</code>
            </Step>
            <Step>
              {state === 'off' ? (
                <>
                  On the CRM server, set <code className="break-all text-fg">MEET_TRANSCRIPTS_ENABLED=true</code> and
                  recreate the CRM API container.
                </>
              ) : (
                'Transcript import is switched on for this server. Nothing to do here.'
              )}
            </Step>
            <Step>Return here, reconnect Google, and tick the Google Meet permission on Google&rsquo;s screen.</Step>
          </ol>
          <p className="mt-2">
            The connected account must be the meeting organiser and needs a Google Workspace plan that includes
            transcripts. Someone in the call must turn transcription on. Google keeps transcripts available to the
            CRM for 30 days. Google may show an &ldquo;unverified app&rdquo; warning until it has reviewed the new
            permission.
          </p>
        </details>
      )}
    </div>
  );
}
