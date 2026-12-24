/**
 * Gift Deal Radar — Cloudflare Worker (single-file implementation)
 *
 * Required bindings/secrets:
 *   DB             D1 database binding
 *   BOT_TOKEN      Telegram bot token (Worker secret)
 *   WEBHOOK_SECRET Telegram webhook secret (Worker secret)
 *   APP_URL        https://zerodollarbuilder.github.io/the-0-builder/telegram.html
 *   APP_ORIGIN     https://zerodollarbuilder.github.io
 *   YGIFT_URL      https://ygift.app/api/public/snapshot
 *
 * Required D1 migration: schema.sql supplied separately.
 *
 * Notes:
 * - No payment code is enabled.
 * - Alert delivery is opt-in and only uses fresh, timestamped snapshots.
 * - The Ygift normalizer expects collection + price.ton/usd as described by the project.
 */

const DEFAULT_THRESHOLD = 5;
const DEFAULT_COOLDOWN_MINUTES = 720;
const SNAPSHOT_INTERVAL_MS = 55 * 60 * 1000;
const MAX_SNAPSHOT_AGE_MS = 2 * 60 * 60 * 1000;
const MAX_INIT_DATA_AGE_SECONDS = 60 * 60;
const MAX_WATCHLIST_ITEMS = 50;
const MAX_OUTBOX_PER_CRON = 15;
const MAX_BOT_MESSAGE_LENGTH = 3900;
const encoder = new TextEncoder();

export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      const method = request.method.toUpperCase();

      if (method === "OPTIONS") {
        return handleOptions(request, env);
      }

      if (url.pathname === "/health" && method === "GET") {
        return handleHealth(env);
      }

      if (url.pathname === "/api/snapshot" && method === "GET") {
        return handlePublicSnapshot(request, env);
      }

      if (url.pathname === "/telegram/webhook" && method === "POST") {
        return handleWebhook(request, env);
      }

      if (url.pathname.startsWith("/api/")) {
        const originError = validateOrigin(request, env);
        if (originError) return jsonResponse(request, env, { error: originError }, 403);

        const authHeader = request.headers.get("X-Telegram-Init-Data") || "";
        if (!authHeader) {
          return jsonResponse(request, env, { error: "AUTH_REQUIRED" }, 401);
        }

        let identity;
        try {
          identity = await validateTelegramInitData(authHeader, env.BOT_TOKEN);
        } catch (error) {
          return jsonResponse(request, env, {
            error: "INVALID_TELEGRAM_SESSION",
            message: safeErrorCode(error)
          }, 401);
        }

        await ensureUser(env.DB, identity.userId, identity.lang);

        if (url.pathname === "/api/watchlist" && method === "GET") {
          return handleGetWatchlist(request, env, identity);
        }
        if (url.pathname === "/api/watchlist" && method === "POST") {
          return handlePostWatchlist(request, env, identity);
        }
        if (url.pathname === "/api/alerts" && method === "GET") {
          return handleGetAlerts(request, env, identity);
        }
        if (url.pathname === "/api/alerts" && method === "POST") {
          return handlePostAlerts(request, env, identity);
        }

        return jsonResponse(request, env, { error: "NOT_FOUND" }, 404);
      }

      return jsonResponse(request, env, { error: "NOT_FOUND" }, 404);
    } catch (error) {
      console.error("request_failed", safeErrorCode(error));
      return jsonResponse(request, env, { error: "INTERNAL_ERROR" }, 500);
    }
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduledJobs(env).catch((error) => {
      console.error("scheduled_job_failed", safeErrorCode(error));
    }));
  }
};

// -----------------------------------------------------------------------------
// HTTP / CORS
// -----------------------------------------------------------------------------

function corsHeaders(request, env) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data",
    "Access-Control-Max-Age": "86400"
  });
  const origin = request.headers.get("Origin");
  if (origin && env.APP_ORIGIN && origin === env.APP_ORIGIN) {
    headers.set("Access-Control-Allow-Origin", origin);
  }
  return headers;
}

