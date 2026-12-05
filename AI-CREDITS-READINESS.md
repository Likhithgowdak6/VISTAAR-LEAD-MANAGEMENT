# AI credits and customer API keys: production readiness (4 Dec 2026)

Branch `release/ai-credits-pilot-20261205`, worktree `wam-crm-ai-credits`, committed locally. Nothing was pushed, merged or deployed, production was not contacted, and no real payment, invoice, credit balance, workspace or message was touched.

**Read this with [AI-CREDITS.md](AI-CREDITS.md)**, which describes the system itself.

## Release `release/ai-credits-pilot-20261205` (5 Dec 2026)

This branch is `origin/main` at `d1b14e1` (the pricing update) plus, in separate commits: the six-section homepage, the AI credits pilot, feature-lock enforcement for background AI work, the outbound direction fix, clock seams for the CAPI and Instagram tests, frontend lint fixes, and the brain's constant-time service-key check. VoiceLink payment recovery (`fix/calling`) is **not** in this release. Nothing has been pushed or deployed.

### Verdicts

| Decision | Verdict | Why |
|---|---|---|
| **Deploy the code** | **GO**, with one behaviour change to accept first (below) | Every suite, type check, lint, build and Compose check passes on the final tree. Purchases stay off. The feature-lock gaps that let locked workspaces receive automatic greetings and promised follow-ups are closed on every live path. |
| **Enable the AI pilot for real customers** | **NO-GO** until the staging run passes | Every provider result is still from a mock. Run the real-provider staging check with Vistaar's Anthropic key and the production `AI_MODEL`, then watch one real greeting and one real follow-up deliver in production (see "Behaviour change"). |

### Behaviour change: automated WhatsApp messages from crm-api will start being delivered

Since the Node to Python migration (`db9f75f`, 9 Nov), `enqueue_outbound_message` wrote `direction: "outbound"`, but both delivery runners (Node's, which is the live sender, and crm-api's) only claim `"out"`. As a result, nothing crm-api queued through that function was ever sent. That covers:
- AI replies;
- automatic greetings;
- nurture and promised follow-ups;
- invoice and booking payment chases;
- owner notices queued there.

This release writes `"out"`. **After deploy, these messages go out for the first time.** Rows already stuck as `"outbound"` stay unclaimed on purpose, so no backlog of stale messages is sent.

What to know:
- Credits for those stuck drafts were already charged when they were drafted.
- A sweep that drafts again with the idempotency key of a stuck row gets the stuck row back, so that one send stays dropped.
- A one-off clean-up that marks the stuck rows `failed_permanent`, and any refund, is a separate decision. Nothing was migrated here.

### Feature locks now hold at execution

Checkpoints for automatic greetings and promised follow-ups (`ai_followups`, which needs `whatsapp`):
1. **When the work is scheduled.**
2. **Before a due row is claimed.** Checked once per workspace per sweep.
3. **Fresh, right before the billed AI call.** A lock seen here hands the claim back untouched.
4. **At the final send.** Python's `default_feature_gate` and Node's `defaultDeliveryFeatureGate` refuse these idempotency keys:
   - `nurture:`
   - `promise:`
   - `ai-brain-asked:auto-greet:`
   - `call-scheduling:…:no-response-followup`
   - `payment-chase:` and `invoice-payment:` (Billing)

How a locked row is handled:
- It is skipped without a claim or a timeline entry, so unlocking resumes it once, on its normal schedule.
- On unlock, work more than 12 hours late is closed out (`autoGreetSkippedReason: too_late`, with an `ai_brain.auto_greet_skipped` activity) instead of being sent in a burst.
- Locked workspaces, and now workspaces paused for credits, are left out of the due query for the rest of the sweep, so they cannot hold up other workspaces.

Other paths covered:
- **WhatsApp lock:**
  - inbound AI turns;
  - the owner's self-chat question and instruction resume;
  - owner decisions on a pending WhatsApp draft (refused before the brain; "skip" still allowed);
  - Node's brain proxy for lead replies, intent, greetings and draft revisions;
  - the morning handover read.
- **Instagram lock:** brain turns, AI drafts and AI-brain routes on Instagram threads.
- **AI Knowledge lock:** the optimise route.
- **Billing lock:** payment chases.

Unchanged under a WhatsApp lock: commitment and rejection checks still run, because they feed Reminders and the "lead said no" stop. Payment verification and reconciliation never pass through any of these gates:
- Razorpay webhooks;
- payment-link sync;
- credit top-ups;
- "collected" replies.

End-to-end proof (`tests/test_feature_lock_e2e.py`, `backend/src/modules/feature-lock.e2e.test.ts`):
1. Queue a greeting and a promised follow-up, then lock Follow-ups through the real Admin route `PUT /api/v1/platform/workspaces/{id}/features`.
2. Run the real workers. No message, no provider call, credits stay at 100 and monthly requests stay at 0.
3. Unlock. Exactly one greeting and one follow-up are sent, credits go to 98 and monthly requests to 2.
4. Further ticks send nothing.
5. A variant more than 12 hours late closes out with no AI call.

### CAPI and Instagram failures

The 34 failures were test time bombs, not defects: hard-coded 24–25 Nov dates checked against the real clock and seven-day windows. `capi_service.record_milestone` and `instagram_send.send_instagram_reply` now take an optional `now`, and the tests pin it. They do not block this release. All CAPI and Instagram tests pass.

### Results on the final tree (5 Dec 2026, local, mock providers)

