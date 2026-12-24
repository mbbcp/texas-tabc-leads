# Contact Enrichment add-on

Two plans, one optional add-on (Stripe `optional_items` checkbox at checkout):

- Single State $99/mo, **+ Contact Enrichment $50/mo = $149/mo**
- National $199/mo, **+ Contact Enrichment $100/mo = $299/mo**

Enriched subscribers get six extra CSV columns on every new lead: Best Contact,
Contact Role, Contact Confidence, Contact Evidence, Suggested Channel, Opener.
Non-enriched files are unchanged.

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
       "contacts": [{ "name": "Jane Doe", "role": "Owner", "confidence": "high",
                      "evidence": "https://…", "channel": "walk-in",
                      "opener": "Saw your TABC filing for …" }]
     }
   }
   ```

   A miss is `"contacts": []` with `confidence: "none"` so it is not re-queued.
4. Next delivery run picks the cache up automatically. Cache is shared across
   subscribers — enrich once, serve every enriched buyer in that state.
5. Optionally mirror cache rows into the Supabase `enrichment_cache` table
   (same fields) for durability across CI runs; the JSON file is the delivery
   source of truth today, so the daily workflow must persist it like
   `data/seen-ids.json` (private data — never commit it to the public repo;
   store as a CI artifact/secret or in Supabase and hydrate before delivery).
