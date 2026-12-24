# Historical library (accumulating, never delete)

Michael, 2026-12-24: store a rolling, accumulating library with enriched
contacts added as records arrive, so over years we hold the largest
historical library of venue openings — decision-maker contacts retain
value 3–10 years out (renovations, rebrands, second locations, vendor
switching), even though the headline pitch is pre-opening timing.

## Where it lives
- `lead_records` (Supabase): every record ever seen, keyed by
  `record_hash` (sha256(state:id) first 24 hex, same as first-seen).
  Harmonized fields + venue_category/status_stage/event_type,
  first_seen/last_seen, status_history (appended on change), raw jsonb.
- `enrichment_cache` (Supabase): enriched contacts keyed by record_hash;
  joins lead_records for a contact-bearing historical library.
- `lead_first_seen` / `lead_daily_counts`: timing + averages.

Private JSON and archive snapshots are gitignored/ephemeral in CI and
are NOT the library — Supabase is.

## Accumulation path
Daily: sync-states (when env present) and deliver-subscribers (CI step
with Supabase secrets) call persist-lead-library: upsert all current
records (batched REST, non-fatal), update last_seen/status, append
status_history on change. Records that drop off a feed are never
deleted — last_seen simply stops advancing. Enrichment cache merges
both ways (local file pushed up, remote merged into delivery/queue),
so contacts accumulate permanently.

## Retention & privacy
Retention: indefinite / never delete (that's the asset). Contacts are
public business contacts only (owner/operator names, business phone/
email from public filings and business sources) — no private personal
data. RLS on, anon/authenticated revoked, service_role only.

## Enrichment model unchanged
No verifier/enrichment spend before first enriched order; on-demand
enrichment writes into enrichment_cache and is reused forever after,
including for historical-library products.

## Future product options
- Historical contact library (3–10yr openings with decision-makers),
  one-time or add-on, by state/metro/category.
- Re-opening / ownership-change alerts from status_history.
- Premium portal: lead history, analytics, territory management.
- Lookalike/expansion targeting (operators who opened once, opening again).
