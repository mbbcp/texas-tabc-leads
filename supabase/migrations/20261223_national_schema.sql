-- National-product schema hardening (apply in Supabase SQL editor).
-- 1) state_code: stop hardcoding the 10 live states in a check constraint;
--    any 2-letter state or ALL is valid, app code decides what is live.
alter table public.subscribers drop constraint if exists subscribers_state_code_check;
alter table public.subscribers add constraint subscribers_state_code_check
  check (state_code is null or state_code = 'ALL' or state_code ~ '^[A-Z]{2}$');
-- 2) deliveries: record coverage explicitly instead of overloading metro.
alter table public.deliveries add column if not exists coverage text;
alter table public.deliveries add column if not exists row_count_new integer;
-- 3) sample_leads: index the ICP dimensions used for follow-up.
create index if not exists sample_leads_state_vendor_idx on public.sample_leads (state, vendor_type, created_at desc);