| Check | Result |
|---|---|
| crm-api full suite | **15018 passed**, 28 skipped, 0 failed (10 min 10 s); no CAPI or Instagram failure |
| Node backend `vitest run` | 172 files, **3750 passed**, 0 failed |
| Node backend `tsc --noEmit` | 0 errors |
| ai-brain-service pytest | **166 passed**, 79 subtests, 0 failed |
| Frontend `vitest run` | 100 files, **1211 passed** |
| Frontend `eslint .` | 0 errors, 0 warnings (was 6 errors) |
| Frontend `tsc --noEmit` | 0 errors |
| Frontend `npm run build` | OK (tsc, vite build, public pages) |
| `docker compose config --quiet` (synthetic env) | OK; `AI_CREDIT_PURCHASES_ENABLED: "false"` on crm-api and crm-worker |
| Preview pilot journey (`node launch.mjs pilot`) | **32 of 32** |
| Preview Admin lock and unlock (operator route) | lock gives `workspace_lock`, unlock gives `plan`; other workspace settings unchanged |
| Preview homepage and pricing, desktop and 375 px | six sections; no horizontal overflow; three plans ("Contact us" while the catalog is empty); no credit purchase anywhere |

### Still open (not blocking the code deploy)

Node, non-gateway mode only (not live in SaaS):
- `payment-followup.service.ts` has no Billing check.
- Node counts a lost claim against the auto-greet budget.
- An approval-code "edit" in Node's own self-chat is still forwarded, but crm-api's proxy now refuses it.

crm-api:
- A credit pause raised *inside* the brain call (for example a rejected customer key) is swallowed by the greeting handler, so that greeting is marked sent without a message. This is pre-existing.

Not wired yet:
- The Python call-scheduling sweep holds the chase under a lock, while Node's settles it. Align them before either sweep is switched on.

Pre-existing, noted:
- Python's auto-greet due query lacks Node's `salesRejectedAt` and `aiAutomationEnabled` filters.
- Node and Python use different auto-greet billing keys.
- Recurring invoices back-bill after a long Billing lock.
- Python `manual_lead` ignores `greetNow`.

---

## Free-credits pilot (5 Dec 2026)

**Scope.** 100 free AI credits for each new eligible workspace, customer-owned API keys and token analytics. Credit purchases are moved to a future release: they are off on the server, hidden in the UI, and the payment code is dormant. CRM invoices, payment links and the workspace Razorpay flows are untouched.

### Verdict: NO-GO today. GO for the free pilot once two staging checks pass

Everything the pilot needs is built and passes in tests and in the isolated preview. **Every provider result so far is against a mock.** Two gates remain:

1. **Real-provider run on staging (blocker).** Run `python crm-api/tools/ai_provider_staging_check.py` with `STAGING_ANTHROPIC_API_KEY` at minimum, because managed credits run on Vistaar's Anthropic key. Add the OpenAI and OpenRouter staging keys before telling pilot customers those providers work with their own key.
2. **Confirm the managed model (blocker).** `AI_MODEL` defaults to `claude-haiku-4-5-20251001` (section 2, finding 2). The staging run above must use the same value.

**Recommended, not blocking a free pilot:** resume the independent security audit after 9 Dec (section 2). The pilot-scoped review below found no open issue, but it was done by the same agent that wrote the code.

**Frontend:** the six-section homepage from the main checkout is now in this branch, so a frontend built from it keeps those edits.

### What the pilot changes

| Requirement | Behaviour now | Evidence |
|---|---|---|
| Purchases off on the server | `AI_CREDIT_PURCHASES_ENABLED` defaults to **false**. `POST /ai/credits/orders` returns 403 `AI_TOPUP_DISABLED` before reading anything, even with Razorpay keys set and a pack on sale. Operators cannot change packs (409 `AI_PURCHASES_DISABLED`); rates still save. | `test_ai_pilot.py` (5 tests); preview journey checks 7–10 |
| Purchases hidden in the UI | No Buy credits button, pack list, checkout or purchased-credits line anywhere when the summary says `purchasesEnabled: false`. Running out offers **Use my API key**; teammates are told to ask an admin to connect a key. The admin Pricing page shows "Credit purchases are switched off on this server" instead of pack management. | `ai-credits.test.tsx` (6 pilot tests); browser check, desktop and 375 px |
| 100 free credits, once | Granted in the signup transaction; exactly one `welcome_grant` row; connecting a key or switching modes grants nothing. Existing workspaces stay as they are until an operator moves them. | Preview journey checks 2–3, 31–32 |
| Guided Draft a reply | Onboarding suggests Draft a reply; its cost (1 credit) is on the summary before it runs; the draft is returned for review and nothing is sent. | Preview journey checks 5–6, 11–12 |
| Rejected requests cost nothing | The plan's monthly AI-request allowance is now counted **after** the credit and key checks. Out of credits, own-key mode with no key, a rejected own key, a feature that is off, or a brain that cannot use customer keys: no credits and no monthly request used. A request that reaches the provider is counted and charged exactly once; if the plan allowance is used up, the credit hold is released. | `test_ai_pilot.py` (7 tests) |
| Queued work follows the current settings | Mode, entitlement and key are resolved when the job runs. Switching to the own key, switching back, a rejected key and a feature lock all take effect on queued work. | `test_ai_pilot.py` (4 tests) |
| Switching modes keeps the balance | 99 credits before, during and after a round trip to My API Key; own-key drafts cost 0 credits and their tokens are counted. Switching back is an explicit action; a key in use cannot be removed (409 `AI_KEY_IN_USE`) until the workspace switches. | Preview journey checks 15–19, 29–30 |
| Legacy `/ai-draft` bypass | Node's `POST /api/v1/conversations/:id/ai-draft` is **retired**: 410 `AI_DRAFT_ROUTE_RETIRED`, no provider call. The app already used crm-api's metered route. | `ai-draft.controller.test.ts`; live 410 from the preview's Node gateway |
| Customer analytics | Lifetime and this-month tokens, input and output, credits spent, by feature, provider and model. | Preview journey checks 20–22 |
| Operator analytics | Per workspace: free credits granted, credits spent, balance, input and output, managed tokens, own-key tokens, requests, estimated Vistaar cost (managed only). Every metered workspace is listed, not only those with usage in the view. | Preview journey checks 23–26; browser check of `/admin/ai` |
| Calculator | Every figure labelled as an estimate; cost per action and per 100-credit trial, from measured averages or typed assumptions; never changes a live price or balance. The pack block says "Planning only: credit purchases are off on this server". | Browser check of `/admin/ai/calculator` |

