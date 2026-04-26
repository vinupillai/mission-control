import type { DatabaseSync } from 'node:sqlite';

const SCHEMA_VERSION = 2;

const DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS db_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    session_id TEXT PRIMARY KEY,
    runtime TEXT NOT NULL,
    cwd TEXT NOT NULL,
    model TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    last_event_at TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('running','completed','errored','orphaned')),
    total_input_tokens INTEGER NOT NULL DEFAULT 0,
    total_output_tokens INTEGER NOT NULL DEFAULT 0,
    total_cached_tokens INTEGER NOT NULL DEFAULT 0,
    total_reasoning_tokens INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_runtime_started ON sessions(runtime, started_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status)`,
  `CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(session_id),
    runtime TEXT NOT NULL,
    kind TEXT NOT NULL,
    ts TEXT NOT NULL,
    model TEXT,
    text TEXT,
    tokens_input INTEGER,
    tokens_output INTEGER,
    tokens_cached INTEGER,
    tokens_reasoning INTEGER,
    content_hash TEXT NOT NULL,
    raw_json TEXT NOT NULL,
    UNIQUE(session_id, ts, kind, content_hash)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_events_session_ts ON events(session_id, ts)`,
  `CREATE INDEX IF NOT EXISTS idx_events_kind_ts ON events(kind, ts)`,
  `CREATE TRIGGER IF NOT EXISTS events_no_update
    BEFORE UPDATE ON events BEGIN
      SELECT RAISE(FAIL, 'events is append-only');
    END`,
  `CREATE TRIGGER IF NOT EXISTS events_no_delete
    BEFORE DELETE ON events BEGIN
      SELECT RAISE(FAIL, 'events is append-only');
    END`,
  `CREATE TABLE IF NOT EXISTS tool_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(session_id),
    runtime TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    tool_args_json TEXT,
    tool_result_summary TEXT,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    duration_ms INTEGER,
    status TEXT NOT NULL CHECK(status IN ('completed','errored','orphaned')),
    mcp_server TEXT,
    mcp_tool TEXT,
    error_text TEXT,
    UNIQUE(session_id, tool_name, started_at)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_toolcalls_session ON tool_calls(session_id, started_at)`,
  `CREATE INDEX IF NOT EXISTS idx_toolcalls_tool ON tool_calls(tool_name)`,
  `CREATE INDEX IF NOT EXISTS idx_toolcalls_mcp ON tool_calls(mcp_server, mcp_tool)`,
  `CREATE TABLE IF NOT EXISTS sync_watermarks (
    runtime TEXT NOT NULL,
    path TEXT NOT NULL,
    byte_offset INTEGER NOT NULL DEFAULT 0,
    content_hash TEXT,
    last_synced_at TEXT NOT NULL,
    PRIMARY KEY (runtime, path)
  )`,
  `CREATE TABLE IF NOT EXISTS events_deadletter (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    received_at TEXT NOT NULL DEFAULT (datetime('now')),
    source TEXT NOT NULL CHECK(source IN ('otlp_logs','otlp_metrics','jsonl_sync','stream_parser')),
    runtime_namespace TEXT,
    reason TEXT NOT NULL,
    payload_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_deadletter_received ON events_deadletter(received_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_deadletter_source ON events_deadletter(source)`,
  `CREATE TABLE IF NOT EXISTS cost_ledger_daily (
    bucket_date_local TEXT NOT NULL,
    runtime TEXT NOT NULL,
    project_slug TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cached_tokens INTEGER NOT NULL DEFAULT 0,
    reasoning_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL NOT NULL DEFAULT 0,
    refreshed_at TEXT NOT NULL,
    PRIMARY KEY (bucket_date_local, runtime, project_slug, model)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_costledger_runtime_date ON cost_ledger_daily(runtime, bucket_date_local DESC)`,
  `CREATE TABLE IF NOT EXISTS model_pricing (
    provider TEXT NOT NULL,
    model_id TEXT NOT NULL,
    input_usd_per_mtok REAL NOT NULL,
    output_usd_per_mtok REAL NOT NULL,
    cached_usd_per_mtok REAL NOT NULL DEFAULT 0,
    reasoning_usd_per_mtok REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (provider, model_id)
  )`,
];

export function runMigrations(db: DatabaseSync): void {
  db.exec('BEGIN');
  try {
    for (const stmt of DDL) {
      db.exec(stmt);
    }
    seedModelPricing(db);
    db.prepare(
      `INSERT INTO db_meta(key, value) VALUES ('schema_version', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    ).run(String(SCHEMA_VERSION));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function seedModelPricing(db: DatabaseSync): void {
  const rows: Array<[string, string, number, number, number, number]> = [
    // [provider, model_id, input/M, output/M, cached/M, reasoning/M] in USD
    ['anthropic', 'claude-sonnet-4-6', 3.0, 15.0, 0.30, 0],
    ['anthropic', 'claude-opus-4-7', 15.0, 75.0, 1.50, 0],
    ['anthropic', 'claude-haiku-4-5-20251001', 0.80, 4.0, 0.08, 0],
    // Stubs — Phase 2 fills these
    ['openai', 'codex-default', 0, 0, 0, 0],
    ['google', 'gemini-default', 0, 0, 0, 0],
  ];
  const stmt = db.prepare(
    `INSERT INTO model_pricing (provider, model_id, input_usd_per_mtok, output_usd_per_mtok, cached_usd_per_mtok, reasoning_usd_per_mtok)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(provider, model_id) DO NOTHING`
  );
  for (const r of rows) {
    stmt.run(...r);
  }
}
