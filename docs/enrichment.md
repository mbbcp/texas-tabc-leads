# Contact Enrichment add-on

Two plans, one optional add-on (Stripe `optional_items` checkbox at checkout):

- Single State $99/mo, **+ Contact Enrichment $50/mo = $149/mo**
- National $199/mo, **+ Contact Enrichment $100/mo = $299/mo**

Enriched subscribers get six extra CSV columns on every new lead: Best Contact
(name), Contact Role, Contact Phone, Contact Email, Contact Confidence,
Contact Evidence. That is the whole deliverable — a name, a number, and/or an
email, with how sure we are and why. No opener or suggested-channel columns.
Non-enriched files are unchanged.

The enriched free sample (`/api/sample-csv?state=TX&enriched=1`) populates those
columns on every row with illustrative example contacts (fictional names,
(555) numbers, `@venue.example.com` emails; some rows phone-only or email-only,
as in real files) so prospects see a consistent file. Sample contacts are
format examples only; real enriched files carry researched contacts.

## How a subscriber becomes enriched

1. Stripe checkout shows the enrichment optional item; the buyer ticks it or not.
2. `functions/api/stripe-webhook.ts` reads checkout line items and sets
   `subscribers.enriched` (detection in `functions/_lib/shared.ts`:
   `ENRICHMENT_PRICE_IDS`, else price/product metadata `enrichment=true`,
   else $50/$100 amount + product name containing "Enrichment").
3. `customer.subscription.updated` recomputes the flag from current items, so
   removing the add-on in Stripe turns enrichment off on the next delivery.
4. `scripts/deliver-subscribers.mjs` passes `enriched` to
   `buildSubscriberCsv`, which joins `private/enrichment-cache.json` by record
   hash (`sha256(state:id)` first 24 hex, same key as `data/seen-ids.json`).

Apply `supabase/migrations/20261223_enrichment.sql` before selling the add-on
(webhook/delivery degrade gracefully until then: flag is dropped, standard CSV).

## Operating model: pre-enrich trailing window (Michael, 2026-12-24)

Enrich the deduped last+current-month window BEFORE sending — not real-time
blank-fill. `node scripts/enrichment-window-queue.mjs` builds per-state
worklists (`private/enrichment-window/<ST>.json`) mirroring the exact monthly
file (60d, seeded 2mo undated). Daily new adds are enriched before next
delivery; cache accumulates permanently into the historical library. A state
is test-ready at >=90% of window attempted. No paid email verifier yet;
public sources only, honest misses recorded with empty contacts.

## Superseded: on-demand, no pre-spend

Enrichment is filled **on-demand when the first enriched order lands** — not
pre-built or pre-paid before there is a paying enriched subscriber. The
workflow runs in minutes at that point:

1. Research the best-known decision-maker per new lead (public sources below):
   name, role, phone and/or email, confidence, evidence.
2. Run the collected emails through a **bulk email verifier** integration
   (paid per check, only once an order justifies it — no out-of-pocket spend
   before the first enriched order) and record the result per contact as
   `email_verified` (true/false) in the cache.
3. Verified status surfaces to the subscriber in the CSV: "Email verified
   deliverable." (or "Email not verified.") is appended to Contact Evidence,
   and confidence reflects it.
4. Cache results as below, so later enriched subscribers in the same coverage
   reuse them; subsequent days only enrich genuinely new leads.

No verifier purchase or integration is built yet — this is the documented
workflow to execute when the first enriched order arrives.

## Daily bot workflow

1. After the daily sync, build the worklist:
   `node scripts/enrichment-queue.mjs` (defaults: first seen in last 2 days,
   cap 200; `--days` / `--cap` to tune). Output: `private/enrichment-queue.json`,
   prioritized hotel/restaurant/bar/grocery/liquor/event venues first,
   already-cached records excluded.
2. A scheduled Muse bot takes queue entries (batch ~25/run) and researches
   public sources only: the filing itself, state entity registry, related
   health/building permits, business website/socials, press, job posts
   (GM/chef hiring). Business contacts from public records only — no private
   personal data. Honest misses are recorded, not padded.
3. The bot merges results into `private/enrichment-cache.json` keyed by
   `record_hash`:

   ```json
   {
     "<record_hash>": {
       "state": "TX", "entity_name": "Example LLC", "confidence": "high",
       "sources": ["https://…"], "enriched_at": "2026-12-24T00:00:00Z", "model": "…",
       "contacts": [{ "name": "Jane Doe", "role": "Owner",
                      "phone": "(555) 555-0100", "email": "jane.doe@venue.example.com",
                      "email_verified": true, "confidence": "high",
                      "evidence": "Named as managing member in entity registry https://…" }]
     }
   }
   ```

   A miss is `"contacts": []` with `confidence: "none"` so it is not re-queued.
   Contact fields: `name`, `role`, `phone`, `email`, `email_verified`
   (bulk-verifier result; omit until verification has run), `confidence`,
   `evidence`. Phone and/or email — whichever is found; blank if neither.
