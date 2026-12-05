-- Enforce one active MT5 account per EDGEZELLA user.
-- An active DEMO connection blocks REAL, and vice versa.
create unique index if not exists mt5_connections_one_active_per_user
  on public.mt5_connections(user_id)
  where active = true;
