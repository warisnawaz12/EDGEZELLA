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
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return json({ error: "Sign in to EDGEZELLA first" }, 401);

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) return json({ error: "Invalid EDGEZELLA session" }, 401);
    const userId = userData.user.id;

    const { data: connection, error: connectionError } = await admin
      .from("mt5_connections")
      .select("id,account_type,mt5_login,active")
      .eq("user_id", userId)
      .eq("active", true)
      .maybeSingle();

    if (connectionError) return json({ error: "Could not find active MT5 connection", details: connectionError.message }, 500);
    if (!connection) return json({ error: "No active MT5 account to disconnect" }, 404);

    const { data: trades, error: tradesError } = await admin
      .from("trades")
      .select("*")
      .eq("user_id", userId)
      .order("date", { ascending: true });

    if (tradesError) return json({ error: "Could not load trades for archive", details: tradesError.message }, 500);

    const archivedTrades = trades || [];
    const wins = archivedTrades.filter((t) => Number(t.pnl) > 0).length;
    const losses = archivedTrades.filter((t) => Number(t.pnl) < 0).length;
    const breakeven = archivedTrades.filter((t) => Number(t.pnl) === 0).length;
    const totalPnl = archivedTrades.reduce((sum, t) => sum + (Number(t.pnl) || 0), 0);
    const decided = wins + losses;
    const monthlyMap = new Map<string, { trades: number; wins: number; losses: number; breakeven: number; pnl: number; net_r: number; r_count: number }>();
    let totalR = 0;
    let rCount = 0;

    for (const trade of archivedTrades) {
      const month = String(trade.date || "").slice(0, 7) || "Unknown";
      const item = monthlyMap.get(month) || { trades: 0, wins: 0, losses: 0, breakeven: 0, pnl: 0, net_r: 0, r_count: 0 };
      item.trades += 1;
      item.pnl += Number(trade.pnl) || 0;
      if (Number(trade.pnl) > 0) item.wins += 1;
      else if (Number(trade.pnl) < 0) item.losses += 1;
      else item.breakeven += 1;
      const rMatch = String(trade.notes || "").match(/\\[R:([^|\\]]+)/);
      if (rMatch) {
        const rValue = Number.parseFloat(rMatch[1].replace(/R$/i, ""));
        if (Number.isFinite(rValue)) {
          item.net_r += rValue;
          item.r_count += 1;
          totalR += rValue;
          rCount += 1;
        }
      }
      monthlyMap.set(month, item);
    }

    const summary = {
      total_trades: archivedTrades.length,
      wins,
      losses,
      breakeven,
      win_rate: decided ? Number(((wins / decided) * 100).toFixed(2)) : 0,
      total_pnl: Number(totalPnl.toFixed(2)),
      net_r: Number(totalR.toFixed(2)),
      average_r: rCount ? Number((totalR / rCount).toFixed(2)) : 0,
      months: Array.from(monthlyMap.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([month, stats]) => ({
        month,
        ...stats,
        pnl: Number(stats.pnl.toFixed(2)),
        net_r: Number(stats.net_r.toFixed(2)),
        average_r: stats.r_count ? Number((stats.net_r / stats.r_count).toFixed(2)) : 0,
        win_rate: stats.wins + stats.losses ? Number(((stats.wins / (stats.wins + stats.losses)) * 100).toFixed(2)) : 0,
      })),
    };

    // Reuse an existing archive on retry, so a partial disconnect can safely be completed.
    const { data: existingArchive, error: archiveLookupError } = await admin
      .from("trade_archives")
      .select("id")
      .eq("connection_id", connection.id)
      .maybeSingle();

    if (archiveLookupError) return json({ error: "Could not check existing archive", details: archiveLookupError.message }, 500);

    if (!existingArchive) {
      const { error: archiveInsertError } = await admin.from("trade_archives").insert({
        user_id: userId,
        connection_id: connection.id,
        account_type: connection.account_type,
        mt5_login: connection.mt5_login,
        trade_count: archivedTrades.length,
        summary,
        trades: archivedTrades,
      });
      if (archiveInsertError) return json({ error: "Could not save account archive", details: archiveInsertError.message, code: archiveInsertError.code }, 500);
    }

    const { error: deleteError } = await admin.from("trades").delete().eq("user_id", userId);
    if (deleteError) return json({ error: "Archive saved, but active trade list could not be cleared. Retry disconnect to finish safely.", details: deleteError.message }, 500);

    const { error: deactivateError } = await admin
      .from("mt5_connections")
      .update({ active: false })
      .eq("id", connection.id);

    if (deactivateError) return json({ error: "Trades archived, but MT5 token could not be disabled. Retry disconnect.", details: deactivateError.message }, 500);

    return json({ ok: true, archived: true, account_type: connection.account_type, mt5_login: connection.mt5_login, summary });
  }

  if (body.action === "ingest_trade") {
    const token = String(body.token || "");
    if (!token.startsWith("ezmt5_")) return json({ error: "Invalid connection token" }, 401);
    const { data: connection, error: connectionError } = await admin
      .from("mt5_connections")
      .select("id,user_id,account_type,mt5_login,active")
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

    const row = {
      user_id: connection.user_id,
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
