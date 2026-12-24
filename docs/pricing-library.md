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
