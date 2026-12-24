-- First-seen tracking + daily counts in Supabase (2026-12-24).
-- Why: data/seen-ids.json is not committed by the daily GitHub workflow
-- (and workflow files cannot be pushed via the GitHub integration), so
-- first-seen history reset every CI run: new-lead counts for undated
-- feeds (CA/VA/PA/CT/MI) stayed understated and 90/180-day averages
-- could never accumulate. Supabase is now the durable store; the JSON
-- file remains a local cache/fallback. Hashes only, no PII.
-- state is nullable: rows seeded from the legacy seen-ids.json whose
-- record no longer appears in any state feed cannot be attributed.
create table if not exists public.lead_first_seen (
  record_hash text primary key,
  state text,
  first_seen date not null,
  source text not null check (source in ('date', 'backfill', 'observed')),
  updated_at timestamptz not null default now()
);
create index if not exists lead_first_seen_state_first_seen_idx
  on public.lead_first_seen (state, first_seen);

-- One row per state per day: enables trailing 90/180-day new-lead
-- averages once enough history accumulates.
create table if not exists public.lead_daily_counts (
  date date not null,
  state text not null,
  pending integer not null default 0,
  issued integer not null default 0,
  new_last30 integer not null default 0,
  total integer not null default 0,
  primary key (date, state)
);

alter table public.lead_first_seen enable row level security;
alter table public.lead_daily_counts enable row level security;
-- Service-role only. RLS alone does not grant access; issue GRANTs too.
revoke all on public.lead_first_seen from anon, authenticated;
revoke all on public.lead_daily_counts from anon, authenticated;
grant select, insert, update on public.lead_first_seen to service_role;
grant select, insert, update on public.lead_daily_counts to service_role;

comment on table public.lead_first_seen is
  'Hashed record id -> first seen date. source: date=filing date, backfill=present when tracking started (excluded from new counts), observed=first appeared in a daily snapshot.';
comment on table public.lead_daily_counts is
  'Daily per-state counts from the sync; basis for 90/180-day averages.';
