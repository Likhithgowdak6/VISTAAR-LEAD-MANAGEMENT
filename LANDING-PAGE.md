# VISTAAR CRM public site

Two pages, both in `frontend/src/landing/`:

- **The homepage at `/`** (`HomePage.tsx`, `sections/Home.tsx`): six sections plus the footer -
  hero with a quick CRM preview, three benefits, a closer look at one enquiry in the CRM, how it
  works (three steps with a venue-enquiry example), choosing a plan, and the closing action. It
  answers "what is it, how would my team use it, where do I compare plans or book a demo"; the
  first phone screen shows the headline, the value proposition and the main actions.
- **The full site at `/pricing`** (`LandingPage.tsx`): hero, interactive demo, features, the
  six-step story, integrations, industries, Basic/Mid/Max pricing and comparison, plan builder,
  plan finder, time-saved estimate, trust, FAQs, the enquiry form and the final call to action.

Each is its own chunk. The homepage does not download the full site, its plans or its demo: the
full site loads when a visitor goes to `/pricing` (and starts downloading when they point at or
focus a link to it). The signed-in CRM never downloads either page, and they never download it.

## Who sees what

| Address | Shows |
|---|---|
| Plain `/`, signed-out web visitor | The homepage |
| `/`, signed in (or a session being restored) | The CRM, exactly as before |
| `/` with any query string (WhatsApp, Meta and Google return links) | Sign-in, exactly as before |
| The Android app | Never the public pages; always sign-in / CRM |
| `/pricing`, anyone (signed in or not) | The full site |
| `/product` (its first address) | Becomes `/pricing`, keeping the query and the `#section` |
| `/#section` for a section on the full site (`#pricing`, `#demo`, `#contact`, `#faq`, …) | Becomes `/pricing#section` |
| `/admin` | Operator sign-in / platform admin, unchanged |

Homepage sections are `#top`, `#benefits`, `#closer-look`, `#how-it-works`, `#choose-plan` and
`#get-started` (`HOME_SECTIONS` in `App.tsx`); any other `/#…`
link from a signed-out visitor opens on `/pricing`.

### Links that open the enquiry form in a mode

| Link | Opens |
|---|---|
| `/pricing#contact` | The form, as a demo booking (its default) |
| `/pricing#book-demo` | The form, switched to *Book a demo* |
| `/pricing#request-access` | The form, switched to *Request access* (used when sign-up is closed) |

On the homepage, "Book a demo" and - with sign-up closed - "Request access" go to these links.
On `/pricing` the same buttons switch the form in place. Sign-in links to
`/pricing#request-access` when someone opens `/login?mode=register` while sign-up is closed.

Sign-in is at `/login`; `/login?mode=register` opens registration when sign-up is enabled.
Signing out of the CRM goes to sign-in, not to the site. A `vistaar:signed-in` flag in
`localStorage` (set on sign-in, cleared on sign-out) lets a returning user skip the site while
their session is restored. Somebody who signed in before this release has no flag yet, so on
their first visit they may see the site for a moment before the CRM appears.

The routing is in `frontend/src/App.tsx` (`isLandingPath`, `isPricingPath`, `HOME_SECTIONS`,
`moveToPricing`). Cross-page actions are in `landing/access.ts`.

## The homepage

- No prices, plan contents or limits, customer names, logos or results: plans can change in
  Admin, so "Choosing a plan" explains how to decide (team size, tools) and links to the live
  comparison. The hero preview, the "closer look" window and the lead card use the demo's sample
  data (`demoData.ts`) and are labelled as such.
- One primary action, signup-aware: *Get started* (registration) when sign-up is open, *Request
  access* when it is closed. *See plans* and *Compare plans* go to `/pricing#pricing`, *Explore the
  interactive demo* to `/pricing#demo`, *Book a demo* to `/pricing#book-demo`.
- The header has only Pricing, Sign in and the primary action. Footer section links point at
  `/pricing#…`.
- The "How it works" card is the same component the full site's six-step story uses
  (`sections/LeadStory.tsx`), showing its first three steps.

## Changing prices, plans and limits

The site reads Basic, Mid and Max from the public plans endpoint at /api/v1/public/plans.
It uses the public names, feature flags, limits and monthly or yearly prices set in Admin → Plans.
Prices are stored as integer paise. A missing price displays “Contact us for pricing”.
The default subscription catalog uses the business blueprint's estimated direct costs per workspace.

| Plan | Monthly | Yearly prepaid | One-time implementation | Estimated direct monthly cost |
| --- | ---: | ---: | ---: | ---: |
| Basic | ₹4,999 | ₹56,999 | ₹9,999 | ₹2,300 |
| Mid | ₹9,999 | ₹1,07,999 | ₹19,999 | ₹4,000 |
| Max | ₹19,999 | ₹2,15,999 | ₹39,999 | ₹7,500 |

All amounts are before GST. The subscription price floor is twice the estimated direct cost for
the billing period, which targets a 50% gross margin before shared overhead. The one-time
implementation fees are quoted separately. Actual support, hosting, provider fees and sales
commissions can change the realized margin. The estimates live in `crm-api/app/subscription_pricing.py`.

On first startup with these prices, unedited catalog rows with both prices unset receive the new
defaults. Edited catalog rows and recorded subscription terms are retained. Existing catalog
prices below the floor are shown as contact-for-pricing until updated in Admin → Plans.

