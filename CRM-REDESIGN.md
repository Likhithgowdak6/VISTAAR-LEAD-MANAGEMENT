# Vistaar CRM redesign

Branch `redesign/crm-frontend`, worktree `wam-crm-ai-redesign`. Nothing is committed, pushed or
deployed. The main checkout (`wam-crm-ai`) still runs the previous frontend, so rolling back means
keeping that checkout. This branch needs no backend change and no database migration.

The redesign replaces the presentation layer of the signed-in workspace. API calls, permissions,
plan entitlements, AI eligibility rules, realtime updates and deep links are unchanged. Every screen
reads the same endpoints it read before. There is no mock data.

## Design system

All new code lives under `frontend/src/crm/`.

| Piece | Where | What it is |
| --- | --- | --- |
| Tokens | `crm/design/tokens.css` | OKLCH colour, type, radius, shadow and motion tokens, scoped to `.crm`. Light and dark sets. |
| Theme | `crm/design/theme.css` | Maps tokens to Tailwind v4 utilities. The surface roles are `bg-canvas`, `surface`, `surface-raised`, `surface-sunken`, `surface-hover` and `surface-active`. Lines are `line` and `line-strong`; text is `fg`, `fg-muted` and `fg-subtle`. The tones are `brand`, `positive`, `caution`, `negative`, `notice`, `ai`, `wa` and `ig`, each with a `-soft` variant. Type sizes run from `text-caption` to `text-display`. |
| Base | `crm/design/base.css` | Focus ring, scrollbars, the `anim-*` entrance motions and the reduced-motion fallback. |
| Frame | `crm/design/workspace.css` | Side rail, top bar, inbox column and the compact chip filters. |
| Bridge | `crm/design/classic-bridge.css` | Keeps any legacy class still in use rendering on the new tokens. |
| Primitives | `crm/ui/primitives.tsx` | Button, IconButton, Input, Textarea, Select, Field, Switch, Checkbox, Pill, Avatar, Skeleton, Segmented, Menu, Dialog, Sheet, Tooltip, EmptyState, ErrorState and Section. |
| Icons | `crm/ui/icons.tsx` | One stroke icon set. No emoji are used as icons. |

**Desktop "medium" scale.** Everything scales from the tokens in `tokens.css`, so screens grow
together without per-screen changes:

| Width | Text, small to large (px) | Spacing unit | Icons and avatars | Rail |
| --- | --- | --- | --- | --- |
| Phones, below 1024px | 11 / 12 / 13 / 14 / 16 / 20 / 26 | 4px | 1× | — |
| 1024px and up | 12 / 13 / 14 / 15 / 17 / 22 / 28 | 4.25px | ×1.0625 | 244px |
| 1440px and up | same as 1024px | 4.5px | ×1.125 | 256px |

The spacing unit drives every Tailwind height, padding and gap. Icons and avatars scale through
`--icon-scale`. Page containers widen one step at `xl`.

When adding a new fixed size, use spacing units (`w-96`, `calc(var(--spacing)*N)`) rather than px so
it grows with the scale. Dropdown menus render in a top-level layer placed from their trigger, so
clipped containers can't cut them off, and they open upward when there is no room below.

The theme is Light, Dark or System. It is stored in `localStorage['vistaar-theme']` and applied as
`html[data-crm-theme]`. Choose it from the account menu, the top-bar toggle or the phone app bar.

The conversation thread has three voices:
- the lead is a neutral bubble;
- a person on the team is solid brand;
- the AI is an `ai`-tinted bubble labelled "AI reply".

## URLs

Every destination now has a path, so a reload and the browser's back and forward buttons all work:
- `/home`, `/inbox`, `/leads`, `/tasks` and `/calendar`;
- `/assistant`, `/analytics` and `/knowledge`;
- `/lead-sources`, `/stages`, `/team`, `/billing` and `/settings`.

The first sync replaces the history entry and keeps any query string and hash. Later navigation
pushes a new entry. The existing calendar, deep-link, onboarding and Meta-return entry points are
checked before the path. The production Caddy SPA fallback already serves `index.html` for these
paths.

## Coverage

