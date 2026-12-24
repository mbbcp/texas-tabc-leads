# Pricing, library, and accumulation model (2026-12-24)

## Plans

Two plans (Single State, National), two billing intervals, limited-time
launch pricing (early supporter deal; could change at any time, will
increase after launch; no end date promised).

| Plan | Monthly | Annual (paid upfront) |
| --- | --- | --- |
| Single State | $119/mo (20% launch discount) | $99/mo billed $1,188/yr (33% launch discount) |
| National | $399/mo (50% launch discount) | $199/mo billed $2,388/yr (75% launch discount) |

- **Monthly** = alerts product: daily CSV of new adds + trailing 30 days
  (by first-seen date, `data/seen-ids.json`). No historical library.
  **Rolling never-empty monthly file** (Michael, 2026-12-24): every monthly
  file covers at least the most recent month — first file and every later
  file, not just the welcome file. Undated feeds (CA/VA/PA/CT/MI) can
  make the trailing-30 window ~0 (backfill counts as library), so when a
  monthly file's window is empty or implausibly small (<10% of a typical
  month, or <25 records and <50% of typical), it is seeded with the most
  recent records up to a typical month's volume — `newLast30` where
  observed, else total/12 capped at 1,000, minimum 50 (CA: 5,599/12 = 467
  records). Seeded rows keep their real status/date; undated records sort
  by source date, then first-seen, then record ID as a recency proxy.
  Healthy windows are never seeded. Annual/library
  files are the full queue and never windowed (WA/MO included, where the
  library-outside-window count is 0 but the queue itself is 145/225).
  Logic: `selectWindowedRows()` in `scripts/lib/subscriber-csv.mjs`, wired
  via `seedWindow` for every non-library file in `scripts/deliver-subscribers.mjs`
  (and the TX immediate welcome in `functions/api/stripe-webhook.ts`).
  Tests: `node scripts/test-never-empty.mjs`.
  **Cadence honesty**: delivery email is daily, but FL/MI gain new records
  weekly, NJ/CO monthly, and undated CA/VA/PA/CT/MI effectively report the
  most recent month. State/metro pages say so (`CADENCE_NOTE` in
  `scripts/build.mjs`); no daily-new-leads claim where the feed isn't daily.
- **Annual** = full library included: entire active queue + newly issued
  licenses in every daily file, plus new adds as they file.
- **One-time full-library add-on** (monthly checkout optional item):
  $149 Single State / $297 National (~2¢/lead nationally). Full queue in
  the first file; thereafter back to the trailing-30-day window.
- **Contact Enrichment**: +$50/mo state / +$100/mo national on monthly;
  +$600/yr state / +$1,200/yr national on annual.

Rationale: the existing queue is the library. Giving it away for one
month's rent invites scrape-and-disappear; annual framing makes the
library a reward for commitment, and the one-time fee catches buyers who
want the backfile without annual commitment. The pricing FAQ says this
plainly.

## Breakout shown to buyers

Hero and pricing cards show total records tracked (pending + newly
issued) broken out into current-month new leads (first seen in the last
30 days, with % of total) vs the historical library remainder (with %).
Computed dynamically in `scripts/build.mjs` from
`site/data/states-summary.json`; never hardcoded.

## Backend

- Stripe price classification: `functions/_lib/shared.ts` `PLAN_PRICES`,
  `LIBRARY_PRICE_IDS`, `ENRICHMENT_PRICE_IDS` (incl. annual enrichment),
  `classifyItems()`.
- Webhook sets `subscribers.billing_interval` and `library_access`
  (annual or library purchase) + `library_purchased_at`. Migration:
  `supabase/migrations/20261224_billing_library.sql` (parent applies;
  code falls back gracefully until then).
- Delivery (`scripts/deliver-subscribers.mjs`): full library for annual
  subscribers and for a library buyer's first (welcome) file; trailing
  30 days otherwise. Windowing lives in
  `scripts/lib/subscriber-csv.mjs` (`windowDays` option, First Seen
  column). Undated backfill records count as library, not current month.

