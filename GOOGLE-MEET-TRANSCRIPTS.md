# Google Meet transcripts

Lets a person import a transcript that Google Meet has already made into the notes of the lead the
meeting belongs to. The CRM never joins, records or transcribes a call, and never imports on its own.
It is off by default. Google Calendar works the same whether this is on or off.

## Set up

1. In Google Cloud, open the project that owns the CRM's Google Calendar client (`GOOGLE_CLIENT_ID`)
   and enable the **Google Meet API** (`meet.googleapis.com`).
2. In the same project open **Google Auth platform > Data Access > Add or remove scopes**, add
   `https://www.googleapis.com/auth/meetings.space.readonly`, and save.
3. If the app's audience is External, submit the new scope for Google's verification. Google classes it
   as sensitive. Until it is approved people see an "unverified app" warning and at most 100 users can
   connect. An app in Testing status also loses its Google connection every 7 days. An Internal app
   needs neither.
4. On the CRM server set `MEET_TRANSCRIPTS_ENABLED=true` (with `GOOGLE_CALENDAR_ENABLED=true`) and
   recreate the `crm-api` container.
5. In the CRM open **Calendar**, choose **Reconnect Google**, and tick the Google Meet permission.
   Selected calendars and reminder times are kept. If the box is left unticked, Calendar still works.

The Calendar page shows where things stand: off on this server, Google not connected, reconnect
needed, or permission granted. It cannot see whether step 1 was done; an import says so if it was not.

## What a meeting needs

- The connected Google account must be the **organiser** of the meeting. Google lists calls only for it.
- That account needs a Workspace plan with transcripts, for example Business Standard or above.
- Someone in the call must turn transcription on.
- Import within 30 days. After that Google deletes the transcript from Meet, though the copy in the
  organiser's Drive stays.
- Up to 32,000 characters, including speaker names, are imported at once. Paste longer ones in parts.

## Import

Open the lead, choose **Calls, meetings & memory > Meet > Import Meet notes**, and confirm you have
permission. The text appears in Notes for checking. Nothing is saved until you choose **Summarise &
suggest actions**, and no reminder exists until you pick a time for one. Typing and pasting notes always
work.

## Google documentation used (checked 29 December 2026)

- Scopes: https://developers.google.com/workspace/meet/api/guides/authenticate-authorize
- Conferences: https://developers.google.com/workspace/meet/api/guides/conferences
- Conference list and filter: https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords/list
- Transcripts, states and 30-day limit: https://developers.google.com/workspace/meet/api/guides/artifacts
- Transcript resource: https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.transcripts
- Entries: https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.transcripts.entries/list
- Participants: https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.participants/list
- Limits: https://developers.google.com/workspace/meet/api/guides/limits
- Unticked permissions: https://developers.google.com/identity/protocols/oauth2/web-server
- 7-day tokens in Testing: https://developers.google.com/identity/protocols/oauth2
- When verification is not needed: https://support.google.com/cloud/answer/13464323
- Workspace plans: https://support.google.com/meet/answer/12849897