function jsonResponse(request, env, data, status = 200, extraHeaders = {}) {
  const headers = corsHeaders(request, env);
  for (const [key, value] of Object.entries(extraHeaders)) {
    headers.set(key, value);
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function handleOptions(request, env) {
  const origin = request.headers.get("Origin");
  if (origin && origin !== env.APP_ORIGIN) {
    return new Response(null, { status: 403 });
  }
  return new Response(null, {
    status: 204,
    headers: corsHeaders(request, env)
  });
}

function validateOrigin(request, env) {
  const origin = request.headers.get("Origin");
  // Requests without Origin (e.g. command-line diagnostics) are allowed;
  // browser requests from an unexpected origin are rejected.
  if (origin && origin !== env.APP_ORIGIN) return "ORIGIN_NOT_ALLOWED";
  return null;
}

async function readJson(request, maxBytes = 8192) {
  const declared = Number(request.headers.get("Content-Length") || 0);
  if (declared > maxBytes) throw new Error("BODY_TOO_LARGE");
  const text = await request.text();
  if (text.length > maxBytes) throw new Error("BODY_TOO_LARGE");
  try {
    return JSON.parse(text || "{}");
  } catch {
    throw new Error("INVALID_JSON");
  }
}

function safeErrorCode(error) {
  const message = String(error?.message || "UNKNOWN");
  // Do not reflect URLs, tokens, headers or request bodies into logs/responses.
  return /^[A-Z0-9_:-]{1,80}$/.test(message) ? message : "UNEXPECTED_ERROR";
}

// -----------------------------------------------------------------------------
// Health and public snapshot
// -----------------------------------------------------------------------------

async function handleHealth(env) {
  let database = "unavailable";
  try {
    await env.DB.prepare("SELECT 1 AS ok").first();
    // Verify all core tables exist, not merely that a D1 binding responds.
    const tables = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM sqlite_master
       WHERE type = 'table' AND name IN
       ('users','collections','watchlists','alerts','alert_events','outbox','bot_updates','cron_state')`
    ).first();
    database = Number(tables?.n || 0) === 8 ? "ok" : "migration_incomplete";
  } catch {
    database = "not_ready";
  }
  const ok = database === "ok";
  return new Response(JSON.stringify({
    ok,
    service: "gift-deal-radar-api",
    database,
    botConfigured: Boolean(env.BOT_TOKEN),
    webhookConfigured: Boolean(env.WEBHOOK_SECRET),
    time: new Date().toISOString()
  }), {
    status: ok ? 200 : 503,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

async function handlePublicSnapshot(request, env) {
  const meta = await env.DB.prepare(
    "SELECT state_value FROM cron_state WHERE state_key = 'last_as_of'"
  ).first();
  const result = await env.DB.prepare(
    `SELECT collection_key, name, floor_ton, floor_usd,
            change_24h, change_7d, sales_24h, volume_24h_ton,
            telegram_listings, lowest_ask_market, snapshot_as_of
     FROM collections
     WHERE snapshot_as_of = (SELECT MAX(snapshot_as_of) FROM collections)
     ORDER BY name COLLATE NOCASE ASC`
  ).all();

  const asOf = meta?.state_value ? Number(meta.state_value) : null;
  const collections = (result.results || []).map((row) => ({
    id: row.collection_key,
    slug: row.collection_key,
    collection: row.name,
    price: { ton: row.floor_ton, usd: row.floor_usd },
    change_24h_percent: row.change_24h,
    change_7d_percent: row.change_7d,
    sales_24h: row.sales_24h,
    volume_24h_ton: row.volume_24h_ton,
    telegram_listings: row.telegram_listings,
    lowest_ask_market: row.lowest_ask_market
  }));

  const ageMs = asOf ? Date.now() - asOf : null;
  return jsonResponse(request, env, {
    ok: true,
    as_of: asOf ? new Date(asOf).toISOString() : null,
    stale: ageMs === null || ageMs < 0 || ageMs > MAX_SNAPSHOT_AGE_MS,
    count: collections.length,
    collections
  }, collections.length ? 200 : 503, {
    "Cache-Control": "public, max-age=60, stale-while-revalidate=300"
  });
}

// -----------------------------------------------------------------------------
// Telegram Mini App initData validation
// -----------------------------------------------------------------------------

export async function validateTelegramInitData(initData, botToken) {
  if (typeof initData !== "string" || !initData || initData.length > 8192) {
    throw new Error("INIT_DATA_INVALID");
  }
  if (!botToken) throw new Error("BOT_TOKEN_MISSING");

  const params = new URLSearchParams(initData);
  const entries = [...params.entries()];
  if (!params.has("hash") || params.getAll("hash").length !== 1) {
    throw new Error("INIT_HASH_MISSING");
  }
  const keys = entries.map(([key]) => key);
  if (new Set(keys).size !== keys.length) {
    throw new Error("INIT_DUPLICATE_FIELDS");
  }

  const receivedHash = (params.get("hash") || "").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(receivedHash)) {
    throw new Error("INIT_HASH_INVALID");
  }

  // Bot-token validation: include all received fields except hash,
  // sorted by key. Telegram's separate third-party signature scheme
  // has different exclusions and is not used here.
  const dataCheckString = entries
    .filter(([key]) => key !== "hash")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secretKey = await hmacSha256(
    encoder.encode("WebAppData"),
    encoder.encode(botToken)
  );
  const calculated = await hmacSha256(secretKey, encoder.encode(dataCheckString));
  const calculatedHash = bytesToHex(calculated);
  if (!constantTimeEqual(calculatedHash, receivedHash)) {
    throw new Error("INIT_SIGNATURE_INVALID");
  }

  const authDate = Number(params.get("auth_date"));
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || authDate <= 0) {
    throw new Error("INIT_AUTH_DATE_INVALID");
  }
  if (authDate > nowSeconds + 60 || nowSeconds - authDate > MAX_INIT_DATA_AGE_SECONDS) {
    throw new Error("INIT_DATA_EXPIRED");
  }

  let user;
  try {
    user = JSON.parse(params.get("user") || "null");
  } catch {
    throw new Error("INIT_USER_INVALID");
  }
  if (!user || !Number.isSafeInteger(user.id) || user.id <= 0) {
    throw new Error("INIT_USER_MISSING");
  }

  return {
    userId: String(user.id),
    lang: String(user.language_code || "ru").toLowerCase().startsWith("ru") ? "ru" : "en"
  };
}

async function hmacSha256(keyBytes, messageBytes) {
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, messageBytes);
  return new Uint8Array(signature);
}

function bytesToHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

async function ensureUser(db, userId, lang = "ru", chatId = userId) {
  const now = Date.now();
  await db.prepare(
    `INSERT INTO users (tg_user_id, chat_id, lang, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(tg_user_id) DO UPDATE SET
       chat_id = CASE WHEN users.chat_id IS NULL OR users.chat_id = '' THEN excluded.chat_id ELSE users.chat_id END,
       lang = excluded.lang,
       updated_at = excluded.updated_at`
  ).bind(userId, String(chatId), lang === "ru" ? "ru" : "en", now, now).run();
}

// -----------------------------------------------------------------------------
// Watchlist API
// -----------------------------------------------------------------------------

async function handleGetWatchlist(request, env, identity) {
  const [user, rows] = await Promise.all([
    env.DB.prepare(
      "SELECT alerts_enabled FROM users WHERE tg_user_id = ?"
    ).bind(identity.userId).first(),
    env.DB.prepare(
      `SELECT w.collection_key, w.created_at,
              c.name, c.floor_ton, c.floor_usd, c.change_24h,
              c.change_7d, c.sales_24h, c.volume_24h_ton,
              c.snapshot_as_of,
              COALESCE(a.enabled, 0) AS alert_enabled,
              COALESCE(a.threshold_pct, ?) AS threshold_pct
       FROM watchlists w
       LEFT JOIN collections c ON c.collection_key = w.collection_key
       LEFT JOIN alerts a ON a.user_id = w.user_id AND a.collection_key = w.collection_key
       WHERE w.user_id = ?
       ORDER BY w.created_at DESC`
    ).bind(DEFAULT_THRESHOLD, identity.userId).all()
  ]);

  return jsonResponse(request, env, {
    ok: true,
    alerts_enabled: Boolean(user?.alerts_enabled),
    count: rows.results.length,
    watchlist: rows.results.map((row) => ({
      collection_key: row.collection_key,
      name: row.name || row.collection_key,
      floor_ton: row.floor_ton,
      floor_usd: row.floor_usd,
      change_24h_percent: row.change_24h,
      change_7d_percent: row.change_7d,
      sales_24h: row.sales_24h,
      volume_24h_ton: row.volume_24h_ton,
      snapshot_as_of: row.snapshot_as_of,
      alert_enabled: Boolean(row.alert_enabled),
      threshold_pct: row.threshold_pct,
      created_at: row.created_at
    }))
  });
}

async function handlePostWatchlist(request, env, identity) {
  let body;
  try {
    body = await readJson(request, 4096);
  } catch (error) {
    return jsonResponse(request, env, { error: safeErrorCode(error) }, 400);
  }

  const action = String(body.action || "").toLowerCase();
  const key = typeof body.collection_key === "string" ? body.collection_key.trim() : "";
  if (!key || key.length > 180 || !/^[\p{L}\p{N}._:-]+$/u.test(key)) {
    return jsonResponse(request, env, { error: "INVALID_COLLECTION_KEY" }, 400);
  }
  if (action !== "add" && action !== "remove") {
    return jsonResponse(request, env, { error: "INVALID_ACTION" }, 400);
  }

  const collection = await env.DB.prepare(
    "SELECT collection_key FROM collections WHERE collection_key = ?"
  ).bind(key).first();
  if (!collection) {
    return jsonResponse(request, env, { error: "COLLECTION_NOT_FOUND" }, 404);
  }

  if (action === "add") {
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM watchlists WHERE user_id = ?"
    ).bind(identity.userId).first();
    if (Number(count?.n || 0) >= MAX_WATCHLIST_ITEMS) {
      return jsonResponse(request, env, {
        error: "WATCHLIST_LIMIT",
        limit: MAX_WATCHLIST_ITEMS
      }, 409);
    }

    const user = await env.DB.prepare(
      "SELECT alerts_enabled FROM users WHERE tg_user_id = ?"
    ).bind(identity.userId).first();
    const alertEnabled = user?.alerts_enabled ? 1 : 0;
    const now = Date.now();

    await env.DB.batch([
      env.DB.prepare(
        `INSERT OR IGNORE INTO watchlists (user_id, collection_key, created_at)
         VALUES (?, ?, ?)`
      ).bind(identity.userId, key, now),
      env.DB.prepare(
        `INSERT OR IGNORE INTO alerts
         (user_id, collection_key, enabled, threshold_pct, cooldown_minutes,
          armed, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)`
      ).bind(identity.userId, key, alertEnabled, DEFAULT_THRESHOLD, DEFAULT_COOLDOWN_MINUTES, now)
    ]);
  } else {
    const alert = await env.DB.prepare(
      "SELECT id FROM alerts WHERE user_id = ? AND collection_key = ?"
    ).bind(identity.userId, key).first();
    const statements = [];
    if (alert?.id) {
      statements.push(env.DB.prepare(
        `UPDATE outbox SET status = 'cancelled'
         WHERE user_id = ? AND status = 'pending' AND dedupe_key LIKE ?`
      ).bind(identity.userId, `alert:${alert.id}:%`));
      statements.push(env.DB.prepare(
        "DELETE FROM alerts WHERE id = ? AND user_id = ?"
      ).bind(alert.id, identity.userId));
    }
    statements.push(env.DB.prepare(
      "DELETE FROM watchlists WHERE user_id = ? AND collection_key = ?"
    ).bind(identity.userId, key));
    await env.DB.batch(statements);
  }

  return handleGetWatchlist(request, env, identity);
}

// -----------------------------------------------------------------------------
// Alert preferences API
// -----------------------------------------------------------------------------

async function handleGetAlerts(request, env, identity) {
  const user = await env.DB.prepare(
    "SELECT alerts_enabled FROM users WHERE tg_user_id = ?"
  ).bind(identity.userId).first();
  const rows = await env.DB.prepare(
    `SELECT a.collection_key, c.name, a.enabled, a.threshold_pct,
            a.cooldown_minutes, a.armed, a.last_sent_at
     FROM alerts a
     LEFT JOIN collections c ON c.collection_key = a.collection_key
     WHERE a.user_id = ?
     ORDER BY a.created_at DESC`
  ).bind(identity.userId).all();

  return jsonResponse(request, env, {
    ok: true,
    alerts_enabled: Boolean(user?.alerts_enabled),
    alerts: rows.results
  });
}

async function handlePostAlerts(request, env, identity) {
  let body;
  try {
    body = await readJson(request, 4096);
  } catch (error) {
    return jsonResponse(request, env, { error: safeErrorCode(error) }, 400);
  }
  const action = String(body.action || "").toLowerCase();
  const now = Date.now();

  if (action === "enable") {
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE users SET alerts_enabled = 1, updated_at = ? WHERE tg_user_id = ?"
      ).bind(now, identity.userId),
      env.DB.prepare(
        "UPDATE alerts SET enabled = 1 WHERE user_id = ?"
      ).bind(identity.userId)
    ]);
  } else if (action === "disable") {
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE users SET alerts_enabled = 0, updated_at = ? WHERE tg_user_id = ?"
      ).bind(now, identity.userId),
      env.DB.prepare(
        "UPDATE outbox SET status = 'cancelled' WHERE user_id = ? AND status = 'pending' AND dedupe_key LIKE 'alert:%'"
      ).bind(identity.userId)
    ]);
  } else if (action === "threshold") {
    const threshold = Number(body.threshold_pct);
    if (![3, 5, 10].includes(threshold)) {
      return jsonResponse(request, env, { error: "INVALID_THRESHOLD" }, 400);
    }
    await env.DB.prepare(
      "UPDATE alerts SET threshold_pct = ? WHERE user_id = ?"
    ).bind(threshold, identity.userId).run();
  } else if (action === "collection") {
    const key = typeof body.collection_key === "string" ? body.collection_key.trim() : "";
    const enabled = body.enabled === true ? 1 : body.enabled === false ? 0 : null;
    if (!key || key.length > 180 || enabled === null) {
      return jsonResponse(request, env, { error: "INVALID_ALERT_SETTINGS" }, 400);
    }
    const result = await env.DB.prepare(
      "UPDATE alerts SET enabled = ? WHERE user_id = ? AND collection_key = ?"
    ).bind(enabled, identity.userId, key).run();
    if (!result.meta?.changes) {
      return jsonResponse(request, env, { error: "ALERT_NOT_FOUND" }, 404);
    }
  } else {
    return jsonResponse(request, env, { error: "INVALID_ACTION" }, 400);
  }

  return handleGetAlerts(request, env, identity);
}

// -----------------------------------------------------------------------------
// Telegram webhook and Russian-first commands
// -----------------------------------------------------------------------------

async function handleWebhook(request, env) {
  if (!env.WEBHOOK_SECRET || !env.BOT_TOKEN) {
    return new Response("Webhook not configured", { status: 503 });
  }
  const provided = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
  if (!constantTimeEqual(provided, env.WEBHOOK_SECRET)) {
    return new Response("Unauthorized", { status: 401 });
  }

  let update;
  try {
    update = await readJson(request, 65536);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  if (!Number.isSafeInteger(update.update_id)) {
    return new Response("Invalid update", { status: 400 });
  }

  const now = Date.now();
  const insert = await env.DB.prepare(
    `INSERT OR IGNORE INTO bot_updates (update_id, status, created_at)
     VALUES (?, 'processing', ?)`
  ).bind(update.update_id, now).run();

  if (!insert.meta?.changes) {
    const reclaimed = await env.DB.prepare(
      `UPDATE bot_updates SET status = 'processing'
       WHERE update_id = ? AND status = 'failed'`
    ).bind(update.update_id).run();
    if (!reclaimed.meta?.changes) {
      return new Response("OK", { status: 200 });
    }
  }

  try {
    await handleTelegramUpdate(update, env);
    await env.DB.prepare(
      "UPDATE bot_updates SET status = 'processed', processed_at = ? WHERE update_id = ?"
    ).bind(Date.now(), update.update_id).run();
    return new Response("OK", { status: 200 });
  } catch (error) {
    await env.DB.prepare(
      "UPDATE bot_updates SET status = 'failed' WHERE update_id = ?"
    ).bind(update.update_id).run();
    console.error("telegram_update_failed", safeErrorCode(error));
    return new Response("Temporary failure", { status: 500 });
  }
}

async function handleTelegramUpdate(update, env) {
  const message = update.message;
  if (message?.from && message?.chat?.type === "private" && typeof message.text === "string") {
    const userId = String(message.from.id);
    const chatId = String(message.chat.id);
    const lang = String(message.from.language_code || "ru").toLowerCase().startsWith("ru") ? "ru" : "en";
    await ensureUser(env.DB, userId, lang, chatId);

    const match = message.text.trim().match(/^\/([a-z0-9_]+)(?:@[a-z0-9_]+)?(?:\s+([\s\S]*))?$/i);
    if (!match) return;
    const command = match[1].toLowerCase();
    const args = (match[2] || "").trim().toLowerCase();

    switch (command) {
      case "start":
        await sendWelcome(env, chatId, lang);
        return;
      case "radar":
        await sendRadar(env, chatId, lang);
        return;
      case "watchlist":
        await sendWatchlist(env, chatId, userId, lang);
        return;
      case "alerts":
        await handleBotAlerts(env, chatId, userId, lang, args);
        return;
      case "help":
        await sendHelp(env, chatId, lang);
        return;
      default:
        await sendHelp(env, chatId, lang);
        return;
    }
  }

  if (update.callback_query) {
    await handleCallbackQuery(update.callback_query, env);
  }
}

async function sendWelcome(env, chatId, lang) {
  const ru = lang === "ru";
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: ru
      ? "Привет! Это Gift Deal Radar 🎁\n\nБесплатная аналитика Telegram Gifts: floor, изменения за 24 часа и 7 дней, продажи и объём торгов.\n\nСохраняйте коллекции и возвращайтесь к ним позже. Radar Score помогает изучать данные, но не является рекомендацией к покупке."
      : "Welcome to Gift Deal Radar 🎁\n\nFree Telegram Gifts analytics: floor prices, 24h/7d changes, sales and trading volume.\n\nSave collections and revisit them later. Radar Score is for research, not a purchase recommendation.",
    reply_markup: {
      inline_keyboard: [
        [{ text: ru ? "🎁 Открыть Radar" : "🎁 Open Radar", web_app: { url: env.APP_URL } }],
        [
          { text: ru ? "🔖 Мой список" : "🔖 Watchlist", callback_data: "watchlist" },
          { text: ru ? "🔔 Уведомления" : "🔔 Alerts", callback_data: "alerts" }
        ]
      ]
    }
  });
}

async function sendRadar(env, chatId, lang) {
  const ru = lang === "ru";
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: ru
      ? "Откройте Gift Deal Radar. Изучайте коллекции, сравнивайте изменения floor и сохраняйте интересные результаты. Данные основаны на публичном снимке Ygift."
      : "Open Gift Deal Radar to explore collections, compare floor movements and save collections. Data is based on the public Ygift snapshot.",
    reply_markup: {
      inline_keyboard: [[{
        text: ru ? "🎁 Открыть Radar" : "🎁 Open Radar",
        web_app: { url: env.APP_URL }
      }]]
    }
  });
}

async function sendWatchlist(env, chatId, userId, lang) {
  const ru = lang === "ru";
  const result = await env.DB.prepare(
    `SELECT c.name, c.floor_ton, c.change_24h,
            COALESCE(a.enabled, 0) AS alert_enabled,
            COALESCE(a.threshold_pct, ?) AS threshold_pct
     FROM watchlists w
     LEFT JOIN collections c ON c.collection_key = w.collection_key
     LEFT JOIN alerts a ON a.user_id = w.user_id AND a.collection_key = w.collection_key
     WHERE w.user_id = ?
     ORDER BY w.created_at DESC LIMIT 20`
  ).bind(DEFAULT_THRESHOLD, userId).all();

  if (!result.results.length) {
    await telegram(env, "sendMessage", {
      chat_id: chatId,
      text: ru
        ? "🔖 Ваш список пока пуст.\n\nОткройте Gift Deal Radar, найдите коллекцию и нажмите «Отслеживать»."
        : "🔖 Your watchlist is empty.\n\nOpen Gift Deal Radar, find a collection and select Watch."
    });
    return;
  }

  const lines = result.results.map((row) => {
    const floor = row.floor_ton == null ? "—" : `${formatNumber(row.floor_ton)} TON`;
    const change = row.change_24h == null ? "—" : `${formatSigned(row.change_24h)}%`;
    return `• ${row.name || "Коллекция"}\n  Floor: ${floor} · 24 ч: ${change}`;
  });
  const text = (ru ? `🔖 Мой список (${result.results.length})\n\n` : `🔖 My watchlist (${result.results.length})\n\n`) + lines.join("\n\n");
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: text.slice(0, MAX_BOT_MESSAGE_LENGTH),
    reply_markup: {
      inline_keyboard: [[{
        text: ru ? "Открыть список" : "Open watchlist",
        web_app: { url: env.APP_URL }
      }]]
    }
  });
}

async function handleBotAlerts(env, chatId, userId, lang, args) {
  const ru = lang === "ru";
  if (args === "on") {
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET alerts_enabled = 1, updated_at = ? WHERE tg_user_id = ?")
        .bind(Date.now(), userId),
      env.DB.prepare("UPDATE alerts SET enabled = 1 WHERE user_id = ?")
        .bind(userId)
    ]);
  } else if (args === "off") {
    await env.DB.prepare(
      "UPDATE users SET alerts_enabled = 0, updated_at = ? WHERE tg_user_id = ?"
    ).bind(Date.now(), userId).run();
  }

  if (args === "off") {
    await env.DB.prepare(
      "UPDATE outbox SET status = 'cancelled' WHERE user_id = ? AND status = 'pending' AND dedupe_key LIKE 'alert:%'"
    ).bind(userId).run();
  }

  const user = await env.DB.prepare(
    "SELECT alerts_enabled FROM users WHERE tg_user_id = ?"
  ).bind(userId).first();
  const count = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM alerts WHERE user_id = ? AND enabled = 1"
  ).bind(userId).first();

  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: ru
      ? `🔔 Настройки уведомлений\n\nСтатус: ${user?.alerts_enabled ? "Включены" : "Выключены"}\nАктивных правил: ${count?.n || 0}\nПорог по умолчанию: −${DEFAULT_THRESHOLD}%\nПроверка снимка: примерно раз в час.\n\nУведомления можно отключить командой /alerts off.`
      : `🔔 Alert settings\n\nStatus: ${user?.alerts_enabled ? "On" : "Off"}\nActive rules: ${count?.n || 0}\nDefault threshold: −${DEFAULT_THRESHOLD}%\nSnapshot checks: approximately hourly.\n\nDisable notifications with /alerts off.`
  });
}

async function sendHelp(env, chatId, lang) {
  const ru = lang === "ru";
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: ru
      ? "Gift Deal Radar — помощь\n\n/start — начать работу\n/radar — открыть Mini App\n/watchlist — мой список\n/alerts — уведомления\n/alerts on — включить уведомления\n/alerts off — выключить уведомления\n/help — справка\n\nFloor — минимальная опубликованная цена в данных снимка. Radar Score — аналитический показатель, а не рекомендация к покупке. Источник данных: публичный снимок Ygift."
      : "Gift Deal Radar — help\n\n/start — start\n/radar — open Mini App\n/watchlist — saved collections\n/alerts — notification settings\n/alerts on — enable alerts\n/alerts off — disable alerts\n/help — help\n\nFloor is the lowest published estimate in the snapshot. Radar Score is an analytics indicator, not a purchase recommendation. Data source: public Ygift snapshot."
  });
}

async function handleCallbackQuery(query, env) {
  const userId = String(query.from?.id || "");
  const chatId = query.message?.chat?.id;
  const data = String(query.data || "");
  const lang = String(query.from?.language_code || "ru").toLowerCase().startsWith("ru") ? "ru" : "en";
  await telegram(env, "answerCallbackQuery", { callback_query_id: query.id });
  if (!userId || !chatId) return;
  await ensureUser(env.DB, userId, lang, String(chatId));
  if (data === "watchlist") {
    await sendWatchlist(env, String(chatId), userId, lang);
  } else if (data === "alerts") {
    await handleBotAlerts(env, String(chatId), userId, lang, "");
  }
}

// -----------------------------------------------------------------------------
// Telegram Bot API helper
// -----------------------------------------------------------------------------

async function telegram(env, method, payload) {
  if (!env.BOT_TOKEN) throw new Error("BOT_TOKEN_MISSING");
  const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  let data;
  try { data = await response.json(); } catch { throw new Error("TELEGRAM_BAD_RESPONSE"); }
  if (!response.ok || !data.ok) {
    const error = new Error("TELEGRAM_API_ERROR");
    error.telegramCode = Number(data.error_code || response.status);
    error.retryAfter = Number(data.parameters?.retry_after || 0);
    throw error;
  }
  return data.result;
}

// -----------------------------------------------------------------------------
// Snapshot normalization and scheduled processing
// -----------------------------------------------------------------------------

export function parseSnapshotTime(value) {
  if (value === null || value === undefined || value === "") return null;
  let timestamp;
  if (typeof value === "number" || (typeof value === "string" && /^\d+(\.\d+)?$/.test(value))) {
    const number = Number(value);
    timestamp = number < 1e12 ? number * 1000 : number;
  } else {
    timestamp = Date.parse(String(value));
  }
  return Number.isFinite(timestamp) ? Math.floor(timestamp) : null;
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string" && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function boundedText(value, max = 150) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function slugify(value) {
  return String(value)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/giu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 160) || "collection";
}

export function normalizeCollection(raw, asOf) {
  if (!raw || typeof raw !== "object") return null;
  const collectionField = raw.collection;
  const name = boundedText(
    typeof collectionField === "string"
      ? collectionField
      : collectionField?.name ?? collectionField?.title ?? raw.name,
    150
  );
  if (!name) return null;

  const sourceId = raw.collection_slug ?? raw.slug ?? collectionField?.slug ?? raw.id;
  const key = boundedText(sourceId == null ? slugify(name) : String(sourceId), 180);
  if (!key || !/^[\p{L}\p{N}._:-]+$/u.test(key)) return null;

  let floorTon = finiteNumber(raw.price?.ton);
  let floorUsd = finiteNumber(raw.price?.usd);
  let sales = finiteNumber(raw.sales_24h);
  let volume = finiteNumber(raw.volume_24h_ton);
  let listings = finiteNumber(raw.telegram_listings);

  if (floorTon !== null && floorTon <= 0) floorTon = null;
  if (floorUsd !== null && floorUsd <= 0) floorUsd = null;
  if (sales !== null && (!Number.isInteger(sales) || sales < 0)) sales = null;
  if (listings !== null && (!Number.isInteger(listings) || listings < 0)) listings = null;
  if (volume !== null && volume < 0) volume = null;

  return {
    collection_key: key,
    name,
    floor_ton: floorTon,
    floor_usd: floorUsd,
    change_24h: finiteNumber(raw.change_24h_percent),
    change_7d: finiteNumber(raw.change_7d_percent),
    sales_24h: sales,
    volume_24h_ton: volume,
    telegram_listings: listings,
    lowest_ask_market: boundedText(raw.lowest_ask_market, 80) || null,
    snapshot_as_of: asOf
  };
}

export function shouldTriggerAlert(alert, collection, now) {
  if (!alert || !collection) return false;
  if (!alert.enabled || !alert.user_alerts_enabled || alert.blocked) return false;
  if (!alert.armed) return false;
  if (collection.change_24h === null || collection.change_24h === undefined) return false;
  if (collection.floor_ton === null || collection.floor_ton <= 0) return false;
  if (!collection.snapshot_as_of || now - collection.snapshot_as_of > MAX_SNAPSHOT_AGE_MS) return false;
  if (alert.last_snapshot_as_of && collection.snapshot_as_of <= alert.last_snapshot_as_of) return false;
  if (alert.last_sent_at && now - alert.last_sent_at < alert.cooldown_minutes * 60 * 1000) return false;
  return collection.change_24h <= -Number(alert.threshold_pct);
}

async function runScheduledJobs(env) {
  const now = Date.now();
  const lockUntil = now + 4 * 60 * 1000;
  const lockResult = await env.DB.prepare(
    `INSERT INTO cron_state (state_key, state_value, updated_at)
     VALUES ('job_lock', ?, ?)
     ON CONFLICT(state_key) DO UPDATE SET
       state_value = excluded.state_value,
       updated_at = excluded.updated_at
     WHERE CAST(cron_state.state_value AS INTEGER) < ?`
  ).bind(String(lockUntil), now, now).run();
  if (!lockResult.meta?.changes) return;

  try {
    await drainOutbox(env, MAX_OUTBOX_PER_CRON);
    const state = await env.DB.prepare(
      "SELECT state_value FROM cron_state WHERE state_key = 'last_fetch'"
    ).first();
    const lastFetch = Number(state?.state_value || 0);
    if (now - lastFetch < SNAPSHOT_INTERVAL_MS) return;

    const response = await fetch(env.YGIFT_URL, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) throw new Error("YGIFT_HTTP_ERROR");
    const payload = await response.json();
    const rawCollections = Array.isArray(payload?.collections)
      ? payload.collections
      : Array.isArray(payload?.data?.collections)
        ? payload.data.collections
        : null;
    if (!rawCollections?.length) throw new Error("YGIFT_INVALID_COLLECTIONS");

    const asOf = parseSnapshotTime(
      payload.as_of ?? payload.meta?.as_of ?? payload.updated_at ?? payload.generated_at ?? payload.timestamp
    );
    if (!asOf) throw new Error("YGIFT_TIMESTAMP_MISSING");

    // Freshness fails closed: an old or future-dated snapshot is never used for alerts.
    if (asOf > now + 5 * 60 * 1000 || now - asOf > MAX_SNAPSHOT_AGE_MS) {
      await setCronState(env.DB, "last_fetch", String(now));
      await setCronState(env.DB, "last_status", "stale_snapshot_skipped");
      return;
    }

    const lastAsOf = await env.DB.prepare(
      "SELECT state_value FROM cron_state WHERE state_key = 'last_as_of'"
    ).first();
    if (Number(lastAsOf?.state_value || 0) >= asOf) {
      await setCronState(env.DB, "last_fetch", String(now));
      await setCronState(env.DB, "last_status", "unchanged_snapshot");
      return;
    }

    const rows = rawCollections
      .map((item) => normalizeCollection(item, asOf))
      .filter(Boolean);
    if (!rows.length) throw new Error("YGIFT_NO_VALID_ROWS");

    await upsertCollections(env.DB, rows);
    await evaluateAlerts(env, asOf, now);

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO cron_state (state_key, state_value, updated_at)
         VALUES ('last_fetch', ?, ?)
         ON CONFLICT(state_key) DO UPDATE SET state_value=excluded.state_value, updated_at=excluded.updated_at`
      ).bind(String(now), now),
      env.DB.prepare(
        `INSERT INTO cron_state (state_key, state_value, updated_at)
         VALUES ('last_as_of', ?, ?)
         ON CONFLICT(state_key) DO UPDATE SET state_value=excluded.state_value, updated_at=excluded.updated_at`
      ).bind(String(asOf), now),
      env.DB.prepare(
        `INSERT INTO cron_state (state_key, state_value, updated_at)
         VALUES ('last_status', 'ok', ?)
         ON CONFLICT(state_key) DO UPDATE SET state_value='ok', updated_at=excluded.updated_at`
      ).bind(now)
    ]);
    await drainOutbox(env, MAX_OUTBOX_PER_CRON);
  } finally {
    await env.DB.prepare(
      "UPDATE cron_state SET state_value = '0', updated_at = ? WHERE state_key = 'job_lock' AND state_value = ?"
    ).bind(Date.now(), String(lockUntil)).run();
  }
}

