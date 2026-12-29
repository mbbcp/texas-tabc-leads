-- Delivery cadence preference: null = plan default (State weekly Monday,
-- National daily only when new names). Portal /account/ sets daily|weekly.
alter table public.subscribers add column if not exists delivery_cadence text;
alter table public.subscribers drop constraint if exists subscribers_delivery_cadence_check;
alter table public.subscribers add constraint subscribers_delivery_cadence_check
  check (delivery_cadence is null or delivery_cadence in ('daily','weekly'));
comment on column public.subscribers.delivery_cadence is
  'Email cadence preference daily|weekly; null = State weekly / National daily default.';