### Checks actually run (5 Dec 2026)

**Mock** means the preview's local mock providers on 127.0.0.1:5029. No real provider, payment, WhatsApp or Meta call was made.

| Check | Result |
|---|---|
| Pilot journey in the isolated preview (`node launch.mjs pilot`, **mock providers**) | **32 of 32 passed** |
| Browser: out-of-credits workspace, desktop and 375 px | No Buy credits anywhere; banner offers only Use my API key; no horizontal overflow |
| Browser: operator `/admin/ai`, Pricing, Calculator | New columns present with correct pilot figures (100 granted, 1 spent, 99 left, managed and own-key tokens split, cost on the managed draft only); pack management replaced by the "switched off" notice; calculator labels estimates |
| Node `/ai-draft` against the running gateway | 410 `AI_DRAFT_ROUTE_RETIRED` with a token, 401 without |
| Staging harness, real mode | **Not run** for Anthropic, OpenAI and OpenRouter: no `STAGING_*_API_KEY` is set in this shell or the user and machine environment |
| Staging harness, `--mock` self-test | **Mock:** 5 of 5 checks passed per provider; "timeout with 2 retries" and "model unavailable" are real-provider-only and remain pending |
| Test suites | See section 11 |

**Still pending against a real provider:** a managed draft's real token counts and cost, a real customer key on each of the three providers, a revoked key, a key with no credit, a timeout with retries, and an unavailable model.

### Pilot security review (secret handling, tenant isolation, direct AI routes, credit accounting)

Done in this pass by reading the code and checking the preview's data. **No open issue found.**

- **Secrets.** Customer keys are stored encrypted with only `last4` kept; the operator workspace page shows no part of the key. Stored key errors are fixed messages written by Vistaar, never provider text. A scan of 1,559 preview documents (usage events, credit ledger, billing accounts) found no key, prompt or reply text, and the API's log contains no key text. Every response in the pilot journey was checked for the keys it typed.
- **Tenant isolation.** No customer AI route accepts a workspace id from the client; orders are looked up by id *and* the caller's workspace. Operator endpoints return 403 `OPERATOR_REQUIRED` to a workspace admin.
- **Direct AI routes.** Node has no live provider call left. Node's brain calls go through crm-api's billed proxy (`AI_BILLING_VIA_CRM_API`, default true). Every crm-api brain POST goes through the one billed client, and an unknown brain path is refused. The internal proxy checks its service key in constant time, and Caddy forwards only `/api/*`, so `/internal/*` is not public. The only crm-api direct provider call is Draft a reply, which is metered.
- **Credit accounting.** Covered by the billing suite and the pilot tests above: one charge per action, release on failure, no charge on the own key, nothing used for a request refused before the provider.

**Findings carried forward (unchanged, not blocking a free pilot):**
- ~~Promise follow-ups and the auto-greet sweep do not check the `ai_followups` feature lock.~~ Fixed in this release (see the release section).
- ~~The brain's `require_service_key` is not constant-time (finding 7).~~ Fixed: `hmac.compare_digest`.
- Setting `AI_BILLING_VIA_CRM_API=false` on Node sends brain calls straight to the brain, unbilled. Leave it at its default.
- Own-key "Test and connect" uses a few tokens, and they show as own-key usage.

### New settings

| Setting | Where | Default | Meaning |
|---|---|---|---|
| `AI_CREDIT_PURCHASES_ENABLED` | crm-api and crm-worker (compose passes it) | `false` | The release switch for credit purchases. While false, no order can be created and packs cannot be edited, whatever else is configured. |
| `X-AI-Count-Request: 1` | Header from Node to crm-api's brain proxy | — | Node now leaves the plan's monthly AI-request count to crm-api, which counts it after the credit checks. A request without the header comes from an older Node that already counted it, so crm-api does not count it twice. |

**Deploy order is unchanged:** crm-api and crm-worker first, then the brain, then Node, then the frontend.

---

## Paid credits: verdict NOT READY to sell credits to paying customers

The credit accounting, tenant isolation, key handling and payment verification hold up in every **mocked** test. Three things are still unproven, and the brief says not to call the system production-ready while any of them is:

1. **No real AI provider has been called.** The Anthropic, OpenAI and OpenRouter paths are tested against a mock only. No staging keys exist on this machine.
2. **No Razorpay test-mode payment has been made.** The whole payment path is tested against a mock only. No test-mode keys exist on this machine.
3. **The independent security audit did not finish.** It stopped early when the account hit its weekly usage limit (resets 9 Dec). It can be resumed from where it stopped.

