# Connect with Meta — WhatsApp SaaS onboarding

Customers open **Team & Accounts → WhatsApp Numbers**, create an **Official WhatsApp API** account,
then choose **Connect → Connect with Meta**. They enter a six-digit WhatsApp two-step verification
PIN (a new one, or the number's existing PIN; not the SMS code), sign in with Meta, select their
business and number, and Vistaar finishes the connection and webhook setup. Nobody pastes a token
or a webhook URL.

## How it works (since 2026-12)

The earlier version opened Meta with the JavaScript SDK's `FB.login()`. The SDK sends Meta its own
per-session `xd_arbiter` redirect URI, which a server can never repeat, so every code exchange
failed with Graph `100` / subcode `36008` (redirect_uri mismatch). Omitting the redirect, trimming
the SDK URL and using the CRM page URL were all tried live and all failed.

The dashboard now opens Meta's **Facebook Login for Business** dialog itself
(`https://www.facebook.com/v27.0/dialog/oauth` with `config_id`, `response_type=code`,
`override_default_response_type=true`, `extras={"setup":{}}`) with ONE fixed redirect URI, and the
server uses exactly that URI for the code exchange. Meta's manual-login docs require the exchange's
`redirect_uri` to be identical to the dialog's; this makes them identical by construction.

```
dashboard ── POST …/cloud/signup/start {pin, platform} ──▶ Node: single-use state bound to
          ◀─ {attemptId, authorizeUrl} ─────────────────    (workspace, admin, account, attempt)
browser ──▶ Meta dialog (sign in, pick business + number)
Meta ────▶ GET /api/v1/whatsapp-accounts/signup/callback?code&state      (server only)
           state consumed (GETDEL) → admin re-authorised → code exchanged (same redirect_uri)
           → debug_token: WABAs THIS authorisation granted → their numbers
           → 1 number: verify ownership, subscribe app to WABA, register with PIN, save
           → several: wait for the admin's choice (only granted numbers accepted)
browser ◀─ web: 303 to /?whatsappSignup=<attempt>&whatsappAccount=<account>
           android: page with an "Open the Vistaar app" button (intent:// to this package only)
dashboard ── GET …/cloud/signup/<attempt> (polls) ──▶ waiting | connecting | choose | connected | cancelled | failed
```

- The code, business token, app secret and PIN never appear in a URL returned to the app, in
  browser storage, or in logs. The browser only ever sees the attempt id, which is useless without
  the same signed-in workspace, admin and account.
- Graph failures are logged with stage (`exchange`, `debug_token`, `phone_numbers`, `register`),
  HTTP status, Graph code, subcode and trace id only.
- Each state works once. A replayed or duplicate callback changes nothing. Attempts expire after
  15 minutes and states after 10.
- If subscription or registration fails, the account stays exactly as it was. The admin sees
  the reason and a **Try again** button that reuses the same authorisation for up to 10 minutes,
  without going back through Meta.
- Existing numbers and QR accounts are untouched.

**Remaining uncertainty:** Meta documents Embedded Signup as running through the JavaScript SDK. The
manual dialog with `config_id` is documented for Login for Business; whether the WhatsApp setup
screens appear in that dialog for this configuration is only confirmed by a live attempt. If they do
not, the fallback is Meta's hosted Embedded Signup link plus the `PARTNER_ADDED` webhook, which
cannot be bound to a workspace without extra matching.

### Android

The APK opens the dialog in the phone's browser (the WebView navigating to an external host hands
the URL to the system browser). After Meta, the callback page offers **Open the Vistaar app**.
Either way, the app re-checks the attempt whenever it returns to the foreground, and on a cold
start it resumes the attempt it saved before leaving. The App Link filter claims only `/` and `/app/`, never the
callback path, so the browser, not the app, delivers Meta's code to the server.

## Platform setup (once per installation)

Embedded Signup **v4**, Tech Provider model (customers pay Meta directly). No Solution Partner
credit line, no coexistence/history sync.

1. Tech Provider onboarding, business verification and App Review / Advanced Access for
   `whatsapp_business_management` and `whatsapp_business_messaging`.
2. **Facebook Login for Business → Settings:** Client OAuth login and Web OAuth login on;
   **Use Strict Mode for redirect URIs** on; add this exact URI to **Valid OAuth Redirect URIs**:

   `https://<your-domain>/api/v1/whatsapp-accounts/signup/callback`

   (production: `https://vistaarcrm.duckdns.org/api/v1/whatsapp-accounts/signup/callback`).
   It lives under `/api/v1/whatsapp-accounts`, which Caddy already sends to Node, so the code is
   consumed by the server and never reaches the single-page app.
3. A **WhatsApp Embedded Signup** configuration for Cloud API phone-number onboarding; note its
   Configuration ID.
4. `backend/.env` (never Vite variables):

   ```dotenv
   WHATSAPP_CLOUD_ENABLED=true
   WHATSAPP_EMBEDDED_SIGNUP_APP_ID=<platform-meta-app-id>
   WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID=<configuration-id>
   WHATSAPP_CLOUD_APP_SECRET=<platform-meta-app-secret>
   WHATSAPP_CLOUD_WEBHOOK_VERIFY_TOKEN=<platform-generated-verification-token>
   # Optional. Empty: derived from the first public HTTPS FRONTEND_ORIGIN + the path above.
   WHATSAPP_EMBEDDED_SIGNUP_CALLBACK_URL=
   ```

   `WHATSAPP_EMBEDDED_SIGNUP_REDIRECT_URI` is no longer read. It is still accepted, so an existing
   `.env` keeps booting.
5. Webhook `/api/v1/whatsapp/cloud/webhook` verified with the platform token; subscribe `messages`
   (and `account_update`). Signature verification stays on.
6. Deploy Node and the rebuilt frontend. For Android App Links, `/.well-known/assetlinks.json` must
   be served as `application/json` (see `deploy/Caddyfile`) and must list the release certificate.

If setup is incomplete the dialog says so; Cloud choices stay hidden while `WHATSAPP_CLOUD_ENABLED`
is false.

## Release acceptance

Use a role-enabled Meta test customer first, then a separate customer business after app approval.
Confirm actual number ownership, subscription, registration, encrypted storage, inbound messages,
delivery receipts, sending within the service window, and approved-template sending outside it.
Verify cancellation, denied access, cross-tenant/account attempts, expired/replayed attempts, a
second callback, and returning to the Android app after both success and cancellation. If a live
attempt fails, record the stage, Graph code, subcode and trace id from the Node log. No automated
local test contacts Meta, sends a message, or onboards a real number.

Token expiration or revocation still requires reconnecting; automated business-token renewal and
account-update lifecycle processing are not introduced by this change. Existing outbound provider
error handling reports invalid tokens. Do not promise permanent authorization.

## Primary references

- [Meta Embedded Signup implementation (v4)](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/implementation)
- [Manually build a login flow](https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow) (redirect_uri must match in the exchange)
- [Facebook Login for Business](https://developers.facebook.com/docs/facebook-login/facebook-login-for-business)
- [Onboarding customers as a Tech Provider](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-customers-as-a-tech-provider)

Redirect flow reviewed against these references on 2026-12-16. No historical billing data is
imported, and no existing QR accounts are converted or replaced.
