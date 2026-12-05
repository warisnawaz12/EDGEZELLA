-- EDGEZELLA PRO: additive MT5 sync migration
-- Apply only after reviewing and confirming the Supabase backup.

alter table public.trades
  add column if not exists source text not null default 'manual',
  add column if not exists external_id text,
  add column if not exists account_type text,
  add column if not exists mt5_login text,
  add column if not exists mt5_position_id text,
  add column if not exists mt5_volume numeric,
  add column if not exists mt5_commission numeric,
  add column if not exists mt5_swap numeric,
  add column if not exists mt5_profit numeric,
  add column if not exists close_time timestamptz,
  add column if not exists mt5_comment text;

alter table public.trades
  add constraint trades_mt5_account_type_check
  check (account_type is null or account_type in ('DEMO','REAL'));

-- A normal UNIQUE constraint is intentional: PostgreSQL permits multiple NULL
-- external_id values, while enforcing uniqueness for actual MT5 deal IDs.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'trades_user_source_external_id_key'
      and conrelid = 'public.trades'::regclass
  ) then
    alter table public.trades
      add constraint trades_user_source_external_id_key
      unique (user_id, source, external_id);
  end if;
end $$;

create table if not exists public.mt5_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique,
  account_type text not null check (account_type in ('DEMO','REAL')),
  mt5_login text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz
);

alter table public.mt5_connections enable row level security;
revoke all on public.mt5_connections from anon, authenticated;

create index if not exists mt5_connections_user_id_idx
  on public.mt5_connections(user_id);
