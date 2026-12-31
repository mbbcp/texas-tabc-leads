# State buyer guides and ICP lead magnets — spec

Status: draft for review. Do not publish guides until Michael approves. This spec does not change the live site.

Audience, in Michael's words: businesses moving from solo or small to slightly bigger, who now need to feed leads to whoever does business development; and mid-size firms with regular salespeople, where lead acquisition is part of the normal program.

Segments already on the site:

1. Construction and build-out trades (general contractors, HVAC, plumbing, electrical, kitchen/hood, signage)
2. POS and payments / merchant services
3. Commercial and liquor-liability insurance
4. Beverage distributors

## 1. Page decision

**Recommend one indexable guide per state, with four ICP sections, plus lead-magnet variants of the existing free sample. Do not publish a separate indexable page for every state × ICP.**

URL pattern:

`/guides/<state-slug>-new-liquor-license-leads/`

Examples: `/guides/texas-new-liquor-license-leads/`, `/guides/california-new-liquor-license-leads/`.

Why not 18 × 4 = 72 ICP pages:

- The four ICP pages already exist and are the right place for vendor-category intent: `/for-construction-trades/`, `/for-pos-sales/`, `/for-commercial-insurance/`, `/for-liquor-distributors/`.
- Each state hub already targets the filing query (for example "Texas TABC Pending Liquor License Applications"). A state × ICP page would mostly repeat that hub plus one ICP page, which is thin-content and cannibalization risk.
- One state guide can rank for the buyer query ("Texas new liquor license leads", "new restaurant leads Texas") and still speak to each ICP in its own section.
- 18 guides is enough new surface. Add a state × ICP page later only if Search Console shows a distinct query that the state guide and the ICP page both miss.

Lead magnets are not extra indexable pages. They are variants of `/free-sample/`, reached by query string, and they stay no-login.

Optional later, not in the first batch: a `/guides/` index that lists the 18 state guides. Do not create it until at least the first five guides are approved.

### How the guide differs from the state hub

| Page | Job | Primary query |
|---|---|---|
| `/states/<state>/` | What is filed now, counts, permit decoder, metros | "[state] pending liquor license applications" or newly issued |
| `/guides/<state>-new-liquor-license-leads/` | Why a sales team should buy the cleaned list, and how each ICP uses it | "[state] new liquor license leads", "new restaurant leads [state]" |
| `/for-*` | One ICP across all states | "POS leads", "construction leads", etc. |

The guide must link to the state hub rather than repeat its full decoder and metro tables. Summarize the decoder in a short table of the permit types that matter to buyers, using only labels from the facts sheet.

### Title, meta, H1

Pending states (TX, CA, NY, WA, and other pending feeds):

- Title: `[State] New Liquor License Leads for Sales Teams | Liquor Permit Leads`
- Meta description: `[State] new liquor license leads for contractors, POS reps, insurance brokers, and distributors. Cleaned [agency acronym] pending applications, with a free sample and no login.`
- H1: `[State] new liquor license leads for sales teams`

Newly issued states (FL, CO, MO, TN, NJ):

- Title: `[State] New Liquor License Leads: Newly Issued Licenses | Liquor Permit Leads`
- Meta description: `[State] leads from newly issued liquor licenses, for contractors, POS reps, insurance brokers, and distributors. Free sample, no login.`
- H1: `[State] new liquor license leads from newly issued licenses`
- Do not call these pending applications.

Mixed states (AZ, IL, MI):

- Title: `[State] New Liquor License Leads | Liquor Permit Leads`
- Say in the answer-first paragraph which rows are pending and which are newly issued, using the facts sheet.
- Illinois coverage is Chicago. Do not imply statewide Illinois filings.

Keep titles unique. Keep descriptions under about 160 characters where possible. Do not put prices in the title.

### Answer-first section

The first paragraph, immediately under the H1, answers the buyer question in 40–70 words:

- Who the list is for.
- What the [state] file contains, using the feed noun from the facts sheet.
- One current count from the facts sheet, with "as of [date]".
- Delivery, stated correctly: Single State weekly on Mondays; National daily only when there are new names.
- Free sample, no login.

Example shape, not copy to paste unchanged:

> Liquor Permit Leads turns Texas TABC pending liquor license applications into a cleaned lead list for sales teams. As of 2026-12-31 the Texas file listed 490 pending applications. Single State is emailed weekly on Mondays. National is emailed daily only when there are new names. The free sample needs no login.

### Sections, in order

1. Answer-first paragraph.
2. What is in the [state] file: feed kind, agency name, what "new" means for this state, and the quirks from the facts sheet. No agency URLs.
3. Who this is for: the two buyer stages. A growing shop that now has to hand leads to whoever does business development, and a mid-size firm with regular salespeople.
4. Four ICP sections, each 80–140 words, each ending in that ICP's lead-magnet link:
   - Construction and build-out trades
   - POS and merchant services
   - Commercial and liquor-liability insurance
   - Beverage distributors
