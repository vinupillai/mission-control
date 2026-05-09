"""Scrape ~/.claude/projects/<hash>/<sid>.jsonl into SQLite.

Per the spec:
 - Parse line-by-line, accumulate token usage by model.
 - Pair tool_use → tool_result by tool_use_id; cap duration at 10 min.
 - Use DATE(timestamp, 'localtime') for day bucketing — UTC bucketing breaks
   evening sessions at the day boundary.
 - Sync is incremental: only re-parse files whose mtime > the stored mtime.
 - For active sessions (no end-of-stream marker), parse from scratch each tick
   so token totals stay current.
"""
from __future__ import annotations

import json
import os
import sqlite3
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable

from db import connect, init_schema
# Costs are computed from the per-date rate history table (`rate_history`)
# rather than a "current rates" snapshot. The fetcher writes a new history
# row whenever upstream rates change; lookups by session date pick the row
# in effect on that date. Net effect: a future Anthropic price change does
# NOT retroactively rewrite costs on sessions that have already been
# consumed. The legacy hardcoded `pricing.py` table was deleted because
# it drifted from upstream (Opus 4-5/6/7 was priced at the Opus-3 rate).
from runtimes.rates import RateHistoryCache


CLAUDE_PROJECTS_DIR = Path(os.environ.get(
    "MC_CLAUDE_PROJECTS_DIR",
    str(Path.home() / ".claude" / "projects"),
))
TOOL_DURATION_CAP_MS = 10 * 60 * 1000  # 10 min — anything longer is an orphan


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _project_name(folder: str) -> str:
    """The Claude folder name encodes the cwd with `-` separators —
    `-Users-vinu-Documents-personal-projects-mission-control`. Strip the
    home dir to get a tilde-prefixed display name."""
    s = folder.replace("-", "/")
    if s.startswith("//"):
        s = s[1:]  # leading double-slash artefact
    return s