| Area | Rebuilt |
| --- | --- |
| Shell | Side rail with Work, Intelligence and Workspace groups; compact mode; top bar; Ctrl/Cmd+K palette; account menu |
| Home | Attention queue, follow-ups and daily counts, all from the existing analytics endpoints |
| Leads | Table, compact list and pipeline board with an accessible stage selector; the lead docks on wide screens and opens as a sheet on narrower ones |
| Inbox | Conversation list, thread with day separators and grouping, summary bar, composer with attach menu, templates, starred messages, suggested reply, the 24-hour window notice, and the details panel |
| Lead record | Score, AI automation, proposal, follow-ups, nurture, notes, activity, calls, phone reveal, templates and delete |
| Tasks, Reminders, Calendar | Including Google Calendar and venue bookings |
| Analytics | KPI grid, AI performance, conversions, attention table and reminders |
| Assistant and Knowledge | — |
| Lead sources | Including every step of the Meta connect wizard |
| Stages & tags, Team & accounts | Less-common account actions moved into a "More actions" menu |
| Billing | Invoices, payments, payment links, recurring, and settings |
| Settings | Workspace, owner WhatsApp, operations, website enquiries, Conversions API and Instagram |
| Dialogs | Add lead, confirm, change password, templates, starred, suggest reply, WhatsApp template, and media |
| Sign-in | Split layout with Google sign-in and registration; same fields, ids and flows |
| Phone | App bar, bottom nav (Leads, Inbox, Analytics, Tasks, More) and a More sheet that mirrors the rail. Dialogs become bottom sheets with 40px controls. Same tokens as desktop, with no separate glass skin. |

These were tested at 1280×800 and 375×812, in light and dark, against the synthetic preview
workspace.

## Out of scope (unchanged)

- **Platform operator console** (`components/platform/**` and `/admin`). This is the super-admin
  surface, about 3,400 lines on its own `platform/kit.ts`. It is not part of the tenant workspace.
- **Public venue page** (`VenuePublicPage`, `components/venue/styles.ts`). Customers see it, and it
  keeps its own styling.
- Landing and pricing pages.

## Behaviour changes worth knowing

- **Inbox folders removed.** Of the old folder column, only "All" and "Needs attention" did
  anything, and both already exist as list filters. "Assigned to me", "Unassigned" and "Starred" had
  no backing filter.
- **Pipeline order is presentational.** Lane counts describe the loaded page, not the whole
  database.
- **Palette search** uses the existing server search, eight leads at a time. It matches what that
  endpoint matches, which is mainly names. It never loads the whole database.
- **Dialogs** are centred modals at `z-60` on desktop and bottom sheets on phones.
- The confirmation title for deleting a lead's chat now reads "Delete chat with X?".
- **ToggleSwitch** uses the brand colour and has a larger hit area.
- **Labels** on phone screens now match desktop: Home, Analytics, Team & accounts, Stages & tags.

## Known limitations

- Deleting a stage and removing or disconnecting a lead source still have no confirmation step.
  That was already the case before.
- The `Switch` primitive is visually small, though its hit area is padded.
- The Assistant has no thread list on phones. That was already the case before.
- `--m-bottomnav-h` is defined but unused.
- About 100 files changed from CRLF to LF line endings. Git normalises them on commit.
- Live providers (WhatsApp, Meta, Google, Razorpay) and Android hardware were not exercised. That
  needs a separate release check.

## Removed and archived

- Deleted, all tracked in git and restorable:
  - `components/inbox/InboxSidebar.tsx`
  - `components/UnreadBadge.tsx`
  - `components/leads/LeadCard.tsx`
  - `components/StageBadge.tsx`
  - `components/ui/Motion.tsx`
  - `components/ui/Icons.tsx`
- Archived, not deleted: `crm/workspace/LeadDirectory.tsx` and `LeadDrawer.tsx` from the earlier
  Codex pass are in `.redesign-archive/`.

## Verification

- `tsc -b`: clean.
- `vitest`: 98 files, 1,165 tests passing.
- `vite build`: succeeds.
- `eslint`: five errors, all in files this branch does not touch:
  - `hooks/usePushRegistration.ts`
  - `tests/billing-permissions.test.tsx`

  The same errors exist at HEAD.

## Local preview

Start the preview services: `platform-preview-api`, `-gateway`, `-router` and `-web-redesign`. Then
open `http://localhost:5184/login` and sign in with a synthetic account from
`platform-preview/DEMO-CREDENTIALS.md`. Keep `frontend/vite.config.ts` and `crm-api/tools/seed_*.py`
out of commits.
