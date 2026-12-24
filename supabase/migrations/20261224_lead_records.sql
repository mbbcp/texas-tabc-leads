-- Historical lead library (Michael, 2026-12-24): rolling, accumulating,
-- never-delete store of every record ever seen, with enriched contacts
-- accumulating in enrichment_cache keyed by the same record_hash.
-- Private state JSON + archive snapshots are gitignored/ephemeral in CI;
-- Supabase is the durable library. Records that drop off a feed stay.
create table if not exists public.lead_records (
  record_hash text primary key,
  state text not null,
  name text, dba text, address text, city text, county text, area text,
  permit_type text, status text,
  venue_category text, status_stage text, event_type text,
  source_date date, phone text, zip text,
  first_seen date, last_seen date not null default current_date,
  status_history jsonb not null default '[]'::jsonb,
  raw jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create index if not exists lead_records_state_last_seen_idx on public.lead_records (state, last_seen desc);
create index if not exists lead_records_state_first_seen_idx on public.lead_records (state, first_seen desc);
create index if not exists lead_records_venue_category_idx on public.lead_records (venue_category);
alter table public.lead_records enable row level security;
revoke all on public.lead_records from anon, authenticated;
grant select, insert, update on public.lead_records to service_role;
-- enrichment_cache: ensure service_role grant (RLS alone does not grant).
grant select, insert, update on public.enrichment_cache to service_role;
comment on table public.lead_records is
  'Accumulating historical library: every lead record ever seen, never deleted when it drops off a feed. status_history appends {status,seen} on change. Joins enrichment_cache on record_hash.';
