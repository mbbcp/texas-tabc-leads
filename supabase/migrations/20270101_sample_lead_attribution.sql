-- First-party source tracking for free sample requests. Existing rows remain valid.
alter table public.sample_leads
  add column if not exists referrer text,
  add column if not exists landing_page text,
  add column if not exists utm_source text,
  add column if not exists utm_medium text,
  add column if not exists utm_campaign text,
  add column if not exists utm_content text,
  add column if not exists utm_term text,
  add column if not exists pages_before integer,
  add column if not exists first_seen_at timestamptz,
  add column if not exists channel text;

notify pgrst, 'reload schema';