async function setCronState(db, key, value) {
  const now = Date.now();
  await db.prepare(
    `INSERT INTO cron_state (state_key, state_value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(state_key) DO UPDATE SET state_value=excluded.state_value, updated_at=excluded.updated_at`
  ).bind(key, value, now).run();
}

async function upsertCollections(db, rows) {
  const statements = rows.map((row) => db.prepare(
    `INSERT INTO collections
     (collection_key, name, floor_ton, floor_usd, change_24h, change_7d,
      sales_24h, volume_24h_ton, telegram_listings, lowest_ask_market,
      snapshot_as_of, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(collection_key) DO UPDATE SET
       name=excluded.name,
       floor_ton=excluded.floor_ton,
       floor_usd=excluded.floor_usd,
       change_24h=excluded.change_24h,
       change_7d=excluded.change_7d,
       sales_24h=excluded.sales_24h,
       volume_24h_ton=excluded.volume_24h_ton,
       telegram_listings=excluded.telegram_listings,
       lowest_ask_market=excluded.lowest_ask_market,
       snapshot_as_of=excluded.snapshot_as_of,
       updated_at=excluded.updated_at`
  ).bind(
    row.collection_key, row.name, row.floor_ton, row.floor_usd,
    row.change_24h, row.change_7d, row.sales_24h,
    row.volume_24h_ton, row.telegram_listings,
    row.lowest_ask_market, row.snapshot_as_of, Date.now()
  ));

  // Keep D1 batches bounded rather than sending all records in one oversized batch.
  for (let index = 0; index < statements.length; index += 40) {
    await db.batch(statements.slice(index, index + 40));
  }
}

