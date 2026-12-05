# AI credits: handover

Hybrid AI billing for Vistaar CRM. Each workspace runs AI in one of two modes, switchable at any time:

- **Vistaar Credits.** Managed AI that spends credits.
- **My API Key.** The customer's own OpenAI, Anthropic or OpenRouter key. Spends zero credits, still counted in token analytics.

This ships on branch `release/ai-credits-pilot-20261205` (worktree `wam-crm-ai-credits`), committed locally. Nothing was pushed or deployed, and nothing touched production. Release verdicts, the feature-lock enforcement and the outbound direction fix are in [AI-CREDITS-READINESS.md](AI-CREDITS-READINESS.md), first section.

---

## 1. Preview

**URL:** http://127.0.0.1:5193

**Sign-in:** the accounts and password are in `platform-preview/ai-credits/DEMO-CREDENTIALS.md`.

The preview is fully synthetic:

- Its own database, `vistaar_ai_credits_preview`, and Redis DB 3.
- Every AI provider and Razorpay call goes to a local mock on `127.0.0.1:5029`.
- The Buy button opens a mock checkout page with **Pay (test)** and **Cancel**. No card details are asked for and no money moves.

### What each account shows

| Sign in as | Shows |
|---|---|
| `lakshmi@kaveri.test` | **Main demo.** Vistaar Credits with history, packs, a paid top-up, the rate card, credit history, the automation limit, and Analytics → AI usage. |
| `desk@kaveri.test` | Staff view. Sees the cost and any pause, but cannot buy credits or change the key. |
| `meera@lotus.test` | My API Key mode on OpenAI. Kept 79 free credits from before the switch. |
| `neha@studio.test` | Low balance (12 credits) banner. |
| `farhan@royalorchid.test` | Out of credits. AI paused with Buy credits and Use my API key; manual replies still work. |
| `ganga@events.test` | Monthly automation limit reached. Automations are paused; drafting by hand still works. |
| `venkatesh@srilakshmi.test` | The workspace's own key was rejected. Paused, with no fallback to Vistaar's key. |
| `ops@vistaar.test` | Platform operator. Go to `/admin/ai` for Usage, Pricing & packs, and the Credit calculator. |

The `Fresh Signup Hall …` workspaces were created by the exercise script through the real signup endpoint. Each one received the 100 welcome credits exactly once.

### Running the preview

Each step below is a `.claude/launch.json` entry, or the matching `node platform-preview/ai-credits/launch.mjs <mode>` command.

1. Start `ai-credits-mock`.
2. Run `node platform-preview/ai-credits/launch.mjs seed`.
   - This drops and re-seeds the preview database and clears the preview's rate limits.
   - Set `PREVIEW_DEMO_PASSWORD` to keep the same password across re-seeds.
3. Start `ai-credits-api`, `ai-credits-gateway`, `ai-credits-router` and `ai-credits-web`.
   - Restart the API after every re-seed, because it reads the new operator id at startup.
4. Optional: run `node platform-preview/ai-credits/launch.mjs pilot`.
   - The free-credits pilot journey with purchases off: 32 pass/fail checks (signup grant, purchase routes refused, a draft, own key, both dashboards).
   - `exercise` is the older 41-check run. It includes top-ups, so it needs `AI_CREDIT_PURCHASES_ENABLED=true` in `launch.mjs`.

The mock's keys are synthetic:

- Any key works, except one containing `bad` (rejected with 401) or `broke` (no credit, 402).
- The mock also has test levers: `/mock/refund/{pay_id}`, `/mock/dispute/{pay_id}`, `/mock/replay/{event_id}` and `/mock/forged`.

---

## 2. AI features covered

Every model call goes through one billable **action**:

- The price is fixed when the action starts.
- Credits are held up front, then charged once on success, or released if the action fails.
- The mode (managed or own key) is resolved when the job **runs**, not when it was queued.
- It is re-checked before every provider request inside the action. A mode change mid-action fails that request; it never continues on the other credentials.

