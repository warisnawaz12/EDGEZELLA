-- EDGEZELLA account-scoped monthly performance archives
-- Run once in Supabase SQL Editor. Safe additive migration: existing trades are preserved.

alter table public.trades
  add column if not exists account_type text,
  add column if not exists connection_id uuid;

create index if not exists trades_user_account_date_idx
  on public.trades (user_id, account_type, date);

create index if not exists trades_connection_id_idx
  on public.trades (connection_id);

create table if not exists public.trade_monthly_archives (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_type text not null check (account_type in ('DEMO', 'REAL')),
  month_start date not null,
  month_label text not null,
  trade_count integer not null default 0,
  summary jsonb not null default '{}'::jsonb,
  trades jsonb not null default '[]'::jsonb,
  finalized boolean not null default false,
  finalized_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, account_type, month_start)
);

create index if not exists trade_monthly_archives_user_month_idx
  on public.trade_monthly_archives (user_id, month_start desc);

alter table public.trade_monthly_archives enable row level security;

drop policy if exists "Users can view own monthly archives" on public.trade_monthly_archives;
create policy "Users can view own monthly archives"
  on public.trade_monthly_archives for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert own monthly archives" on public.trade_monthly_archives;
create policy "Users can insert own monthly archives"
  on public.trade_monthly_archives for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update own monthly archives" on public.trade_monthly_archives;
create policy "Users can update own monthly archives"
  on public.trade_monthly_archives for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete own monthly archives" on public.trade_monthly_archives;
create policy "Users can delete own monthly archives"
  on public.trade_monthly_archives for delete
  using (auth.uid() = user_id);