async function evaluateAlerts(env, asOf, now) {
  const result = await env.DB.prepare(
    `SELECT a.id AS alert_id, a.user_id, a.collection_key,
            a.enabled, a.threshold_pct, a.cooldown_minutes,
            a.armed, a.last_sent_at, a.last_snapshot_as_of,
            u.chat_id, u.lang, u.alerts_enabled AS user_alerts_enabled,
            u.blocked,
            c.name, c.floor_ton, c.floor_usd, c.change_24h,
            c.change_7d, c.sales_24h, c.volume_24h_ton,
            c.snapshot_as_of
     FROM alerts a
     JOIN users u ON u.tg_user_id = a.user_id
     JOIN collections c ON c.collection_key = a.collection_key
     WHERE a.enabled = 1 AND u.alerts_enabled = 1 AND u.blocked = 0
     ORDER BY a.id ASC`
  ).all();

  for (const alert of result.results) {
    const collection = {
      name: alert.name,
      floor_ton: alert.floor_ton,
      floor_usd: alert.floor_usd,
      change_24h: alert.change_24h,
      change_7d: alert.change_7d,
      sales_24h: alert.sales_24h,
      volume_24h_ton: alert.volume_24h_ton,
      snapshot_as_of: alert.snapshot_as_of
    };

    if (Number(collection.snapshot_as_of) !== Number(asOf)) continue;
    if (alert.last_snapshot_as_of && Number(alert.last_snapshot_as_of) >= asOf) continue;

    if (!alert.armed) {
      const rearmAt = -(Number(alert.threshold_pct) - 2);
      if (collection.change_24h !== null && collection.change_24h >= rearmAt) {
        await env.DB.prepare(
          "UPDATE alerts SET armed = 1, last_snapshot_as_of = ? WHERE id = ?"
        ).bind(asOf, alert.alert_id).run();
      } else {
        await env.DB.prepare(
          "UPDATE alerts SET last_snapshot_as_of = ? WHERE id = ?"
        ).bind(asOf, alert.alert_id).run();
      }
      continue;
    }

    const thresholdReached =
      collection.change_24h !== null &&
      collection.change_24h !== undefined &&
      collection.floor_ton !== null &&
      collection.floor_ton > 0 &&
      collection.change_24h <= -Number(alert.threshold_pct);
    const cooldownActive =
      alert.last_sent_at &&
      now - alert.last_sent_at < Number(alert.cooldown_minutes) * 60 * 1000;

    // If the threshold is reached during cooldown, disarm instead of
    // sending the same persistent condition again when cooldown expires.
    if (thresholdReached && cooldownActive) {
      await env.DB.prepare(
        "UPDATE alerts SET armed = 0, last_snapshot_as_of = ? WHERE id = ?"
      ).bind(asOf, alert.alert_id).run();
      continue;
    }

    if (!shouldTriggerAlert(alert, collection, now)) {
      await env.DB.prepare(
        "UPDATE alerts SET last_snapshot_as_of = ? WHERE id = ?"
      ).bind(asOf, alert.alert_id).run();
      continue;
    }

    const lang = alert.lang === "en" ? "en" : "ru";
    const text = buildAlertMessage(collection, alert, lang, asOf);
    const dedupeKey = `alert:${alert.alert_id}:${asOf}`;
    const eventTime = now;

    // Event, outbox row and disarm update are committed atomically.
    await env.DB.batch([
      env.DB.prepare(
        `INSERT OR IGNORE INTO alert_events
         (alert_id, snapshot_as_of, event_type, created_at)
         VALUES (?, ?, 'floor_drop', ?)`
      ).bind(alert.alert_id, asOf, eventTime),
      env.DB.prepare(
        `INSERT OR IGNORE INTO outbox
         (user_id, chat_id, dedupe_key, message_text, status,
          attempts, next_attempt_at, created_at)
         VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)`
      ).bind(alert.user_id, alert.chat_id, dedupeKey, text, now, now),
      env.DB.prepare(
        `UPDATE alerts
         SET armed = 0, last_sent_at = ?, last_snapshot_as_of = ?
         WHERE id = ?`
      ).bind(now, asOf, alert.alert_id)
    ]);
  }
}

