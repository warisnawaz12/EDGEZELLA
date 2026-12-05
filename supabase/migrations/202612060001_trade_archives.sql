-- EDGEZELLA account archive storage
-- Run once in Supabase SQL Editor before using "Disconnect & Archive".

create table if not exists public.trade_archives (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  connection_id uuid unique references public.mt5_connections(id) on delete set null,
  account_type text not null check (account_type in ('DEMO', 'REAL')),
  mt5_login text,
  archived_at timestamptz not null default now(),
  trade_count integer not null default 0,
  summary jsonb not null default '{}'::jsonb,
  trades jsonb not null default '[]'::jsonb
);

create index if not exists trade_archives_user_archived_idx
  on public.trade_archives(user_id, archived_at desc);

alter table public.trade_archives enable row level security;

drop policy if exists "Users can view own trade archives" on public.trade_archives;
create policy "Users can view own trade archives"
  on public.trade_archives
  for select
  to authenticated
  using (auth.uid() = user_id);

grant select on public.trade_archives to authenticated;
grant all on public.trade_archives to service_role;