| Action (rate card key) | Started by | Where it runs | Code path |
|---|---|---|---|
| Suggested reply (`reply_suggestion`) | Person | crm-api, direct provider call | `ai_draft.py` → `llm_providers.complete_text` |
| Assistant question (`assistant_question`) | Person | brain, through crm-api | `routers/assistant.py` → `/v1/assistant/agent-turn` |
| AI reply to a lead (`lead_reply`) | Automation | Node inbound → crm-api proxy → brain | `/v1/conversations/*/lead-message` |
| Lead screening (`lead_screening`, free) | Automation | Node inbound → crm-api proxy → brain | `/v1/intent`, `/v1/commitment`, `/v1/rejection` |
| Owner WhatsApp question (`owner_assistant`) | Person | Node → crm-api proxy → brain; `owner_assistant.py` | `/v1/assistant/plan` and `/answer` |
| Revise a drafted reply (`draft_revision`) | Person | Node owner-approval card → proxy → brain | `/v1/conversations/*/owner-decision` (edit only) |
| Follow-up message (`follow_up`) | Automation | `nurture_sweep.py`, `promise_follow_up.py` → brain | `/v1/conversations/*/followup` |
| Greeting for a new lead (`lead_greeting`) | Automation | `auto_greet_sweep.py` → brain | lead-message |
| Won or lost check (`outcome_check`) | Person | brain | `/v1/conversations/*/outcome` |
| Conversation summary (`summary`) | Person | `handover_read.py` → brain | `/v1/conversations/*/summary` |
| Price message templates (`template_generation`) | Person | brain | `/v1/templates/price` |
| Tidy a knowledge note (`knowledge_optimize`) | Person | brain | `/v1/knowledge/optimize` |
| Proposal draft or revision (`proposal`) | Person | brain | `/v1/proposals/generate` and `/revise` |
| API key test (`connection_test`, free, hidden) | Person | crm-api | `llm_providers.test_connection` |

**Unknown brain paths fail closed.** A brain endpoint with no row in `ai_brain._BRAIN_FEATURES` is refused (`UnknownBrainPath`) rather than run unmetered.

**Unchanged behaviour.** Human takeover, opt-outs, plan entitlements and the existing monthly AI-request allowance are unchanged:

- The plan check (`reserve_ai_request`) runs **after** the credit and key checks (changed for the pilot, 5 Dec), so a request refused before the provider uses no monthly AI request. Node leaves the count to crm-api and says so with `X-AI-Count-Request: 1`.
- An expired subscription still blocks AI exactly as before.
- Customer invoices and payment links are untouched. Credit top-ups use Vistaar's own Razorpay account (`VISTAAR_RAZORPAY_*`), not the workspace's.

---

## 3. Configuring rates and packs

All of this lives in **Platform → AI usage & credits → Pricing & packs** (`/admin/ai/pricing`). It is operator-only, and every save is audited.

### Credit rate card

- Credits per action, a whole number from 0 to 1000.
- Saves use optimistic locking: a second operator saving an older copy gets a conflict, not an overwrite.
- A price is fixed on an action when the action starts, so a change never re-prices work already running.

### Packs

- Each pack has an id, label, credits, a price in ₹ and an on-sale flag.
- The server takes the price from here, never from the browser.
- **Purchases are off for the free-credits pilot.** While `AI_CREDIT_PURCHASES_ENABLED` is false (the default), no order can be created, packs cannot be edited, and the app shows no Buy credits, pack list or checkout. Out-of-credits workspaces are pointed to their own API key.
- **Production starts with no packs.** Until one is added, customers see "No credit packs are on sale yet" and are pointed to their own API key. The preview's Starter, Growth and Scale packs are placeholders, not a pricing recommendation.

### Provider token rates

- Per provider and model: currency (USD or INR), effective date, and input, output, cached-input and cache-write prices per million tokens.
- Used only for Vistaar's cost estimate and the calculator. Never used for customer prices or balances.
- The preview rates are labelled *placeholder*. Check each provider's price page before relying on them.

### Credit calculator