There are also no GST invoices for credit purchases (section 8).

**What can ship sooner, after staging:** credits metering for new workspaces, with purchasing switched off. Purchasing stays off by itself until Vistaar's Razorpay keys are set *and* an operator puts a pack on sale (section 14).

---

## 1. Architecture review

The lifecycle matches the brief's nine steps:

1. A grant or verified top-up writes a ledger row.
2. `ai_action` starts the action.
3. Credits are reserved before any provider call.
4. The route (managed or own key) is resolved and re-checked before every provider call.
5. The call runs.
6. Success settles once.
7. A qualifying failure releases the hold.
8. The ledger records the outcome.
9. Usage events and analytics reconcile against the ledger.

How the checks map to code:

| Check | How it is enforced | Evidence |
|---|---|---|
| One action cannot charge twice | Unique `(organizationId, actionKey)`; settle and release are state transitions on the action; a duplicate joins the settled action | `test_duplicate_event_joins_the_settled_action_without_paying_again`, `test_proxy_bills_node_requests_once_per_action_key` |
| No overspend under concurrency | Version compare-and-set on the account inside a Mongo transaction | `test_concurrent_spending_never_overdraws` |
| Retries are one charge | Provider attempts are logged per attempt; the action settles once | `test_retries_inside_one_action_are_one_charge_and_every_attempt_is_logged` |
| A failure does not keep credits | Release on failure; the sweeper releases or settles expired holds | `test_success_charges_once_and_failure_releases`, `test_crashed_worker_hold_is_released_or_settled_by_the_sweeper` |
| Holds cannot stick forever | `AI_ACTION_TTL_SECONDS` (900) plus `ai_action_sweep` every 120 s; stale holds are listed for operators | Unresolved report test |
| The browser cannot set prices | Pack id only; price, credits and currency come from server config and are re-checked against Razorpay at capture | `test_payment_that_does_not_match_the_order_is_not_credited` |
| No cross-workspace spending | Every query is scoped by workspace; the brain proxy refuses a foreign conversation | `test_another_workspace_cannot_see_or_sync_an_order`, `test_proxy_refuses_a_conversation_from_another_workspace` |
| No silent switch from own key to Vistaar's | The key is an argument, never read from settings; the brain gets the route per request and refuses incomplete routes; own-key failures never retry elsewhere | `test_customer_key_failure_never_falls_back_to_vistaar`, `test_failed_customer_key_never_falls_back_and_is_reported`, `test_route_reaches_parallel_langgraph_nodes`, `test_customer_key_reaches_the_threadpool_and_is_used_instead_of_vistaar` |
| Audit trail | A ledger row for every balance change; operator grants, adjustments and metering changes are audited with the actor | `test_operator_grant_is_audited_and_idempotent` |
| Idempotency | Idempotency keys for ledger, grants, orders (`requestId`), refunds (per refund id) and webhooks (event id, 30-day TTL) | Route tests, 41-check exercise |

---

## 2. Billing and payment security findings (this pass)

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | **High (deploy)** | `docker-compose.yml` passes none of the new variables to `crm-api` or `crm-worker`. Those containers only see variables listed under `environment:`. Razorpay keys, the return URL, credit settings and own-key models put in `.env` would be ignored. | **Fixed:** added to both services. `VISTAAR_RAZORPAY_API_BASE_URL` is deliberately *not* passed, so a mock address can never reach production. |
| 2 | **High (existing defect, now billing-relevant)** | crm-api's `AI_MODEL` default was `claude-3-5-sonnet-20241022`, which Anthropic **retired on 28 Oct 2025**, and compose did not pass `AI_MODEL`. Unless the server's compose was edited locally, managed "Draft a reply" fails in production today. Credits would be released, so nobody is overcharged, but the feature does not work. | **Fixed locally:** default and compose now use `claude-haiku-4-5-20251001`, the model this feature already uses for customer Anthropic keys and the preview rate card. **Your decision:** confirm the model, or set `AI_MODEL`. `claude-haiku-5-5` is newer and cheaper but rejects a non-default `temperature`, so it needs a small code change. |
| 3 | Medium (docs and code) | With `AI_CREDITS_RETURN_URL` empty, no Razorpay return address was sent, although the doc promised a default. | **Fixed:** now defaults to the first `FRONTEND_ORIGIN` + `/settings`. Test added. |
| 4 | Medium | The plan's monthly AI-request allowance (`reserve_ai_request`) is used up **before** the credit check. A request refused for credits or a bad own key still uses one of the plan's monthly AI requests. | **Fixed (5 Dec, pilot):** the allowance is now counted after the credit and key checks, in crm-api only. Node sends `X-AI-Count-Request: 1` so an old Node during the deploy is not counted twice. |
| 5 | Medium | Node's old direct-provider route `POST /api/v1/conversations/:id/ai-draft` (`backend/src/app.ts:103`) is unbilled. Caddy sends that path to crm-api, so it is reachable only by calling Node's `:5001` directly. | **Fixed (5 Dec, pilot):** the route is retired and answers 410 `AI_DRAFT_ROUTE_RETIRED` without a provider call. |
| 6 | Low | Refund + chargeback on the same payment are each capped at the pack's credits, but not capped together. | Open, as in AI-CREDITS.md. |
| 7 | Low (existing) | The brain's `require_service_key` compares with `!=`, not a constant-time comparison. | Open; a one-line change outside this feature. |
| 8 | Info (existing) | The CAPI runner checks `enable_background_runners`, which `crm-worker` never receives, so it stays off in the worker. | Existing production behaviour, not touched. |

