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


# `or` (not the .get default) so an empty `MC_DATA_DIR=` line in .env
# doesn't override the home-dir fallback. dotenv loads empty values as
# empty strings, which `os.environ.get("KEY", default)` won't replace.
DB_DIR = Path(os.environ.get("MC_DATA_DIR") or str(Path.home() / ".mission-control"))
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

    # Phase — rich error capture. The `error` column historically only carried
    # the literal flag 'tool_result.is_error'; the actual error text from the
    # JSONL tool_result.content was discarded. Adding `error_text` lets the
    # session-errors drill sheet show the user what actually went wrong.
    # Truncated to ~4 KB at write time to keep row size sane.
    _migrate_add_column(conn, "tool_calls", "error_text", "TEXT")

    # Multi-runtime seam — every observed session and every applied action
    # carries a `runtime` ('claude_code' | 'codex' | 'gemini_cli' | …) and
    # the `runtime_version` captured at write time. Existing rows backfill
    # to 'claude_code' so the dashboard's pre-seam history doesn't move.
    # tool_calls and session_token_deltas inherit runtime via session_id —
    # carrying it on those tables would duplicate state without buying us
    # anything (the join is already there). actions_log gets its own copy
    # because an Apply mutates the substrate of the runtime that was active
    # at install time, and that's a property of the action — not the
    # session it might have come from (some Applies have no source session).
    _migrate_add_column(conn, "sessions",     "runtime",          "TEXT NOT NULL DEFAULT 'claude_code'")
    _migrate_add_column(conn, "sessions",     "runtime_version",  "TEXT")
    # `thinking_count` — number of `{type: "thinking"}` content blocks
    # observed across the session's assistant messages. Drives the
    # model-fit classifier's "do not downgrade" gate. Old rows default
    # to 0 (effectively "unknown / pre-feature") until force-resync.
    _migrate_add_column(conn, "sessions",     "thinking_count",   "INTEGER NOT NULL DEFAULT 0")
    _migrate_add_column(conn, "actions_log",  "runtime",          "TEXT NOT NULL DEFAULT 'claude_code'")
    _migrate_add_column(conn, "actions_log",  "runtime_version",  "TEXT")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_sessions_runtime ON sessions(runtime)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_actions_log_runtime ON actions_log(runtime)")

    # Runtime lifecycle — user-controlled state machine layered on top of the
    # detection signal. Adapters self-register at import; this table tracks
    # which runtimes the user has opted into, paused, or removed. Status
    # values: 'active' (ingest runs, switcher shows green), 'inactive' (data
    # preserved, ingest skipped, switcher shows paused). Absence of a row =
    # 'discovered' if detect()=True else 'not_detected'. Status is the only
    # mutable field; added_at / deactivated_at are audit timestamps.
    conn.execute("""
        CREATE TABLE IF NOT EXISTS runtime_lifecycle (
            id              TEXT PRIMARY KEY,
            status          TEXT NOT NULL CHECK (status IN ('active', 'inactive')),
            added_at        TEXT NOT NULL,
            deactivated_at  TEXT
        )
    """)
    # One-time migration courtesy: any runtime that already has session rows
    # before this column landed gets auto-activated, so existing users don't
    # face a blank dashboard on the upgrade. Net-new runtimes (registered
    # but no sessions yet) stay 'discovered' until the user explicitly Adds
    # them — that's the new gate this feature introduces. INSERT OR IGNORE
    # makes the migration idempotent across boots.
    rows = conn.execute(
        "SELECT runtime, MIN(started_at) AS first_seen FROM sessions GROUP BY runtime"
    ).fetchall()
    for r in rows:
        rid = r["runtime"]
        first = r["first_seen"] or _now_iso()
        conn.execute(
            "INSERT OR IGNORE INTO runtime_lifecycle (id, status, added_at) VALUES (?, 'active', ?)",
            (rid, first),
        )

    # Per-date rate history — DB-backed source of truth for cost
    # computation. Lives in its own module so the rates package owns its
    # own migration; we just call it here so init_schema is the single
    # entry point every server-side caller already invokes.
    try:
        from runtimes.rates.history import init_schema as _init_rate_history  # noqa: PLC0415
        _init_rate_history(conn)
    except ImportError:
        pass


def _now_iso() -> str:
    """Local helper to avoid importing datetime at module top — keeps the
    db module's cold-import surface thin."""
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat()


def get_runtime_lifecycle(conn: sqlite3.Connection) -> dict[str, dict[str, object]]:
    """Snapshot the lifecycle table keyed by runtime id. Empty dict when no
    rows exist — callers treat absence as 'discovered' / 'not_detected'."""
    out: dict[str, dict[str, object]] = {}
    for r in conn.execute("SELECT id, status, added_at, deactivated_at FROM runtime_lifecycle"):
        out[r["id"]] = {
            "status": r["status"],
            "added_at": r["added_at"],
            "deactivated_at": r["deactivated_at"],
        }
    return out


def reset_db() -> None:
    """Dev helper — drop every table. Not exposed via API."""
    if DB_PATH.exists():
        DB_PATH.unlink()
