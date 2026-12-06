-- Account-scoped journal reset and MT5 history cutoff.
-- Run once in Supabase SQL Editor before using the website Reset action.

alter table public.mt5_connections
  add column if not exists sync_start_at timestamptz;

-- Existing connections remain unrestricted until the user explicitly resets them.
create index if not exists mt5_connections_user_account_active_idx
  on public.mt5_connections (user_id, account_type, active);