The independent audit agent covered the files listed in AI-CREDITS.md §7. It stopped before reporting, so **no finding from it is included here**. Its work so far is saved. When the limit resets, ask me to resume it rather than start a new one.

---

## 3. Real provider tests performed

**None.** `STAGING_ANTHROPIC_API_KEY`, `STAGING_OPENAI_API_KEY` and `STAGING_OPENROUTER_API_KEY` are not set. An `ANTHROPIC_API_KEY` exists in this shell, but nothing marks it as a Vistaar staging key, so it was not used.

**The harness is ready:** `crm-api/tools/ai_provider_staging_check.py`.

| Brief item | Covered by the harness | Mock self-test |
|---|---|---|
| 1–2. Success with Vistaar's and with a customer's key (the same function; only the key differs) | Yes | Passed (all 3 providers) |
| 3. Invalid key | Yes | Passed |
| 4. Revoked key | Optional `STAGING_REVOKED_<P>_API_KEY` | Passed |
| 5. Timeout | Yes (real providers only) | Not meaningful on a loopback mock |
| 6. Rate limits | Not provoked on a real account; mocked tests cover the 429 mapping | — |
| 7. No provider credit | Optional `STAGING_EMPTY_<P>_API_KEY` | Passed |
| 8. Malformed or missing usage | Mocked tests only (`test_missing_usage_is_not_zero`, `test_brain_report_is_revalidated_not_trusted`) | — |
| 9. Retries | Yes: three attempts must be reported | Real providers only |
| 10. Model unavailable | Yes | Real providers only |
| 11. Threadpool and LangGraph context | Brain tests (mocked SDK clients) | 165 brain tests pass |
| 12. Tool calling | `test_openai_tool_format_round_trip` (mocked) | **Not run against real SDKs** |
| 13. Switching between credits and own key | `test_mode_switch_while_work_is_queued_reruns_under_the_new_mode`, exercise flow | Mocked |

Output carries stable codes only: no key, prefix or provider text. Output from the mock run was checked for the mock keys, and none appeared.

**To run on staging**

1. Set the three `STAGING_*` keys in the staging shell only.
2. Run `python tools/ai_provider_staging_check.py` from `crm-api`. Exit code 0 means every check that ran passed.
3. Then run one draft per provider through the full stack on staging, and confirm the workspace, ledger row and usage event.

The brain's tool-calling path (items 11–12) needs a staging run of `/v1/assistant/agent-turn` with each provider's own key.

---

## 4. Razorpay test-mode results

**No test-mode payment was made.** No `rzp_test_` keys are available here, and a webhook to localhost needs a tunnel.

Everything below was verified against the **mock** Razorpay. The mock signs real HMAC webhooks and serves payment links, payments, refunds and disputes.

| Scenario | Mocked result |
|---|---|
| Order, pack choice, checkout, verification, signed webhook, credited once | Pass (exercise + `test_top_up_applies_once_after_verified_payment`) |
| Duplicate webhook / replayed event | Pass (counted as a duplicate; one ledger row per order) |
| Forged webhook | Pass (401) |
| Payment that does not match the order (amount, currency, notes) | Pass (not credited) |
| Partial and full refund | Pass (24,950 + 24,950 paise → 250 → 0 credits) |
| Chargeback, then dispute won (and won again) | Pass (0 → 500 → 500) |
| A redirect alone never credits | By design: the return page only triggers a server-side sync that re-verifies with Razorpay |
| Out-of-order delivery, failed payment, abandoned checkout, simultaneous purchases, webhook outage then reconciliation | Handled in code (sync re-reads Razorpay state; orders expire; reconciliation runner every 300 s). **Not individually exercised in this pass.** Do them in test mode. |

**Test-mode run sheet**

1. Create Razorpay **test** keys and a test webhook secret. Set the three `VISTAAR_RAZORPAY_*` values on staging only.
2. Point a test webhook at staging `/api/v1/ai/credits/razorpay-webhook` with the events in AI-CREDITS.md §3.
3. Put one pack on sale in staging and buy it with Razorpay's published test card.
4. In the dashboard, replay the webhook, refund partially, then fully.
5. Raise a test dispute, then win it.
6. Disable the webhook, pay, and confirm the reconciliation runner credits the order once.
7. Open two checkouts at once and pay both.
8. Abandon one checkout and let it expire.

---

## 5. Billing ledger consistency

- `test_ledger_rows_report_the_total_balance_after_each_entry` passes.
- In the preview, the workspace pages agree with the ledger.
- The platform view lists stale holds and missing usage reports with workspace names.

**Not done:** a reconciliation over production-sized data. Run the platform "Unresolved" view after the first week.

---

## 6. Worker recovery and concurrency

| Scenario | Behaviour | Evidence |
|---|---|---|
| crm-api crashes mid-request | The hold stays open until the TTL, then the sweeper releases it, or settles it if usage was recorded | `test_crashed_worker_hold_is_released_or_settled_by_the_sweeper` |
| Brain crashes after the hold | Same: the brain returns usage on every response it manages to send, and a dropped connection releases the hold | Same, plus the proxy tests |
| Webhook arrives twice | Recorded as a duplicate; the order is credited once | Route tests |
| Redis unavailable | **AI credits do not use Redis.** Billing is Mongo-only. Login and signup rate limits do use Redis. | Code review |
| Mongo disconnects | Every balance change is a single transaction with compare-and-set; a failed transaction changes nothing, and callers get `AI_BILLING_BUSY` (503) after bounded retries | Code review; not fault-injected |
| Worker restarts | Runners are stateless sweeps over Mongo | Code review |
| Two workers at once | Sweeps act through the same compare-and-set transitions, so a hold is released or settled once. Production runs one `crm-worker` (fixed container name). | Code review; not run concurrently here |
| `ENABLE_BACKGROUND_RUNNERS` | crm-api respects it (compose hard-codes `"false"`); `crm-worker` runs all registered runners regardless | Code + compose |

