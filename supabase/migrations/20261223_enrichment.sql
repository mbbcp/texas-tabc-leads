-- Contact Enrichment add-on (Stripe optional item: +$50/mo Single State, +$100/mo National).
-- Apply in Supabase SQL editor.
-- 1) subscribers: enriched flag set by the Stripe webhook from line items.
alter table public.subscribers add column if not exists enriched boolean not null default false;
-- 2) enrichment_cache: one row per enriched lead record, keyed by the same
--    first-seen hash used in data/seen-ids.json (sha256(state:id) first 24 hex).
create table if not exists public.enrichment_cache (
  record_hash text primary key,
  state text,
  entity_name text,
  contacts jsonb not null default '[]'::jsonb,
  confidence text,
  sources jsonb not null default '[]'::jsonb,
  enriched_at timestamptz not null default now(),
  model text
);
create index if not exists enrichment_cache_state_idx on public.enrichment_cache (state, enriched_at desc);
-- Service-role only: RLS on, no anon/authenticated policies.
alter table public.enrichment_cache enable row level security;
revoke all on public.enrichment_cache from anon, authenticated;