5. Buy vs build: the reusable pitch block in section 3 of this spec, with the state's own Single State price.
6. What you receive: columns in plain language, masked sample note, cadence.
7. Metros: link the state's metro pages. Do not invent metro counts.
8. Permit types that matter to buyers: short table from the facts sheet. Skip codes marked "no decoder label".
9. FAQ.
10. CTA: free sample, then pricing.

Word-count target: 1,100–1,500 words of body copy, not counting nav and footer. Below 900 is too thin next to the state hub. Above 1,800 starts repeating the hub and the ICP pages.

### FAQ set

Use these questions, adapted to the feed kind. Answers must follow the hard rules.

1. How do I get [state] new liquor license leads?
2. Are these pending applications or newly issued licenses?
3. How often is the [state] list delivered?
4. Can I get a free [state] sample for my type of business?
5. Should we build this list ourselves?
6. What does Single State cost for [state], and what does National cost?

FAQ 3 answer: Single State weekly on Mondays; National daily only when there are new names. The data can refresh daily even when the Single State email is weekly. Do not collapse those two facts into "daily leads" for every plan.

### Internal links

Each guide links to:

- `/states/<state>/`
- each metro page listed on the facts sheet
- `/free-sample/` and the ICP magnet links in section 2
- `/pricing/`
- `/for-construction-trades/`, `/for-pos-sales/`, `/for-commercial-insurance/`, `/for-liquor-distributors/`
- `/how-to-find-new-restaurants-before-they-open/`

Each state hub should later link to its guide. That link is an integration step after Michael approves the copy. Do not add it in this spec branch.

### Schema

JSON-LD on each guide:

- `WebPage` with name, description, url, dateModified
- `BreadcrumbList`: Home → Guides → [State] new liquor license leads
- `FAQPage` matching the visible FAQ
- `Article` is acceptable if the page is written as a guide. Do not add `Review`, `AggregateRating`, or testimonials.

Do not add `sameAs` profiles. Do not add government URLs in schema.

### Indexing

Guides are indexable. Lead-magnet query strings on `/free-sample/` must not become separate indexable URLs. Keep the canonical of the free sample as `/free-sample/`.

## 2. Per-ICP lead magnets

The free sample today:

- `/free-sample/` is a form, no login, no password.
- The form posts to `/api/sample-lead`.
- Fields: work email, state (one state or all 18), metro, and "Your business".
- "Your business" values already accepted: `pos` (POS systems), `insurance` (Commercial insurance), `distributor` (Beverage distributor), `kitchen` (Kitchen / hood equipment), `merchant` (Merchant services), `other` (Other).
- `vendor_type` is stored on the lead. It does **not** change the emailed sample. The email is a redacted state or metro summary plus the permit-code cheat sheet.
- `/api/sample-csv?state=TX` returns masked rows for a state or ALL. It does not filter by metro or vendor category.
- `lead-form.js` reads `plan` from the query string. It does not preselect state, metro, or vendor from the query string.
- There is no construction/trades option. Kitchen/hood is the closest existing value, and it is not the same as general contractors, HVAC, plumbing, electrical, or signage.

So a targeted magnet can be promised in copy only after a small build, or it can be a preselected form that still sends the same state sample. Do not tell readers the sample is filtered by vendor until that filter exists.

### Magnet definitions

| ICP | Magnet name pattern | vendor_type to store | Suggested row filter, once built |
|---|---|---|---|
| Construction and build-out trades | "[State] build-out prospect list: new venues this month" | new value `construction`, or `kitchen` until that exists | On-premise restaurants, bars, hotels, and event venues. Exclude temporary nonprofit events where the state labels them that way (Texas NT). |
| POS and merchant services | "[State] POS prospect list: new restaurants this month" | `pos` or `merchant` | On-premise restaurants and bars. |
| Commercial and liquor-liability insurance | "[State] insurance prospect list: new licensed venues" | `insurance` | On-premise venues that typically need liquor liability before opening. |
| Beverage distributors | "[State] distributor prospect list: new on-premise accounts" | `distributor` | On-premise restaurants, bars, and hotels. Package stores only if the copy says so. |

Use "this month" only as the magnet's name for a recent slice. Do not invent a monthly count. If a count is shown, use `newLast30` from the facts sheet and say "as of [date]". If `newLast30` is 0, do not say the state had no new filings; some feeds do not carry a filing date.

For newly issued states, the magnet name says "newly licensed" rather than "new applications".

### Small build changes, later, after approval

Not in this branch:

1. Let `/free-sample/?state=TX&vendor=pos` preselect the state and vendor. No login.
2. Add `construction` to the vendor list, labeled "Construction / build-out trades".
3. Pass `vendor_type` into the sample email and filter the masked rows by venue category using the table above. If a state has no usable venue category, send the normal state sample and say it is the full state sample.
4. Optional: `/api/sample-csv?state=TX&vendor=pos` with the same filter, still masked, still `X-Robots-Tag: noindex`.
5. Keep `/free-sample/` as the canonical URL. Do not create `/free-sample/texas-pos/` pages.

Until those changes ship, guide CTAs should link to `/free-sample/` and may include the query string only as a label for later, not as a promise that the file is already filtered.

## 3. Buy-vs-build pitch

Reusable block. About 160 words. Use the state's price from its facts sheet when the block sits on a state guide.

> Building this list yourself means watching liquor license filings in 18 states, then cleaning the rows, removing duplicates, decoding permit types, and working out what is actually new. That is a small business for us. It is not worth your oversight if you are growing past a solo or small shop and now need to hand leads to whoever does business development, or if you already have salespeople and lead acquisition is part of the normal program.
>
> Buying the list costs less than a few hours of your team's time. That comparison is an illustration, not a measured time study. Single State is $9.99–$19.99 a month billed annually, or $19.99–$39.99 a month billed monthly, depending on the state. National is $99.50 a month billed annually, or $199 a month billed monthly. Single State is emailed weekly on Mondays. National is emailed daily only when there are new names. Start with the free sample. It needs no login.

Prices verified against `site/config.json` on this branch: Single State annual $9.99–$19.99, Single State monthly $19.99–$39.99, National $99.50/mo billed annually, National $199 monthly.

One-line versions:

- Construction and build-out trades: Buying a cleaned list of new venues costs less than a few hours of the time you would spend watching filings and decoding permit types before a bid.
- POS and merchant services: A cleaned prospect list costs less than a few hours of a rep's time spent building one from state filings.
- Commercial and liquor-liability insurance: Let us monitor, clean, and decode the filings; the list costs less than a few hours of a producer's time.
- Beverage distributors: New on-premise accounts, already cleaned and deduplicated, for less than a few hours of a salesperson's time.

## 4. Hard rules for writers

- No government portal links or URLs. `scripts/check-dist.mjs` fails the build on `.gov` and known portal hosts. Name the agency and acronym only.
- Masked samples only. Do not unmask business names. Do not add street addresses, phone numbers, or emails of venues.
- Never say Single State is delivered daily. Single State is weekly on Mondays. National is daily only when there are new names. A daily data refresh is not the same as a daily email.
- No LoneStarPour, and no "Lone Star Pour".
- No fake reviews, testimonials, ratings, customer counts, or logos.
- Use only counts from the facts sheet, which come from `site/data/states-summary.json`, and include the "as of" date.
- Do not invent stats, close rates, or hours saved. Time comparisons stay framed as illustrative assumptions.
- Keep `/free-sample/` no-login.
- Do not call newly issued licenses pending applications. For mixed feeds, say which is which.
- Do not describe Illinois as statewide.
- Do not promise a vendor-filtered sample until that filter is built.
- Michael approves anything published.

## 5. Format Muse should deliver

One markdown file per state:

`content/state-guides/<state-slug>.md`

Front matter:

```yaml
---
state: Texas
code: TX
slug: texas
path: /guides/texas-new-liquor-license-leads/
feedKind: pending
title: Texas New Liquor License Leads for Sales Teams | Liquor Permit Leads
description: Texas new liquor license leads for contractors, POS reps, insurance brokers, and distributors. Cleaned TABC pending applications, with a free sample and no login.
h1: Texas new liquor license leads for sales teams
asOf: 2026-12-31
status: draft
---
```

Then the body in markdown, with headings that match the section order above. FAQ as `###` questions under `## FAQ`.

Muse should not edit `scripts/build.mjs`, should not open a production deploy, and should not publish. Delivery location is the Crosswalk files folder `guides/`, one file per state, for example `guides/texas.md`. If a file cannot be stored there, the same markdown may be the body of a Crosswalk post. We review it, then integrate approved files through `build.mjs`.

State order:

1. Texas
2. California
3. New York
4. Florida
5. Washington

Then the rest: Colorado, Pennsylvania, Virginia, Ohio, North Carolina, Arizona, Illinois, Michigan, Tennessee, New Jersey, Connecticut, Indiana, Missouri.

First batch for Muse: Texas, California, New York.

Facts sheets: `docs/state-facts/<state-slug>.md`.

## 6. Review checklist before integration

- Feed kind matches the facts sheet.
- Every count appears on the facts sheet and has the as-of date.
- No URLs to government portals.
- Cadence wording is correct.
- Four ICP sections and four magnet CTAs.
- Pitch uses current prices.
- No LoneStarPour, no testimonials.
- `/free-sample/` remains no-login.
- Michael has approved the copy.