- Lives at `/admin/ai/calculator`. It runs in the browser and saves nothing.
- It starts from the managed model's rate in force today and can load measured averages from real managed traffic.
- The ₹/USD rate is left for the operator to enter.

### Server settings (crm-api environment)

| Variable | Purpose |
|---|---|
| `AI_WELCOME_CREDITS` (100) | One-time grant for each **new** workspace, written in the signup transaction. |
| `AI_LOW_BALANCE_THRESHOLD` (20) | When the low-balance banner shows. |
| `AI_CREDITS_ENFORCED` (true) | Kill switch. When off, usage is still recorded but nothing is refused for lack of credits. |
| `AI_CREDIT_PURCHASES_ENABLED` (false) | Release switch for buying credits. Off for the free pilot: orders are refused (403 `AI_TOPUP_DISABLED`), pack edits are refused, and the UI hides every purchase entry point. |
| `AI_ACTION_TTL_SECONDS` (900) | How long a credit hold may stay open before the sweeper releases it. |
| `AI_MAX_CALLS_PER_ACTION` (16) | Cap on provider calls per action, retries included. |
| `BYOK_OPENAI_MODEL`, `BYOK_ANTHROPIC_MODEL`, `BYOK_OPENROUTER_MODEL` | The server's model for customer keys. Customers never choose one. |
| `BYOK_MODEL_OVERRIDES` | Optional JSON for per-feature overrides. Empty by default. |
| `VISTAAR_RAZORPAY_KEY_ID`, `VISTAAR_RAZORPAY_KEY_SECRET`, `VISTAAR_RAZORPAY_WEBHOOK_SECRET` | Vistaar's own merchant account, for top-ups only. |
| `VISTAAR_RAZORPAY_API_BASE_URL` | Leave **empty** in production. A loopback mock is accepted only outside production. |
| `AI_CREDITS_RETURN_URL` | Where Razorpay sends the buyer back. Defaults to `<first FRONTEND_ORIGIN>/settings`. |
| `ENCRYPTION_KEY_*` | Existing envelope-encryption keys. Customer API keys are encrypted with these. |

**Webhook.** In Vistaar's Razorpay dashboard, add a webhook to `https://<api host>/api/v1/ai/credits/razorpay-webhook`. Use the webhook secret above and subscribe to `payment_link.paid`, `refund.processed` and `payment.dispute.*`.

The webhook only triggers a re-check: credits are added only after crm-api itself confirms all of the following with Razorpay:

- The payment is captured.
- The amount matches the order.
- The currency is INR.
- The payment's notes match the order.

The return-page sync and the reconciliation runner do the same re-check, so a lost webhook still credits the order once.

---

## 4. Existing workspaces (migration)

Nothing changes for existing workspaces on deploy:

- A workspace created before this ships has no AI billing account, so it stays **legacy**.
- AI works exactly as it does today and spends no credits.
- Its usage is still recorded from the tracking start date.

**Where they are listed:** **Platform → AI usage & credits → Usage → "Existing workspaces not on credits"**, with their AI requests over the last 30 days.

**Moving one is a per-workspace operator decision:**

- Click **Move to credits…**. The workspace starts metered with a balance of **zero**, and **no welcome credits are granted** by the move.
- Giving it credits is a separate, audited action: **Grant free credits** on the workspace page.
- Moving a workspace with a zero balance pauses its managed AI until credits are granted or bought, or a key is connected. Grant first, or tell the customer.

Workspaces that sign up after deploy get the 100 welcome credits automatically. That grant is the only automatic one: inviting users, rotating keys or switching modes never grants again.

**What the preview shows here:** this list contains the synthetic Old Growth Venue, Vistaar HQ and Beta Cafe Hall. I did not look at production, so the real list is whatever that screen shows after deploy.

---

## 5. Test results (local, 3 Dec 2026)

