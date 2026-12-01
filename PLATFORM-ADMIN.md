# Platform admin, plans and feature access

The Vistaar operator dashboard at `/admin`, the Basic / Mid / Max plans, and the feature locks
that apply across the React app, the Python API, the Node gateway and the background jobs.

## Who can open `/admin`

Only users listed in **`SAAS_OPERATOR_USER_IDS`** (comma-separated user ids in the deployment's
environment). Having the workspace `super_admin` role or owning a workspace gives no platform
access. Administrative data routes require an operator session. The access endpoint reports whether
the current user is allowed, and the login endpoint accepts the `ADMIN` alias with the operator's
existing CRM password. When multiple operators are configured, set `SAAS_ADMIN_USER_ID` to the
allowlisted user who owns the alias. Existing links under `/platform` open the matching `/admin` page.

## How access is decided

One catalog: `crm-api/app/feature_catalog.json`, with stable feature keys, dependencies and the
default plans. The Node backend (`backend/src/constants/features.ts`) and the React app
(`frontend/src/lib/featureCatalog.ts`) keep identical copies, and a parity test in each fails if
a copy drifts from the catalog.

| Order | Layer | Values |
|---|---|---|
| 1 | Plan defaults (`saas_plans`, editable) | features included in Basic / Mid / Max |
| 2 | Workspace override (`organizations.featureOverrides`) | Inherit / **Unlock** / **Lock** |
| 3 | Dependencies | Quotes need Venue bookings and Billing; Recurring invoices need Billing; AI follow-ups need WhatsApp; Full reporting needs Sales reports |
| 4 | User override (`users.featureOverrides`) | Inherit / Permit / **Deny**, only within what the workspace has. Dependencies also apply to individual access. |

- **A workspace lock always wins.** A user's Permit cannot get past it, and neither can a stale
  session, a direct URL or a background job.
- **Entitlement is separate from permission.** Using a feature still requires the role's
  permission (for example `ai.knowledge.manage`) and the user's account access.
- **Lead management is core** and cannot be locked.
- **Legacy workspaces keep every feature.** Any workspace whose plan is not basic, mid or max
  (beta, legacy, starter, growth, scale, enterprise) keeps full access until the migration is
  applied. Overrides still apply to it.
- **New self-service workspaces start on Basic.** Email and Google signup use the current Basic plan's features and limits. Signup creates no payment receipt.

Plans (editable on the Plans page; prices start empty in production):

| | Basic | Mid | Max |
|---|---|---|---|
| Features | WhatsApp inbox, leads, team, AI Knowledge Base, templates, reminders | Basic + Instagram, AI follow-ups, website enquiries, venue bookings, billing, quotes & deposits, sales reports | everything, including Conversions API, recurring invoices, full reporting |
| Seats / WhatsApp numbers / AI requests per month | 5 / 1 / 1,000 | 10 / 2 / 5,000 | 25 / 5 / 20,000 |

## Where locks are enforced

- **API, on every request:** `require_feature(key)` in Python (`app/deps.py`) and
  `requireFeature(key)` in Node (`feature-access.service.ts`). Both read the workspace row that
  authentication just loaded, so a lock applies to the very next request. A blocked request
  returns `403 FEATURE_LOCKED` with `{feature, reason}`.
- **Gated routes:** AI knowledge, templates, follow-ups and reminders, recurring invoices,
  Conversions API settings, website enquiries (settings and the public form), venue bookings,
  quotes (staff routes and public quote pages), invoices and payment links, Razorpay settings,
  sales and attention reports and CSV exports, team changes, WhatsApp account management (Python
  and Node), and Instagram (Node routes, Instagram threads in the inbox, the composer, and the
  internal send gateway).
- **Left open on purpose,** so payments already under way can still be checked and recorded: the
  Razorpay webhook, invoice reconcile, payment-link reconcile, and the reconciliation sweep.
- **Background jobs check at run time, not when work was queued:** WhatsApp delivery (Node and
  Python), AI follow-up nudges, Instagram auto-replies, Conversions API delivery, recurring
  invoice generation, and reminder pings. Messages queued before a lock fail permanently with
  `feature_locked:<key>` and are not sent later. Recurring templates are not advanced, so
  unlocking resumes from the period that was due.
- **UI:** `features` comes back with every auth response and from `/auth/me`. Locked features
  disappear from the desktop navigation, the phone's bottom bar and More menu, settings panels,
  the inbox channel toggle, composer templates, venue quotes, AI follow-up switches and report
  panels. An open tab re-reads its access every minute and whenever it comes back into focus, and
  immediately after any `FEATURE_LOCKED` response.
- **Locking never deletes data.** Settings, conversations, invoices, payments and team members
  stay as they are.

## Renewals (manual payment confirmation)

`POST /platform/workspaces/{id}/payments` records a payment that has been confirmed and extends
the paid term.

- **Safe to retry:** the client sends one idempotency key per attempt, enforced by a unique index.
  The same renewal entered again with a new key (same plan, cycle, amount and paid-through date)
  returns the original receipt.
- **Immutable history:** each payment is stored in `saas_subscription_payments` with a receipt
  number and is never updated or deleted.
- A renewal that would shorten a paid term is refused. A pending plan request for the same plan
  is cleared.
- Every plan, limit, override, renewal and migration change is written to `platform_audit` with
  the actor, target, time, and before and after values. Each time an operator opens a workspace's
  customer records through the support view, an entry is added to `platform_access_log`, together
  with the reason the operator gave.

## Migrating existing workspaces (nothing runs until you apply it)

Mapping: beta and starter → Basic; growth → Mid; scale, enterprise, legacy and no plan → Max.
By default the migration adds an Unlock override for every feature outside the new plan, so no
workspace loses anything. Current limits are kept as adjustments. Paid-through dates, amounts,
`saasManaged` and all records are left untouched. The previous plan is stored in
`saasPlanBeforeMigration`.

The preview returns a token. Applying requires that token and recomputes the plan first, so if
any workspace changed in the meantime the apply is refused. Run it from the Plans page, or:

```
python -m app.feature_migration                  # dry run: print the plan and its token
python -m app.feature_migration --apply <token>  # apply exactly that plan
```

## Production setup checklist

1. Set `SAAS_OPERATOR_USER_IDS` to the operator user ids and restart crm-api. Node does not need it.
2. Deploy all three services together. The UI depends on the new auth payload field, and Node and
   Python must enforce the same catalog.
3. On startup crm-api creates the `saas_plans` rows (insert-only) and the indexes for
   `saas_subscription_payments`, `platform_audit` and `platform_access_log`. Startup fails if the
   payment index cannot be created.
4. Set prices on the Plans page before quoting customers. Production prices start empty.
5. Preview the migration, review it, and apply it when you are ready. Until then every existing
   workspace keeps full access.
6. Optional: `saas_plan_admin.py record` still works from the terminal, but it does not write
   payment-history rows. Use the dashboard so every renewal has a receipt.

## Known limits of this release

- The workspace directory and overview compute over every workspace in memory. This is fine for
  hundreds of workspaces; above that, move them to stored rollups.
- Recorded revenue counts only payments recorded in this dashboard. Renewals entered before it
  existed were stored over the previous subscription values and have no history to show.
- Open tabs pick up a lock within a minute, or straight away on their next refused request. A
  push channel would make this instant. The server enforces locks on every request regardless.
- When AI Knowledge Base is locked, staff can no longer view or edit the knowledge base, but the
  AI still uses the knowledge already stored when it writes replies. Turn off the AI features
  separately if replies should stop too.
