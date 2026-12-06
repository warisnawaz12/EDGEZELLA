import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const encoder = new TextEncoder();

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const binary = Array.from(bytes, (b) => String.fromCharCode(b)).join("");
  return "ezmt5_" + btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceKey) return json({ error: "Server configuration missing" }, 500);

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }

  if (body.action === "reset_account_trades") {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return json({ error: "Sign in to EDGEZELLA first" }, 401);
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Invalid EDGEZELLA session" }, 401);

    const accountType = String(body.account_type || "").toUpperCase();
    if (!["DEMO", "REAL"].includes(accountType)) return json({ error: "Choose DEMO or REAL" }, 400);
    if (body.confirm_text !== "RESET " + accountType) return json({ error: "Reset confirmation did not match" }, 400);

    const userId = userData.user.id;
    const resetAt = new Date().toISOString();
    const { data: connection, error: connectionError } = await admin
      .from("mt5_connections")
      .select("id,account_type,mt5_login")
      .eq("user_id", userId)
      .eq("account_type", accountType)
      .eq("active", true)
      .maybeSingle();
    if (connectionError) return json({ error: "Could not verify the selected MT5 account", details: connectionError.message }, 500);

    const { data: deletedTrades, error: tradeDeleteError } = await admin
      .from("trades")
      .delete()
      .eq("user_id", userId)
      .eq("account_type", accountType)
      .select("id");
    if (tradeDeleteError) return json({ error: "Could not delete selected account trades", details: tradeDeleteError.message }, 500);

    const { error: archiveDeleteError } = await admin
      .from("trade_monthly_archives")
      .delete()
      .eq("user_id", userId)
      .eq("account_type", accountType);
    if (archiveDeleteError) return json({ error: "Trades were deleted but monthly archive cleanup failed", details: archiveDeleteError.message }, 500);

    if (connection) {
      const { error: cutoffError } = await admin
        .from("mt5_connections")
        .update({ sync_start_at: resetAt })
        .eq("id", connection.id)
        .eq("user_id", userId);
      if (cutoffError) return json({ error: "Trades were deleted but MT5 history cutoff could not be saved", details: cutoffError.message }, 500);
    }

    return json({
      ok: true,
      account_type: accountType,
      deleted_trades: (deletedTrades || []).length,
      reset_at: resetAt,
      mt5_cutoff_set: !!connection,
      message: accountType + " journal reset complete",
    });
  }

  if (body.action === "get_connection" || body.action === "create_connection") {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return json({ error: "Sign in to EDGEZELLA first" }, 401);
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Invalid EDGEZELLA session" }, 401);
    const userId = userData.user.id;

    if (body.action === "get_connection") {
      const { data: connection, error } = await admin
        .from("mt5_connections")
        .select("account_type,mt5_login,active,created_at,last_seen_at")
        .eq("user_id", userId)
        .eq("active", true)
        .maybeSingle();
      if (error) return json({ error: "Could not read MT5 connection status", details: error.message, code: error.code }, 500);
      return json({ connection: connection || null });
    }

    const accountType = String(body.account_type || "").toUpperCase();
    if (!["DEMO", "REAL"].includes(accountType)) return json({ error: "Choose DEMO or REAL" }, 400);

    const { data: existing, error: existingError } = await admin
      .from("mt5_connections")
      .select("account_type")
      .eq("user_id", userId)
      .eq("active", true)
      .maybeSingle();
    if (existingError) return json({ error: "Could not check existing MT5 account" }, 500);
    if (existing) {
      return json({ error: existing.account_type + " account is already linked. Only one MT5 account can be active at a time." }, 409);
    }

    const token = newToken();
    const { error } = await admin.from("mt5_connections").insert({
      user_id: userId,
      token_hash: await sha256(token),
      account_type: accountType,
    });
    if (error) return json({ error: "Could not create MT5 connection. An account may already be active." }, 409);
    return json({ token, account_type: accountType, message: "Copy this token now. It will not be shown again." });
  }

  if (body.action === "archive_disconnect") {
    // Safety lock: the legacy handler archived and deleted every user's trade,
    // including manual trades and trades belonging to another account.
    // Keep disconnect disabled until account-scoped monthly archives are live.
    return json({
      error: "Account disconnect is temporarily paused while the new account-specific monthly archive is being installed. No trades were changed."
    }, 409);
  }

  if (body.action === "ingest_trade") {
    const token = String(body.token || "");
    if (!token.startsWith("ezmt5_")) return json({ error: "Invalid connection token" }, 401);
    const { data: connection, error: connectionError } = await admin
      .from("mt5_connections")
      .select("id,user_id,account_type,mt5_login,active,sync_start_at")
      .eq("token_hash", await sha256(token))
      .eq("active", true)
      .maybeSingle();
    if (connectionError || !connection) return json({ error: "Connection token not found or disabled" }, 401);

    const t = (body.trade || {}) as Record<string, unknown>;
    const externalId = String(t.external_id || "").trim();
    const symbol = String(t.symbol || "").trim().slice(0, 40);
    const side = String(t.side || "").toUpperCase();
    const date = String(t.date || "");
    const closeTime = String(t.close_time || "");
    const pnl = Number(t.pnl);
    const entry = Number(t.entry);
    const exit = Number(t.exit);
    const login = String(t.mt5_login || "").trim();
    const reportedAccountType = String(t.account_type || "").toUpperCase();

    if (reportedAccountType !== connection.account_type) {
      return json({ error: "MT5 account type does not match the selected EDGEZELLA connection" }, 403);
    }
    if (!externalId || !symbol || !["LONG", "SHORT"].includes(side) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(pnl) ||
        !Number.isFinite(entry) || !Number.isFinite(exit)) {
      return json({ error: "Trade payload is missing valid required fields" }, 400);
    }
    if (login && connection.mt5_login && login !== connection.mt5_login) {
      return json({ error: "MT5 account login does not match this connection" }, 403);
    }

    // A reset establishes a strict server-side cutoff so the EA cannot
    // repopulate the journal with older deals from its rolling history scan.
    if (connection.sync_start_at) {
      const eventTime = closeTime ? new Date(closeTime).getTime() : new Date(date + "T00:00:00Z").getTime();
      const cutoffTime = new Date(connection.sync_start_at).getTime();
      if (Number.isFinite(eventTime) && eventTime < cutoffTime) {
        return json({ ok: true, skipped: true, reason: "before_reset_cutoff", external_id: externalId });
      }
    }

    const row = {
      user_id: connection.user_id,
      connection_id: connection.id,
      date,
      symbol,
      side,
      entry,
      exit,
      pnl,
      strategy: "MT5 Auto Sync",
      notes: String(t.comment || "").slice(0, 500),
      source: "mt5",
      external_id: externalId,
      account_type: connection.account_type,
      mt5_login: login || connection.mt5_login,
      mt5_position_id: String(t.position_id || ""),
      mt5_volume: Number(t.volume) || 0,
      mt5_commission: Number(t.commission) || 0,
      mt5_swap: Number(t.swap) || 0,
      mt5_profit: Number(t.profit) || 0,
      close_time: closeTime || null,
      mt5_comment: String(t.comment || "").slice(0, 500),
    };

    const { error: upsertError } = await admin
      .from("trades")
      .upsert(row, { onConflict: "user_id,source,external_id" });
    if (upsertError) return json({ error: "Trade save failed" }, 500);

    await admin.from("mt5_connections").update({
      last_seen_at: new Date().toISOString(),
      mt5_login: login || connection.mt5_login,
    }).eq("id", connection.id);

    return json({ ok: true, external_id: externalId });
  }

  return json({ error: "Unknown action" }, 400);
});