---

## 7. Frontend UX findings and fixes

**Fixed: cost disclosure for every person-started AI action.**
- A new shared `describeAiCost()` in `lib/ai-credits.ts` and an `<AiCostNote>` component read only the server's rate card.
- They render nothing for a workspace that predates credits. On a workspace's own key they say so.
- Added to: the assistant ("Costs 2 credits · 2,537 credits left"), summary, won/lost check, proposals (draft and revise), knowledge tidy-up, and both template generators.
- "Draft a reply" now uses the same helper.
- Browser-checked on desktop and mobile in the preview.

**Fixed: zero-balance warning on the workspace page.** Moving a workspace with no credits onto credits now warns the operator, as the migration list already did.

**Checked earlier and unchanged:** balance, low-balance and zero-credit banners, "Buy credits" and "Use my API key", key errors, payment history, refunds, analytics reconciling with the ledger, and manual sending while AI is paused.

---

## 8. GST invoice readiness and plan

**Today, a credit purchase produces no tax document,** and SaaS subscriptions don't produce one for tenants either. Nothing was built or switched on.

**Reuse**
- **Safe to reuse:** money maths, the GST split, state codes, amount-in-words and the invoice PDF layout.
- **Not safe to reuse:**
  - The numbering is per workspace and resets on 1 January UTC; it must be one series per seller GSTIN, by Indian financial year.
  - The `invoices` collection treats the workspace as the *seller*.
  - The PDF adapter reads the tenant's profile as the supplier.

**Requirements found in official sources**
- CGST Rule 46 contents.
- A serial number of at most 16 characters, unique per financial year.
- Issue within 30 days for services (Rule 47).
- Circular 242/2024: the buyer's State is needed on every online-service invoice to an unregistered buyer.
- Credit notes under s.34, with the 30 November deadline.
- E-invoicing above ₹5 crore turnover.

Sources are cited in [GST-INVOICING-PLAN.md](GST-INVOICING-PLAN.md). **No rate or SAC was chosen.** The candidate SACs are 998315, 998439, 997331 and 998319.

**Plan**
1. **Phase 0:** seller config and a mode flag (`off`, `shadow`, `live`); live requires the flag and an audited operator switch.
2. **Phase 1:** capture buyer GSTIN/State before checkout; snapshot the tax on the order; charge the tax-inclusive total.
3. **Phase 2:** platform tax-document collection; the counter and the document written in one transaction so numbers have no gaps; issue only on verified capture.
4. **Phase 3:** render the PDF once and store it; downloads for workspace and operator; GSTR-1 export.
5. **Phase 4:** credit notes per refund; chargebacks queued for manual handling.
6. **Phase 5:** e-invoice integration, only if the turnover threshold applies.

**Questions for a tax professional before anything goes live**

| # | Question |
|---|---|
| 1 | Is a credit pack a supply at purchase, an advance (receipt voucher), or a voucher (Circular 243)? |
| 2 | Which SAC and rate apply, and is this a separate supply from the subscription? |
| 3 | GST-inclusive or exclusive pricing? |
| 4 | Which dates apply when capture and issue fall on different days, months or financial years? |
| 5 | Refunds: credit note or refund voucher, including refunds of partly spent packs and refunds after the deadline? |
| 6 | Chargebacks: does any document follow? |
| 7 | Unused or expiring credits: what applies at closure or on expiry? |
| 8 | Free and welcome credits: do they need a document or a value? |
| 9 | Negative balances after refunds: any tax consequence? |
| 10 | Buyers without a GSTIN: which details must be collected? |
| 11 | Is a computer-generated PDF enough, or is a digital signature needed? |
| 12 | Does e-invoicing apply, given the company's turnover history? |
| 13 | How should the number series be set up? |
| 14 | What happens to purchases made before go-live? |
| 15 | How are SEZ and foreign buyers handled? |
| 16 | Should subscriptions get invoices from the same service? |

---

## 9. Pricing and profitability

The **Credit calculator** (`/admin/ai/calculator`) now models:

- the provider cost per action, from the rates on file or typed in;
- credits per feature, from the live rate card;
- what one credit sells for after fees, and what one *spent* credit costs;
- the gateway fee as a percentage, a fixed fee, and tax on the fee;
- the share of credits that actually gets spent;
- hosting and operations per month, spread over the credits spent;
- the pack margin;
- a table comparing every model with a rate in force today, for the same action.

Every cost is an operator input with **no built-in default**, and the screen lists what is not modelled. The preview's packs and rates are placeholders. No live rate card, pack or purchase setting was changed.

**What I can't tell you:** your real margin. It depends on the provider rates in force, the measured tokens per action, your Razorpay agreement and your hosting cost, none of which are on file.

---

## 10. Existing customer migration safety

