PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  tg_user_id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  lang TEXT NOT NULL DEFAULT 'ru' CHECK (lang IN ('ru', 'en')),
  alerts_enabled INTEGER NOT NULL DEFAULT 0 CHECK (alerts_enabled IN (0, 1)),
  blocked INTEGER NOT NULL DEFAULT 0 CHECK (blocked IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS collections (
  collection_key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  floor_ton REAL,
  floor_usd REAL,
  change_24h REAL,
  change_7d REAL,
  sales_24h INTEGER,
  volume_24h_ton REAL,
  telegram_listings INTEGER,
  lowest_ask_market TEXT,
  snapshot_as_of INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS watchlists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  collection_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, collection_key),
  FOREIGN KEY (user_id) REFERENCES users(tg_user_id) ON DELETE CASCADE,
  FOREIGN KEY (collection_key) REFERENCES collections(collection_key) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  collection_key TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  threshold_pct REAL NOT NULL DEFAULT 5.0 CHECK (threshold_pct > 0 AND threshold_pct <= 50),
  cooldown_minutes INTEGER NOT NULL DEFAULT 720 CHECK (cooldown_minutes >= 60),
  armed INTEGER NOT NULL DEFAULT 1 CHECK (armed IN (0, 1)),
  last_sent_at INTEGER,
  last_snapshot_as_of INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, collection_key),
  FOREIGN KEY (user_id) REFERENCES users(tg_user_id) ON DELETE CASCADE,
  FOREIGN KEY (collection_key) REFERENCES collections(collection_key) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS alert_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  alert_id INTEGER NOT NULL,
  snapshot_as_of INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (alert_id, snapshot_as_of, event_type),
  FOREIGN KEY (alert_id) REFERENCES alerts(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  message_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sent', 'failed', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  FOREIGN KEY (user_id) REFERENCES users(tg_user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS bot_updates (
  update_id INTEGER PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'processing'
    CHECK (status IN ('processing', 'processed', 'failed')),
  created_at INTEGER NOT NULL,
  processed_at INTEGER
);

CREATE TABLE IF NOT EXISTS cron_state (
  state_key TEXT PRIMARY KEY,
  state_value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_watchlists_user_created
  ON watchlists(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_alerts_active
  ON alerts(enabled, user_id, collection_key);

CREATE INDEX IF NOT EXISTS idx_outbox_ready
  ON outbox(status, next_attempt_at, id);

CREATE INDEX IF NOT EXISTS idx_bot_updates_status
  ON bot_updates(status, created_at);

CREATE INDEX IF NOT EXISTS idx_collections_snapshot
  ON collections(snapshot_as_of);
