-- Billing interval + full-library access (2026-12-24 pricing restructure).
-- Monthly subscribers receive new adds + trailing 30 days; annual (paid
-- upfront) subscribers and one-time library buyers receive the full active
-- library. Parent applies this migration; webhook/delivery fall back
-- gracefully until the columns exist.
alter table public.subscribers
  add column if not exists billing_interval text not null default 'monthly';
alter table public.subscribers
  drop constraint if exists subscribers_billing_interval_check;
alter table public.subscribers
  add constraint subscribers_billing_interval_check
  check (billing_interval in ('monthly', 'annual'));

alter table public.subscribers
  add column if not exists library_access boolean not null default false;
alter table public.subscribers
  add column if not exists library_purchased_at timestamptz;

comment on column public.subscribers.billing_interval is
  'monthly = new adds + trailing 30 days; annual = paid upfront, full library included.';
comment on column public.subscribers.library_access is
  'True for annual subscribers and one-time full-library buyers.';
comment on column public.subscribers.library_purchased_at is
  'When the one-time full-library add-on was purchased (null for annual-included).';

create index if not exists subscribers_billing_library_idx
  on public.subscribers (billing_interval, library_access);