function buildAlertMessage(collection, alert, lang, asOf) {
  const floor = collection.floor_ton == null ? "—" : `${formatNumber(collection.floor_ton)} TON`;
  const change = collection.change_24h == null ? "—" : `${formatSigned(collection.change_24h)}%`;
  const sales = collection.sales_24h == null ? "—" : String(collection.sales_24h);
  const volume = collection.volume_24h_ton == null ? "—" : `${formatNumber(collection.volume_24h_ton)} TON`;
  const time = new Date(asOf).toISOString().replace("T", " ").slice(0, 16) + " UTC";

  if (lang === "en") {
    return `📉 Gift Deal Radar — floor movement\n\nCollection: ${collection.name}\nFloor: ${floor}\n24h change: ${change}\nSales: ${sales}\nVolume: ${volume}\nYour threshold: -${alert.threshold_pct}%\nSnapshot: ${time}\n\nThis reports a change in public estimates. It is not a purchase recommendation or a guarantee that an item is available.\n\nOpen Radar: ${"https://t.me/TheGiftDealRadarBot/radar"}`;
  }
  return `📉 Gift Deal Radar — изменение floor\n\nКоллекция: ${collection.name}\nFloor: ${floor}\nИзменение за 24 ч: ${change}\nПродажи: ${sales}\nОбъём: ${volume}\nВаш порог: −${alert.threshold_pct}%\nСнимок: ${time}\n\nЭто уведомление об изменении публичной оценки, а не рекомендация к покупке или гарантия доступности подарка.\n\nОткрыть Radar: https://t.me/TheGiftDealRadarBot/radar`;
}