## Silent accumulation

`scripts/archive-snapshot.mjs` copies `private/states/*.json` to
`private/archive/YYYY-MM-DD/` on every sync, so history accumulates for a
future 6-12 month library product and a possible portal/analytics
premium tier (lead history, management tools — mentioned on the pricing
FAQ as coming later, no date promised).

Open: CI persistence. GitHub Actions workspaces are ephemeral, so the
archive (like `data/seen-ids.json` commits and the MI snapshot) needs an
artifact upload or durable storage sync to survive between runs.

## New-leads-per-month average: 30d now, 90d/180d later

Headline "~X new leads/mo*" figures (pricing cards, detail strip, FAQs,
llms) currently use the last 30 days of first-seen filings, footnoted as a
recent average that can vary significantly. A 90/180-day average is NOT
computable consistently yet (checked 2026-12-24):

- First-seen tracking started 2026-12-23; archive snapshots 2026-12-24.
  No observed 90-day history exists.
- Filing/issue dates on dated feeds cannot substitute: the current queue
  is survivors only. Pending records that already issued/dropped off are
  gone (TX: 545 dated in last 30d but only 693 in last 90d, implying
  231/mo vs ~569 recent — severe understatement), and newly-issued feeds
  are capped at a 90-day window by construction (FL/TN/NJ/IL), so a
  180-day divisor mechanically halves them.
- Undated states (CA, VA, PA, CT, MI — 8,655 records, ~50% of the queue)
  publish no filing dates, so any date-based national average silently
  excludes half the coverage while the 30-day first-seen figure at least
  labels itself a floor.

Plan: switch the headline average to trailing 90 days once first-seen
history reaches 90 days (~2027-03-23), then trailing 180 days
(~2027-06-21), updating the footnote wording at each switch. Prerequisite:
seen-ids/archive persistence in CI (above) — without it the history never
accumulates and the switch dates slip.


## Restructure 2026-12-24 (Michael)
Monthly = last month + current month (~60d window, rolling never-empty seed = 2 months). Annual = last year + next year (full queue day one + 12mo adds; historical library accumulates). Same prices. Full library (last year) one-time tick-box retained on monthly. National CPL: annual year-one 2388/(17161+2115*12)=5.6c; monthly first file 399/4230=9.4c.

Pricing v2 (2026-12-24): Monthly Single State $19.99-$39.99 by state
(CA 39.99, NY 34.99, VA/OH/FL 29.99, TX/PA 24.99, rest 19.99), National
$199/mo. Annual upfront half: State $9.99-$19.99/mo billed yearly, National
$99.50/mo billed $1,194/yr (Save 50% badge honest). Enrichment +$19.99/mo
state / +$100/mo national; annual +$119.88/yr / +$600/yr. Library one-time
$49-$99 state / $149 national. CPL: National annual year one
1194/(17161+2115*12)=2.8c; monthly first file 199/4230=4.7c; vs $70-150
elsewhere = 1,500-5,000x. Copy: pre-vetted highly targeted, budget +
willingness to spend, opening next 1-9 months; launch pricing will increase.


## Location dedupe (2026-12-24)

Counts/delivery are one row per location: normalized address+city+state, secondary/subordinate permits (TX FB/LH, Sunday, takeout/delivery, storage, tasting, endorsements) merged into the primary row (`Also Filed / Secondary Permits` column); different operations (dissimilar names) or suites at one address stay separate. Raw applications remain in private JSON + historical library. 2026-12-24: 17,161 applications -> 16,246 venues; new/mo 2,115 -> 1,823; National CPL annual 1194/(16246+1823*12)=3.1c, monthly 199/3646=5.5c. Dedupe runs upstream of states-summary, so landing/CPL/schema/llms/Stripe descriptions all use deduped venues.