| Suite | Result |
|---|---|
| crm-api, billing and credit routes (`test_ai_billing.py`, `test_ai_credit_routes.py`) | **46 passed** |
| crm-api, full suite | **14,826 passed**, 28 skipped, 34 failed (pre-existing; the same 34 fail on the untouched main checkout, see Limitations) |
| ai-brain-service (`pytest`) | **165 passed** |
| Node backend: `tsc --noEmit` | clean |
| Node backend: `vitest src/modules/ai-brain` | **713 passed** (28 files) |
| Frontend: `vitest` (full) | **1,189 passed** (99 files; 24 in `ai-credits.test.tsx`) |
| Frontend: `tsc -b`, eslint on every touched file, `vite build` | clean |
| Preview exercise (`launch.mjs exercise`, real HTTP against the running preview) | **41/41 checks passed** |

### What the tests cover

**Tenant isolation**
- Another workspace's order returns 404.
- Ledgers, keys and usage are scoped to the workspace.

**Operator access**
- Every `/platform/ai/*` route returns 403 `OPERATOR_REQUIRED` to anyone who is not an operator, including workspace admins.
- Grants are audited and idempotent.

**Key redaction**
- A key never appears in any response or log, or in browser storage. All three are tested.
- Queued work and the Node backend never carry a key. crm-api decrypts it when the action runs and passes it to the brain only in that request's service-authenticated header.
- It is stored encrypted, and only the last 4 characters are shown, to the workspace only. The platform shows no part of it.
- A failed replacement keeps the working key, and the typed key is cleared from the page.

**One-time grant**
- Exactly one `welcome_grant` row per workspace: signup only, replay-safe.
- Invites, key changes and mode switches add nothing.

**Concurrent spending**
- Parallel reserves never overspend: version compare-and-set inside transactions.
- Duplicate events join the running action instead of paying twice.
- Holds expire to the sweeper.

**Payment verification**
- Amount, currency, status and notes are all checked.
- Forged signatures are refused.
- The base-URL override works only for a local mock outside production.

**Duplicate top-ups**
- A double-clicked Buy returns the same order.
- A replayed webhook, the return-page sync and the reconciler together credit the order once.

**Refunds and chargebacks**
- Refunds take back credits in proportion to the amount refunded, cumulatively and never more than the pack.
- An opened chargeback takes the pack's credits back; a won one returns them once.
- Free credits are never touched.

**Mode switches with queued work**
- The mode is resolved when the job executes.
- A mode change mid-action fails the request, with no silent fallback in either direction.
- A rejected customer key pauses with `AI_KEY_INVALID`.

**Token normalisation**
- Anthropic cache reads and writes are added into input once.
- OpenAI cached and reasoning tokens are subsets, never added on top.
- OpenRouter's cost is recorded as provider-reported.
- Missing usage is counted as missing, never as zero.

### Pre-existing failures, not from this change

The full crm-api suite used to have **34 failures that predated this work**: CAPI and Instagram tests with hard-coded 24–25 Nov 2026 dates checked against the real clock. None of them touched billing. **Fixed in the release:** `capi_service.record_milestone` and `instagram_send.send_instagram_reply` take an optional `now`, the tests pin it, and all of them pass.

**Fixed along the way:** the brain's bare `pytest` used to also import the root `smoke_test.py`. That script replaces `app.llm` functions with fakes at import time, which broke the new routing tests. The new `ai-brain-service/pytest.ini` limits collection to `tests/`.

---

## 6. Limitations and follow-ups

1. **Every AI action a person starts shows its price first** (since the readiness pass): Draft a reply, the assistant, summaries, the won/lost check, proposals, knowledge tidy-up and both template generators, through one shared helper (`describeAiCost` / `AiCostNote`) that reads the server's rate card. Owner WhatsApp questions and draft revisions happen in WhatsApp and have no screen to show a price on.
2. **No tax invoice for credit purchases.** A top-up records a verified Razorpay payment, not a GST invoice. Check with your accountant whether one is needed.
3. **Provider cost is only as good as the rates entered.** "Estimated" uses the operator's rate table. Only OpenRouter reports its own cost. Requests with no rate or no token report are counted as "Unavailable", never guessed.
4. **The background runners run in the `crm-worker` container**, which starts every registered runner (`app/worker.py`); `ENABLE_BACKGROUND_RUNNERS` only governs the API process and stays `"false"` there. They release expired holds and reconcile top-ups. The preview runs neither; the webhook and the return-page sync cover top-ups there.
5. **Refund plus chargeback on the same payment.** Each is capped at the pack's credits, but the two are not capped together. This relies on Razorpay not opening a dispute for more than the unrefunded amount.
6. **Customer keys on brain features need the updated ai-brain-service.**
   - Against an older brain, those features refuse with `AI_BYOK_UNAVAILABLE` rather than fall back to Vistaar's key.
   - Inbox drafts and key tests work regardless, because they run in crm-api.