// -----------------------------------------------------------------------------
// Durable outbox delivery
// -----------------------------------------------------------------------------

async function drainOutbox(env, limit = MAX_OUTBOX_PER_CRON) {
  const result = await env.DB.prepare(
    `SELECT id, user_id, chat_id, message_text, attempts
     FROM outbox
     WHERE status = 'pending' AND next_attempt_at <= ?
     ORDER BY id ASC LIMIT ?`
  ).bind(Date.now(), limit).all();

  for (const item of result.results) {
    const owner = await env.DB.prepare(
      "SELECT alerts_enabled, blocked FROM users WHERE tg_user_id = ?"
    ).bind(item.user_id).first();
    if (!owner || !owner.alerts_enabled || owner.blocked) {
      await env.DB.prepare(
        "UPDATE outbox SET status = 'cancelled' WHERE id = ? AND status = 'pending'"
      ).bind(item.id).run();
      continue;
    }
    try {
      await telegram(env, "sendMessage", {
        chat_id: item.chat_id,
        text: item.message_text,
        disable_web_page_preview: true
      });
      await env.DB.prepare(
        `UPDATE outbox SET status = 'sent', sent_at = ?
         WHERE id = ? AND status = 'pending'`
      ).bind(Date.now(), item.id).run();
    } catch (error) {
      const code = Number(error.telegramCode || 0);
      const attempts = Number(item.attempts || 0) + 1;

      if (code === 403) {
        await env.DB.batch([
          env.DB.prepare(
            "UPDATE users SET blocked = 1, alerts_enabled = 0, updated_at = ? WHERE tg_user_id = ?"
          ).bind(Date.now(), item.user_id),
          env.DB.prepare(
            "UPDATE outbox SET status = 'failed', attempts = ? WHERE id = ?"
          ).bind(attempts, item.id)
        ]);
        continue;
      }

      if (attempts >= 6) {
        await env.DB.prepare(
          "UPDATE outbox SET status = 'failed', attempts = ? WHERE id = ?"
        ).bind(attempts, item.id).run();
        continue;
      }

      const retrySeconds = Number(error.retryAfter || 0);
      const backoffMs = retrySeconds > 0
        ? retrySeconds * 1000
        : Math.min(60 * 60 * 1000, 30 * 1000 * (2 ** (attempts - 1)));
      await env.DB.prepare(
        `UPDATE outbox
         SET attempts = ?, next_attempt_at = ?
         WHERE id = ? AND status = 'pending'`
      ).bind(attempts, Date.now() + backoffMs, item.id).run();
    }
  }
}

// -----------------------------------------------------------------------------
// Formatting helpers
// -----------------------------------------------------------------------------

function formatNumber(value) {
  return Number(value).toLocaleString("en-US", { maximumFractionDigits: 3 });
}

function formatSigned(value) {
  const n = Number(value);
  return `${n > 0 ? "+" : ""}${n.toFixed(1)}`;
}
