import type { DatabaseSync } from 'node:sqlite';

const SCHEMA_VERSION = 1;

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
];

export function runMigrations(db: DatabaseSync): void {
  db.exec('BEGIN');
  try {
    for (const stmt of DDL) {
      db.exec(stmt);
    }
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