- Existing workspaces have no billing account, so they read as legacy and stay unmetered (`test_existing_workspace_is_unmetered_until_an_operator_decides`).
- Usage is tracked but never touches a balance.
- Moving one is an audited operator action (`PUT /platform/ai/workspaces/{id}/metering`) and grants nothing. Grants are separate, audited and idempotent.
- A zero balance warns the operator in both places.
- **Rollback** has two forms:
  - Per workspace: "Take off credits" keeps the balance and ledger; moving back restores them.
  - Whole deploy: older code ignores the new collections, so the ledger is kept for re-deploy.
- Tested on synthetic workspaces in unit tests and the preview. A dedicated round-trip test (credits → legacy → credits with an open hold) was **not** added in this pass.

---

## 11. Regression results

### 5 Dec 2026, local, after the pilot changes

| Suite | Result |
|---|---|
| crm-api, full | **14,847 passed, 28 skipped, 34 failed.** The 34 are `test_capi_service` (18), `test_capi_hooks` (8) and `test_instagram_send` (8) |
| Same three files on the untouched main checkout, run again today | **34 failed**, the identical list. **No new failure** |
| crm-api pilot tests (`test_ai_pilot.py`, new) | **21 passed** (included above) |
| ai-brain-service | **165 passed** |
| Node backend: vitest, full | **162 files, 3,656 tests passed** (with the four placeholder env values, see note); `tsc --noEmit` clean |
| Frontend: vitest, full | **99 files, 1,204 tests passed** (39 in `ai-credits.test.tsx`) |
| Frontend: `tsc -b`, `vite build` | clean (built to a temp folder, not `dist/`) |
| Frontend: eslint | clean on every touched file. The whole tree has 6 errors, all in files this branch does not touch (`capacitor.config.ts`, `hooks/usePushRegistration.ts`, `tests/billing-permissions.test.tsx`) |
| Staging harness | Real mode: not run (no keys). `--mock`: 5 of 5 per provider, **mock** |
| Preview pilot journey | 32 of 32, **mock providers** |

### 4 Dec 2026, local

| Suite | Result |
|---|---|
| crm-api, full | **14,826 passed, 28 skipped, 34 failed.** The 34 are all in `test_capi_service` (18), `test_capi_hooks` (8) and `test_instagram_send` (8), and also fail on the untouched main checkout |
| crm-api, billing and credit routes | **47 passed** |
| ai-brain-service | **165 passed** |
| Node backend: `tsc --noEmit` | clean |
| Node backend: vitest, full | **161 files, 3,653 tests passed** with synthetic placeholder env values (see note) |
| Frontend: vitest, full | **99 files, 1,198 tests passed** (33 in `ai-credits.test.tsx`) |
| Frontend: `tsc -b`, eslint on touched files, `vite build` | clean |
| Staging harness, mock self-test | 3 of 3 providers passed |
| Untouched main checkout, crm-api `test_capi_service`, `test_capi_hooks`, `test_instagram_send` | **34 failed, 38 passed**, the same 34 as on this branch |

**Note on Node.** Run bare, 13 Node test files fail to load here, because this worktree has no `backend/.env` and Node's env validation exits. With four synthetic placeholder values they all pass, and the untouched main checkout (which has a `.env`) passes all 160 files. This is environmental, not a regression. No test was weakened.

---

## 12. Remaining defects and limitations

1. Real provider runs are outstanding (section 3). For the free pilot this is the blocker; Razorpay test mode (section 4) matters only when purchases are switched on.
2. The independent security audit is incomplete (section 2). The pilot-scoped review at the top found no open issue.
3. There are no GST invoices (section 8). Not needed while purchases are off.
4. Findings 6 and 7 in section 2 are open. Findings 4 and 5 were fixed for the pilot.
5. Promise follow-ups and the auto-greet sweep ignore the `ai_followups` feature lock (pre-existing; they are still metered).
6. **The production model needs your confirmation** (section 2, finding 2).
7. **Main-checkout frontend edits.** The main checkout `wam-crm-ai` has uncommitted frontend edits (landing page, `App.tsx`). If the live frontend was built from there, building from this branch would drop them. Check before any frontend deploy.
8. Previous limitations in AI-CREDITS.md §6 still apply, apart from items 1 and 4, which are updated there.

---

## 13. Files changed

### Free-credits pilot (5 Dec 2026)

**crm-api**
- `app/config.py`: `ai_credit_purchases_enabled` (default false).
- `app/ai_credit_topups.py`: `purchases_enabled()`; order creation refused while off.
- `app/ai_billing.py`: out-of-credits message without "buy" while purchases are off.
- `app/routers/ai_credits.py`: `purchasesEnabled` on the summary; no packs while off.
- `app/routers/platform_ai.py`: `purchasesEnabled` on the config; pack edits refused while off.
- `app/ai_brain.py`, `app/ai_draft.py`, `app/routers/ai_brain_proxy.py`: plan allowance counted after the credit and key checks; `X-AI-Count-Request`.
- `app/ai_usage_analytics.py`: per-workspace managed and own-key totals, free credits granted, balance and managed cost.
- `tests/test_ai_pilot.py`: new, 21 tests. `tests/test_ai_credit_routes.py`: the dormant purchase tests opt in to purchases.

**Node backend**
- `src/modules/ai/ai-draft.controller.ts`, `ai-draft.service.ts`: the direct draft route is retired (410).
- `src/modules/ai/ai-draft.controller.test.ts`: new.
- `src/modules/ai-brain/ai-brain.client.ts`, `ai-brain.billing.test.ts`: no allowance count on the crm-api path; header added.

