# VISTAAR CRM public site

The marketing site at `/`: hero, interactive demo, features, pricing, custom plan builder, plan
finder, ROI estimate and an enquiry form that files leads into the CRM.

It lives entirely in `frontend/src/landing/` and is loaded as its own chunk. The signed-in CRM
never downloads it, and it never downloads the CRM.

## Who sees it

| Visitor | `/` shows |
|---|---|
| Signed-out web visitor, plain `/` | The public site |
| Signed-in user (or one whose session is being restored) | The CRM, exactly as before |
| `/` with any query string (WhatsApp, Meta and Google return links) | Sign-in, exactly as before |
| The Android app | Never the site; always sign-in / CRM |
| Anyone at `/product` | The public site, even when signed in |

Sign-in is at `/login`; `/login?mode=register` opens registration when sign-up is enabled.
Signing out of the CRM goes to sign-in, not to the site. A `vistaar:signed-in` flag in
`localStorage` (set on sign-in, cleared on sign-out) lets a returning user skip the site while
their session is restored. Somebody who signed in before this release has no flag yet, so on
their first visit they may see the site for a moment before the CRM appears.

The routing is in `frontend/src/App.tsx` (`isLandingPath`, `isProductPath`).

## Changing prices, plans and limits

The site reads Basic, Mid and Max from the public plans endpoint at /api/v1/public/plans.
It uses the public names, feature flags, limits and monthly or yearly prices set in Admin → Plans.
Prices are stored as integer paise. A missing price displays “Contact us for pricing”.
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

## SEO

`frontend/index.html` carries the title, description, canonical URL, Open Graph and Twitter
tags and `SoftwareApplication` structured data. The structured data **has no price offers**,
because prices are managed in Admin and loaded at runtime. `public/robots.txt` and `public/sitemap.xml` list the site.

When the final domain is decided, replace `https://vistaarcrm.duckdns.org/` in `index.html`,
`robots.txt` and `sitemap.xml`. The social preview image is `public/og-image.png`
(1200 × 630).

## Tests

```
cd frontend
npx vitest run src/landing src/tests/landing-site.test.tsx src/tests/App.test.tsx
cd ../crm-api
python -m pytest tests/test_landing_inquiries.py
```
