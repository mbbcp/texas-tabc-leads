-- Two-plan model: Single State ($99/mo, plan='state') and National ($199/mo, plan='national').
-- Legacy values 'metro' and 'statewide' remain allowed for backward compatibility.
alter table public.subscribers drop constraint if exists subscribers_plan_check;
alter table public.subscribers add constraint subscribers_plan_check
  check (plan in ('metro', 'statewide', 'state', 'national'));

alter table public.subscribers add column if not exists state_code text default 'TX';
alter table public.subscribers drop constraint if exists subscribers_state_code_check;
alter table public.subscribers add constraint subscribers_state_code_check
  check (state_code is null or state_code in ('CA', 'NY', 'VA', 'TX', 'PA', 'CT', 'IN', 'WA', 'CO', 'MO', 'ALL'));

comment on column public.subscribers.state_code is 'Two-letter state for Single State subscribers; ALL for National.';
create index if not exists subscribers_state_code_idx on public.subscribers (state_code);
