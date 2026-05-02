"""SQLite connection + idempotent schema migrations.

Single .db file under ~/.mission-control/ per the build spec. WAL mode for
concurrent reader / writer safety. Raw SQL only — no ORM.
"""
from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator


DB_DIR = Path(os.environ.get("MC_DATA_DIR", str(Path.home() / ".mission-control")))
DB_PATH = DB_DIR / "mission-control.db"


def _ensure_dir() -> None:
    DB_DIR.mkdir(parents=True, exist_ok=True)


def connect() -> sqlite3.Connection:
    _ensure_dir()
    conn = sqlite3.connect(DB_PATH, timeout=10.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


@contextmanager
def transaction(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    """Wrap multi-row writes in BEGIN IMMEDIATE so concurrent heartbeats
    don't double-materialize. Per spec — the schedule materializer needs this."""
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise


def _migrate_add_column(conn: sqlite3.Connection, table: str, col: str, col_type: str) -> None:
    """Idempotent column add. Skip silently if it already exists."""
    cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}
    if col not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {col_type}")


def init_schema(conn: sqlite3.Connection) -> None:
    """Phase 2.0 minimum schema: sessions, tool_calls, token_usage, sync_state.

    The full schema from the spec lands here progressively as Phase 2 hubs
    require it (otel_events, ops_*, mcp_*, skills, etc.)."""

    conn.execute("""
        CREATE TABLE IF NOT EXISTS sessions (
            session_id           TEXT PRIMARY KEY,
            project              TEXT,
            cwd                  TEXT,
            git_branch           TEXT,
            model                TEXT,
            started_at           TEXT,
            ended_at             TEXT,
            input_tokens         INTEGER NOT NULL DEFAULT 0,
            output_tokens        INTEGER NOT NULL DEFAULT 0,
            cache_read_tokens    INTEGER NOT NULL DEFAULT 0,
            cache_create_tokens  INTEGER NOT NULL DEFAULT 0,
            total_tokens         INTEGER NOT NULL DEFAULT 0,
            cost_usd             REAL    NOT NULL DEFAULT 0,
            tool_count           INTEGER NOT NULL DEFAULT 0,
            error_count          INTEGER NOT NULL DEFAULT 0,
            duration_ms          INTEGER,
            assistant_turns      INTEGER NOT NULL DEFAULT 0,
            user_turns           INTEGER NOT NULL DEFAULT 0,
            file_path            TEXT,
            file_mtime           REAL,
            synced_at            TEXT
        )
    """)

    conn.execute("""
        CREATE TABLE IF NOT EXISTS tool_calls (
            tool_use_id   TEXT PRIMARY KEY,
            session_id    TEXT NOT NULL,
            tool_name     TEXT NOT NULL,
            ts            TEXT NOT NULL,
            duration_ms   INTEGER,
            error         TEXT,
            FOREIGN KEY (session_id) REFERENCES sessions(session_id)
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_tool_calls_name_ts ON tool_calls(tool_name, ts)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_tool_calls_session ON tool_calls(session_id)")
    # Time-bucket queries (activity timeline) scan WHERE ts >= ? AND ts < ?.
    # Without this index they full-scan tool_calls; with it we hit O(log n).
    conn.execute("CREATE INDEX IF NOT EXISTS idx_tool_calls_ts ON tool_calls(ts)")

    # Per-session × date × model token deltas. Reseeds token_usage cheaply
    # on incremental syncs — only changed files contribute new rows.
    conn.execute("""
        CREATE TABLE IF NOT EXISTS session_token_deltas (
            session_id          TEXT NOT NULL,
            date                TEXT NOT NULL,
            model               TEXT NOT NULL,
            input_tokens        INTEGER NOT NULL DEFAULT 0,
            output_tokens       INTEGER NOT NULL DEFAULT 0,
            cache_read_tokens   INTEGER NOT NULL DEFAULT 0,
            cache_create_tokens INTEGER NOT NULL DEFAULT 0,
            cost_usd            REAL    NOT NULL DEFAULT 0,
            PRIMARY KEY (session_id, date, model)
        )
    """)

    conn.execute("""
        CREATE TABLE IF NOT EXISTS token_usage (
            date                 TEXT NOT NULL,
            model                TEXT NOT NULL,
            source               TEXT NOT NULL DEFAULT 'ide',
            input_tokens         INTEGER NOT NULL DEFAULT 0,
            output_tokens        INTEGER NOT NULL DEFAULT 0,
            cache_read_tokens    INTEGER NOT NULL DEFAULT 0,
            cache_create_tokens  INTEGER NOT NULL DEFAULT 0,
            cost_usd             REAL NOT NULL DEFAULT 0,
            sessions             INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (date, model, source)
        )
    """)

    conn.execute("""
        CREATE TABLE IF NOT EXISTS sync_state (
            file_path     TEXT PRIMARY KEY,
            file_mtime    REAL,
            file_size     INTEGER,
            last_offset   INTEGER NOT NULL DEFAULT 0,
            last_synced   TEXT
        )
    """)

    # Wave-1 closing-loop substrate. Every "apply" mutation against the user's
    # claude-code harness lands here — preview rows for dry-runs, applied
    # rows for committed writes, failed rows when the apply phase blew up
    # after a preview was already logged. Append-only; the audit log surface
    # never deletes rows, only filters them.
    conn.execute("""
        CREATE TABLE IF NOT EXISTS actions_log (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            kind          TEXT NOT NULL,
            target_path   TEXT NOT NULL,
            status        TEXT NOT NULL,
            diff_text     TEXT,
            payload_json  TEXT,
            pattern_id    TEXT,
            created_at    TEXT NOT NULL,
            applied_at    TEXT,
            error         TEXT
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_actions_log_created ON actions_log(created_at DESC)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_actions_log_kind ON actions_log(kind)")
    # Phase 3 — outcome tracking. `uninstalled_at` flips to a timestamp when
    # an applied action is reversed via /api/actions/uninstall; status moves
    # 'applied' → 'reverted'. Append-only audit invariant preserved (no row
    # deletion; the reversal is a state transition, not erasure).
    _migrate_add_column(conn, "actions_log", "uninstalled_at", "TEXT")


def reset_db() -> None:
    """Dev helper — drop every table. Not exposed via API."""
    if DB_PATH.exists():
        DB_PATH.unlink()