def _local_date(ts_iso: str) -> str:
    """Convert ISO 8601 (assumed UTC) → local-time YYYY-MM-DD per spec."""
    if ts_iso.endswith("Z"):
        ts_iso = ts_iso[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(ts_iso)
    except ValueError:
        return "1970-01-01"
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone().strftime("%Y-%m-%d")


def _ts_to_ms(ts_iso: str) -> int | None:
    if not ts_iso:
        return None
    if ts_iso.endswith("Z"):
        ts_iso = ts_iso[:-1] + "+00:00"
    try:
        return int(datetime.fromisoformat(ts_iso).timestamp() * 1000)
    except ValueError:
        return None


# ---------------------------------------------------------------------------
# Per-file accumulator
# ---------------------------------------------------------------------------

class _SessionAggregate:
    __slots__ = (
        "session_id", "project", "cwd", "git_branch", "model",
        "started_at", "ended_at",
        "input_tokens", "output_tokens", "cache_read_tokens", "cache_create_tokens",
        "tool_uses", "tool_calls", "errors", "assistant_turns", "user_turns",
        "thinking_count",
        "model_breakdown",
        "_rates",
    )

    def __init__(self, session_id: str, rates: RateHistoryCache) -> None:
        self.session_id = session_id
        self.project: str | None = None
        self.cwd: str | None = None
        self.git_branch: str | None = None
        self.model: str | None = None
        self.started_at: str | None = None
        self.ended_at: str | None = None
        self.input_tokens = 0
        self.output_tokens = 0
        self.cache_read_tokens = 0
        self.cache_create_tokens = 0
        self.tool_uses: dict[str, tuple[str, str]] = {}  # id → (name, ts_iso)
        # rows: (tool_use_id, session_id, tool_name, ts_iso, duration_ms, error)
        self.tool_calls: list[tuple[str, str, str, str, int | None, str | None]] = []
        self.errors = 0
        self.assistant_turns = 0
        self.user_turns = 0
        # Number of `{type: "thinking"}` content blocks across all
        # assistant messages. Strong reasoning-load signal — sessions
        # with active thinking blocks are doing work that benefits
        # from a premium model. Surfaced to the model-fit classifier
        # as a "do not downgrade" gate.
        self.thinking_count = 0
        # Per-(date, model) → dict of token deltas + cost. Drives token_usage.
        self.model_breakdown: dict[tuple[str, str], dict[str, float]] = defaultdict(
            lambda: {"input": 0, "output": 0, "cache_read": 0, "cache_create": 0, "cost": 0.0}
        )
        # Snapshot of `rate_history` keyed by (provider, model). Per-message
        # cost lookups hit RAM, not SQLite.
        self._rates = rates

    # -- ingestion -------------------------------------------------------

    def feed(self, rec: dict) -> None:
        t = rec.get("type")
        ts = rec.get("timestamp")

        if not self.cwd and rec.get("cwd"):
            self.cwd = rec["cwd"]
            # Project = cwd basename (the directory the user is working in).
            # Do NOT route this through `_project_name` — that helper decodes
            # Claude's `-`-separated FOLDER names (e.g. `-Users-vinu-…`) and
            # would mangle a basename like `mission-control` into
            # `mission/control`, breaking every `/project/<slug>` URL since
            # TanStack treats the slash as a path separator.
            self.project = Path(rec["cwd"]).name
        if not self.git_branch and rec.get("gitBranch"):
            self.git_branch = rec["gitBranch"]

        if ts:
            if not self.started_at or ts < self.started_at:
                self.started_at = ts
            if not self.ended_at or ts > self.ended_at:
                self.ended_at = ts

        if t == "user":
            self.user_turns += 1
            self._scan_user_content(rec)
        elif t == "assistant":
            self.assistant_turns += 1
            self._scan_assistant(rec, ts)

    def _scan_assistant(self, rec: dict, ts: str | None) -> None:
        msg = rec.get("message") or {}
        if not isinstance(msg, dict):
            return
        model = msg.get("model")
        if model and not self.model:
            self.model = model

        # Skip system-injected synthetic assistant messages — they carry
        # `model: "<synthetic>"` with zero usage and would clutter the
        # per-model rollup without changing any sum.
        if model == "<synthetic>":
            return

        usage = msg.get("usage") or {}
        if isinstance(usage, dict):
            i = int(usage.get("input_tokens") or 0)
            o = int(usage.get("output_tokens") or 0)
            r = int(usage.get("cache_read_input_tokens") or 0)
            c = int(usage.get("cache_creation_input_tokens") or 0)
            self.input_tokens += i
            self.output_tokens += o
            self.cache_read_tokens += r
            self.cache_create_tokens += c
            if ts and (i or o or r or c):
                day = _local_date(ts)
                key = (day, model or "unknown")
                slot = self.model_breakdown[key]
                slot["input"] += i
                slot["output"] += o
                slot["cache_read"] += r
                slot["cache_create"] += c
                # Cost is resolved against the rate that was in effect on
                # `day` — not "today's" rate. Future vendor price changes
                # write a new history row with effective_from=today; old
                # sessions keep their compute-time rate forever.
                slot["cost"] += self._rates.cost(
                    "anthropic", model or "", day, i, o, r, c,
                )

        # Tool use + thinking blocks
        for c in msg.get("content") or []:
            if not isinstance(c, dict):
                continue
            ctype = c.get("type")
            if ctype == "tool_use":
                tid = c.get("id")
                tname = c.get("name") or "unknown"
                if tid and ts:
                    self.tool_uses[tid] = (tname, ts)
            elif ctype == "thinking":
                # Each thinking block counts once; their length matters
                # for cost (tracked via output_tokens) but the count
                # alone is a sufficient classifier signal.
                self.thinking_count += 1

    def _scan_user_content(self, rec: dict) -> None:
        msg = rec.get("message") or {}
        content = msg.get("content")
        if not isinstance(content, list):
            return
        for c in content:
            if not isinstance(c, dict) or c.get("type") != "tool_result":
                continue
            tuid = c.get("tool_use_id")
            if not tuid:
                continue
            pair = self.tool_uses.pop(tuid, None)
            if not pair:
                continue
            name, start_ts = pair
            end_ts = rec.get("timestamp")
            duration = None
            if start_ts and end_ts:
                a, b = _ts_to_ms(start_ts), _ts_to_ms(end_ts)
                if a is not None and b is not None and b >= a:
                    d = b - a
                    duration = d if d <= TOOL_DURATION_CAP_MS else TOOL_DURATION_CAP_MS
            err = None
            if c.get("is_error"):
                err = "tool_result.is_error"
                self.errors += 1
            self.tool_calls.append((tuid, self.session_id, name, start_ts, duration, err))


# ---------------------------------------------------------------------------
# Whole-tree sync
# ---------------------------------------------------------------------------

def sync(verbose: bool = False) -> dict[str, int]:
    """Incremental JSONL → SQLite sync.

    Per-file mtime tracked in sync_state; files whose mtime hasn't advanced
    since the last sync are skipped entirely (no parse, no IO beyond stat()).
    This is the hot-path optimization that keeps the 30s sync loop cheap.

    Per-session token deltas live in session_token_deltas keyed by
    (session_id, date, model). When a session's file changes we DELETE its
    old deltas and INSERT new ones. token_usage is reseeded as a SUM aggregate
    over the deltas table — O(rows) but rows is small (~100s)."""

    if not CLAUDE_PROJECTS_DIR.exists():
        return {"files_total": 0, "files_changed": 0, "errors": 0, "skipped": 0}

    files = list(CLAUDE_PROJECTS_DIR.glob("*/*.jsonl"))
    files.sort(key=lambda p: p.stat().st_mtime, reverse=True)

    conn = connect()
    init_schema(conn)

    last_sync_state = {
        row["file_path"]: row["file_mtime"]
        for row in conn.execute("SELECT file_path, file_mtime FROM sync_state")
    }

    counts = {
        "files_total": 0, "files_changed": 0, "files_skipped": 0,
        "lines_parsed": 0, "errors": 0, "sessions_updated": 0,
    }
    cutoff_unix = time.time() - 60 * 60 * 24 * 60  # last 60 days only

    changed_files: list[Path] = []
    for fp in files:
        try:
            stat = fp.stat()
        except FileNotFoundError:
            continue
        counts["files_total"] += 1
        if stat.st_mtime < cutoff_unix:
            counts["files_skipped"] += 1
            continue
        prev_mtime = last_sync_state.get(str(fp))
        if prev_mtime is not None and stat.st_mtime <= prev_mtime:
            counts["files_skipped"] += 1
            continue
        changed_files.append(fp)

    if not changed_files:
        # Fast path — nothing changed. Cheap; just stat()ed every file.
        conn.close()
        if verbose:
            print(f"sync: {counts} (no changes)")
        return counts

    counts["files_changed"] = len(changed_files)

    # Snapshot the rate-history table once at the top of the pass — every
    # per-message cost lookup hits this in-RAM cache instead of SQLite.
    rates_cache = RateHistoryCache(conn)

    for fp in changed_files:
        sid = fp.stem
        agg = _SessionAggregate(sid, rates_cache)
        try:
            with fp.open("r", encoding="utf-8", errors="replace") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    counts["lines_parsed"] += 1
                    try:
                        rec = json.loads(line)
                    except json.JSONDecodeError:
                        counts["errors"] += 1
                        continue
                    if not isinstance(rec, dict):
                        continue
                    agg.feed(rec)
        except OSError:
            counts["errors"] += 1
            continue

        if agg.assistant_turns == 0 and agg.user_turns == 0:
            # File present but empty/metadata-only — still mark synced so we
            # don't re-parse it on every tick.
            conn.execute(
                "INSERT OR REPLACE INTO sync_state (file_path, file_mtime, file_size, last_offset, last_synced) VALUES (?, ?, ?, 0, ?)",
                (str(fp), fp.stat().st_mtime, fp.stat().st_size, datetime.now(timezone.utc).isoformat()),
            )
            continue

        total = (
            agg.input_tokens + agg.output_tokens +
            agg.cache_read_tokens + agg.cache_create_tokens
        )
        cost = sum(slot["cost"] for slot in agg.model_breakdown.values())
        duration_ms: int | None = None
        if agg.started_at and agg.ended_at:
            a = _ts_to_ms(agg.started_at)
            b = _ts_to_ms(agg.ended_at)
            if a is not None and b is not None:
                duration_ms = max(0, b - a)

        # Replace the session's per-session data atomically.
        conn.execute("DELETE FROM tool_calls WHERE session_id = ?", (sid,))
        conn.execute("DELETE FROM session_token_deltas WHERE session_id = ?", (sid,))

        conn.execute(
            """INSERT INTO sessions (
                session_id, project, cwd, git_branch, model,
                started_at, ended_at,
                input_tokens, output_tokens, cache_read_tokens, cache_create_tokens,
                total_tokens, cost_usd, tool_count, error_count, duration_ms,
                assistant_turns, user_turns, thinking_count,
                file_path, file_mtime, synced_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(session_id) DO UPDATE SET
                project = excluded.project,
                cwd = excluded.cwd,
                git_branch = excluded.git_branch,
                model = excluded.model,
                started_at = excluded.started_at,
                ended_at = excluded.ended_at,
                input_tokens = excluded.input_tokens,
                output_tokens = excluded.output_tokens,
                cache_read_tokens = excluded.cache_read_tokens,
                cache_create_tokens = excluded.cache_create_tokens,
                total_tokens = excluded.total_tokens,
                cost_usd = excluded.cost_usd,
                tool_count = excluded.tool_count,
                error_count = excluded.error_count,
                duration_ms = excluded.duration_ms,
                assistant_turns = excluded.assistant_turns,
                user_turns = excluded.user_turns,
                thinking_count = excluded.thinking_count,
                file_path = excluded.file_path,
                file_mtime = excluded.file_mtime,
                synced_at = excluded.synced_at
            """,
            (
                sid, agg.project, agg.cwd, agg.git_branch, agg.model,
                agg.started_at, agg.ended_at,
                agg.input_tokens, agg.output_tokens,
                agg.cache_read_tokens, agg.cache_create_tokens,
                total, round(cost, 6), len(agg.tool_calls), agg.errors, duration_ms,
                agg.assistant_turns, agg.user_turns, agg.thinking_count,
                str(fp), fp.stat().st_mtime, datetime.now(timezone.utc).isoformat(),
            ),
        )

        if agg.tool_calls:
            conn.executemany(
                """INSERT OR REPLACE INTO tool_calls
                   (tool_use_id, session_id, tool_name, ts, duration_ms, error)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                agg.tool_calls,
            )

        if agg.model_breakdown:
            conn.executemany(
                """INSERT OR REPLACE INTO session_token_deltas
                   (session_id, date, model,
                    input_tokens, output_tokens,
                    cache_read_tokens, cache_create_tokens, cost_usd)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                [
                    (sid, day, model,
                     int(slot["input"]), int(slot["output"]),
                     int(slot["cache_read"]), int(slot["cache_create"]),
                     round(slot["cost"], 6))
                    for (day, model), slot in agg.model_breakdown.items()
                ],
            )

        conn.execute(
            "INSERT OR REPLACE INTO sync_state (file_path, file_mtime, file_size, last_offset, last_synced) VALUES (?, ?, ?, 0, ?)",
            (str(fp), fp.stat().st_mtime, fp.stat().st_size, datetime.now(timezone.utc).isoformat()),
        )
        counts["sessions_updated"] += 1

    # Reseed token_usage from the deltas table — cheap aggregate over a small
    # table (~100s of rows). No file reparse needed.
    conn.execute("DELETE FROM token_usage")
    conn.execute("""
        INSERT INTO token_usage
            (date, model, source,
             input_tokens, output_tokens,
             cache_read_tokens, cache_create_tokens, cost_usd, sessions)
        SELECT date, model, 'ide',
               SUM(input_tokens), SUM(output_tokens),
               SUM(cache_read_tokens), SUM(cache_create_tokens),
               SUM(cost_usd), COUNT(DISTINCT session_id)
        FROM session_token_deltas
        GROUP BY date, model
    """)

    conn.close()
    if verbose:
        print(f"sync: {counts}")
    return counts


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    out = sync(verbose=True)
    print(json.dumps(out, indent=2))
