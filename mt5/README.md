# EDGEZELLA PRO — Exness MT5 Auto Sync

This integration is added on the `mt5-integration` branch. It does not change `main`.

## What it does

- Adds a signed-in EDGEZELLA control to create a one-time MT5 connection token.
- Binds that token to the signed-in Supabase user and selected DEMO/REAL account type.
- Uses a Supabase Edge Function with the service-role key kept server-side.
- Adds an MT5 Expert Advisor that scans recent closed deals and uploads them.
- Uses MT5 deal ticket as a stable external ID so repeated scans update the same journal row instead of creating duplicates.
- Stores account type, login, position ID, volume, commission, swap, profit, close time, and comment.

## Deployment — do not skip the order

1. Confirm a fresh Supabase backup exists.
2. Review and apply `supabase/migrations/202612050001_mt5_sync.sql` in the Supabase SQL Editor.
3. Install Supabase CLI and authenticate:
   ```bash
   npm install -g supabase
   supabase login
   supabase link --project-ref pamiwnbmkwkpcklyavqs
   supabase functions deploy mt5-sync
   ```
   The function uses the standard Supabase runtime environment variables. The service-role key is never placed in browser code or in the EA.
4. Deploy the `mt5-integration` branch to a Vercel Preview first. Verify that the normal sign-in, manual trade add, cloud sync, and existing pages still work.
5. Sign in to the Preview. Open the existing Cloud Auth modal, choose DEMO, and click **Create MT5 Connection**. Copy the one-time token immediately; it is not stored in readable form and cannot be displayed again.
6. In MetaEditor, open `mt5/EDGEZELLA_MT5_Sync.mq5`, compile it, attach it to an Exness MT5 chart, and set the token in EA inputs.
7. In MT5, open Tools → Options → Expert Advisors and allow WebRequest for:
   `https://pamiwnbmkwkpcklyavqs.supabase.co`
8. Test only with a DEMO account. Check that the correct trade, symbol, direction, entry/exit, account type and P&L appear once in EDGEZELLA. Check a repeated scan does not duplicate it.
9. Only after successful DEMO verification should you repeat the connection process for REAL. Generate a separate REAL token and attach it only to the matching REAL account.

## Important limitations of this first integration

- Each MT5 closing deal is recorded separately. Partial closes therefore appear as separate rows; they are not yet consolidated into one position-level trade.
- P&L uses the closing deal's profit + closing commission + closing swap. Some brokers book entry-side commission separately, so journal net P&L may differ from the final account history. Verify against Exness before relying on it.
- Entry price is taken from the first matching opening deal; scale-ins are not volume-weighted yet.
- MT5 broker server timestamps are sent as local-naive timestamps. Timezone normalization should be verified against the account's history before using close-time analytics.
- The EA rescans the configured recent history window every 30 seconds. Server-side unique upsert prevents duplicates, but this is not yet an optimized incremental cursor.
- The selected DEMO/REAL mode is checked against MT5's reported account mode. The first successful trade also associates the connection with its MT5 login.
- R-multiple is not calculated automatically because the initial stop-loss and account-currency conversion are not included yet.

## Security notes

- Never put a Supabase service-role key in `index.html`, Vercel client variables, or the EA.
- Treat the generated `ezmt5_...` token like a password. Revoke the matching row in `public.mt5_connections` if it is exposed.
- Do not run the EA on a REAL account until DEMO testing has passed.