**Frontend**
- `src/api/aiCredits.ts`: `purchasesEnabled`, new per-workspace fields, `pauseCopy`, `canBuyCredits`.
- `src/components/ai/AiCreditsBanner.tsx`, `ReplySuggestionDialog.tsx`, `settings/AiCreditsPanel.tsx`: no buying while off; Use my API key leads.
- `src/components/platform/AiPricingView.tsx`, `AiUsageView.tsx`, `CreditCalculatorView.tsx`, `aiParts.tsx`: pack management hidden, new workspace columns, estimate labels.
- `src/tests/ai-credits.test.tsx`: 6 pilot tests; purchase tests opt in.

**Repo root and preview kit (outside the repo)**
- `docker-compose.yml`: `AI_CREDIT_PURCHASES_ENABLED` for crm-api and crm-worker, default false.
- `AI-CREDITS-READINESS.md`, `AI-CREDITS.md`.
- `platform-preview/ai-credits/pilot-journey.py` (new) and `launch.mjs` (`pilot` mode; purchases explicitly off).

### 4 Dec 2026

**Frontend**
- `src/lib/ai-credits.ts`: adds `describeAiCost`.
- `src/components/ai/AiCostNote.tsx`: new.
- Cost notes added to `ReplySuggestionDialog.tsx`, `ConversationSummaryPanel.tsx`, `lead/AiAutomationSection.tsx`, `lead/AiProposalSection.tsx`, `lead/MessageTemplatesSection.tsx`, `ai-knowledge/KnowledgeDialog.tsx`, `assistant/AssistantComposer.tsx`, `templates/TemplateGenerateDialog.tsx`.
- `src/lib/credit-calculator.ts`, `components/platform/CreditCalculatorView.tsx`, `components/platform/AiWorkspaceView.tsx`.
- `src/tests/ai-credits.test.tsx`.

**crm-api**
- `app/ai_credit_topups.py`: return-URL default.
- `app/config.py`: `AI_MODEL` default.
- `tests/test_ai_credit_routes.py`.
- `tools/ai_provider_staging_check.py`: new.

**Repo root**
- `docker-compose.yml`
- `AI-CREDITS.md`
- `AI-CREDITS-READINESS.md`: new.
- `GST-INVOICING-PLAN.md`: new.

`frontend/vite.config.ts` and the main checkout were not touched.

---

## 14. Rollout and rollback

**Branch.** Production deploys from `main`, not `feat/crm-assistant`. On GitHub, `feat/crm-assistant` is still at 8be22ab (14 Nov) and `origin/main` equals this branch's base (238c3ba). A dry-run merge of this work with every `origin` branch gives **no conflicts**.

**Before deploy**
1. Back up the database (`ops/backup`).
2. Set in `backend/.env`:
   - `AI_MODEL`;
   - `AI_CREDITS_RETURN_URL`, or rely on `FRONTEND_ORIGIN`;
   - leave all `VISTAAR_RAZORPAY_*` **empty** and `AI_CREDIT_PURCHASES_ENABLED` unset (false), so purchasing stays off.
3. Confirm the brain is enabled and reachable from crm-api: `AI_BRAIN_ENABLED`, `AI_BRAIN_SERVICE_URL` and the service key.

**Deploy order** (each step health-checked)
1. crm-api and crm-worker. Indexes build at start; a failure stops startup, so watch the logs. Expect 19 runners.
2. ai-brain-service. `/health` must list `byok`.
3. Node, which routes brain calls through crm-api. crm-api must go first: it counts the plan allowance for Node's requests only when Node sends `X-AI-Count-Request`.
4. Frontend. Build with `VITE_API_BASE_URL` set explicitly.

**Feature flags and staging gates**
- **Purchasing:** off until `AI_CREDIT_PURCHASES_ENABLED=true`, the Razorpay keys are set *and* a pack is on sale. "No credit packs are on sale yet" is the customer-facing default.
- **Kill switch:** `AI_CREDITS_ENFORCED=false` keeps recording usage but refuses nothing.
- **Existing workspaces:** they stay legacy until an operator moves them.
- **Turn on later,** in order:
  1. Run the real-provider harness on staging.
  2. Run the Razorpay test-mode sheet on staging.
  3. Set `AI_CREDIT_PURCHASES_ENABLED=true`, put live Razorpay keys in, and put a pack on sale.
  4. Add GST invoices once a professional has answered the questions in section 8.

**Health checks after deploy**
- crm-api `/health` and readiness.
- Worker log lists `ai_action_sweep` and `ai_credit_reconciliation`.
- A new test signup shows 100 credits and exactly one welcome-grant row.
- One managed draft costs 1 credit and records a usage event with tokens.
- Platform "Unresolved" view is empty after 15 minutes.

**Payment smoke test (live, once purchasing is on)**
- The smallest pack, bought once by the operator's own workspace.
- Check the ledger shows one row.
- Refund it through the dashboard and check the credits come back off.

**Rollback**
- Redeploy the previous image.
- The new collections are ignored by old code and kept intact, so re-deploying restores state.
- Old code has no billing, so AI runs unmetered in the meantime. Holds left open are released by the sweeper after re-deploy.
- Do not drop collections.

**Monitoring to add**
- Alerts on:
  - `AI_BILLING_BUSY` rate;
  - stale holds older than 30 minutes;
  - missing-usage rows;
  - webhook signature failures;
  - orders stuck in `pending` after expiry;
  - credits added without a matching verified payment (the ledger `topup` count against paid orders);
  - provider error codes by provider.
- Daily: estimated provider cost versus credits sold.
