-- Liquor Permit Leads: subscriber + delivery tables.
-- Run in Supabase: SQL Editor -> New query -> paste -> Run.
-- RLS is enabled with NO policies, so only the service role key (used server-side
-- by the Stripe webhook and the daily GitHub Action) can read or write these tables.

create extension if not exists "pgcrypto";

create table if not exists public.subscribers (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  plan text not null check (plan in ('metro', 'statewide', 'state', 'national')), -- 'state' = Single State, 'national' = National; 'metro'/'statewide' are legacy
  metro text not null default 'statewide'
    check (metro in ('houston', 'dallas', 'austin', 'san-antonio', 'fort-worth', 'statewide')),
  state_code text default 'TX'
    check (state_code is null or state_code in ('CA', 'NY', 'VA', 'TX', 'PA', 'CT', 'IN', 'WA', 'CO', 'MO', 'ALL')),
  stripe_customer_id text,
  stripe_subscription_id text unique,
  stripe_checkout_session_id text,
  status text not null default 'active'
    check (status in ('active', 'pending_payment', 'past_due', 'canceled')),
  current_period_end timestamptz,
  welcome_sent_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists subscribers_email_idx on public.subscribers (email);
create index if not exists subscribers_customer_idx on public.subscribers (stripe_customer_id);
create index if not exists subscribers_status_idx on public.subscribers (status);

create table if not exists public.deliveries (
  id uuid primary key default gen_random_uuid(),
  subscriber_id uuid references public.subscribers (id) on delete set null,
  email text not null,
  kind text not null check (kind in ('welcome', 'daily', 'manual')),
  metro text,
  row_count integer,
  status text not null check (status in ('sent', 'failed', 'skipped')),
  provider_id text,
  error text,
  created_at timestamptz not null default now()
);

create index if not exists deliveries_subscriber_idx on public.deliveries (subscriber_id, created_at desc);

alter table public.subscribers enable row level security;
alter table public.deliveries enable row level security;

-- Defense in depth: revoke API access from anonymous and logged-in client roles.
revoke all on public.subscribers from anon, authenticated;
revoke all on public.deliveries from anon, authenticated;


-- Free lead-magnet requests from /free-sample/ and the state/metro lead forms.
create table if not exists public.sample_leads (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  state text not null,
  metro text not null default 'statewide',
  vendor_type text,
  source_page text,
  created_at timestamptz not null default now()
);

create index if not exists sample_leads_created_idx on public.sample_leads (created_at desc);
create index if not exists sample_leads_email_idx on public.sample_leads (email);

alter table public.sample_leads enable row level security;
revoke all on public.sample_leads from anon, authenticated;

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