4. Next delivery run picks the cache up automatically. Cache is shared across
   subscribers — enrich once, serve every enriched buyer in that state.
5. Optionally mirror cache rows into the Supabase `enrichment_cache` table
   (same fields) for durability across CI runs; the JSON file is the delivery
   source of truth today, so the daily workflow must persist it like
   `data/seen-ids.json` (private data — never commit it to the public repo;
   store as a CI artifact/secret or in Supabase and hydrate before delivery).

## Secondary enrichment pass (2026-12-24)

First pass often lands a name before the venue has a website. Those rows are
not finished — they are scheduled. `node scripts/enrichment-secondary-flags.mjs`
(idempotent, run after every cache merge) buckets every cache row and flags:

- `named_domain` — named contact with an email/domain. Done.
- `named_no_domain` — named decision-maker, no domain yet. **Secondary due.**
- `phone_only` — business phone, no name. Lower priority; revisit only if
  high-value venue.
- `miss` — no contact found. **Secondary due** (venue may surface later).

Flags: `enrichment_bucket`, `secondary_priority` (high = named + hotel/
restaurant/bar/grocery/liquor/event venue), `secondary_pass_count`,
`secondary_pass_due` = first_seen +30d (pass 1), +60d (pass 2), +90d (pass 3,
high-value only), `secondary_status` (due_scheduled / exhausted / not_needed).

Secondary pass workflow per due row:
1. Domain discovery: business website, socials (Instagram/Facebook), Google
   listing, job posts, press — a domain must be evidenced as the business's
   own (no gmail/yahoo, no franchisor domain for a franchisee).
2. With name + strict domain, validate top-3 conventions sequentially with
   Reoon **power** mode: `firstname@` → `firstname.lastname@` → `flastname@`,
   stop at first safe/deliverable. Catch-all is NOT verified; guessed emails
   on catch-all domains are not kept. Only Reoon power safe counts as valid.
3. Miss rows: re-research name/phone/domain fresh (openings surface websites,
   listings, hiring posts 30–90 days after filing).
4. Increment `secondary_pass_count`, re-run flags script, merge to Supabase.

Token ROI rules:
- Batch by state/priority, high-priority named rows first; dedupe chain
  contacts (research/validate once, apply to all locations).
- Stop after 2 failed secondary passes (90d third pass only for high-value
  venues); exhausted rows stay in the historical library — a 3–10-year-old
  decision-maker contact still has value, and any later pass is cheap because
  the name/domain work is cached.
- Skip low-value repeats: convenience/secondary permits with two misses do
  not get re-researched on a schedule.
- Reoon spend only on named + strict-domain rows, max 3 checks/person,
  stop at first safe.

## Email efficiency policy (Michael, 2026-12-24)

No domain hunting in the primary pass. Validate only if a domain or published
email surfaces during normal contact research. Before any Reoon power spend,
run a quick DNS/MX gate (domain resolves + MX present); no MX = no Reoon
check. No domain = move on — the row goes to the secondary 30/60/90 pass,
which gets ONE domain search per pass (website/social/Google listing), then
top-3 Reoon power validation if a strict domain surfaces. This caps both
search tokens and Reoon spend; email is a bonus on top of name+phone, not a
reason to slow the primary pass.

## Phone-first pitch + secondary domain scope (2026-12-24)

Phone audit of the 4,963-row window cache: named 2,620 (53%), phone
2,359 (48%), email 428 (9%), Reoon-verified 148 (3%); named+phone 32%,
phone-only 16%. Phones are published business/venue numbers (venue/store
listings, official sites; ~140 HQ/corporate where no premises line exists)
— never personal cells or private direct lines, and copy must say so.
Pitch: named decision-maker on about half of venues, a callable business
phone on 40%+ (currently 48%), email as a bonus where a domain exists.

Secondary domain hunting is restricted to independent, high-value venues
(hotel/restaurant/bar/grocery/liquor/event, non-chain): chains/franchises
use the franchisor/HQ contact already cached and do not get domain
research or Reoon spend on secondary passes.

## Address quirks / mailer readiness (2026-12-25)

PA premises addresses embed ", CITY PA ZIP+4" with an empty ZIP field —
ZIP is now extracted (and the tail stripped from street address) in
harmonize/delivery and the PA fetcher. CT "LIQUOR BRAND REGISTRATION"
rows (address-field marker, supplier brand filings) are filtered as
non-venue from delivery and published counts. WA and TN feeds publish
street + city with no ZIP at all: a future mailer must fill ZIP via
vendor USPS address verification (CASS/DPV) at send time — never guess.
