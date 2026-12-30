import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const booleanString = z.preprocess((value: unknown) => {
  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value !== 'string') {
    return value;
  }

  const normalizedValue = value.trim().toLowerCase();

  if (normalizedValue === 'true') {
    return true;
  }

  if (normalizedValue === 'false') {
    return false;
  }

  return value;
}, z.boolean());

/**
 * Exported so a default can be asserted without booting the whole config.
 *
 * `env` below is parsed at import time against the real process environment, which every test
 * mocks away - so a default asserted through `env` is really asserting whatever the mock said.
 * Reaching for `envSchema.shape.X.parse(undefined)` tests the schema itself and needs no other
 * variable to be set. See reminder-runner.test.ts.
 */
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  PORT: z.coerce.number().int().positive().default(5001),
  WHATSAPP_GATEWAY_ONLY: booleanString.default(false),
  CRM_API_URL: z.string().url().default('http://127.0.0.1:5002'),
  WHATSAPP_GATEWAY_SERVICE_KEY: z.string().default(''),

  /**
   * Send the refresh cookie as `SameSite=None; Secure`, for the Capacitor mobile app.
   *
   * The app's WebView origin (`https://localhost` on Android) is cross-site from the API, so a
   * `Lax` cookie is never sent and every token refresh fails - login appears to work, then the
   * user is thrown out. `None` fixes that but is only honoured over HTTPS, which is why it is a
   * deliberate switch rather than something inferred from NODE_ENV: turning it on without TLS
   * gets the cookie rejected and produces the identical symptom.
   */
  AUTH_COOKIE_CROSS_SITE: booleanString.default(false),

  // Accepts one origin or a comma-separated list, so a dev frontend that lands on a fallback
  // Vite port (5174 when 5173 is taken) still passes CORS without editing the backend.
  FRONTEND_ORIGIN: z
    .string()
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    )
    .refine((origins) => origins.length > 0, { message: 'At least one origin is required.' })
    .refine((origins) => origins.every((origin) => z.string().url().safeParse(origin).success), {
      message: 'Every origin must be a valid URL.',
    }),

  MONGODB_URI: z.string().min(1),

  REDIS_URL: z.string().min(1),

  LOG_LEVEL: z.enum(['silent', 'error', 'warn', 'info', 'debug']).default('info'),

  // Number of reverse proxies in front of the app. Express only derives `req.ip`
  // from X-Forwarded-For once this is set, and IP-keyed rate limits depend on it.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),

  // Per-IP ceiling across the whole API. 0 disables the limiter.
  API_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(0).max(10000).default(300),

  REALTIME_OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(1000),

  REALTIME_OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(1000).default(100),

  BCRYPT_ROUNDS: z.coerce.number().int().min(12).max(15).default(12),

  JWT_ACCESS_SECRET: z.string().min(32),

  JWT_ACCESS_EXPIRES_IN: z.string().min(2).default('15m'),

  REFRESH_TOKEN_BYTES: z.coerce.number().int().min(32).max(128).default(64),

  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),

  ENCRYPTION_KEY_CURRENT_VERSION: z
    .string()
    .regex(/^[1-9]\d*$/)
    .optional(),

  ENCRYPTION_KEY_V1: z.string().optional(),

  ENCRYPTION_KEY_V2: z.string().optional(),

  ENCRYPTION_KEY_V3: z.string().optional(),

  CONTACT_LOOKUP_HMAC_KEY: z.string().optional(),

  WHATSAPP_PROVIDER: z.enum(['baileys']).default('baileys'),

  WHATSAPP_ENABLED: booleanString.default(false),

  // --- WhatsApp Cloud API (Meta's official API) ------------------------------------------
  //
  // The PROVIDER IS CHOSEN PER ACCOUNT, not here: an organisation can run one number on Baileys
  // and another on the Cloud API at the same time, and `WHATSAPP_PROVIDER` above stays what it
  // always was. This flag only decides whether the Cloud option is offered at all, so an
  // installation with no Meta app never shows a connect form nobody can complete.
  WHATSAPP_CLOUD_ENABLED: booleanString.default(false),
  WHATSAPP_EMBEDDED_SIGNUP_APP_ID: z.string().default(''),
  WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID: z.string().default(''),
  WHATSAPP_EMBEDDED_SIGNUP_REDIRECT_URI: z.string().trim().refine((value) => {
    if (!value) return true;
    if (!value.startsWith('https://') || /[#\\\s]/.test(value)) return false;
    try {
      const url = new URL(value);
      return !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'Use the HTTPS page where Embedded Signup launches, without credentials or a fragment.').default(''),
  // Superseded by the callback below and no longer read; still accepted so an existing .env boots.
  // The fixed URI Meta returns the browser to after Embedded Signup. It must be listed exactly under
  // Facebook Login for Business > Valid OAuth Redirect URIs, and the same value is sent with the
  // code exchange. Empty: derived from the first public HTTPS FRONTEND_ORIGIN.
  WHATSAPP_EMBEDDED_SIGNUP_CALLBACK_URL: z.string().trim().refine((value) => {
    if (!value) return true;
    if (!value.startsWith('https://') || /[#?\\\s]/.test(value)) return false;
    try {
      const url = new URL(value);
      return !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'Use an HTTPS URL without credentials, a query string or a fragment.').default(''),

  // The verify token typed into Meta's webhook console for the WhatsApp product. Deliberately
  // separate from META_WEBHOOK_VERIFY_TOKEN: Meta stores one per product, and sharing a value
  // means rotating it for WhatsApp silently unsubscribes Lead Ads.
  WHATSAPP_CLOUD_WEBHOOK_VERIFY_TOKEN: z.string().default(''),

  // The app secret the inbound webhook signature is verified against. Falls back to
  // META_APP_SECRET when unset, which is right for the common case of one Meta app serving both
  // products; set it only when WhatsApp lives in a different app than the lead forms.
  WHATSAPP_CLOUD_APP_SECRET: z.string().default(''),

  // Instagram DM automation. Both default to empty, so an installation that has not connected
  // Instagram boots unchanged and its webhook refuses every delivery - which is the safe
  // direction for a public endpoint that writes to the inbox.
  //
  // INSTAGRAM_APP_SECRET falls back to META_APP_SECRET, for the same reason the WhatsApp one
  // does: one Meta app serving every product is the common case and should need no extra
  // variable, while a separate app for Instagram must remain expressible.
  INSTAGRAM_APP_SECRET: z.string().default(''),
  INSTAGRAM_WEBHOOK_VERIFY_TOKEN: z.string().default(''),

  WHATSAPP_POC_ACCOUNT_ID: z.string().optional(),

  WHATSAPP_QR_OUTPUT: z.enum(['terminal']).default('terminal'),

  WHATSAPP_ALLOW_DISPOSABLE_POC_ONLY: booleanString.default(true),

  WHATSAPP_SEND_TEXT_POC_ENABLED: booleanString.default(false),

  WHATSAPP_MAX_OUTBOUND_PER_MINUTE: z.coerce.number().int().min(1).max(20).default(5),

  WHATSAPP_PERSIST_INBOUND_ENABLED: booleanString.default(false),

  WHATSAPP_OUTBOUND_DELIVERY_ENABLED: booleanString.default(false),

  WHATSAPP_OUTBOUND_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),

  WHATSAPP_OUTBOUND_LEASE_MS: z.coerce.number().int().min(30_000).max(900_000).default(120_000),

  WHATSAPP_OUTBOUND_POLL_INTERVAL_MS: z.coerce.number().int().min(1000).max(60000).default(1000),

  // Where attachment bytes live. Outside the git checkout and outside anything Caddy serves:
  // media is read back only through an authenticated route, never as a static file.
  MEDIA_STORAGE_DIR: z.string().trim().min(1).default('var/media'),

  // 16 MB is WhatsApp's own practical ceiling for photo, video and audio; documents can be
  // larger there, but one number that is never wrong is better than four that sometimes are.
  MEDIA_MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .max(100 * 1024 * 1024)
    .default(16 * 1024 * 1024),

  // Inbound attachments are fetched from WhatsApp only below this size. A thread full of long
  // videos must not be able to fill the disk, and the thread still shows the label either way.
  MEDIA_INBOUND_MAX_DOWNLOAD_BYTES: z.coerce
    .number()
    .int()
    .min(0)
    .max(100 * 1024 * 1024)
    .default(16 * 1024 * 1024),

  // Off by default: downloading inbound media is a behaviour change for an existing deployment,
  // and it is the one part of this feature that consumes disk without anybody asking it to.
  MEDIA_INBOUND_DOWNLOAD_ENABLED: booleanString.default(false),

  // Test-phase safety net: CSV of digits-only phone numbers. Empty = unrestricted. When
  // non-empty, every outbound send on every account (AI or human-authored) must match.
  WHATSAPP_TEST_ALLOWED_NUMBERS: z.string().default(''),

  // The owner's own phone - a DIFFERENT number from the one the agent is connected as. Every
  // owner-facing message (new-lead alerts, approval cards, escalations, the daily digest) goes
  // here, and messages arriving FROM here are read as the owner's decisions rather than as a
  // lead talking, so the owner never appears in the pipeline as a lead.
  //
  // Leave empty to keep the older single-phone behaviour, where the agent messages its own
  // "message yourself" chat. Digits only; the country code is optional, matched on trailing
  // digits, so 8183003081 and 918183003081 both work.
  //
  // This is only the default now: an organization can set its own number from the dashboard
  // (Settings), which wins over this. See modules/organizations/organization-settings.service.ts
  // for the DB -> env -> self-chat resolution order.
  WHATSAPP_OWNER_NUMBER: z.string().default(''),

  // Tappable answers on owner messages: `all`, `off`, or a CSV of organization ids.
  WHATSAPP_OWNER_BUTTONS: z.string().trim().default('all'),

  // Human-like delay window applied before an AI-authored message is eligible to send.
  WHATSAPP_HUMAN_DELAY_MIN_MS: z.coerce.number().int().min(0).default(250),

  WHATSAPP_HUMAN_DELAY_MAX_MS: z.coerce.number().int().min(0).default(750),

  // AI-authored sends are held back during this local-hour window. start === end (default
  // 0/0) disables quiet hours (24/7 sending allowed).
  WHATSAPP_QUIET_HOURS_START: z.coerce.number().int().min(0).max(23).default(0),

  WHATSAPP_QUIET_HOURS_END: z.coerce.number().int().min(0).max(23).default(0),

  WHATSAPP_BUSINESS_TIMEZONE: z.string().default('Asia/Kolkata'),

  // How long to wait for a customer to finish typing before judging what they said.
  //
  // People send "Hi" / "I need a photographer" / "For my wedding" as four messages in six
  // seconds. Without a window each one is a separate turn, which means four intent calls and
  // four replies talking over someone who is still typing. With it, they are one turn and one
  // answer. Capped at 30s because this is latency a waiting customer feels directly - the goal
  // is to catch a burst, not to make the studio look slow. 0 disables batching entirely.
  WHATSAPP_INBOUND_DEBOUNCE_MS: z.coerce.number().int().min(0).max(30_000).default(2200),

  // Step-by-step pipeline tracing for a message travelling through the system (see
  // observability/pipeline-trace.ts): one aligned terminal line per stage, and a loud STOPPED
  // line wherever a message is dropped. Off by default, same gating style as NURTURE_ENABLED /
  // DAILY_JOBS_ENABLED - it is noisy and it prints message previews, so it is a thing you turn
  // on while you are watching, not a thing that runs in production.
  WHATSAPP_TRACE_ENABLED: booleanString.default(false),

  // Off until an admin has actually connected a sheet; the runner does nothing while false.
  LEAD_IMPORT_ENABLED: booleanString.default(false),

  LEAD_IMPORT_POLL_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(60_000)
    .max(3_600_000)
    .default(600_000),

  // Ceiling per source per tick, so a first sync of a large sheet cannot monopolise the loop.
  LEAD_IMPORT_MAX_ROWS_PER_TICK: z.coerce.number().int().min(1).max(2000).default(200),
  /**
   * How many imported leads the AI may open a conversation with per tick, and how long it waits
   * between them. Capped far below the import limit and hard-bounded here: importing is free,
   * messaging strangers is what gets a WhatsApp number banned, and a config typo should not be
   * able to turn a backlog into a spam run.
   */
  LEAD_AUTO_GREET_MAX_PER_TICK: z.coerce.number().int().min(1).max(25).default(5),
  LEAD_AUTO_GREET_SPACING_MS: z.coerce.number().int().min(0).max(300000).default(20000),
  /**
   * How long after someone fills the form before the AI opens the chat. Five minutes: long enough
   * not to read as surveillance, short enough that they still remember filling it in.
   */
  LEAD_AUTO_GREET_DELAY_MS: z.coerce.number().int().min(0).max(3600000).default(300000),
  LEAD_AUTO_GREET_SWEEP_INTERVAL_MS: z.coerce.number().int().min(15000).default(60000),

  // Pulling leads straight off the Meta Graph API instead of a spreadsheet. Off until the client
  // has an app with `leads_retrieval` and a Page access token to paste in — with it false the
  // dashboard refuses to create or test a Meta source and the importer skips them, so nothing
  // here can reach out to Meta by accident. See the Meta Lead Ads section of the root README.
  META_LEAD_ADS_ENABLED: booleanString.default(false),

  // Per-request ceiling for a Graph call. A hung fetch must never wedge the import tick.
  META_GRAPH_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(15_000),

  // Cursor pages one source may walk in one tick, the Graph-API twin of
  // LEAD_IMPORT_MAX_ROWS_PER_TICK: a form with a year of history is drained over several ticks
  // rather than holding the loop open.
  META_GRAPH_MAX_PAGES_PER_TICK: z.coerce.number().int().min(1).max(100).default(10),

  // ---- Facebook Login (OAuth), so nobody has to paste a Page token ----
  //
  // All four are blank by default and the connect route refuses to start without them. That is
  // deliberate: a half-configured OAuth app fails at Meta's redirect with an opaque error, and
  // failing here instead names the missing variable.
  //
  // WHO THIS WORKS FOR. Until the Meta app has Advanced Access (App Review plus Business
  // Verification), Facebook only returns Pages belonging to people with a role on the app. For a
  // studio connecting its OWN page that is enough. It is not enough to onboard a client.
  META_APP_ID: z.string().default(''),

  // Server-side only. Never sent to the browser, never logged, never in a URL.
  META_APP_SECRET: z.string().default(''),

  // Must match the redirect URI registered in the Meta app EXACTLY - Meta compares the full
  // string including scheme, host, port and path. A trailing slash is a different URI.
  META_REDIRECT_URI: z.string().default(''),

  // The shared secret Meta echoes back on the webhook verification handshake. Ours to invent;
  // it only has to match what is typed into the Meta app's webhook configuration.
  META_WEBHOOK_VERIFY_TOKEN: z.string().default(''),

  // How long an in-flight OAuth handshake stays valid. Short on purpose: the state token is a
  // CSRF guard, and a long window is a long window in which a stolen one still works.
  META_OAUTH_STATE_TTL_MS: z.coerce.number().int().min(60_000).max(3_600_000).default(600_000),

  // ADR-005's disable switch: AI features stay off until explicitly enabled.
  AI_ENABLED: booleanString.default(false),

  AI_PROVIDER: z.enum(['anthropic', 'grok', 'groq']).default('anthropic'),

  ANTHROPIC_API_KEY: z.string().optional(),

  XAI_API_KEY: z.string().optional(),

  GROQ_API_KEY: z.string().optional(),

  // No default here — each provider adapter supplies its own sensible default model when unset.
  AI_MODEL: z.string().min(1).optional(),

  AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(50).max(2000).default(300),

  AI_DRAFT_RATE_LIMIT_PER_HOUR: z.coerce.number().int().min(1).max(500).default(30),

  AI_DRAFT_CONTEXT_MESSAGE_COUNT: z.coerce.number().int().min(1).max(100).default(20),

  // ai-brain-service: the pulled-out vistaar-agent "brain" (qualifying chat, drafting,
  // proposals, the won/lost classifier). Off until an admin has it running and reachable.
  AI_BRAIN_ENABLED: booleanString.default(false),

  AI_BRAIN_SERVICE_URL: z.string().url().optional(),

  // Shared secret sent as X-Service-Key on every call to ai-brain-service.
  AI_BRAIN_SERVICE_KEY: z.string().optional(),

  // AI credits. Brain requests go through crm-api (/internal/v1/ai-brain/*), which charges the
  // workspace's credits or routes the request to the workspace's own API key, then forwards to
  // ai-brain-service unchanged. Off only for a crm-api that predates credits: with it off, Node
  // calls the brain directly and every request runs unmetered on Vistaar's own key.
  AI_BILLING_VIA_CRM_API: booleanString.default(true),

  // Must exceed ai-brain-service's own LLM_TIMEOUT_SECONDS x (LLM_MAX_RETRIES + 1), or the
  // retry over there is spent producing an answer this side has already abandoned. At the
  // service's defaults (40s, 1 retry) that floor is ~90s, which is what this default is.
  // Only a proposal call ever approaches it; a qualifying reply on Haiku returns in seconds.
  AI_BRAIN_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(90_000),

  // The intent gate gets its OWN, far shorter budget, and deliberately does not reuse the 90s
  // above. That one is sized for a proposal; this one sits on the inbound hot path and runs
  // before a lead has been answered at all, so a slow classifier must give up quickly rather
  // than hold a real enquiry for a minute and a half. It asks for one short verdict from a
  // small model - seconds, not tens of seconds - and the gate fails CLOSED on timeout, which
  // means a generous value here buys nothing except a longer wait before the owner is told.
  AI_BRAIN_INTENT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(8_000),

  // ---- Reminders -------------------------------------------------------
  //
  // The sweep that fires due follow-ups and personal reminders (followups/reminder-sweep).
  // Off by default like every other background sweep, so tests and a plain API process never
  // start it. Turn it on in production or no reminder is ever delivered.
  REMINDERS_ENABLED: booleanString.default(false),

  // --------------------------------------------------------------------------
  // PUSH NOTIFICATIONS (Firebase Cloud Messaging)
  //
  // WHY THIS EXISTS AT ALL. The handset alarm is armed by the APP, through
  // @capacitor/local-notifications, on startup and on foreground - so a phone whose owner has
  // not opened Vistaar since the reminder was created never rings. That is not a bug in the
  // alarm code, it is what a local notification is. Only the operating system can wake a
  // closed app, and on Android that means FCM.
  //
  // OFF BY DEFAULT AND INERT WITHOUT CREDENTIALS. With PUSH_ENABLED false, or with any of the
  // three service-account values missing, the sender refuses to start and says which one is
  // absent. It never guesses, never retries against a half-configuration, and never stops a
  // WhatsApp reminder going out - the two channels are independent by design.
  // --------------------------------------------------------------------------
  PUSH_ENABLED: booleanString.default(false),

  /**
   * Whether to ask handsets to create real alarms in the phone's Clock app.
   *
   * SEPARATE FROM `PUSH_ENABLED` AND OFF BY DEFAULT, because it is the one reminder feature
   * with a cost the owner cannot undo from here: the Android platform can create a Clock alarm
   * and dismiss a ringing one, but it cannot DELETE one. A reminder that is rescheduled or
   * completed leaves its alarm behind for the owner to remove by hand. That is a reasonable
   * trade for somebody who wants to be woken, and a bad surprise for somebody who did not ask.
   *
   * It also needs the handset's "Display over other apps" permission to do anything at all -
   * see ClockAlarmArmer.java - so turning this on without that granted is simply inert.
   */
  CLOCK_ALARM_PUSH_ENABLED: booleanString.default(false),

  // From the Firebase service-account JSON. Kept as three separate values rather than a path
  // to the file: the file is a secret that must never enter the repo or the APK, and three
  // environment variables are the one shape that works identically on a laptop, in systemd and
  // in a container.
  FIREBASE_PROJECT_ID: z.string().trim().default(''),
  FIREBASE_CLIENT_EMAIL: z.string().trim().default(''),
  // The PEM private key. Newlines arrive escaped as \n from most secret stores; the sender
  // unescapes them. Never logged, never returned by an API, never sent to the client.
  FIREBASE_PRIVATE_KEY: z.string().default(''),

  // How often to look for due reminders. This is the ONLY thing standing between a reminder's
  // due time and the owner's phone: the sweep claims atomically and `notifyOwner` sends
  // straight down the WhatsApp socket, with no outbound queue, human delay or quiet-hours
  // stage in between. So the interval IS the latency, uniformly spread across it.
  //
  // WHY IT IS NO LONGER A MINUTE. A minute is the right granularity for "5 PM" and that was
  // the original reasoning. It is the wrong granularity for what customers actually send:
  // "message me after 5 minutes" is a common turn, and a reminder for it arriving up to a
  // minute late is a sixth of the way through the thing being remembered. Measured in
  // production on 2026-10-23, a reminder due at 08:53:18.324 was delivered at 08:54:08.681 -
  // 50.357s late, which is exactly 60s minus the 9.643s by which the due time missed a tick.
  //
  // Five seconds costs one indexed `findOneAndUpdate` every five seconds that returns null and
  // breaks the loop when nothing is due - roughly twelve queries a minute against
  // `{status, dueAt, deliveryClaimedAt}`. That is not a cost worth a minute of lateness.
  //
  // A per-reminder setTimeout would be tighter still and was rejected: timers do not survive a
  // restart, so it needs this sweep as a backstop anyway - more moving parts for two seconds.
  REMINDER_SWEEP_INTERVAL_MS: z.coerce.number().int().min(5_000).max(900_000).default(5_000),

  // Nurture sweep: following up a lead who has gone quiet. Off by default - tests
  // and the plain API server never run it, same gating style as WHATSAPP_OUTBOUND_DELIVERY_ENABLED.
  NURTURE_ENABLED: booleanString.default(false),

  /**
   * Keeping a promise, as its own switch.
   *
   * SPLIT OUT OF NURTURE_ENABLED DELIBERATELY, reversing an earlier decision that grouped them
   * as "the AI may message a lead who did not just write to us". They are not the same class of
   * risk. A nurture nudge is unsolicited - we decided to chase. A promise follow-up is a message
   * the lead was TOLD to expect, at the time they were told it ("I'll send the packages at 5").
   * Withholding that is not caution, it is breaking a commitment a human made on our behalf.
   *
   * Coupling them meant promise-keeping could not be switched on without also switching on cold
   * chasing of every existing lead - so in practice it stayed off, and the customer heard
   * nothing while the owner got a reminder they had to be holding their phone to see.
   *
   * Still defaults to false: it sends AI-authored messages to customers, so it is opt-in like
   * every other flag here.
   */
  PROMISE_FOLLOW_UP_ENABLED: booleanString.default(false),

  NURTURE_SWEEP_INTERVAL_MS: z.coerce.number().int().min(60_000).default(300_000),

  // Hours after the customer's last message that each follow-up goes out. crm-api reads the same
  // three settings; see ai-brain/silence-schedule.ts for the rules on top of them.
  NURTURE_FOLLOW_UP_HOURS: z.string().default('24,72,168'),
  FOLLOW_UP_WINDOW_START: z.coerce.number().int().min(0).max(23).default(10),
  FOLLOW_UP_WINDOW_END: z.coerce.number().int().min(1).max(24).default(19),

  // Prepended to a manually typed number that has no country code. A ten-digit Indian number is
  // what an owner actually types, and storing it un-prefixed hashes to a different blind index
  // than the one inbound WhatsApp derives - so the lead who replies becomes a second contact.
  MANUAL_LEAD_DEFAULT_COUNTRY_CODE: z.string().default('91'),

  // `staged` follows NURTURE_FOLLOWUP_DAYS below. `daily` ignores it and nudges every single day
  // until NURTURE_MAX_FOLLOWUPS is spent - one message a day to a lead who has not replied.
  NURTURE_CADENCE: z.enum(['staged', 'daily']).default('staged'),

  // Only read in `daily` mode: how many daily nudges a silent lead gets before it is left alone.
  // This is the ONLY bound on a daily cadence, so it is deliberately required to be finite - the
  // lead who never replies and never says "stop" would otherwise be messaged forever.
  NURTURE_MAX_FOLLOWUPS: z.coerce.number().int().min(1).max(90).default(30),

  // CSV of day thresholds, parsed by nurture-sweep.service.ts's parseNurtureFollowupDays.
  NURTURE_FOLLOWUP_DAYS: z.string().default('2,5,9,15'),

  NURTURE_COLD_AFTER_DAYS: z.coerce.number().int().default(20),

  // Multiplies every gap for a LOW INTENT lead (score under 20): 2 = chased half as often.
  // Set to 1 to chase every band on the same cadence - which is what `daily` means to most people.
  NURTURE_LOW_INTENT_MULTIPLIER: z.coerce.number().int().min(1).max(10).default(2),

  // Also doubles as the general "an AI-authored send is too late to go out" guard in
  // outbound-delivery.service.ts's deliverNext - reused rather than duplicated.
  NURTURE_STALE_AFTER_MS: z.coerce.number().int().default(1_800_000),

  // The two owner-facing daily jobs - the morning handover read and the digest (see
  // ai-brain/daily-jobs-runner.ts). Off by default, same gating style as NURTURE_ENABLED.
  DAILY_JOBS_ENABLED: booleanString.default(false),

  // Local hour in WHATSAPP_BUSINESS_TIMEZONE that both daily jobs hang off: the morning
  // handover read fires at DIGEST_HOUR:00 and the digest at DIGEST_HOUR:10. The ten-minute gap
  // is deliberate - cards the morning read raises land in that same morning's digest.
  DIGEST_HOUR: z.coerce.number().int().min(0).max(23).default(9),

  // The pre-event owner reminder (see ai-brain/event-reminder.service.ts): one WhatsApp message
  // the day before a WON conversation's event. Off by default, same gating style as
  // NURTURE_ENABLED / DAILY_JOBS_ENABLED - tests and a plain API server never fire reminders.
  EVENT_REMINDERS_ENABLED: booleanString.default(false),

  // How often the reminder sweep looks for events falling inside the next 24 hours. Several
  // times a day rather than once, so a restart cannot cost a booking its only chance to fire;
  // the atomic claim (Conversation.eventReminderSentAt) is what keeps it to one message.
  EVENT_REMINDER_SWEEP_INTERVAL_MS: z.coerce.number().int().min(60_000).default(14_400_000),

  // Owner call escalation (see ai-brain/owner-call-escalation.service.ts): if a new-lead alert
  // has gone out and the owner has not touched WhatsApp since, place a real phone call through
  // Vapi + VoiceLink instead of leaving a text nobody may see for hours. Off by default, same
  // gating style as NURTURE_ENABLED - a test run or plain API server never places a real call.
  OWNER_CALL_ESCALATION_ENABLED: booleanString.default(false),

  // How long a new-lead alert may go unanswered (no owner WhatsApp activity at all) before the
  // owner gets called about it. Seconds, not minutes, so this can be turned down to single
  // digits while testing without a unit change.
  OWNER_CALL_ESCALATION_DELAY_SECONDS: z.coerce.number().int().min(5).default(600),

  OWNER_CALL_ESCALATION_SWEEP_INTERVAL_MS: z.coerce.number().int().min(5_000).default(120_000),

  // Vapi (voice AI agent platform) - places the actual outbound call over the VoiceLink SIP
  // trunk/DID configured on Vapi's own dashboard. All three required only when the escalation is
  // enabled; validated together in the runner rather than here so a plain API server never has to
  // supply them.
  VAPI_API_KEY: z.string().optional(),
  VAPI_ASSISTANT_ID: z.string().optional(),
  VAPI_PHONE_NUMBER_ID: z.string().optional(),
  VAPI_API_BASE: z.string().url().default('https://api.vapi.ai'),

  // Also CALL the owner the day before a won event, on top of the WhatsApp reminder (see
  // ai-brain/event-reminder.service.ts). Separate flag from the escalation call because they are
  // different judgement calls: this one rings about work already paid for, so a business may want
  // it even if it does not want unanswered-lead calls, or the other way round.
  /*
   * How the destination number is written when a call is handed to Vapi.
   *
   *   e164   +916386659024   the standard, and what Vapi's own docs use
   *   plain   916386659024   same digits, no plus
   *
   * Exists because VoiceLink is documented as wanting "national + country code, not full E.164",
   * and a trunk that mis-parses the destination does not report a parse error - it misroutes the
   * call and reports something unrelated downstream (a 603, or a "busy" that never rang). One env
   * flip is a cheaper way to test that than a code change per attempt.
   */
  VAPI_DIAL_FORMAT: z.enum(['e164', 'plain']).default('e164'),

  EVENT_REMINDER_CALL_ENABLED: booleanString.default(false),

  // A pre-event reminder and an unanswered-lead nudge are different scripts, so they can be
  // different Vapi assistants. Falls back to VAPI_ASSISTANT_ID when unset; the call always
  // carries a `callReason` variable either way, so one shared assistant can also cover both.
  VAPI_EVENT_REMINDER_ASSISTANT_ID: z.string().optional(),

  /**
   * The "here is what you are shooting tomorrow" assistant, used by the booking countdown.
   *
   * Its own assistant because the whole message lives in Vapi's First Message - that is what stops
   * the model hanging up in the greeting - and a "you have a new lead" opener cannot also be a
   * "you are shooting tomorrow" opener. Falls back to VAPI_ASSISTANT_ID, which will sound wrong
   * but will still connect, so a missing id degrades rather than breaks.
   */
  VAPI_SCHEDULE_ASSISTANT_ID: z.string().optional(),
});

const result = envSchema.safeParse(process.env);

if (!result.success) {
  console.error('Invalid environment configuration.');
  console.error(result.error.flatten().fieldErrors);
  process.exit(1);
}

export type Env = z.infer<typeof envSchema>;

export const env: Env = result.data;
