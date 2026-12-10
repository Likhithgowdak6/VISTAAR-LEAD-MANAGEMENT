# Direct VoiceLink payment recovery calls

VoiceLink dials the customer using an outbound WebSocket bot. The CRM API connects the call audio to OpenAI Realtime and records spoken opt-outs on the contact. OpenAI Realtime and VoiceLink each bill their own usage.

Calls apply to the configured workspace and to approved, eligible invoices with an outstanding balance. The first attempt is eligible after six full days overdue. Further attempts are spaced by at least two hours per contact. The worker checks the ledger before submitting a call. The API checks again before opening a voice session because VoiceLink may have already queued the dial. If a payment arrives during that interval, the phone may still ring and the agent will stay silent.

## Configure a controlled test

1. In VoiceLink, confirm the DID is approved for automated payment reminders. Use a WebSocket bot with an 8 kHz G.711 A-law or µ-law audio format. Set the bot URL to `wss://<crm-host>/api/v1/payment-recovery-calls/media`. The existing `/api/*` Caddy route forwards WebSocket upgrades to `crm-api`. For the live test, assign an available test DID to the bot's outbound route, turn on its WebSocket API, and set the bot to Active once the backend is deployed.
2. Set the following server environment values. Use a test workspace that contains only your own test contact. Keep credentials in the server environment. The OpenAI project key needs access to the `gpt-realtime` model.

   ```dotenv
   PAYMENT_RECOVERY_CALLS_ENABLED=false
   PAYMENT_RECOVERY_WORKSPACE_ID=<test_workspace_id>
   VOICELINK_API_TOKEN=<server_token>
   VOICELINK_PAYMENT_DID=<outbound_did_as_shown_in_voicelink>
   VOICELINK_PAYMENT_MEDIA_URL=wss://<crm-host>/api/v1/payment-recovery-calls/media
   PAYMENT_RECOVERY_OPENAI_API_KEY=<realtime_project_key>
   ```

3. Build both `crm-api` and `crm-worker` and verify API readiness. In the test workspace, use an owner-approved, unpaid invoice for a completed booking with an Indian test number you control. Set the due date at least six days in the past. Set `PAYMENT_RECOVERY_CALLS_ENABLED=true` and recreate both services to load the settings.
4. Answer the test call. Verify audio in both directions, then say “stop calling me.” The call should acknowledge the request and the worker should stop future calls to that contact. Verify VoiceLink’s call log for the actual dial outcome. A CRM submission reference means VoiceLink queued the request.

To pause new calls, set `PAYMENT_RECOVERY_CALLS_ENABLED=false` and recreate both services. Check the VoiceLink outbound queue if calls were already submitted. Keep the pilot isolated from real customer invoices until the call and opt-out have passed on your number.