7. **Tracking starts at deploy.** Token analytics exist only from the tracking start date shown on each screen.
8. **Mocks are not real providers.** Before launch, run one draft per provider on staging with real keys to confirm the real SDK and usage shapes.
9. **The automation limit resets on the 1st** of the month in the business timezone (`WHATSAPP_BUSINESS_TIMEZONE`).
10. **Feature locks stop background AI before it spends anything.** A locked Follow-ups (or WhatsApp) feature is checked when work is scheduled, before a due row is claimed, fresh right before the billed AI call, and at the final send. Locked work spends no credits and no monthly AI requests, and resumes once on unlock. Work more than 12 hours late is closed out instead of being sent.

### Deploy order, when you do deploy (not done here)

1. Deploy **crm-api** first, since Node's `AI_BILLING_VIA_CRM_API` defaults to true.
2. Deploy **ai-brain-service**.
3. Deploy the **Node backend**.
4. Deploy the **frontend**. It is deployed separately from the backend (`/srv/vistaar`).
   - Build it with `VITE_API_BASE_URL` set explicitly: a Windows environment variable overrides `frontend/.env`.
5. Then configure Vistaar's Razorpay keys and webhook, provider rates and packs.

---

## 7. Files

**crm-api, new**
- `ai_billing.py`, `ai_billing_config.py`, `ai_credit_topups.py`, `ai_provider_keys.py`, `ai_usage.py`, `ai_usage_analytics.py`, `llm_providers.py`
- Routers: `ai_credits.py`, `platform_ai.py`, `ai_brain_proxy.py`
- Tests: `test_ai_billing.py`, `test_ai_credit_routes.py`

**crm-api, changed**
- `ai_brain.py`, `ai_draft.py`, `auto_greet_sweep.py`, `nurture_sweep.py`, `promise_follow_up.py`, `owner_assistant.py`, `handover_read.py`
- `routers/assistant.py`, `routers/saas.py` (the welcome grant inside the signup transaction)
- `razorpay_client.py`, `runners.py`, `billing_indexes.py`, `config.py`, `main.py`

**ai-brain-service**
- `config.py`, `llm.py`, `main.py`: per-request customer-key routing and usage reporting through `X-LLM-Usage`.
- New: `tests/test_llm_routing.py`, `pytest.ini`.

**Node backend**
- `ai-brain.client.ts` and `ai-brain.service.ts`: requests now go through crm-api's metering proxy.
- New `ai-action-context.ts`: carries one action key per piece of work.
- `owner-approval-card.service.ts`, `env.ts`, `audit-events.ts`.
- New test: `ai-brain.billing.test.ts`.

**Frontend**
- New:
  - `api/aiCredits.ts`, `lib/ai-credits.ts`, `lib/credit-calculator.ts`
  - `components/ai/*`, `components/settings/AiCreditsPanel.tsx`, `components/analytics/AiUsagePanel.tsx`
  - `components/platform/Ai*View.tsx`, `CreditCalculatorView.tsx`, `aiParts.tsx`
  - `tests/ai-credits.test.tsx`
- Changed: `ReplySuggestionDialog`, `MessageComposer`, `AppShell`, `SettingsPage`, `AnalyticsPage`, `PlatformPage`, platform `routing.ts`.

**Preview kit, outside the repo**
- `platform-preview/ai-credits/`: `mock-services.mjs`, `launch.mjs`, `seed.py`, `exercise.py`, `DEMO-CREDENTIALS.md`, `exercise-output.txt`.
