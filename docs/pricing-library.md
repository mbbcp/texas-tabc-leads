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
  **Never-empty first file** (Michael, 2026-12-24): the first monthly file
  always covers the most recent month. Undated feeds (CA/VA/PA/CT/MI) can
  make the trailing-30 window ~0 (backfill counts as library), so when a
  first file's window is empty or implausibly small (<10% of a typical
  month, or <25 records and <50% of typical), it is seeded with the most
  recent records up to a typical month's volume — `newLast30` where
  observed, else total/12 capped at 1,000, minimum 50 (CA: 5,599/12 = 467
  records). Seeded rows keep their real status/date; undated records sort
  by source date, then first-seen, then record ID as a recency proxy.
  Subsequent daily files use the plain trailing-30 window. Annual/library
  files are the full queue and never windowed (WA/MO included, where the
  library-outside-window count is 0 but the queue itself is 145/225).
  Logic: `selectWindowedRows()` in `scripts/lib/subscriber-csv.mjs`, wired
  via `seedFirstFile` for welcome files in `scripts/deliver-subscribers.mjs`
  (and the TX immediate welcome in `functions/api/stripe-webhook.ts`).
  Tests: `node scripts/test-never-empty.mjs`.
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
