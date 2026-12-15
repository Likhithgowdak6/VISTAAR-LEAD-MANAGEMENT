# Direct VoiceLink payment recovery calls

VoiceLink routes the call to the Vistaar CRM API. The API recognizes English speech with Vosk and speaks with eSpeak NG. Vistaar uses the existing Anthropic API key to classify what the caller wants. Conversation is turn-based. Phone audio is processed on the server, and Vistaar does not store the call audio or transcripts. The authentication ticket is temporary and single use.

## One controlled call

1. In VoiceLink, route the DID on the outbound side to the Vistaar bot. Use G.711 A-law or µ-law at 8 kHz. Set the bot URL to `wss://<crm-host>/api/v1/payment-recovery-calls/media`. The existing Caddy API route forwards WebSocket upgrades.
2. Set `VOICELINK_API_TOKEN`, `VOICELINK_PAYMENT_DID` and `VOICELINK_PAYMENT_MEDIA_URL` on the server. The API also receives the existing `ANTHROPIC_API_KEY`. Keep `PAYMENT_RECOVERY_CALLS_ENABLED=false` and set `PAYMENT_RECOVERY_TEST_CALLS_ENABLED=true` for the API test window.
3. Build and recreate the API, then verify its readiness. Activate the VoiceLink bot and its WebSocket API after verifying the number and endpoint.
4. Run `docker compose --env-file .env --env-file backend/.env exec crm-api python -m app.payment_call_test --to +91XXXXXXXXXX` once for a number you control. The command prints the queue ID and whether the media reached the CRM. Answer and wait for the greeting to finish before speaking. Check the VoiceLink call log before retrying.
5. Set `PAYMENT_RECOVERY_TEST_CALLS_ENABLED=false` and recreate the API after the test.

The test uses a three-minute Redis ticket and does not query invoices or start a worker.

## Invoice recovery pilot

Set `PAYMENT_RECOVERY_WORKSPACE_ID` to the controlled workspace and keep its eligible invoices limited to approved test contacts. Build and recreate both services after you set `PAYMENT_RECOVERY_CALLS_ENABLED=true` for the controlled pilot. The first attempt is eligible after six full days overdue, and further attempts are spaced by at least two hours per contact. The worker checks approval and balance before submission, and the API checks again before speaking. If the invoice is paid after VoiceLink queues the call, the phone may still ring without an announcement.

Verify an actual opt-out from a test call and confirm the contact is excluded on subsequent sweeps before enabling recovery for real invoices. To pause new calls, set `PAYMENT_RECOVERY_CALLS_ENABLED=false`, recreate both services, and check the VoiceLink outbound queue.