The builder and plan finder compare requirements with plan limits and feature dependencies.
When no published plan fits, they offer a custom enquiry. Enquiries send the selected plan
and requirements so the team can quote from its current pricing.

Self-serve signup creates a Basic workspace. With signup closed, the Basic call to action
opens the Request access form. Choosing Mid or Max opens an enquiry for that plan. The
server uses SAAS_SIGNUP_ENABLED and its invite policy for the signup decision.

## Enquiries (contact and demo form)

`POST /api/v1/public/vistaar-inquiries` (`crm-api/app/routers/landing_inquiries.py`).

- **Stored first, always.** Each enquiry is saved in the `landing_inquiries` collection with
  the contact details encrypted. The site shows success only after the server confirms.
- **Safe retries.** Each enquiry carries a `requestId`; sending it again (a retry after a
  network failure) returns the same enquiry and reference instead of creating a second one.
- **Abuse protection.** Redis limits each client address to 8 enquiries per 10 minutes. The API returns 503 if
  Redis is unavailable. The form also uses a hidden honeypot field, strict field
  validation and phone normalisation.
- **Filed as a CRM lead, when configured.** Set `LANDING_INQUIRY_WORKSPACE_SLUG` in the API's
  environment to the slug of Vistaar's own workspace. In that workspace, turn on the *Website
  enquiry form* and choose the WhatsApp account leads belong to. Each enquiry then also becomes
  a contact, conversation and lead submission there, with the source:
  - Website — General Inquiry
  - Website — Demo Request
  - Website — Custom Plan
  - Website — Pricing Inquiry
  - Website — Registration

  An attached plan includes seats, monthly AI needs, WhatsApp accounts and requested
  features. If the receiving workspace is unset or routing fails, the enquiry remains available
  in **Admin → Enquiries** at /admin/enquiries. Filter by **Needs attention**, resolve the
  receiving workspace or account configuration, then select **File again**. A successful
  retry files the lead once and keeps the original reference. Access requires a platform operator.
  The receiving workspace must have the Website Enquiries feature enabled in its plan or overrides.

## Interactive demo

`sections/Demo.tsx` with data from `demoData.ts`. It runs entirely in the browser on invented
sample data: it makes no API calls, saves nothing and sends no WhatsApp message. Edit
`demoData.ts` to change the sample leads, chats and numbers.

## Copy and content

- `content.ts`: navigation, integrations (available vs planned), industries, workflow story,
  FAQ and business types.
- Section components in `sections/` hold their own headlines.
- The site deliberately has no testimonials, client logos, ratings or results figures. Add them
  only when they are real and you have permission to use them.
- Footer links to legal, help and about pages are marked *Soon* until those pages exist.

## Design and motion

- Styles are scoped under `.vl` in `landing.css` (OKLCH tokens at the top). Nothing leaks into
  the CRM; while the site is on screen it steps out of the CRM's dark theme.
- Type: Bricolage Grotesque (display) and Inter (body), loaded in `index.html`.
- No animation library. Reveals use one IntersectionObserver (`motion.ts`), and content is
  always visible without them: crawlers, audits and `prefers-reduced-motion` see the finished
  page.
- The 3D hero stage shows from 1280px; below that the hero is a flat, stacked story.
- Off-screen sections of the full site skip layout until they near the viewport
  (`content-visibility`); the homepage opts out (`.vl-home`) because it is short and its section
  links must land exactly.

## SEO

`frontend/index.html` carries the homepage's title, description and canonical URL (`/`), Open
Graph and Twitter tags and `SoftwareApplication` structured data. The structured data **has no
price offers**, because prices are managed in Admin and loaded at runtime.

Each page has its own title, description, canonical link and share tags, in two places that
read the same text (`src/landing/pageMeta.json`):

- **In the served HTML**, for crawlers and link previews that do not run JavaScript. `npm run
  build` ends with `scripts/public-pages.mjs`, which writes `dist/pricing.html` and
  `dist/product.html` - copies of `index.html` whose head describes the full site, with the
  canonical link and `og:url` set to `/pricing`. Caddy serves them with
  `try_files {path} {path}.html /index.html` (`deploy/Caddyfile`). The step fails the build if
  `index.html` stops containing the tags it rewrites.
- **At runtime**, when moving between pages in the browser (`usePageMeta` in `landing/page.ts`).

So `/product` - an alias that becomes `/pricing` - is never canonical. The domain comes from the
canonical link in `index.html`, so it is written in one place there. `public/sitemap.xml` lists
`/` and `/pricing`; `public/robots.txt` points to it.

**Deploying this:** copy the whole `dist/` (including `pricing.html` and `product.html`) to
`/srv/vistaar`, and reload Caddy with the updated `deploy/Caddyfile`. Without the Caddy change the
site still works; `/pricing` is just served with the homepage's head until JavaScript runs.

When the final domain is decided, replace `https://vistaarcrm.duckdns.org/` in `index.html`,
`robots.txt` and `sitemap.xml`. The social preview image is `public/og-image.png`
(1200 × 630).

## Tests

```
cd frontend
npx vitest run src/landing src/tests/home-page.test.tsx src/tests/landing-site.test.tsx src/tests/App.test.tsx src/tests/public-pages.test.ts
cd ../crm-api
python -m pytest tests/test_landing_inquiries.py
```
