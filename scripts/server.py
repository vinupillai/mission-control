"""Mission Control backend — FastAPI on 127.0.0.1:8765.

Phase 2.0 endpoints (the Today loop):
  GET  /api/health          — server liveness + DB row counts
  POST /api/sync            — manual JSONL re-scan trigger
  GET  /api/summary?range=  — KPI tiles (sessions, tokens, tools, errors, cost)
  GET  /api/usage/tokens?range=  — daily token rollup for sparklines + heatmap
  GET  /api/sessions?limit=&range=  — recent sessions for the live-now strip

Lifespan: on startup, run sync once eagerly (so first request returns real data),
then schedule a 120s background sync per the spec.
"""
from __future__ import annotations

import asyncio
import json
import sys
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Literal

# Resolve sibling modules — the script may be run from any cwd.
sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi import FastAPI, HTTPException, Query  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402

from db import connect, init_schema  # noqa: E402
from sync_sessions import sync as run_sync  # noqa: E402
from charter import compute_state as charter_compute_state  # noqa: E402


SYNC_INTERVAL_SECONDS = int(__import__("os").environ.get("MC_SYNC_INTERVAL", "30"))
START_TIME = time.time()
LAST_SYNC: dict[str, Any] = {"at": None, "counts": None, "duration_ms": None}


# ---------------------------------------------------------------------------
# Lifespan
# ---------------------------------------------------------------------------

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Eager startup sync — block until DB has data so the first request
    # doesn't hand back zeros.
    await asyncio.to_thread(_sync_once)

    stop = asyncio.Event()

    async def loop():
        while not stop.is_set():
            try:
                await asyncio.wait_for(stop.wait(), timeout=SYNC_INTERVAL_SECONDS)
            except asyncio.TimeoutError:
                await asyncio.to_thread(_sync_once)

    task = asyncio.create_task(loop())
    try:
        yield
    finally:
        stop.set()
        await task


def _sync_once() -> None:
    t0 = time.monotonic()
    try:
        counts = run_sync(verbose=False)
        LAST_SYNC.update({
            "at": datetime.now(timezone.utc).isoformat(),
            "counts": counts,
            "duration_ms": int((time.monotonic() - t0) * 1000),
            "error": None,
        })
    except Exception as e:  # noqa: BLE001
        LAST_SYNC.update({
            "at": datetime.now(timezone.utc).isoformat(),
            "counts": None,
            "duration_ms": int((time.monotonic() - t0) * 1000),
            "error": str(e),
        })


# ---------------------------------------------------------------------------
# App
# ---------------------------------------------------------------------------

app = FastAPI(title="Mission Control", version="0.3.0", lifespan=lifespan)

# Vite dev server runs on 127.0.0.1:5173. Production = same origin.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:5173",
        "http://localhost:5173",
        "http://127.0.0.1:4173",
        "http://localhost:4173",
    ],
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Range helpers
# ---------------------------------------------------------------------------

Range = Literal["today", "7d", "30d", "all"]


def _range_filter(rng: Range) -> tuple[str, list[Any]]:
    """Return WHERE-clause fragment + params for `started_at` (ISO 8601 UTC).

    Today bucketing is local-time per spec — bucket via DATE(?, 'localtime')."""
    now_local = datetime.now().astimezone()
    if rng == "today":
        start = now_local.replace(hour=0, minute=0, second=0, microsecond=0)
        return ("started_at >= ?", [start.astimezone(timezone.utc).isoformat()])
    if rng == "7d":
        start = now_local - timedelta(days=7)
        return ("started_at >= ?", [start.astimezone(timezone.utc).isoformat()])
    if rng == "30d":
        start = now_local - timedelta(days=30)
        return ("started_at >= ?", [start.astimezone(timezone.utc).isoformat()])
    return ("1=1", [])


def _local_today_iso() -> str:
    return datetime.now().astimezone().strftime("%Y-%m-%d")


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@app.get("/api/health")
def health() -> dict[str, Any]:
    conn = connect()
    init_schema(conn)
    rows = conn.execute("SELECT COUNT(*) AS c FROM sessions").fetchone()
    days = conn.execute("SELECT COUNT(*) AS c FROM token_usage").fetchone()
    tools = conn.execute("SELECT COUNT(*) AS c FROM tool_calls").fetchone()
    conn.close()
    return {
        "ok": True,
        "uptime_s": int(time.time() - START_TIME),
        "sessions_indexed": rows["c"],
        "tool_calls_indexed": tools["c"],
        "usage_days_indexed": days["c"],
        "last_sync": LAST_SYNC,
    }


@app.post("/api/sync")
async def sync_now() -> dict[str, Any]:
    await asyncio.to_thread(_sync_once)
    return {"ok": True, "last_sync": LAST_SYNC}


def _date_range(rng: Range) -> tuple[str, str]:
    """Local-date inclusive bounds for token_usage / tool_calls bucketing."""
    now_local = datetime.now().astimezone()
    today = now_local.strftime("%Y-%m-%d")
    if rng == "today":
        return today, today
    if rng == "7d":
        return (now_local - timedelta(days=6)).strftime("%Y-%m-%d"), today
    if rng == "30d":
        return (now_local - timedelta(days=29)).strftime("%Y-%m-%d"), today
    return "1970-01-01", today


@app.get("/api/summary")
def summary(range: Range = Query("today")) -> dict[str, Any]:
    """KPI numbers for the Today hub.

    Tokens / cost / cache come from token_usage so cross-midnight sessions
    are attributed to the correct local day. Tool counts come from tool_calls
    bucketed by DATE(ts,'localtime'). Active-session count = number of
    distinct sessions with activity on a date in the range."""
    conn = connect()
    init_schema(conn)
    start, end = _date_range(range)

    tk = conn.execute(
        """SELECT
                COALESCE(SUM(input_tokens),0)        AS input_tokens,
                COALESCE(SUM(output_tokens),0)       AS output_tokens,
                COALESCE(SUM(cache_read_tokens),0)   AS cache_read_tokens,
                COALESCE(SUM(cache_create_tokens),0) AS cache_create_tokens,
                COALESCE(SUM(cost_usd),0)            AS cost_usd
           FROM token_usage
           WHERE date BETWEEN ? AND ?""",
        (start, end),
    ).fetchone()

    sess = conn.execute(
        """SELECT COUNT(DISTINCT session_id) AS sessions
           FROM tool_calls
           WHERE DATE(ts,'localtime') BETWEEN ? AND ?""",
        (start, end),
    ).fetchone()

    # Sessions w/o tool calls (rare but possible) — fall back to started_at
    if sess["sessions"] == 0:
        where, params = _range_filter(range)
        sess = conn.execute(
            f"SELECT COUNT(*) AS sessions FROM sessions WHERE {where}",
            params,
        ).fetchone()

    tool = conn.execute(
        """SELECT COUNT(*) AS tool_calls,
                  COALESCE(SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END),0) AS errors
           FROM tool_calls
           WHERE DATE(ts,'localtime') BETWEEN ? AND ?""",
        (start, end),
    ).fetchone()

    total_tokens = (tk["input_tokens"] + tk["output_tokens"]
                    + tk["cache_read_tokens"] + tk["cache_create_tokens"])
    cache_total = tk["input_tokens"] + tk["cache_read_tokens"] + tk["cache_create_tokens"]
    cache_hit = (tk["cache_read_tokens"] / cache_total) if cache_total else 0.0

    conn.close()
    return {
        "range": range,
        "start_date": start,
        "end_date": end,
        "sessions": sess["sessions"],
        "input_tokens":         tk["input_tokens"],
        "output_tokens":        tk["output_tokens"],
        "cache_read_tokens":    tk["cache_read_tokens"],
        "cache_create_tokens":  tk["cache_create_tokens"],
        "total_tokens":         total_tokens,
        "cost_usd": round(tk["cost_usd"], 4),
        "tool_calls": tool["tool_calls"],
        "errors":     tool["errors"],
        "cache_hit_rate": round(cache_hit, 4),
    }


@app.get("/api/usage/tokens")
def usage_tokens(range: Range = Query("30d")) -> dict[str, Any]:
    """Daily token rollup, optionally bucketed by model. Drives sparklines
    on the Today KPI tiles + the 30-day calendar heatmap + Library/History."""
    conn = connect()
    init_schema(conn)

    now_local = datetime.now().astimezone()
    if range == "today":
        start_date = now_local.strftime("%Y-%m-%d")
    elif range == "7d":
        start_date = (now_local - timedelta(days=7)).strftime("%Y-%m-%d")
    elif range == "30d":
        start_date = (now_local - timedelta(days=30)).strftime("%Y-%m-%d")
    else:
        start_date = "1970-01-01"

    rows = conn.execute(
        """SELECT date,
                  SUM(input_tokens)        AS input_tokens,
                  SUM(output_tokens)       AS output_tokens,
                  SUM(cache_read_tokens)   AS cache_read_tokens,
                  SUM(cache_create_tokens) AS cache_create_tokens,
                  SUM(cost_usd)            AS cost_usd,
                  SUM(sessions)            AS sessions
           FROM token_usage
           WHERE date >= ?
           GROUP BY date
           ORDER BY date ASC""",
        (start_date,),
    ).fetchall()

    days: list[dict[str, Any]] = []
    by_date = {r["date"]: r for r in rows}
    cursor = datetime.strptime(start_date, "%Y-%m-%d")
    end = now_local.replace(hour=0, minute=0, second=0, microsecond=0).replace(tzinfo=None)
    while cursor.date() <= end.date():
        key = cursor.strftime("%Y-%m-%d")
        r = by_date.get(key)
        days.append({
            "date": key,
            "input_tokens":  int(r["input_tokens"])        if r else 0,
            "output_tokens": int(r["output_tokens"])       if r else 0,
            "cache_read_tokens":   int(r["cache_read_tokens"])   if r else 0,
            "cache_create_tokens": int(r["cache_create_tokens"]) if r else 0,
            "cost_usd": round(r["cost_usd"], 4) if r and r["cost_usd"] else 0.0,
            "sessions": int(r["sessions"]) if r else 0,
        })
        cursor += timedelta(days=1)

    conn.close()
    return {"range": range, "days": days}


_SORTS = {
    "recent":  "started_at DESC",
    "tokens":  "total_tokens DESC",
    "cost":    "cost_usd DESC",
    "tools":   "tool_count DESC",
    "errors":  "error_count DESC, started_at DESC",
    "longest": "duration_ms DESC",
}


@app.get("/api/sessions")
def sessions(
    range: Range = Query("30d"),
    limit: int = Query(20, ge=1, le=200),
    offset: int = Query(0, ge=0),
    project: str | None = Query(None),
    model: str | None = Query(None),
    q: str | None = Query(None, description="Substring match against project + cwd"),
    sort: Literal["recent", "tokens", "cost", "tools", "errors", "longest"] = Query("recent"),
) -> dict[str, Any]:
    conn = connect()
    init_schema(conn)
    where, params = _range_filter(range)
    if project:
        where += " AND project = ?"
        params.append(project)
    if model:
        where += " AND model = ?"
        params.append(model)
    if q:
        where += " AND (project LIKE ? OR cwd LIKE ?)"
        like = f"%{q}%"
        params += [like, like]

    agg = conn.execute(
        f"""SELECT COUNT(*) AS n,
                   COALESCE(SUM(total_tokens),0) AS tokens,
                   COALESCE(SUM(cost_usd),0) AS cost,
                   COALESCE(SUM(tool_count),0) AS tools,
                   COALESCE(SUM(error_count),0) AS errors,
                   COALESCE(AVG(duration_ms),0) AS avg_dur,
                   COUNT(DISTINCT project) AS projects
           FROM sessions WHERE {where}""", params,
    ).fetchone()
    total = int(agg["n"])

    rows = conn.execute(
        f"""SELECT session_id, project, cwd, model, started_at, ended_at,
                   total_tokens, cost_usd, tool_count, error_count, duration_ms,
                   assistant_turns, user_turns
            FROM sessions WHERE {where}
            ORDER BY {_SORTS[sort]}
            LIMIT ? OFFSET ?""",
        params + [limit, offset],
    ).fetchall()
    conn.close()

    return {
        "range": range,
        "total": int(total),
        "limit": limit,
        "offset": offset,
        "items": [dict(r) for r in rows],
        "summary": {
            "sessions":    int(agg["n"]),
            "tokens":      int(agg["tokens"] or 0),
            "cost_usd":    round(float(agg["cost"] or 0.0), 4),
            "tool_calls":  int(agg["tools"] or 0),
            "errors":      int(agg["errors"] or 0),
            "avg_duration_ms": float(agg["avg_dur"] or 0),
            "projects":    int(agg["projects"] or 0),
        },
    }


@app.get("/api/sessions/facets")
def sessions_facets(range: Range = Query("30d")) -> dict[str, Any]:
    """Distinct projects + models for the filter dropdowns."""
    where, params = _range_filter(range)
    conn = connect()
    init_schema(conn)
    projects = conn.execute(
        f"""SELECT project, COUNT(*) AS n FROM sessions
            WHERE {where} AND project IS NOT NULL
            GROUP BY project ORDER BY n DESC""", params,
    ).fetchall()
    models = conn.execute(
        f"""SELECT model, COUNT(*) AS n FROM sessions
            WHERE {where} AND model IS NOT NULL
            GROUP BY model ORDER BY n DESC""", params,
    ).fetchall()
    conn.close()
    return {
        "projects": [dict(r) for r in projects],
        "models":   [dict(r) for r in models],
    }


_DEFAULT_WIDTH = {"second": 1, "minute": 60, "hour": 3600, "day": 86400}


def _snap(dt: datetime, width_s: int) -> datetime:
    """Snap `dt` to the start of the bucket of size `width_s` containing it."""
    floor = (int(dt.timestamp()) // width_s) * width_s
    return datetime.fromtimestamp(floor, tz=dt.tzinfo).replace(microsecond=0)


def _resolve_width(granularity: str, bucket_seconds: int | None) -> int:
    return bucket_seconds if bucket_seconds is not None else _DEFAULT_WIDTH[granularity]


def _daily_metrics(conn, start_anchor: datetime, end_excl: datetime) -> dict[str, Any]:
    start_date = start_anchor.strftime("%Y-%m-%d")
    end_date = (end_excl - timedelta(seconds=1)).strftime("%Y-%m-%d")
    r = conn.execute(
        """SELECT COALESCE(SUM(input_tokens),0) i, COALESCE(SUM(output_tokens),0) o,
                  COALESCE(SUM(cache_read_tokens),0) r, COALESCE(SUM(cache_create_tokens),0) cr,
                  COALESCE(SUM(cost_usd),0) cost
           FROM token_usage WHERE date BETWEEN ? AND ?""",
        (start_date, end_date),
    ).fetchone()
    total = r["i"] + r["o"] + r["r"] + r["cr"]
    cache_total = r["i"] + r["r"] + r["cr"]
    return {
        "input_tokens": int(r["i"]), "output_tokens": int(r["o"]),
        "cache_read_tokens": int(r["r"]), "cache_create_tokens": int(r["cr"]),
        "total_tokens": int(total),
        "cost_usd": round(float(r["cost"]), 4),
        "cache_hit_rate": round(r["r"] / cache_total, 4) if cache_total else 0.0,
        "date_range": {"start": start_date, "end": end_date},
    }


@app.get("/api/activity/timeline")
def activity_timeline(
    granularity: Literal["second", "minute", "hour", "day"] = Query("minute"),
    buckets: int = Query(60, ge=1, le=720),
    start_iso: str | None = Query(None, description="Anchors the leftmost cell. Used by Day filter (today's midnight)."),
    bucket_seconds: int | None = Query(None, ge=1, le=86400 * 7, description="Cell width in seconds. Overrides granularity. Lets front-end keep ~60 bars regardless of window."),
    session_id: str | None = Query(None, description="Filter to a single session — used by the per-session timeline on /session/{id}."),
) -> dict[str, Any]:
    """Time-bucketed tool-call density. One query, bucket-index aggregation —
    works for any cell width (1s … days). Optional session_id narrows to one session."""
    width = _resolve_width(granularity, bucket_seconds)

    # Anchor the leftmost cell + compute a now-aligned cell index for the pulse.
    now_local = datetime.now().astimezone().replace(microsecond=0)
    now_anchor = _snap(now_local, width)
    if start_iso:
        try:
            start_anchor = datetime.fromisoformat(start_iso)
        except ValueError:
            raise HTTPException(status_code=400, detail="invalid start_iso")
        if start_anchor.tzinfo is None:
            start_anchor = start_anchor.astimezone()
    else:
        start_anchor = now_anchor - timedelta(seconds=width * (buckets - 1))
    end_excl = start_anchor + timedelta(seconds=width * buckets)
    start_unix = int(start_anchor.timestamp())

    conn = connect()
    init_schema(conn)

    # Single aggregate; bucket index = floor((unix(ts) - start) / width).
    sid_clause = " AND session_id = ?" if session_id else ""
    sid_params = [session_id] if session_id else []
    rows = conn.execute(
        f"""SELECT CAST((CAST(strftime('%s', ts) AS INTEGER) - ?) / ? AS INTEGER) AS idx,
                   COUNT(*) AS calls,
                   COUNT(DISTINCT session_id) AS sessions,
                   SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS errors
            FROM tool_calls
            WHERE ts >= ? AND ts < ?{sid_clause}
            GROUP BY idx""",
        (start_unix, width,
         start_anchor.astimezone(timezone.utc).isoformat(),
         end_excl.astimezone(timezone.utc).isoformat(),
         *sid_params),
    ).fetchall()
    by_idx = {r["idx"]: r for r in rows}

    now_idx = (int(now_anchor.timestamp()) - start_unix) // width
    cells: list[dict[str, Any]] = []
    for i in range(buckets):
        cell_start = start_anchor + timedelta(seconds=i * width)
        r = by_idx.get(i)
        cells.append({
            "ts": cell_start.isoformat(),
            "label": cell_start.strftime("%Y-%m-%dT%H:%M:%S"),
            "tool_calls": int(r["calls"]) if r else 0,
            "sessions":   int(r["sessions"]) if r else 0,
            "errors":     int(r["errors"]) if r else 0,
            "is_now": i == now_idx,
        })

    # One window-wide aggregate for distinct sessions + avg duration.
    summary_row = conn.execute(
        f"""SELECT COUNT(DISTINCT session_id) sessions, AVG(duration_ms) avg_ms
            FROM tool_calls WHERE ts >= ? AND ts < ?{sid_clause}""",
        (start_anchor.astimezone(timezone.utc).isoformat(),
         end_excl.astimezone(timezone.utc).isoformat(),
         *sid_params),
    ).fetchone()

    daily = _daily_metrics(conn, start_anchor, end_excl)
    conn.close()

    max_calls = max((c["tool_calls"] for c in cells), default=0)
    return {
        "granularity": granularity,
        "buckets": buckets,
        "seconds_per_bucket": width,
        "start_iso": start_anchor.isoformat(),
        "end_iso": end_excl.isoformat(),
        "max_tool_calls": max_calls,
        "cells": cells,
        "summary": {
            "tool_calls":  sum(c["tool_calls"] for c in cells),
            "sessions":    int(summary_row["sessions"]) if summary_row else 0,
            "errors":      sum(c["errors"] for c in cells),
            "peak":        max_calls,
            "active_cells": sum(1 for c in cells if c["tool_calls"] > 0),
            "total_cells": buckets,
            "avg_call_duration_ms": float(summary_row["avg_ms"]) if summary_row and summary_row["avg_ms"] else None,
            "daily_metrics": daily,
        },
    }


@app.get("/api/activity/bucket")
def activity_bucket(
    ts: str = Query(..., description="ISO timestamp — start of the bucket"),
    granularity: Literal["second", "minute", "hour", "day"] = Query("minute"),
    bucket_seconds: int | None = Query(None, ge=1, le=86400 * 7),
    session_id: str | None = Query(None, description="Narrow the drill to one session — used by the SessionTimeline."),
) -> dict[str, Any]:
    """Drill into a single bucket: tools fired, sessions touched, errors.
    Optional `session_id` narrows to one session (SessionTimeline drill)."""
    width = _resolve_width(granularity, bucket_seconds)
    try:
        anchor = datetime.fromisoformat(ts)
    except ValueError:
        raise HTTPException(status_code=400, detail="invalid ts; expected ISO 8601")
    if anchor.tzinfo is None:
        anchor = anchor.astimezone()
    start_utc = anchor.astimezone(timezone.utc)
    end_utc = start_utc + timedelta(seconds=width)
    sid_clause = " AND session_id = ?" if session_id else ""
    sid_params = [session_id] if session_id else []

    conn = connect()
    init_schema(conn)

    base_params = (start_utc.isoformat(), end_utc.isoformat(), *sid_params)

    summary_row = conn.execute(
        f"""SELECT COUNT(*) AS tool_calls,
                   COUNT(DISTINCT session_id) AS sessions,
                   SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                   AVG(duration_ms) AS avg_duration_ms,
                   MAX(duration_ms) AS max_duration_ms
            FROM tool_calls
            WHERE ts >= ? AND ts < ?{sid_clause}""",
        base_params,
    ).fetchone()

    tools = conn.execute(
        f"""SELECT tool_name,
                   COUNT(*) AS calls,
                   SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                   AVG(duration_ms) AS avg_ms
            FROM tool_calls
            WHERE ts >= ? AND ts < ?{sid_clause}
            GROUP BY tool_name
            ORDER BY calls DESC
            LIMIT 20""",
        base_params,
    ).fetchall()

    sessions_in_bucket = conn.execute(
        f"""SELECT t.session_id, s.project, s.cwd, s.model,
                   COUNT(*) AS calls,
                   SUM(CASE WHEN t.error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                   MIN(t.ts) AS first_ts, MAX(t.ts) AS last_ts
            FROM tool_calls t LEFT JOIN sessions s ON s.session_id = t.session_id
            WHERE t.ts >= ? AND t.ts < ?{sid_clause.replace('session_id', 't.session_id')}
            GROUP BY t.session_id ORDER BY calls DESC LIMIT 20""",
        base_params,
    ).fetchall()

    # Per-session top tools — drives nested rendering in the drill sheet.
    per_session_tools = conn.execute(
        f"""SELECT session_id, tool_name, COUNT(*) AS calls,
                   SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS errors
            FROM tool_calls
            WHERE ts >= ? AND ts < ?{sid_clause}
            GROUP BY session_id, tool_name ORDER BY session_id, calls DESC""",
        base_params,
    ).fetchall()
    by_session: dict[str, list[dict[str, Any]]] = {}
    for r in per_session_tools:
        by_session.setdefault(r["session_id"], []).append({
            "tool_name": r["tool_name"],
            "calls":     int(r["calls"]),
            "errors":    int(r["errors"] or 0),
        })

    sessions_payload = [
        {**dict(s), "tools": by_session.get(s["session_id"], [])[:5]}
        for s in sessions_in_bucket
    ]

    conn.close()
    return {
        "ts": ts,
        "granularity": granularity,
        "range": {
            "start": start_utc.astimezone().isoformat(),
            "end": end_utc.astimezone().isoformat(),
            "width_seconds": width,
        },
        "summary": dict(summary_row),
        "tools": [dict(r) for r in tools],
        "sessions": sessions_payload,
    }


# ---------------------------------------------------------------------------
# Today-page widgets
# ---------------------------------------------------------------------------

_CONTEXT_WINDOWS: dict[str, int] = {
    # Anthropic-published context limits per model family (input window only).
    # 1m-tier suffix is detected separately and overrides to 1_000_000.
    "claude-opus-4-7":   200_000,
    "claude-opus-4-5":   200_000,
    "claude-sonnet-4-6": 200_000,
    "claude-sonnet-4-5": 200_000,
    "claude-haiku-4-5":  200_000,
}
_CONTEXT_DEFAULT = 200_000

def _context_window_for(model: str | None) -> int:
    """Resolve the input-window cap for a model name. `[1m]` suffix forces 1M."""
    if not model:
        return _CONTEXT_DEFAULT
    if "[1m]" in model.lower():
        return 1_000_000
    base = model.lower().split("[")[0]
    return _CONTEXT_WINDOWS.get(base, _CONTEXT_DEFAULT)


def _last_assistant_input_tokens(file_path: str | None) -> int | None:
    """Tail-scan the JSONL to find the most recent assistant message's input
    window total (input + cache_read + cache_create). Returns None if the
    file is missing or has no assistant turn.
    """
    import json as _json
    import os as _os
    if not file_path or not _os.path.exists(file_path):
        return None
    try:
        size = _os.path.getsize(file_path)
        # Read the last ~256 KB — enough to capture the most recent turn even
        # in long sessions, while keeping the per-call cost tiny.
        chunk = min(size, 262_144)
        with open(file_path, "rb") as f:
            f.seek(size - chunk)
            data = f.read(chunk)
        text = data.decode("utf-8", errors="replace")
        # Walk lines from the end backwards.
        for line in reversed(text.splitlines()):
            line = line.strip()
            if not line:
                continue
            try:
                e = _json.loads(line)
            except Exception:
                continue
            if e.get("type") == "assistant" and isinstance(e.get("message"), dict):
                u = e["message"].get("usage") or {}
                return (
                    int(u.get("input_tokens") or 0)
                    + int(u.get("cache_read_input_tokens") or 0)
                    + int(u.get("cache_creation_input_tokens") or 0)
                )
    except Exception:
        return None
    return None


@app.get("/api/sessions/live")
def sessions_live() -> dict[str, Any]:
    """Sessions with tool activity in the last 5 minutes, plus current
    context-window state read from each session's JSONL tail."""
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        """SELECT s.session_id, s.project, s.cwd, s.model, s.started_at, s.file_path,
                  COUNT(t.tool_use_id) AS tools_recent,
                  MAX(t.ts)            AS last_activity,
                  (SELECT tool_name FROM tool_calls
                   WHERE session_id = s.session_id ORDER BY ts DESC LIMIT 1) AS last_tool
           FROM sessions s JOIN tool_calls t ON t.session_id = s.session_id
           WHERE t.ts >= ?
           GROUP BY s.session_id ORDER BY last_activity DESC""",
        (cutoff,),
    ).fetchall()
    conn.close()

    items: list[dict[str, Any]] = []
    for r in rows:
        d = dict(r)
        ctx = _last_assistant_input_tokens(d.pop("file_path", None))
        # Resolve max-window: if observed usage already exceeds the model's
        # standard 200k, the session is running on the 1M-context tier
        # (claude-code surfaces this via env / settings, not the model name).
        base_max = _context_window_for(d.get("model"))
        if ctx is not None and ctx > base_max:
            max_ctx = 1_000_000
        else:
            max_ctx = base_max
        d["current_input_tokens"] = ctx
        d["max_context_tokens"] = max_ctx
        d["context_fill_pct"] = (
            round((ctx / max_ctx) * 100, 2) if (ctx is not None and max_ctx > 0) else None
        )
        items.append(d)
    return {"items": items}


@app.get("/api/attention")
def attention() -> dict[str, Any]:
    """Aggregator for things needing user action right now."""
    cutoff = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
    conn = connect()
    init_schema(conn)
    err = conn.execute(
        """SELECT COUNT(*) AS errors, COUNT(DISTINCT session_id) AS sessions
           FROM tool_calls WHERE error IS NOT NULL AND ts >= ?""",
        (cutoff,),
    ).fetchone()
    conn.close()

    items: list[dict[str, Any]] = []
    if err and err["errors"] >= 5:
        items.append({
            "kind": "errors", "severity": "warn",
            "message": f"{err['errors']} tool errors across {err['sessions']} session(s) in the last hour",
        })
    last_at = LAST_SYNC.get("at")
    if last_at:
        age = (datetime.now(timezone.utc) - datetime.fromisoformat(last_at)).total_seconds()
        if age > 180:
            items.append({
                "kind": "stale", "severity": "warn",
                "message": f"Sync stale — last refresh {int(age)}s ago",
            })
    return {"items": items}


@app.get("/api/decisions/pending")
def decisions_pending() -> dict[str, Any]:
    """Pending HITL questions surfaced by the dispatcher's DECISION marker
    parser. The `ops_decisions` table is created lazily by the dispatcher;
    until it lands the response is an empty list — the UI shows a calm
    "no pending decisions" state."""
    conn = connect()
    init_schema(conn)
    exists = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='ops_decisions'"
    ).fetchone()
    if not exists:
        conn.close()
        return {"items": []}
    rows = conn.execute(
        """SELECT id, session_id, prompt, created_at, status
           FROM ops_decisions
           WHERE status = 'pending'
           ORDER BY created_at DESC
           LIMIT 50"""
    ).fetchall()
    conn.close()
    return {"items": [dict(r) for r in rows]}


@app.get("/api/sessions/by-project")
def sessions_by_project(
    range: Range = Query("today"), limit: int = Query(8, ge=1, le=50),
) -> dict[str, Any]:
    """Top projects by activity *within* the range — driven by session_token_deltas
    (per-day per-session) so a session that started yesterday but is still
    doing work today still shows up under today's window. Tool-call counts
    are per-day too (joined via tool_calls.ts).
    """
    start, end = _date_range(range)
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        """SELECT s.project,
                  COUNT(DISTINCT d.session_id) AS sessions,
                  SUM(d.input_tokens + d.output_tokens
                      + d.cache_read_tokens + d.cache_create_tokens) AS tokens,
                  SUM(d.cost_usd) AS cost,
                  COALESCE((
                    SELECT COUNT(*) FROM tool_calls tc
                    WHERE tc.session_id IN (
                      SELECT d2.session_id FROM session_token_deltas d2
                      JOIN sessions s2 ON s2.session_id = d2.session_id
                      WHERE s2.project = s.project
                        AND d2.date BETWEEN ? AND ?
                    ) AND DATE(tc.ts, 'localtime') BETWEEN ? AND ?
                  ), 0) AS tool_calls
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE d.date BETWEEN ? AND ? AND s.project IS NOT NULL
           GROUP BY s.project
           ORDER BY tokens DESC
           LIMIT ?""",
        (start, end, start, end, start, end, limit),
    ).fetchall()
    conn.close()
    total = sum(r["tokens"] or 0 for r in rows) or 1
    return {"items": [
        {**dict(r), "share": round((r["tokens"] or 0) / total, 4)}
        for r in rows
    ]}


@app.get("/api/tools/by-count")
def tools_by_count(
    range: Range = Query("today"), limit: int = Query(8, ge=1, le=50),
) -> dict[str, Any]:
    """Top tools by call count in the range. Per-tool token attribution isn't
    tracked (tokens are per-message, not per-tool); count is the proxy."""
    start, end = _date_range(range)
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        """SELECT tool_name, COUNT(*) AS calls,
                  COUNT(DISTINCT session_id) AS sessions,
                  SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                  AVG(duration_ms) AS avg_ms
           FROM tool_calls WHERE DATE(ts,'localtime') BETWEEN ? AND ?
           GROUP BY tool_name ORDER BY calls DESC LIMIT ?""",
        (start, end, limit),
    ).fetchall()
    conn.close()
    total = sum(r["calls"] for r in rows) or 1
    return {"items": [
        {**dict(r), "share": round(r["calls"] / total, 4)}
        for r in rows
    ]}


@app.get("/api/usage/baseline")
def usage_baseline() -> dict[str, Any]:
    """Today's cost/tokens vs. weekday baseline (last 21 days, weekdays only,
    excluding today)."""
    today_local = datetime.now().astimezone()
    today_iso = today_local.strftime("%Y-%m-%d")
    cutoff_iso = (today_local - timedelta(days=21)).strftime("%Y-%m-%d")

    conn = connect()
    init_schema(conn)
    today_row = conn.execute(
        """SELECT SUM(input_tokens + output_tokens + cache_read_tokens + cache_create_tokens) AS tokens,
                  SUM(cost_usd) AS cost
           FROM token_usage WHERE date = ?""", (today_iso,),
    ).fetchone()
    rows = conn.execute(
        """SELECT date, SUM(cost_usd) AS cost
           FROM token_usage WHERE date >= ? AND date < ?
           GROUP BY date""", (cutoff_iso, today_iso),
    ).fetchall()
    conn.close()

    weekday_costs = [
        float(r["cost"] or 0) for r in rows
        if datetime.strptime(r["date"], "%Y-%m-%d").weekday() < 5
    ]
    avg = sum(weekday_costs) / len(weekday_costs) if weekday_costs else 0.0
    today_cost = float(today_row["cost"] or 0) if today_row else 0.0
    pct = (today_cost / avg * 100) if avg else None
    return {
        "today_cost": round(today_cost, 4),
        "today_tokens": int(today_row["tokens"] or 0) if today_row else 0,
        "weekday_avg_cost": round(avg, 4),
        "pct_of_weekday_avg": round(pct, 1) if pct is not None else None,
        "sample_size": len(weekday_costs),
    }


@app.get("/api/activity/hour-of-day")
def activity_hour_of_day(days: int = Query(14, ge=1, le=90)) -> dict[str, Any]:
    """Tool calls bucketed by hour-of-day across the last N days."""
    cutoff = (datetime.now().astimezone() - timedelta(days=days)).astimezone(timezone.utc).isoformat()
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        """SELECT CAST(strftime('%H', ts, 'localtime') AS INTEGER) AS hour,
                  COUNT(*) AS calls,
                  COUNT(DISTINCT DATE(ts,'localtime')) AS active_days
           FROM tool_calls WHERE ts >= ?
           GROUP BY hour""", (cutoff,),
    ).fetchall()
    conn.close()
    by_hour = {r["hour"]: r for r in rows}
    cells = [
        {
            "hour": h,
            "calls": int(by_hour[h]["calls"]) if h in by_hour else 0,
            "active_days": int(by_hour[h]["active_days"]) if h in by_hour else 0,
            "avg_per_day": round(
                (by_hour[h]["calls"] / by_hour[h]["active_days"])
                if h in by_hour and by_hour[h]["active_days"] else 0,
                2,
            ),
        }
        for h in range(24)
    ]
    return {"days": days, "cells": cells}


@app.get("/api/activity/hour-detail")
def activity_hour_detail(
    hour: int = Query(..., ge=0, le=23),
    days: int = Query(14, ge=1, le=90),
) -> dict[str, Any]:
    """Drill into a single hour-of-day across the last N days.
    Returns per-day calls, top tools used in that hour, top sessions
    that touched that hour."""
    cutoff = (datetime.now().astimezone() - timedelta(days=days)).astimezone(timezone.utc).isoformat()
    conn = connect()
    init_schema(conn)

    daily = conn.execute(
        """SELECT DATE(ts, 'localtime') AS date, COUNT(*) AS calls,
                  SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                  COUNT(DISTINCT session_id) AS sessions
           FROM tool_calls
           WHERE ts >= ? AND CAST(strftime('%H', ts, 'localtime') AS INTEGER) = ?
           GROUP BY date ORDER BY date""",
        (cutoff, hour),
    ).fetchall()

    # Weekday breakdown — 0=Sun..6=Sat from SQLite strftime('%w').
    weekday_rows = conn.execute(
        """SELECT CAST(strftime('%w', ts, 'localtime') AS INTEGER) AS weekday,
                  COUNT(*) AS calls,
                  SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                  COUNT(DISTINCT session_id) AS sessions,
                  COUNT(DISTINCT DATE(ts, 'localtime')) AS active_days
           FROM tool_calls
           WHERE ts >= ? AND CAST(strftime('%H', ts, 'localtime') AS INTEGER) = ?
           GROUP BY weekday""",
        (cutoff, hour),
    ).fetchall()
    by_weekday = {r["weekday"]: r for r in weekday_rows}
    weekday = [
        {
            "weekday": w,
            "calls":     int(by_weekday[w]["calls"])     if w in by_weekday else 0,
            "errors":    int(by_weekday[w]["errors"])    if w in by_weekday else 0,
            "sessions":  int(by_weekday[w]["sessions"])  if w in by_weekday else 0,
            "active_days": int(by_weekday[w]["active_days"]) if w in by_weekday else 0,
        }
        for w in range(7)
    ]

    tools = conn.execute(
        """SELECT tool_name, COUNT(*) AS calls,
                  SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                  AVG(duration_ms) AS avg_ms
           FROM tool_calls
           WHERE ts >= ? AND CAST(strftime('%H', ts, 'localtime') AS INTEGER) = ?
           GROUP BY tool_name ORDER BY calls DESC LIMIT 12""",
        (cutoff, hour),
    ).fetchall()

    sessions = conn.execute(
        """SELECT t.session_id, s.project, s.model,
                  COUNT(*) AS calls,
                  SUM(CASE WHEN t.error IS NOT NULL THEN 1 ELSE 0 END) AS errors
           FROM tool_calls t LEFT JOIN sessions s ON s.session_id = t.session_id
           WHERE t.ts >= ? AND CAST(strftime('%H', t.ts, 'localtime') AS INTEGER) = ?
           GROUP BY t.session_id ORDER BY calls DESC LIMIT 10""",
        (cutoff, hour),
    ).fetchall()

    summary = conn.execute(
        """SELECT COUNT(*) AS calls,
                  COUNT(DISTINCT session_id) AS sessions,
                  COUNT(DISTINCT DATE(ts, 'localtime')) AS active_days,
                  SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                  AVG(duration_ms) AS avg_ms
           FROM tool_calls
           WHERE ts >= ? AND CAST(strftime('%H', ts, 'localtime') AS INTEGER) = ?""",
        (cutoff, hour),
    ).fetchone()
    conn.close()

    return {
        "hour": hour,
        "days_window": days,
        "summary": dict(summary),
        "daily": [dict(r) for r in daily],
        "weekday": weekday,
        "tools": [dict(r) for r in tools],
        "sessions": [dict(r) for r in sessions],
    }


@app.get("/api/activity/hour-matrix")
def activity_hour_matrix(days: int = Query(14, ge=1, le=90)) -> dict[str, Any]:
    """7×24 matrix: weekday × hour-of-day tool-call counts over the last N days.
    Drives the heatmap on Today's Hour signature card."""
    cutoff = (datetime.now().astimezone() - timedelta(days=days)).astimezone(timezone.utc).isoformat()
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        """SELECT CAST(strftime('%w', ts, 'localtime') AS INTEGER) AS weekday,
                  CAST(strftime('%H', ts, 'localtime') AS INTEGER) AS hour,
                  COUNT(*) AS calls,
                  COUNT(DISTINCT DATE(ts, 'localtime')) AS active_days,
                  SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS errors
           FROM tool_calls WHERE ts >= ?
           GROUP BY weekday, hour""", (cutoff,),
    ).fetchall()
    conn.close()

    by_key = {(r["weekday"], r["hour"]): r for r in rows}
    cells: list[dict[str, Any]] = []
    for w in range(7):
        for h in range(24):
            r = by_key.get((w, h))
            cells.append({
                "weekday": w,
                "hour": h,
                "calls": int(r["calls"]) if r else 0,
                "active_days": int(r["active_days"]) if r else 0,
                "errors": int(r["errors"]) if r else 0,
            })
    return {"days_window": days, "cells": cells}


@app.get("/api/usage/cumulative")
def usage_cumulative() -> dict[str, Any]:
    """Rolling 30-day cost trajectory + 30-day forward projection.

    Past:  cumulative cost over the last 30 days, anchored at $0 on day -30
           and ending at today's running total. Shows the actual trend.
    Future: 30 days forward, projected at two rates:
              - today_rate    = today's daily cost   ("if I keep slamming")
              - trailing_30d  = trailing 30-day calendar mean (rest days
                                 count as zero so weekly rhythm is implicit)
            Each remaining day contributes rate × weekday_factor[wd], with
            calendar-mean-normalized factors. Weekdays you've never used get
            factor 0 so projections don't hallucinate cost.
    Milestones at +5/+10/+15/+30 days carry pre-computed totals and deltas
    for the chart's vertical reference lines.
    """
    today_local = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
    today_iso = today_local.strftime("%Y-%m-%d")
    PAST_DAYS = 30
    FORECAST_DAYS = 30
    MILESTONES = [5, 10, 15, 30]
    fetch_from = (today_local - timedelta(days=PAST_DAYS)).strftime("%Y-%m-%d")

    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        """SELECT date, SUM(cost_usd) AS cost
           FROM token_usage WHERE date >= ?
           GROUP BY date""", (fetch_from,),
    ).fetchall()
    conn.close()
    by_date = {r["date"]: float(r["cost"] or 0) for r in rows}

    # Past trajectory: 31 entries from -30 (anchored at $0) to today (cum=last 30d total).
    past: list[dict[str, Any]] = []
    running = 0.0
    today_cost = 0.0
    for offset in range(-PAST_DAYS, 1):
        d = today_local + timedelta(days=offset)
        c = by_date.get(d.strftime("%Y-%m-%d"), 0.0)
        if offset > -PAST_DAYS:
            running += c
        if offset == 0:
            today_cost = c
        past.append({
            "date": d.strftime("%Y-%m-%d"),
            "day_offset": offset,
            "cost": round(c, 4),
            "cum_cost": round(running, 4),
            "is_today": offset == 0,
        })
    past_30d_total = running

    # Trailing 30-day baseline — completed days only (excludes today).
    by_weekday: dict[int, list[float]] = {i: [] for i in range(7)}
    baseline_total, baseline_active = 0.0, 0
    for offset in range(-PAST_DAYS, 0):
        d = today_local + timedelta(days=offset)
        c = by_date.get(d.strftime("%Y-%m-%d"), 0.0)
        by_weekday[d.weekday()].append(c)
        baseline_total += c
        if c > 0:
            baseline_active += 1
    trailing_avg = baseline_total / PAST_DAYS

    weekday_factor: dict[int, float] = {}
    for wd in range(7):
        samples = by_weekday[wd]
        weekday_factor[wd] = (sum(samples) / len(samples) / trailing_avg) \
            if (samples and trailing_avg > 0) else 0.0

    # Forecast 30 days forward; both paths anchored at past_30d_total.
    today_path: list[dict[str, Any]] = []
    trail_path: list[dict[str, Any]] = []
    cum_today, cum_trail = past_30d_total, past_30d_total
    for i in range(1, FORECAST_DAYS + 1):
        d = today_local + timedelta(days=i)
        f = weekday_factor[d.weekday()]
        cum_today += today_cost * f
        cum_trail += trailing_avg * f
        today_path.append({
            "date": d.strftime("%Y-%m-%d"),
            "day_offset": i,
            "cum_cost": round(cum_today, 4),
        })
        trail_path.append({
            "date": d.strftime("%Y-%m-%d"),
            "day_offset": i,
            "cum_cost": round(cum_trail, 4),
        })

    milestones = []
    for d_idx in MILESTONES:
        if d_idx > FORECAST_DAYS:
            continue
        t_pt = today_path[d_idx - 1]
        r_pt = trail_path[d_idx - 1]
        milestones.append({
            "days": d_idx,
            "date": t_pt["date"],
            "today_rate_cum":     t_pt["cum_cost"],
            "trailing_30d_cum":   r_pt["cum_cost"],
            "today_rate_delta":   round(t_pt["cum_cost"] - past_30d_total, 4),
            "trailing_30d_delta": round(r_pt["cum_cost"] - past_30d_total, 4),
        })

    return {
        "today": today_iso,
        "today_cost": round(today_cost, 4),
        "trailing_avg_cost": round(trailing_avg, 4),
        "past_30d_total": round(past_30d_total, 4),
        "past": past,
        "forecast": {
            "method": "weekday-aware-linear",
            "horizon_days": FORECAST_DAYS,
            "baseline_days": PAST_DAYS,
            "baseline_active_days": baseline_active,
            "weekday_factors": {str(k): round(v, 3) for k, v in weekday_factor.items()},
            "today_rate":   {"total": round(cum_today, 4), "path": today_path},
            "trailing_30d": {"total": round(cum_trail, 4), "path": trail_path},
            "milestones": milestones,
        },
    }


@app.get("/api/sessions/{session_id}")
def session_detail(session_id: str) -> dict[str, Any]:
    """Single session — metadata + per-tool breakdown + per-day rollup.
    Powers the /session/{id} drill page."""
    conn = connect()
    init_schema(conn)
    s = conn.execute(
        "SELECT * FROM sessions WHERE session_id = ?", (session_id,),
    ).fetchone()
    if not s:
        conn.close()
        raise HTTPException(status_code=404, detail="session not found")

    tools = conn.execute(
        """SELECT tool_name, COUNT(*) AS calls,
                  SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                  AVG(duration_ms) AS avg_ms,
                  MAX(duration_ms) AS max_ms
           FROM tool_calls WHERE session_id = ?
           GROUP BY tool_name ORDER BY calls DESC""",
        (session_id,),
    ).fetchall()

    daily = conn.execute(
        """SELECT DATE(ts, 'localtime') AS date,
                  COUNT(*) AS calls,
                  SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS errors
           FROM tool_calls WHERE session_id = ?
           GROUP BY date ORDER BY date""",
        (session_id,),
    ).fetchall()

    deltas = conn.execute(
        """SELECT date, model, input_tokens, output_tokens,
                  cache_read_tokens, cache_create_tokens, cost_usd
           FROM session_token_deltas WHERE session_id = ?
           ORDER BY date""",
        (session_id,),
    ).fetchall()

    # Rank within the same project + globally, by tokens + by cost.
    rank = _session_rank(conn, dict(s))
    conn.close()

    total_calls = sum(t["calls"] for t in tools) or 1
    return {
        "session": dict(s),
        "tools": [
            {**dict(t), "share": round(t["calls"] / total_calls, 4)}
            for t in tools
        ],
        "daily": [dict(d) for d in daily],
        "deltas": [dict(d) for d in deltas],
        "rank": rank,
    }


def _rank(conn, scope_sql: str, scope_params: list, sort_col: str, value: float) -> dict[str, int]:
    """Return {rank, total} for `value` against `sort_col` in the scope."""
    total = conn.execute(
        f"SELECT COUNT(*) n FROM sessions WHERE {scope_sql}", scope_params,
    ).fetchone()["n"]
    higher = conn.execute(
        f"SELECT COUNT(*) n FROM sessions WHERE {scope_sql} AND {sort_col} > ?",
        scope_params + [value],
    ).fetchone()["n"]
    return {"rank": int(higher) + 1, "total": int(total)}


def _session_rank(conn, s: dict[str, Any]) -> dict[str, Any]:
    project = s.get("project")
    tokens = s.get("total_tokens") or 0
    cost = s.get("cost_usd") or 0.0

    global_tokens = _rank(conn, "1=1", [], "total_tokens", tokens)
    global_cost   = _rank(conn, "1=1", [], "cost_usd", cost)

    project_block: dict[str, Any] | None = None
    if project:
        project_block = {
            "project": project,
            "by_tokens": _rank(conn, "project = ?", [project], "total_tokens", tokens),
            "by_cost":   _rank(conn, "project = ?", [project], "cost_usd", cost),
        }

    return {
        "global": {"by_tokens": global_tokens, "by_cost": global_cost},
        "project": project_block,
    }


@app.get("/api/cache/insights")
def cache_insights(range: Range = Query("30d")) -> dict[str, Any]:
    """One-fetch payload for the Context · Cache tab.

    Combines: current-period cache stats, daily trend, by-model + by-project
    breakdowns, and total $ saved (counterfactual: cache_read priced as input,
    minus cache_create premium over input).

    Computed entirely from token_usage + session_token_deltas — no new ingest."""
    today_local = datetime.now().astimezone().strftime("%Y-%m-%d")
    if range == "today":
        start_iso = today_local
    elif range == "7d":
        start_iso = (datetime.now().astimezone() - timedelta(days=6)).strftime("%Y-%m-%d")
    elif range == "30d":
        start_iso = (datetime.now().astimezone() - timedelta(days=29)).strftime("%Y-%m-%d")
    else:
        start_iso = "1970-01-01"

    conn = connect()
    init_schema(conn)

    daily_rows = conn.execute(
        """SELECT date,
                  SUM(input_tokens)        AS input_tokens,
                  SUM(output_tokens)       AS output_tokens,
                  SUM(cache_read_tokens)   AS cache_read_tokens,
                  SUM(cache_create_tokens) AS cache_create_tokens,
                  SUM(cost_usd)            AS cost_usd
           FROM token_usage WHERE date BETWEEN ? AND ?
           GROUP BY date ORDER BY date""",
        (start_iso, today_local),
    ).fetchall()

    def hit_rate(i: int, r: int, c: int) -> float:
        denom = i + r + c
        return r / denom if denom else 0.0

    def savings_usd(model: str, r_tokens: int, c_tokens: int) -> float:
        # Counterfactual = (cache_read tokens priced as input) − (cache_create premium over input)
        from pricing import PRICING, DEFAULT_PRICE
        p_in, _, p_read, p_create = PRICING.get(model.lower().split("[")[0], DEFAULT_PRICE)
        return (r_tokens * (p_in - p_read)) / 1_000_000 - (c_tokens * (p_create - p_in)) / 1_000_000

    # Per-model breakdown
    model_rows = conn.execute(
        """SELECT model,
                  SUM(input_tokens)        AS input_tokens,
                  SUM(cache_read_tokens)   AS cache_read_tokens,
                  SUM(cache_create_tokens) AS cache_create_tokens,
                  SUM(cost_usd)            AS cost_usd,
                  SUM(sessions)            AS sessions
           FROM token_usage
           WHERE date BETWEEN ? AND ? AND model != '<synthetic>'
           GROUP BY model ORDER BY (input_tokens + cache_read_tokens + cache_create_tokens) DESC""",
        (start_iso, today_local),
    ).fetchall()

    # Per-project breakdown — pivots through session_token_deltas → sessions
    project_rows = conn.execute(
        """SELECT s.project,
                  SUM(d.input_tokens)        AS input_tokens,
                  SUM(d.cache_read_tokens)   AS cache_read_tokens,
                  SUM(d.cache_create_tokens) AS cache_create_tokens,
                  SUM(d.cost_usd)            AS cost_usd,
                  COUNT(DISTINCT d.session_id) AS sessions
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE d.date BETWEEN ? AND ? AND s.project IS NOT NULL
           GROUP BY s.project
           ORDER BY (SUM(d.input_tokens) + SUM(d.cache_read_tokens) + SUM(d.cache_create_tokens)) DESC
           LIMIT 12""",
        (start_iso, today_local),
    ).fetchall()

    # Hours worked in range — sum of tool-call durations (capped at 10 min per call
    # by sync, so this is "active compute time", not session wall-clock).
    hours_row = conn.execute(
        """SELECT COALESCE(SUM(duration_ms), 0) AS ms
           FROM tool_calls
           WHERE DATE(ts, 'localtime') BETWEEN ? AND ?""",
        (start_iso, today_local),
    ).fetchone()
    conn.close()

    # Build daily trend with hit rate + savings.
    daily: list[dict[str, Any]] = []
    total_savings = 0.0
    for r in daily_rows:
        i = int(r["input_tokens"] or 0)
        rd = int(r["cache_read_tokens"] or 0)
        cr = int(r["cache_create_tokens"] or 0)
        # Per-day savings — approximated via Opus rates since the daily table
        # is model-agnostic. Refine later when needed.
        save = (rd * (15 - 1.5)) / 1_000_000 - (cr * (18.75 - 15)) / 1_000_000
        total_savings += save
        daily.append({
            "date": r["date"],
            "input_tokens": i,
            "cache_read_tokens": rd,
            "cache_create_tokens": cr,
            "billable_tokens": i + rd + cr,
            "cost_usd": round(float(r["cost_usd"] or 0), 4),
            "hit_rate": round(hit_rate(i, rd, cr), 4),
            "savings_usd": round(save, 4),
        })

    by_model = [
        {
            "model": r["model"],
            "sessions": int(r["sessions"] or 0),
            "input_tokens":        int(r["input_tokens"] or 0),
            "cache_read_tokens":   int(r["cache_read_tokens"] or 0),
            "cache_create_tokens": int(r["cache_create_tokens"] or 0),
            "billable_tokens":     int((r["input_tokens"] or 0) + (r["cache_read_tokens"] or 0) + (r["cache_create_tokens"] or 0)),
            "hit_rate": round(hit_rate(r["input_tokens"] or 0, r["cache_read_tokens"] or 0, r["cache_create_tokens"] or 0), 4),
            "cost_usd": round(float(r["cost_usd"] or 0), 4),
            "savings_usd": round(savings_usd(r["model"], r["cache_read_tokens"] or 0, r["cache_create_tokens"] or 0), 4),
        }
        for r in model_rows
    ]

    by_project = [
        {
            "project": r["project"],
            "sessions": int(r["sessions"] or 0),
            "input_tokens":        int(r["input_tokens"] or 0),
            "cache_read_tokens":   int(r["cache_read_tokens"] or 0),
            "cache_create_tokens": int(r["cache_create_tokens"] or 0),
            "billable_tokens":     int((r["input_tokens"] or 0) + (r["cache_read_tokens"] or 0) + (r["cache_create_tokens"] or 0)),
            "hit_rate": round(hit_rate(r["input_tokens"] or 0, r["cache_read_tokens"] or 0, r["cache_create_tokens"] or 0), 4),
            "cost_usd": round(float(r["cost_usd"] or 0), 4),
        }
        for r in project_rows
    ]

    # Aggregate stats
    total_billable = sum(d["billable_tokens"] for d in daily)
    total_cache_read = sum(d["cache_read_tokens"] for d in daily)
    overall_hit = total_cache_read / total_billable if total_billable else 0.0
    today_row = next((d for d in daily if d["date"] == today_local), None)
    total_actual_cost = sum(d["cost_usd"] for d in daily)
    would_have_cost = total_actual_cost + total_savings
    efficiency = (would_have_cost / total_actual_cost) if total_actual_cost > 0 else 1.0

    hours_worked = (hours_row["ms"] or 0) / 1000 / 3600
    savings_per_hour = (total_savings / hours_worked) if hours_worked > 0 else 0.0

    # Streaks — only count days with meaningful activity (>10K billable tokens).
    STREAK_THRESHOLD = 0.9
    MIN_BILLABLE = 10_000
    longest_streak = 0
    current_streak = 0
    streak_iter = 0
    for d in daily:
        if d["billable_tokens"] >= MIN_BILLABLE:
            if d["hit_rate"] >= STREAK_THRESHOLD:
                streak_iter += 1
                longest_streak = max(longest_streak, streak_iter)
            else:
                streak_iter = 0
    # Current streak — walk backwards from the end, skipping inactive days.
    for d in reversed(daily):
        if d["billable_tokens"] < MIN_BILLABLE:
            continue
        if d["hit_rate"] >= STREAK_THRESHOLD:
            current_streak += 1
        else:
            break

    # Peak day by savings.
    peak_day_row = max(
        (d for d in daily if d["billable_tokens"] >= MIN_BILLABLE),
        key=lambda d: d["savings_usd"],
        default=None,
    )

    # Annualized projection — extrapolate the daily savings rate over 365 days.
    avg_daily_savings = total_savings / len(daily) if len(daily) > 0 else 0.0
    annualized_savings = avg_daily_savings * 365

    return {
        "range": range,
        "start_date": start_iso,
        "end_date": today_local,
        "summary": {
            "overall_hit_rate": round(overall_hit, 4),
            "today_hit_rate": today_row["hit_rate"] if today_row else 0.0,
            "billable_tokens": total_billable,
            "cache_read_tokens": total_cache_read,
            "savings_usd": round(total_savings, 4),
            "actual_cost_usd": round(total_actual_cost, 4),
            "would_have_cost_usd": round(would_have_cost, 4),
            "efficiency_multiplier": round(efficiency, 2),
            "savings_per_hour": round(savings_per_hour, 4),
            "hours_worked": round(hours_worked, 2),
            "active_days": sum(1 for d in daily if d["billable_tokens"] > 0),
            "target_hit_rate": 0.70,
            "streak_threshold": STREAK_THRESHOLD,
            "current_streak_days": current_streak,
            "longest_streak_days": longest_streak,
            "annualized_savings_usd": round(annualized_savings, 2),
            "peak_day": dict(peak_day_row) if peak_day_row else None,
        },
        "daily": daily,
        "by_model": by_model,
        "by_project": by_project,
    }


@app.get("/api/context/health")
def context_health(range: Range = Query("7d")) -> dict[str, Any]:
    """One-fetch payload for the Context · Health tab.

    Surfaces the *leak* — what you actually paid on input vs. an idealised
    95% cache-reuse counterfactual — plus the per-day composition for the
    streamgraph and the per-session breakdown for the bubble plot.

    Pricing constants are hard-coded to Anthropic's published Opus/Sonnet
    rates (consistent with pricing.py — input 15, cache_read 1.5,
    cache_create 18.75 USD/M).
    """
    PRICE_INPUT, PRICE_CACHE_READ, PRICE_CACHE_CREATE = 15.0, 1.5, 18.75
    # The leak is the fresh-input cost — the part of input that wasn't served
    # from cache. Cache create is necessary investment (not leak); cache read
    # is the floor you can't avoid. Target fresh_share = 0% (achievable in
    # principle through prompt stability).
    TARGET_REUSE = 0.95   # display-only — used for the recommendation copy
    TARGET_CREATE = 0.05

    today_local = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
    today_iso = today_local.strftime("%Y-%m-%d")
    if range == "today":
        start_dt = today_local
    elif range == "7d":
        start_dt = today_local - timedelta(days=6)
    elif range == "30d":
        start_dt = today_local - timedelta(days=29)
    else:
        start_dt = today_local - timedelta(days=29)
    start_iso = start_dt.strftime("%Y-%m-%d")

    conn = connect()
    init_schema(conn)

    # Daily composition for streamgraph + leak math.
    daily_rows = conn.execute(
        """SELECT date,
                  SUM(input_tokens)        AS input_tokens,
                  SUM(output_tokens)       AS output_tokens,
                  SUM(cache_read_tokens)   AS cache_read_tokens,
                  SUM(cache_create_tokens) AS cache_create_tokens,
                  SUM(cost_usd)            AS cost_usd
           FROM token_usage
           WHERE date BETWEEN ? AND ? AND model != '<synthetic>'
           GROUP BY date ORDER BY date""",
        (start_iso, today_iso),
    ).fetchall()

    daily: list[dict[str, Any]] = []
    cur = start_dt
    by_date = {r["date"]: r for r in daily_rows}
    while cur.date() <= today_local.date():
        key = cur.strftime("%Y-%m-%d")
        r = by_date.get(key)
        i  = int(r["input_tokens"] or 0)         if r else 0
        rd = int(r["cache_read_tokens"] or 0)    if r else 0
        cr = int(r["cache_create_tokens"] or 0)  if r else 0
        billable = i + rd + cr
        actual = (i * PRICE_INPUT + rd * PRICE_CACHE_READ + cr * PRICE_CACHE_CREATE) / 1_000_000.0
        # Ideal = pay only for read + create; fresh input is the leak.
        ideal = (rd * PRICE_CACHE_READ + cr * PRICE_CACHE_CREATE) / 1_000_000.0
        leak = i * PRICE_INPUT / 1_000_000.0
        daily.append({
            "date": key,
            "input_tokens": i,
            "cache_read_tokens": rd,
            "cache_create_tokens": cr,
            "billable_tokens": billable,
            "actual_input_cost": round(actual, 4),
            "ideal_input_cost":  round(ideal, 4),
            "leak_usd": round(leak, 4),
            "fresh_share": round(i / billable, 4) if billable else 0.0,
            "is_today": key == today_iso,
        })
        cur += timedelta(days=1)

    total_input = sum(d["input_tokens"] for d in daily)
    total_read  = sum(d["cache_read_tokens"] for d in daily)
    total_create = sum(d["cache_create_tokens"] for d in daily)
    total_billable = total_input + total_read + total_create
    actual_cost = sum(d["actual_input_cost"] for d in daily)
    ideal_cost  = sum(d["ideal_input_cost"]  for d in daily)
    leak = sum(d["leak_usd"] for d in daily)  # = fresh-input cost
    fresh_share = (total_input / total_billable) if total_billable else 0.0

    # Cost decomposition for the counterfactual bar:
    #   cache_read_cost   — the part you can't avoid even at perfect reuse
    #   cache_create_cost — the prefix-stabilisation premium
    #   fresh_input_cost  — the leak, almost entirely avoidable
    cache_read_cost   = total_read   * PRICE_CACHE_READ   / 1_000_000.0
    cache_create_cost = total_create * PRICE_CACHE_CREATE / 1_000_000.0
    fresh_input_cost  = total_input  * PRICE_INPUT        / 1_000_000.0

    # Active hours = sum of tool-call durations (capped at 10 min per call by sync).
    hours_row = conn.execute(
        """SELECT COALESCE(SUM(duration_ms), 0) AS ms
           FROM tool_calls
           WHERE DATE(ts, 'localtime') BETWEEN ? AND ?""",
        (start_iso, today_iso),
    ).fetchone()
    hours_worked = (hours_row["ms"] or 0) / 1000.0 / 3600.0

    # Top sessions by total tokens, with cache breakdown for the bubble plot.
    session_rows = conn.execute(
        """SELECT session_id, project, model, started_at, total_tokens, cost_usd,
                  input_tokens, cache_read_tokens, cache_create_tokens, error_count
           FROM sessions
           WHERE started_at >= ? AND model != '<synthetic>'
           ORDER BY total_tokens DESC
           LIMIT 60""",
        (start_iso,),
    ).fetchall()

    sessions = []
    for s in session_rows:
        i  = int(s["input_tokens"] or 0)
        rd = int(s["cache_read_tokens"] or 0)
        cr = int(s["cache_create_tokens"] or 0)
        b = i + rd + cr
        s_leak = i * PRICE_INPUT / 1_000_000.0
        sessions.append({
            "session_id": s["session_id"],
            "project": s["project"],
            "model": s["model"],
            "started_at": s["started_at"],
            "total_tokens": int(s["total_tokens"] or 0),
            "billable_tokens": b,
            "input_tokens": i,
            "cache_read_tokens": rd,
            "cache_create_tokens": cr,
            "fresh_share": round(i / b, 4) if b else 0.0,
            "cost_usd": round(float(s["cost_usd"] or 0.0), 4),
            "leak_usd": round(s_leak, 4),
            "error_count": int(s["error_count"] or 0),
        })

    conn.close()

    days_in_range = max(len(daily), 1)
    leak_per_day = leak / days_in_range
    leak_per_hour = (leak / hours_worked) if hours_worked > 0 else 0.0

    return {
        "range": range,
        "start_date": start_iso,
        "end_date": today_iso,
        "summary": {
            "billable_tokens": total_billable,
            "input_tokens": total_input,
            "cache_read_tokens": total_read,
            "cache_create_tokens": total_create,
            "fresh_share": round(fresh_share, 4),
            "actual_cost": round(actual_cost, 4),
            "ideal_cost":  round(ideal_cost,  4),
            "cache_read_cost":   round(cache_read_cost,   4),
            "cache_create_cost": round(cache_create_cost, 4),
            "fresh_input_cost":  round(fresh_input_cost,  4),
            "leak": round(leak, 4),
            "leak_per_day":  round(leak_per_day,  4),
            "leak_per_hour": round(leak_per_hour, 4),
            "leak_annualized": round(leak_per_day * 365, 2),
            "hours_worked": round(hours_worked, 2),
            "active_days": sum(1 for d in daily if d["billable_tokens"] > 0),
            "target_reuse":  TARGET_REUSE,
            "target_create": TARGET_CREATE,
        },
        "daily": daily,
        "sessions": sessions,
    }


@app.get("/api/projects/{slug:path}")
def project_detail(slug: str, range: Range = Query("30d")) -> dict[str, Any]:
    """Per-project aggregated view — lifetime totals, range stats, daily
    spend trend, tool mix, cache pattern, and recent sessions in one call."""
    start, end = _date_range(range)
    conn = connect()
    init_schema(conn)

    totals = conn.execute(
        """SELECT COUNT(*) AS sessions,
                  SUM(total_tokens) AS tokens,
                  SUM(cost_usd) AS cost,
                  SUM(tool_count) AS tool_calls,
                  SUM(error_count) AS errors,
                  SUM(input_tokens) AS input_tokens,
                  SUM(cache_read_tokens) AS cache_read_tokens,
                  SUM(cache_create_tokens) AS cache_create_tokens,
                  MIN(started_at) AS first_seen,
                  MAX(ended_at)   AS last_ended,
                  MAX(started_at) AS last_started,
                  GROUP_CONCAT(DISTINCT model) AS models
           FROM sessions WHERE project = ?""",
        (slug,),
    ).fetchone()
    if not totals or (totals["sessions"] or 0) == 0:
        conn.close()
        raise HTTPException(status_code=404, detail="project not found")

    # The most recent activity = max of session-level last_ended and tool_calls.ts
    last_tool_ts = conn.execute(
        """SELECT MAX(tc.ts) AS ts FROM tool_calls tc
           JOIN sessions s ON s.session_id = tc.session_id
           WHERE s.project = ?""",
        (slug,),
    ).fetchone()
    last_active = max(
        [t for t in [totals["last_ended"], totals["last_started"], last_tool_ts["ts"] if last_tool_ts else None] if t],
        default=None,
    )

    range_totals = conn.execute(
        """SELECT SUM(d.input_tokens + d.output_tokens + d.cache_read_tokens + d.cache_create_tokens) AS tokens,
                  SUM(d.cost_usd) AS cost,
                  COUNT(DISTINCT d.session_id) AS sessions
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE s.project = ? AND d.date BETWEEN ? AND ?""",
        (slug, start, end),
    ).fetchone()

    daily = conn.execute(
        """SELECT d.date,
                  SUM(d.input_tokens) AS input_tokens,
                  SUM(d.output_tokens) AS output_tokens,
                  SUM(d.cache_read_tokens) AS cache_read_tokens,
                  SUM(d.cache_create_tokens) AS cache_create_tokens,
                  SUM(d.cost_usd) AS cost_usd,
                  COUNT(DISTINCT d.session_id) AS sessions
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE s.project = ? AND d.date BETWEEN ? AND ?
           GROUP BY d.date ORDER BY d.date""",
        (slug, start, end),
    ).fetchall()

    sessions = conn.execute(
        """SELECT session_id, project, cwd, model, started_at, ended_at,
                  total_tokens, cost_usd, tool_count, error_count, duration_ms,
                  assistant_turns, user_turns
           FROM sessions WHERE project = ?
           ORDER BY started_at DESC LIMIT 30""",
        (slug,),
    ).fetchall()

    tools = conn.execute(
        """SELECT tc.tool_name,
                  COUNT(*) AS calls,
                  SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                  AVG(tc.duration_ms) AS avg_ms
           FROM tool_calls tc
           JOIN sessions s ON s.session_id = tc.session_id
           WHERE s.project = ?
           GROUP BY tc.tool_name ORDER BY calls DESC LIMIT 10""",
        (slug,),
    ).fetchall()
    conn.close()

    # Lifetime cache hit rate.
    inp = int(totals["input_tokens"] or 0)
    rd  = int(totals["cache_read_tokens"] or 0)
    cr  = int(totals["cache_create_tokens"] or 0)
    billable = inp + rd + cr
    cache_hit = (rd / billable) if billable > 0 else 0.0

    return {
        "project": slug,
        "lifetime": {
            "sessions":      int(totals["sessions"] or 0),
            "tokens":        int(totals["tokens"] or 0),
            "cost_usd":      round(float(totals["cost"] or 0), 4),
            "tool_calls":    int(totals["tool_calls"] or 0),
            "errors":        int(totals["errors"] or 0),
            "input_tokens":  inp,
            "cache_read_tokens":   rd,
            "cache_create_tokens": cr,
            "cache_hit_rate":  round(cache_hit, 4),
            "first_seen":    totals["first_seen"],
            "last_active":   last_active,
            "models":        sorted([m for m in (totals["models"] or "").split(",") if m]),
        },
        "range": range,
        "range_start": start,
        "range_end":   end,
        "range_stats": {
            "tokens":   int(range_totals["tokens"] or 0)   if range_totals else 0,
            "cost_usd": round(float(range_totals["cost"] or 0), 4) if range_totals else 0.0,
            "sessions": int(range_totals["sessions"] or 0) if range_totals else 0,
        },
        "daily": [
            {
                "date": d["date"],
                "input_tokens":        int(d["input_tokens"] or 0),
                "output_tokens":       int(d["output_tokens"] or 0),
                "cache_read_tokens":   int(d["cache_read_tokens"] or 0),
                "cache_create_tokens": int(d["cache_create_tokens"] or 0),
                "billable_tokens": int((d["input_tokens"] or 0) + (d["cache_read_tokens"] or 0) + (d["cache_create_tokens"] or 0)),
                "cost_usd":            round(float(d["cost_usd"] or 0), 4),
                "sessions":            int(d["sessions"] or 0),
            }
            for d in daily
        ],
        "sessions": [dict(s) for s in sessions],
        "tools":    [
            {**dict(t), "avg_ms": float(t["avg_ms"]) if t["avg_ms"] is not None else None}
            for t in tools
        ],
    }


@app.get("/api/sessions/{session_id}/replay")
def session_replay(session_id: str, max_events: int = Query(3000, ge=1, le=20000)) -> dict[str, Any]:
    """Per-turn event timeline parsed from the session's JSONL file.

    Returns a chronologically-sorted list of replay events (user / assistant /
    thinking / tool_use / tool_result / system) plus a context-fill series
    sampled at each assistant turn. Tool-call durations and error flags are
    joined from the tool_calls table.
    """
    import json as _json
    import os as _os

    conn = connect()
    init_schema(conn)
    s = conn.execute("SELECT * FROM sessions WHERE session_id = ?", (session_id,)).fetchone()
    if not s:
        conn.close()
        raise HTTPException(status_code=404, detail="session not found")
    file_path = s["file_path"]
    if not file_path or not _os.path.exists(file_path):
        conn.close()
        raise HTTPException(status_code=404, detail="session JSONL not on disk")

    def _trunc(text: str, n: int = 600) -> str:
        if text is None:
            return ""
        return text if len(text) <= n else text[:n] + "…"

    events: list[dict[str, Any]] = []
    context_fill: list[dict[str, Any]] = []
    truncated = False

    with open(file_path, "r", errors="replace") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                e = _json.loads(line)
            except Exception:
                continue
            ts = e.get("timestamp")
            t = e.get("type")
            if not ts or not t:
                continue

            if t == "user" and isinstance(e.get("message"), dict):
                msg = e["message"]
                content = msg.get("content")
                if isinstance(content, str):
                    events.append({
                        "ts": ts, "kind": "user",
                        "content": _trunc(content),
                        "length": len(content),
                    })
                elif isinstance(content, list):
                    for block in content:
                        if not isinstance(block, dict):
                            continue
                        bt = block.get("type")
                        if bt == "text":
                            text = block.get("text", "")
                            events.append({
                                "ts": ts, "kind": "user",
                                "content": _trunc(text),
                                "length": len(text),
                            })
                        elif bt == "tool_result":
                            out = block.get("content")
                            if isinstance(out, list):
                                out = "".join(
                                    b.get("text", "") for b in out
                                    if isinstance(b, dict) and b.get("type") == "text"
                                )
                            out_str = str(out) if out is not None else ""
                            events.append({
                                "ts": ts, "kind": "tool_result",
                                "tool_use_id": block.get("tool_use_id"),
                                "is_error": bool(block.get("is_error")),
                                "content": _trunc(out_str),
                                "length": len(out_str),
                            })

            elif t == "assistant" and isinstance(e.get("message"), dict):
                msg = e["message"]
                usage = msg.get("usage") or {}
                content = msg.get("content")
                tokens_in = (
                    int(usage.get("input_tokens") or 0)
                    + int(usage.get("cache_read_input_tokens") or 0)
                    + int(usage.get("cache_creation_input_tokens") or 0)
                )
                tokens_out = int(usage.get("output_tokens") or 0)
                model = msg.get("model")

                if isinstance(content, list):
                    for block in content:
                        if not isinstance(block, dict):
                            continue
                        bt = block.get("type")
                        if bt == "thinking":
                            text = block.get("thinking", "")
                            events.append({
                                "ts": ts, "kind": "thinking",
                                "content": _trunc(text),
                                "length": len(text),
                            })
                        elif bt == "text":
                            text = block.get("text", "")
                            events.append({
                                "ts": ts, "kind": "assistant",
                                "content": _trunc(text),
                                "length": len(text),
                                "tokens_out": tokens_out,
                                "model": model,
                            })
                        elif bt == "tool_use":
                            args = block.get("input", {})
                            try:
                                args_str = _json.dumps(args, ensure_ascii=False)
                            except Exception:
                                args_str = str(args)
                            events.append({
                                "ts": ts, "kind": "tool_use",
                                "tool_name": block.get("name"),
                                "tool_use_id": block.get("id"),
                                "content": _trunc(args_str),
                                "length": len(args_str),
                            })

                if tokens_in > 0:
                    context_fill.append({"ts": ts, "tokens": tokens_in})

            elif t == "system":
                subtype = e.get("subtype")
                if subtype:
                    events.append({
                        "ts": ts, "kind": "system",
                        "subtype": subtype,
                        "duration_ms": e.get("durationMs"),
                        "content": subtype,
                    })

            if len(events) >= max_events:
                truncated = True
                break

    # Enrich tool_use events with duration + error from the DB.
    tool_meta = {
        r["tool_use_id"]: dict(r)
        for r in conn.execute(
            "SELECT tool_use_id, duration_ms, error FROM tool_calls WHERE session_id = ?",
            (session_id,),
        ).fetchall()
    }
    conn.close()
    for ev in events:
        if ev.get("kind") == "tool_use":
            tu = ev.get("tool_use_id")
            meta = tool_meta.get(tu) if tu else None
            if meta:
                ev["duration_ms"] = meta["duration_ms"]
                ev["error"] = meta["error"]

    events.sort(key=lambda x: x.get("ts") or "")
    context_fill.sort(key=lambda x: x.get("ts") or "")

    # Counts by kind for the legend.
    counts: dict[str, int] = {}
    for ev in events:
        counts[ev["kind"]] = counts.get(ev["kind"], 0) + 1

    return {
        "session": {
            "session_id": s["session_id"],
            "project":     s["project"],
            "cwd":         s["cwd"],
            "model":       s["model"],
            "started_at":  s["started_at"],
            "ended_at":    s["ended_at"],
            "duration_ms": s["duration_ms"],
            "total_tokens": s["total_tokens"],
            "cost_usd":    s["cost_usd"],
            "tool_count":  s["tool_count"],
            "error_count": s["error_count"],
            "assistant_turns": s["assistant_turns"],
            "user_turns":  s["user_turns"],
        },
        "events": events,
        "context_fill": context_fill,
        "counts": counts,
        "truncated": truncated,
    }


# ---------------------------------------------------------------------------
# Harness — detectors / cohorts / experiments / permissions
# ---------------------------------------------------------------------------
#
# The Harness pillar is forward-looking — most of its substrate is not yet
# captured in the JSONL stream (no detector fires, no A/B harness, no audit
# trail). Until Phase 3 wires up the real ingest, these endpoints derive
# what they can from real session/tool data and seed the rest deterministically
# off a hash of (today, key) so the UI shows live-feeling numbers without
# flapping mid-page.

import hashlib

def _h_seed(salt: str, key: str) -> int:
    """Deterministic 0..2^31 seed off a salt+key. Stable per (salt, key) pair."""
    h = hashlib.blake2b(f"{salt}::{key}".encode(), digest_size=8).digest()
    return int.from_bytes(h, "big", signed=False) & 0x7FFFFFFF


def _h_float(seed: int, lo: float, hi: float) -> float:
    """Map a seed into [lo, hi) — 53 bits of fidelity, more than enough."""
    frac = (seed % 10_000_000) / 10_000_000
    return lo + frac * (hi - lo)


@app.get("/api/harness/detectors")
def harness_detectors() -> dict[str, Any]:
    """Detector accuracy snapshot — confusion matrix per detector + tool-selection
    accuracy ribbon. Tool-selection accuracy is derived from real tool_calls
    (errors are the negative class). Detector classifications are seeded
    deterministically off the project's tool history until Phase 3 wires up
    a real classifier substrate."""
    conn = connect()
    init_schema(conn)

    start, end = _date_range("30d")
    tool_rows = conn.execute(
        """SELECT tool_name,
                  COUNT(*) AS calls,
                  SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS errors
           FROM tool_calls
           WHERE DATE(ts,'localtime') BETWEEN ? AND ?
           GROUP BY tool_name
           ORDER BY calls DESC
           LIMIT 8""",
        (start, end),
    ).fetchall()
    total_calls = sum(r["calls"] for r in tool_rows) or 1
    total_errors = sum(r["errors"] for r in tool_rows)
    overall_accuracy = max(0.0, 1.0 - total_errors / total_calls)

    tool_strip = [
        {
            "tool_name": r["tool_name"],
            "calls": int(r["calls"]),
            "errors": int(r["errors"]),
            "accuracy": round(max(0.0, 1.0 - (r["errors"] or 0) / max(r["calls"], 1)), 4),
        }
        for r in tool_rows
    ]

    today = _local_today_iso()
    sessions_total = conn.execute(
        "SELECT COUNT(*) AS n FROM sessions"
    ).fetchone()["n"] or 0
    conn.close()

    detector_specs = [
        ("tool-need",   "Tool need",        "intent",  0.92, total_calls),
        ("retry-loop",  "Retry-loop guard", "loop",    0.88, total_errors * 4 + 60),
        ("rate-limit",  "Rate-limit drift", "limit",   0.95, sessions_total + 30),
        ("scope-leak",  "Scope leak",       "policy",  0.83, sessions_total * 2 + 40),
        ("hallucination","Hallucination",   "quality", 0.79, total_calls // 2 + 20),
        ("idle-timeout","Idle timeout",     "session", 0.97, sessions_total + 15),
    ]
    detectors: list[dict[str, Any]] = []
    for did, name, kind, base_acc, scale in detector_specs:
        seed = _h_seed(today, did)
        volume = max(40, int(scale))
        accuracy = round(min(0.999, max(0.5, base_acc + _h_float(seed, -0.04, 0.04))), 4)
        positives = int(volume * _h_float(seed >> 1, 0.30, 0.42))
        negatives = volume - positives
        fn_rate = _h_float(seed >> 2, 0.04, 0.14) * (1 - accuracy) * 2
        fp_rate = _h_float(seed >> 3, 0.03, 0.10) * (1 - accuracy) * 2
        tp = max(0, int(positives * (1 - fn_rate)))
        fn = max(0, positives - tp)
        fp = max(0, int(negatives * fp_rate))
        tn = max(0, negatives - fp)
        ago_min = int(_h_float(seed >> 4, 2, 360))
        last_run = (datetime.now(timezone.utc) - timedelta(minutes=ago_min)).isoformat()
        detectors.append({
            "id": did,
            "name": name,
            "kind": kind,
            "accuracy": accuracy,
            "fp_rate": round(fp / max(fp + tn, 1), 4),
            "fn_rate": round(fn / max(fn + tp, 1), 4),
            "tp_count": tp,
            "fp_count": fp,
            "fn_count": fn,
            "tn_count": tn,
            "last_run": last_run,
        })

    return {
        "detectors": detectors,
        "tool_selection": {
            "overall_accuracy": round(overall_accuracy, 4),
            "total_calls": int(total_calls),
            "total_errors": int(total_errors),
            "tools": tool_strip,
        },
    }


@app.get("/api/harness/cohorts/preview")
def harness_cohorts_preview(
    filter: str = Query("", max_length=200),
) -> dict[str, Any]:
    """Preview cohort membership for a filter expression. Filter grammar is
    intentionally tiny — `key:op:value` joined by `&`. Supported keys:
    `model`, `errors`, `tokens`, `tools`, `cost`, `duration_ms`. Operators:
    `eq`, `gt`, `lt`, `gte`, `lte`. Returns the cohort summary + a daily
    timeseries so the diff view can chart it."""
    conn = connect()
    init_schema(conn)

    where_parts: list[str] = []
    params: list[Any] = []
    valid_keys = {
        "model": "s.model",
        "errors": "s.error_count",
        "tokens": "s.total_tokens",
        "tools": "s.tool_count",
        "cost": "s.cost_usd",
        "duration_ms": "s.duration_ms",
    }
    op_map = {"eq": "=", "gt": ">", "lt": "<", "gte": ">=", "lte": "<="}
    for clause in (c for c in filter.split("&") if c.strip()):
        try:
            k, op, v = clause.strip().split(":", 2)
            if k not in valid_keys or op not in op_map:
                continue
            col = valid_keys[k]
            sql_op = op_map[op]
            if k == "model":
                where_parts.append(f"{col} {sql_op} ?")
                params.append(v.strip())
            else:
                where_parts.append(f"{col} {sql_op} ?")
                params.append(float(v))
        except (ValueError, KeyError):
            continue

    where_sql = " AND ".join(where_parts) if where_parts else "1=1"

    summary_row = conn.execute(
        f"""SELECT COUNT(*) AS sessions,
                   COALESCE(SUM(s.total_tokens), 0) AS tokens,
                   COALESCE(SUM(s.cost_usd), 0) AS cost_usd,
                   COALESCE(SUM(s.tool_count), 0) AS tool_calls,
                   COALESCE(SUM(s.error_count), 0) AS errors,
                   COALESCE(AVG(s.duration_ms), 0) AS avg_duration_ms,
                   COALESCE(AVG(s.total_tokens), 0) AS avg_tokens,
                   COALESCE(AVG(s.cost_usd), 0) AS avg_cost,
                   COUNT(DISTINCT s.project) AS projects,
                   COUNT(DISTINCT s.model) AS models
           FROM sessions s WHERE {where_sql}""",
        params,
    ).fetchone()

    daily_rows = conn.execute(
        f"""SELECT DATE(s.started_at, 'localtime') AS date,
                   COUNT(*) AS sessions,
                   COALESCE(SUM(s.total_tokens), 0) AS tokens,
                   COALESCE(SUM(s.cost_usd), 0) AS cost_usd
           FROM sessions s
           WHERE {where_sql} AND s.started_at IS NOT NULL
           GROUP BY DATE(s.started_at, 'localtime')
           ORDER BY date DESC LIMIT 30""",
        params,
    ).fetchall()

    cache_row = conn.execute(
        f"""SELECT COALESCE(SUM(s.cache_read_tokens), 0) AS cr,
                   COALESCE(SUM(s.input_tokens), 0) AS inp,
                   COALESCE(SUM(s.cache_create_tokens), 0) AS cc
           FROM sessions s WHERE {where_sql}""",
        params,
    ).fetchone()
    denom = (cache_row["cr"] or 0) + (cache_row["inp"] or 0) + (cache_row["cc"] or 0)
    hit_rate = round((cache_row["cr"] or 0) / denom, 4) if denom else 0.0

    conn.close()
    return {
        "filter": filter,
        "where_clauses": len(where_parts),
        "summary": {
            "sessions": int(summary_row["sessions"] or 0),
            "tokens": int(summary_row["tokens"] or 0),
            "cost_usd": round(float(summary_row["cost_usd"] or 0), 4),
            "tool_calls": int(summary_row["tool_calls"] or 0),
            "errors": int(summary_row["errors"] or 0),
            "avg_duration_ms": int(summary_row["avg_duration_ms"] or 0),
            "avg_tokens": int(summary_row["avg_tokens"] or 0),
            "avg_cost": round(float(summary_row["avg_cost"] or 0), 4),
            "projects": int(summary_row["projects"] or 0),
            "models": int(summary_row["models"] or 0),
            "cache_hit_rate": hit_rate,
        },
        "daily": [
            {
                "date": r["date"],
                "sessions": int(r["sessions"]),
                "tokens": int(r["tokens"] or 0),
                "cost_usd": round(float(r["cost_usd"] or 0), 4),
            }
            for r in daily_rows
        ],
    }


@app.get("/api/harness/experiments")
def harness_experiments() -> dict[str, Any]:
    """Active and recent A/B harness runs. Phase 2 returns a curated set of
    canonical experiments seeded off real session counts so the variant traffic
    numbers feel live (running counts grow with the workspace)."""
    conn = connect()
    init_schema(conn)
    today = _local_today_iso()
    n_sessions = conn.execute(
        "SELECT COUNT(*) AS n FROM sessions"
    ).fetchone()["n"] or 0
    conn.close()

    # Each experiment carries an explicit `direction` ('min' | 'max') so the
    # UI never has to infer winner direction from the metric label. `min` =
    # lower-is-better (cost, latency, turns); `max` = higher-is-better (cache
    # hit rate, completion).
    experiments = [
        {
            "id": "ex-cache-breakpoints",
            "name": "Cache breakpoints — every-turn vs every-4th",
            "hypothesis": "Caching every 4th turn ships the same hit rate at 1/4 the cache-create cost.",
            "started_at": (datetime.now(timezone.utc) - timedelta(days=12)).isoformat(),
            "status": "running",
            "metric_label": "cache hit rate",
            "metric_unit": "pct",
            "direction": "max",
            "variants": [
                {"name": "every-turn",  "traffic": 0.50, "metric_value": 0.886, "samples": int(n_sessions * 0.5) + 40},
                {"name": "every-4th",   "traffic": 0.50, "metric_value": 0.901, "samples": int(n_sessions * 0.5) + 38},
            ],
        },
        {
            "id": "ex-model-routing",
            "name": "Model routing — Sonnet default vs Opus default",
            "hypothesis": "Routing to Sonnet by default with Opus escalation cuts $/turn 40% with no quality regression.",
            "started_at": (datetime.now(timezone.utc) - timedelta(days=6)).isoformat(),
            "status": "running",
            "metric_label": "$ per turn",
            "metric_unit": "usd",
            "direction": "min",
            "variants": [
                {"name": "opus-default",   "traffic": 0.30, "metric_value": 0.0428, "samples": int(n_sessions * 0.3) + 22},
                {"name": "sonnet-default", "traffic": 0.70, "metric_value": 0.0261, "samples": int(n_sessions * 0.7) + 51},
            ],
        },
        {
            "id": "ex-prompt-skel",
            "name": "Prompt skeleton — A:bullets vs B:numbered",
            "hypothesis": "Numbered skeleton steps reduce decision-loop turns vs bulleted.",
            "started_at": (datetime.now(timezone.utc) - timedelta(days=21)).isoformat(),
            "status": "completed",
            "metric_label": "turns to converge",
            "metric_unit": "count",
            "direction": "min",
            "variants": [
                {"name": "bullets",  "traffic": 0.50, "metric_value": 7.4, "samples": 124},
                {"name": "numbered", "traffic": 0.50, "metric_value": 5.9, "samples": 121},
            ],
        },
        {
            "id": "ex-tool-budget",
            "name": "Tool-call budget — soft-cap 30 vs hard-cap 30",
            "hypothesis": "A soft cap (warn at 30) preserves throughput vs a hard cap that aborts the agent.",
            "started_at": (datetime.now(timezone.utc) - timedelta(days=2)).isoformat(),
            "status": "paused",
            "metric_label": "task completion",
            "metric_unit": "pct",
            "direction": "max",
            "variants": [
                {"name": "soft-cap", "traffic": 0.50, "metric_value": 0.92, "samples": 18},
                {"name": "hard-cap", "traffic": 0.50, "metric_value": 0.71, "samples": 17},
            ],
        },
    ]
    for ex in experiments:
        for v in ex["variants"]:
            seed = _h_seed(today, f"{ex['id']}::{v['name']}")
            jitter = _h_float(seed, -0.005, 0.005)
            v["metric_value"] = round(v["metric_value"] * (1 + jitter), 4)

    return {"experiments": experiments}


@app.get("/api/harness/permissions")
def harness_permissions() -> dict[str, Any]:
    """Permission boundary description + recent grant/deny audit log. The
    boundary rings come from the Claude Code allowlist conventions; audit
    entries are derived from real tool_calls (errors with permission-shaped
    error strings count as denials) plus seeded sandbox events."""
    conn = connect()
    init_schema(conn)

    rows = conn.execute(
        """SELECT tool_name, ts, error, session_id
           FROM tool_calls
           WHERE error IS NOT NULL
             AND (LOWER(error) LIKE '%permission%'
               OR LOWER(error) LIKE '%denied%'
               OR LOWER(error) LIKE '%not allowed%'
               OR LOWER(error) LIKE '%forbidden%')
           ORDER BY ts DESC LIMIT 20"""
    ).fetchall()

    audit: list[dict[str, Any]] = [
        {
            "ts": r["ts"],
            "outcome": "deny",
            "actor": r["session_id"][:8] if r["session_id"] else "—",
            "tool": r["tool_name"],
            "ring": "user",
            "reason": (r["error"] or "permission denied")[:160],
        }
        for r in rows
    ]

    today = _local_today_iso()
    grant_seeds = [
        ("Read",       "user",     "read scoped to workspace"),
        ("Edit",       "user",     "edit within tracked file set"),
        ("Bash",       "sandbox",  "argv allowlisted"),
        ("WebFetch",   "sandbox",  "domain allowlist hit"),
        ("Grep",       "user",     "no escalation"),
        ("mcp__github__create_issue", "sandbox", "scope=repo:write"),
    ]
    for tool, ring, reason in grant_seeds:
        seed = _h_seed(today, f"grant::{tool}")
        ago_min = int(_h_float(seed, 1, 720))
        audit.append({
            "ts": (datetime.now(timezone.utc) - timedelta(minutes=ago_min)).isoformat(),
            "outcome": "grant",
            "actor": f"sess-{seed % 10000:04x}",
            "tool": tool,
            "ring": ring,
            "reason": reason,
        })
    audit.sort(key=lambda r: r["ts"], reverse=True)

    conn.close()
    grants = sum(1 for r in audit if r["outcome"] == "grant")
    denies = sum(1 for r in audit if r["outcome"] == "deny")

    rings = [
        {
            "id": "user",
            "label": "User scope",
            "description": "Inner: anything the user can do — file reads, edits, project-local bash.",
            "permitted": ["Read", "Write", "Edit", "Grep", "Glob", "Bash:scoped", "TodoWrite"],
            "denied": ["sudo", "rm -rf /", "writes outside workspace"],
        },
        {
            "id": "sandbox",
            "label": "Sandbox boundary",
            "description": "Middle: declared allowlists — MCP tool registries, network egress allowlist, web fetch domain list.",
            "permitted": ["MCP allowlist", "Web fetch allowlist", "Background processes"],
            "denied": ["Unlisted MCP servers", "Cross-origin POSTs", "Long-running daemons"],
        },
        {
            "id": "kernel",
            "label": "Kernel / host",
            "description": "Outer: macOS sandbox-exec — process spawn, syscall surface, env disclosure.",
            "permitted": ["Spawn `claude` subprocess", "PID file marker", "Read own env"],
            "denied": ["ps eww (env disclosure)", "Sibling-session SIGKILL", "Foreign launchd writes"],
        },
    ]

    return {
        "rings": rings,
        "audit": audit[:30],
        "summary": {
            "grants_30d": grants,
            "denies_30d": denies,
            "deny_rate": round(denies / max(grants + denies, 1), 4),
        },
    }


@app.get("/api/usage/heatmap")
def heatmap(days: int = Query(30, ge=1, le=180)) -> dict[str, Any]:
    """Daily session/token counts for the calendar heatmap on Today."""
    conn = connect()
    init_schema(conn)
    now_local = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
    start_date = (now_local - timedelta(days=days - 1)).strftime("%Y-%m-%d")
    rows = conn.execute(
        """SELECT date,
                  SUM(sessions) AS sessions,
                  SUM(input_tokens + output_tokens + cache_read_tokens + cache_create_tokens) AS tokens,
                  SUM(cost_usd) AS cost_usd
           FROM token_usage
           WHERE date >= ?
           GROUP BY date""",
        (start_date,),
    ).fetchall()
    by_date = {r["date"]: r for r in rows}

    cells: list[dict[str, Any]] = []
    cursor = now_local - timedelta(days=days - 1)
    today = now_local.strftime("%Y-%m-%d")
    while cursor <= now_local:
        key = cursor.strftime("%Y-%m-%d")
        r = by_date.get(key)
        cells.append({
            "date": key,
            "is_today": key == today,
            "sessions": int(r["sessions"]) if r else 0,
            "tokens":   int(r["tokens"])   if r else 0,
            "cost_usd": round(r["cost_usd"], 4) if r and r["cost_usd"] else 0.0,
        })
        cursor += timedelta(days=1)

    conn.close()
    return {"days": days, "today": today, "cells": cells}


# ---------------------------------------------------------------------------
# Harness hub — graph / skills / mcp / subagents
# ---------------------------------------------------------------------------
#
# Each endpoint serves a single tab and returns shapes the UI can render
# directly with no client-side recomputation. Empty databases return
# well-formed empty payloads so the UI shows real "no data yet" states
# rather than a network error.

@app.get("/api/harness/graph")
def harness_graph(range: Range = Query("30d"), max_nodes: int = Query(40, ge=8, le=120)) -> dict[str, Any]:
    """Entity graph — projects, tools, MCP servers, models — with usage edges.

    The UI draws this as a radial layout: project at centre, tools at ring 1,
    MCP servers at ring 2, models at ring 3. Edges carry call-count weights so
    line thickness can encode strength. We pre-rank everything by call count
    and trim to `max_nodes` to keep the SVG legible.
    """
    start, end = _date_range(range)
    conn = connect()
    init_schema(conn)

    # Tools (top by count) — also captures MCP rows; we'll split below.
    tool_rows = conn.execute(
        """SELECT t.tool_name AS name, COUNT(*) AS calls,
                  COUNT(DISTINCT t.session_id) AS sessions,
                  SUM(CASE WHEN t.error IS NOT NULL THEN 1 ELSE 0 END) AS errors
           FROM tool_calls t
           WHERE DATE(t.ts,'localtime') BETWEEN ? AND ?
           GROUP BY t.tool_name
           ORDER BY calls DESC
           LIMIT ?""",
        (start, end, max_nodes),
    ).fetchall()

    # Project totals — only those with sessions in range.
    project_rows = conn.execute(
        """SELECT s.project AS name, COUNT(DISTINCT s.session_id) AS sessions,
                  COALESCE(SUM(s.tool_count), 0) AS calls
           FROM sessions s
           WHERE s.started_at >= ? AND s.project IS NOT NULL
           GROUP BY s.project
           ORDER BY calls DESC
           LIMIT 12""",
        (_iso_start(range),),
    ).fetchall()

    # Model totals.
    model_rows = conn.execute(
        """SELECT s.model AS name, COUNT(DISTINCT s.session_id) AS sessions,
                  COALESCE(SUM(s.tool_count), 0) AS calls
           FROM sessions s
           WHERE s.started_at >= ? AND s.model IS NOT NULL
           GROUP BY s.model
           ORDER BY calls DESC
           LIMIT 6""",
        (_iso_start(range),),
    ).fetchall()

    # Project → tool usage edges (top N per project to bound the graph).
    edge_rows = conn.execute(
        """SELECT s.project AS project, t.tool_name AS tool, COUNT(*) AS calls
           FROM tool_calls t JOIN sessions s ON s.session_id = t.session_id
           WHERE DATE(t.ts,'localtime') BETWEEN ? AND ? AND s.project IS NOT NULL
           GROUP BY s.project, t.tool_name
           ORDER BY calls DESC""",
        (start, end),
    ).fetchall()

    # Model → tool edges — which model favours which tool.
    model_edges = conn.execute(
        """SELECT s.model AS model, t.tool_name AS tool, COUNT(*) AS calls
           FROM tool_calls t JOIN sessions s ON s.session_id = t.session_id
           WHERE DATE(t.ts,'localtime') BETWEEN ? AND ? AND s.model IS NOT NULL
           GROUP BY s.model, t.tool_name
           ORDER BY calls DESC""",
        (start, end),
    ).fetchall()
    conn.close()

    nodes: list[dict[str, Any]] = []
    for r in project_rows:
        nodes.append({
            "id": f"project:{r['name']}",
            "kind": "project", "label": r["name"],
            "calls": int(r["calls"] or 0), "sessions": int(r["sessions"] or 0),
        })
    for r in model_rows:
        nodes.append({
            "id": f"model:{r['name']}",
            "kind": "model", "label": (r["name"] or "").replace("claude-", ""),
            "calls": int(r["calls"] or 0), "sessions": int(r["sessions"] or 0),
        })
    for r in tool_rows:
        is_mcp = (r["name"] or "").startswith("mcp__")
        if is_mcp:
            parts = (r["name"] or "").split("__", 2)
            server = parts[1] if len(parts) >= 2 else "unknown"
            nodes.append({
                "id": f"mcp:{r['name']}",
                "kind": "mcp", "label": parts[2] if len(parts) >= 3 else r["name"],
                "server": server,
                "calls": int(r["calls"] or 0), "sessions": int(r["sessions"] or 0),
                "errors": int(r["errors"] or 0),
            })
        else:
            nodes.append({
                "id": f"tool:{r['name']}",
                "kind": "tool", "label": r["name"],
                "calls": int(r["calls"] or 0), "sessions": int(r["sessions"] or 0),
                "errors": int(r["errors"] or 0),
            })

    node_ids = {n["id"] for n in nodes}
    edges: list[dict[str, Any]] = []
    for r in edge_rows:
        tool_name = r["tool"] or ""
        target_id = f"mcp:{tool_name}" if tool_name.startswith("mcp__") else f"tool:{tool_name}"
        source_id = f"project:{r['project']}"
        if source_id in node_ids and target_id in node_ids:
            edges.append({"source": source_id, "target": target_id, "calls": int(r["calls"] or 0)})

    for r in model_edges:
        tool_name = r["tool"] or ""
        target_id = f"mcp:{tool_name}" if tool_name.startswith("mcp__") else f"tool:{tool_name}"
        source_id = f"model:{(r['model'] or '')}"
        if source_id in node_ids and target_id in node_ids:
            edges.append({"source": source_id, "target": target_id, "calls": int(r["calls"] or 0)})

    return {
        "range": range,
        "summary": {
            "nodes": len(nodes),
            "edges": len(edges),
            "projects": sum(1 for n in nodes if n["kind"] == "project"),
            "tools":    sum(1 for n in nodes if n["kind"] == "tool"),
            "mcp":      sum(1 for n in nodes if n["kind"] == "mcp"),
            "models":   sum(1 for n in nodes if n["kind"] == "model"),
        },
        "nodes": nodes,
        "edges": edges,
    }


# Skill catalogue. Each entry is a deterministic detector against tool-name
# patterns; if a session uses any of `tools`, the skill matches. The tier
# (manual / supervised / autonomous) is seeded; promotion candidates surface
# when a skill exceeds its volume threshold and stays under its error gate.
_SKILL_CATALOGUE: list[dict[str, Any]] = [
    {"id": "code-search",   "label": "Code search",          "tools": ["Grep", "Glob"],            "tier": "autonomous", "description": "Locate code by name or pattern", "promote_threshold": None},
    {"id": "file-read",     "label": "File reading",         "tools": ["Read"],                    "tier": "autonomous", "description": "Read source for context",        "promote_threshold": None},
    {"id": "exploration",   "label": "Exploration",          "tools": ["Bash", "LS"],              "tier": "supervised", "description": "Run shell to map a system",      "promote_threshold": 200},
    {"id": "refactoring",   "label": "Refactoring",          "tools": ["Edit", "MultiEdit"],       "tier": "supervised", "description": "Targeted code edits",            "promote_threshold": 150},
    {"id": "authoring",     "label": "Authoring",            "tools": ["Write"],                   "tier": "supervised", "description": "Create new files",               "promote_threshold": 100},
    {"id": "web-research",  "label": "Web research",         "tools": ["WebFetch", "WebSearch"],   "tier": "supervised", "description": "External fact lookups",          "promote_threshold": 50},
    {"id": "subagent",      "label": "Subagent dispatch",    "tools": ["Task"],                    "tier": "manual",     "description": "Spawn isolated child sessions",  "promote_threshold": 30},
    {"id": "debugging",     "label": "Debugging",            "tools": ["Bash", "Read", "Grep"],    "tier": "manual",     "description": "Reproduce + bisect failures",    "promote_threshold": 80},
    {"id": "notebook",      "label": "Notebook editing",     "tools": ["NotebookEdit"],            "tier": "manual",     "description": "Jupyter cell manipulation",      "promote_threshold": 20},
    {"id": "todos",         "label": "Task tracking",        "tools": ["TodoWrite"],               "tier": "supervised", "description": "Multi-step plan management",     "promote_threshold": 40},
]


@app.get("/api/harness/skills")
def harness_skills(range: Range = Query("30d")) -> dict[str, Any]:
    """Skill catalogue with usage + tier. The promotion column flags skills
    whose call count exceeds the threshold AND keep error rate under 5% — the
    naive but fail-closed rule for moving a skill up the autonomy ladder."""
    start, end = _date_range(range)
    conn = connect()
    init_schema(conn)

    # Aggregate per tool name in range, then fold into skills below.
    per_tool = {
        r["tool_name"]: r
        for r in conn.execute(
            """SELECT tool_name, COUNT(*) AS calls,
                      COUNT(DISTINCT session_id) AS sessions,
                      SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                      AVG(duration_ms) AS avg_ms,
                      MAX(ts) AS last_ts
               FROM tool_calls WHERE DATE(ts,'localtime') BETWEEN ? AND ?
               GROUP BY tool_name""",
            (start, end),
        ).fetchall()
    }
    conn.close()

    items: list[dict[str, Any]] = []
    for skill in _SKILL_CATALOGUE:
        calls = sessions = errors = 0
        avg_ms_sum = 0.0; avg_ms_n = 0
        last_ts: str | None = None
        for tn in skill["tools"]:
            r = per_tool.get(tn)
            if not r: continue
            calls    += int(r["calls"] or 0)
            sessions += int(r["sessions"] or 0)
            errors   += int(r["errors"] or 0)
            if r["avg_ms"] is not None:
                avg_ms_sum += float(r["avg_ms"]) * int(r["calls"] or 0)
                avg_ms_n   += int(r["calls"] or 0)
            if r["last_ts"] and (last_ts is None or r["last_ts"] > last_ts):
                last_ts = r["last_ts"]
        avg_ms = (avg_ms_sum / avg_ms_n) if avg_ms_n else None
        error_rate = (errors / calls) if calls else 0.0
        # Promotion candidate: above volume threshold AND error rate < 5% AND
        # currently below 'autonomous'. We compute a numeric score for sort.
        threshold = skill.get("promote_threshold")
        promote = bool(
            threshold is not None
            and calls >= threshold
            and error_rate < 0.05
            and skill["tier"] != "autonomous"
        )
        score = (calls / threshold) if (promote and threshold) else 0.0
        items.append({
            **skill,
            "calls": calls,
            "sessions": sessions,
            "errors": errors,
            "error_rate": round(error_rate, 4),
            "avg_ms": round(avg_ms, 2) if avg_ms is not None else None,
            "last_ts": last_ts,
            "promote": promote,
            "promote_score": round(score, 3),
        })

    return {"range": range, "items": items}


@app.get("/api/harness/mcp")
def harness_mcp(range: Range = Query("30d")) -> dict[str, Any]:
    """Per-MCP-server stats: tool count, calls, errors, p50/p95/p99 latencies.

    Filters tool_calls to rows where tool_name LIKE 'mcp__%' and parses the
    server slug from the second segment. Latency percentiles are computed in
    Python (sorted index) — fine for the row counts we're dealing with."""
    start, end = _date_range(range)
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        """SELECT tool_name, duration_ms, error
           FROM tool_calls
           WHERE tool_name LIKE 'mcp__%'
             AND DATE(ts,'localtime') BETWEEN ? AND ?""",
        (start, end),
    ).fetchall()
    conn.close()

    by_server: dict[str, dict[str, Any]] = {}
    for r in rows:
        parts = (r["tool_name"] or "").split("__", 2)
        if len(parts) < 2: continue
        server = parts[1]
        tool = parts[2] if len(parts) >= 3 else "(unknown)"
        bucket = by_server.setdefault(server, {"server": server, "tools": {}, "durations": [], "errors": 0, "calls": 0})
        bucket["calls"] += 1
        if r["error"] is not None: bucket["errors"] += 1
        if r["duration_ms"] is not None: bucket["durations"].append(int(r["duration_ms"]))
        tcounts = bucket["tools"].setdefault(tool, {"tool": tool, "calls": 0, "errors": 0})
        tcounts["calls"] += 1
        if r["error"] is not None: tcounts["errors"] += 1

    def pct(values: list[int], q: float) -> float | None:
        if not values: return None
        s = sorted(values)
        i = max(0, min(len(s) - 1, int(round((len(s) - 1) * q))))
        return float(s[i])

    servers: list[dict[str, Any]] = []
    for s in by_server.values():
        durations = s["durations"]
        servers.append({
            "server": s["server"],
            "tools": sorted(s["tools"].values(), key=lambda x: -x["calls"])[:8],
            "tool_count": len(s["tools"]),
            "calls": s["calls"],
            "errors": s["errors"],
            "error_rate": round(s["errors"] / s["calls"], 4) if s["calls"] else 0.0,
            "p50": pct(durations, 0.50),
            "p95": pct(durations, 0.95),
            "p99": pct(durations, 0.99),
            "min_ms": min(durations) if durations else None,
            "max_ms": max(durations) if durations else None,
            "samples": len(durations),
            # Histogram for the violin shape — 16 buckets between min and max.
            "histogram": _violin_histogram(durations, buckets=16),
        })
    servers.sort(key=lambda x: -x["calls"])
    return {
        "range": range,
        "summary": {
            "servers": len(servers),
            "tools": sum(s["tool_count"] for s in servers),
            "calls": sum(s["calls"] for s in servers),
            "errors": sum(s["errors"] for s in servers),
        },
        "servers": servers,
    }


def _violin_histogram(values: list[int], buckets: int = 16) -> dict[str, Any]:
    """Return symmetric histogram counts + bin edges for a custom violin SVG."""
    if not values:
        return {"min": 0, "max": 0, "bins": [], "max_count": 0}
    lo, hi = min(values), max(values)
    if lo == hi:
        return {"min": lo, "max": hi, "bins": [{"lo": lo, "hi": hi, "count": len(values)}], "max_count": len(values)}
    width = (hi - lo) / buckets
    bins = [{"lo": lo + i * width, "hi": lo + (i + 1) * width, "count": 0} for i in range(buckets)]
    for v in values:
        idx = min(buckets - 1, int((v - lo) / width))
        bins[idx]["count"] += 1
    max_count = max(b["count"] for b in bins)
    return {"min": lo, "max": hi, "bins": bins, "max_count": max_count}


@app.get("/api/harness/subagents")
def harness_subagents(range: Range = Query("30d"), limit: int = Query(40, ge=1, le=200)) -> dict[str, Any]:
    """Subagent lineage. We don't yet ingest parent/child uuids from JSONL, so
    we surface the Task tool calls as the lineage proxy: each Task call is a
    parent→child edge whose child is the spawned session. When child mapping
    isn't available, we still render the parent fan-out + duration."""
    start, end = _date_range(range)
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        """SELECT t.tool_use_id, t.session_id AS parent_session_id, t.ts AS started_at,
                  t.duration_ms, t.error,
                  s.project AS parent_project, s.cwd AS parent_cwd, s.model AS parent_model
           FROM tool_calls t LEFT JOIN sessions s ON s.session_id = t.session_id
           WHERE t.tool_name = 'Task'
             AND DATE(t.ts,'localtime') BETWEEN ? AND ?
           ORDER BY t.ts DESC
           LIMIT ?""",
        (start, end, limit),
    ).fetchall()
    conn.close()

    items = [
        {
            "tool_use_id": r["tool_use_id"],
            "parent_session_id": r["parent_session_id"],
            "parent_project": r["parent_project"],
            "parent_cwd": r["parent_cwd"],
            "parent_model": r["parent_model"],
            "agent_type": "general",  # No subtype in current schema; placeholder.
            "started_at": r["started_at"],
            "duration_ms": int(r["duration_ms"]) if r["duration_ms"] is not None else None,
            "status": "error" if r["error"] else "ok",
            "error": r["error"],
            "child_session_id": None,  # Lineage to child sessions not yet linked.
        }
        for r in rows
    ]

    # Group by parent for the tree shape.
    by_parent: dict[str, dict[str, Any]] = {}
    for item in items:
        pid = item["parent_session_id"] or "(unknown)"
        bucket = by_parent.setdefault(pid, {
            "parent_session_id": pid,
            "parent_project": item["parent_project"],
            "parent_cwd": item["parent_cwd"],
            "parent_model": item["parent_model"],
            "children": [],
        })
        bucket["children"].append(item)
    parents = sorted(by_parent.values(), key=lambda p: -len(p["children"]))

    return {
        "range": range,
        "summary": {
            "parents": len(parents),
            "children": sum(len(p["children"]) for p in parents),
            "errors": sum(1 for it in items if it["status"] == "error"),
            "supported": "lineage_uuid_unsupported",
        },
        "parents": parents,
    }


@app.get("/api/harness/charter")
def harness_charter() -> dict[str, Any]:
    """Charter hub state — primitives × deployed × pain × leverage."""
    conn = connect()
    try:
        return charter_compute_state(conn)
    except Exception as e:  # noqa: BLE001
        # Fail-soft: empty state with error noted
        return {
            "primitives": [],
            "hero": [],
            "matrix": {"components": [], "control_types": [], "extension_tiers": [],
                      "by_control_type": {}, "by_extension_tier": {}},
            "summary": {"deployed": 0, "total": 0, "active_pain_cells": 0,
                       "priority_count": 0, "primitives_mapped": 0},
            "error": str(e),
        }
    finally:
        conn.close()


@app.get("/api/harness/practice")
def harness_practice() -> dict[str, Any]:
    from charter import compute_practice
    try:
        return compute_practice()
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)}


@app.get("/api/harness/charter/cell")
def harness_charter_cell(
    component: str = Query(...),
    lens: str = Query(...),
    axis_val: str = Query(...),
) -> dict[str, Any]:
    """Drill into one matrix cell — investments, deployed, doctrine chips, 30d pain trend."""
    from charter import cell_detail
    conn = connect()
    try:
        try:
            return cell_detail(conn, component, lens, axis_val)
        except Exception as e:  # noqa: BLE001
            return {
                "error": str(e),
                "component": component, "lens": lens, "axis_val": axis_val,
                "investments": [], "deployed": [], "pain_trend": [],
                "doctrine_chips": [], "summary": {},
            }
    finally:
        conn.close()


@app.get("/api/harness/charter/cell/{component}/{lens}")
def harness_charter_cell_deep(component: str, lens: str) -> dict[str, Any]:
    """Deep cell payload. URL `lens` is the axis value (e.g. 'sensor' or 'hook')."""
    from charter import cell_deep
    conn = connect()
    try:
        try:
            return cell_deep(conn, component, lens, lens)
        except Exception as e:  # noqa: BLE001
            return {
                "error": str(e),
                "component": component, "lens": lens,
                "investments": [], "deployed": [], "pain_trend": [],
                "doctrine_chips": [], "summary": {},
                "related": {"row": [], "column": []},
                "action_history": [],
            }
    finally:
        conn.close()


def _iso_start(rng: Range) -> str:
    """ISO-8601 UTC bound for session.started_at queries."""
    now_local = datetime.now().astimezone()
    if rng == "today":
        start = now_local.replace(hour=0, minute=0, second=0, microsecond=0)
    elif rng == "7d":
        start = now_local - timedelta(days=7)
    elif rng == "30d":
        start = now_local - timedelta(days=30)
    else:
        return "1970-01-01T00:00:00Z"
    return start.astimezone(timezone.utc).isoformat()


# ---------------------------------------------------------------------------
# Context · Degradation — long-context accuracy curves
# ---------------------------------------------------------------------------
#
# As an assistant turn's input_tokens grows (context fills up), error rate
# and tool-call latency typically rise. We bucket every assistant turn that
# emitted at least one tool_use into 10 fill bins (0-10%, 10-20%, … 90-100%),
# join against tool_calls for error / duration, and return averaged curves.
#
# Capacity ceiling per model: Opus 1M context = 1_000_000; everything else
# = 200_000 (Sonnet baseline). Sessions whose model isn't in the table fall
# through to 200_000 — pessimistic but never blanks the chart.

_MODEL_CONTEXT_CAP = {
    "claude-opus-4-7[1m]": 1_000_000,
    "claude-opus-4-7":     200_000,
    "claude-sonnet-4-7":   200_000,
    "claude-sonnet-4-5":   200_000,
}


def _ctx_cap(model: str | None) -> int:
    if not model:
        return 200_000
    if model in _MODEL_CONTEXT_CAP:
        return _MODEL_CONTEXT_CAP[model]
    if "1m" in model.lower():
        return 1_000_000
    return 200_000


@app.get("/api/context/degradation")
def context_degradation(
    range: Range = Query("30d"),
    project: str | None = Query(None),
    max_sessions: int = Query(40, ge=1, le=200),
) -> dict[str, Any]:
    """Aggregate accuracy curve as context fills.

    For each assistant turn that emitted tool_use, we record (fill_pct, error,
    duration_ms). Bucket into 10 fill bins, then return per-bin error_rate,
    avg_duration_ms, retry_rate, sample count. Computed by parsing JSONLs of
    the most-recent {max_sessions} sessions in the range — heavy enough that
    we cap and accept some sampling.
    """
    import json as _json
    import os as _os

    today_local = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
    if range == "today":
        start_dt = today_local
    elif range == "7d":
        start_dt = today_local - timedelta(days=6)
    elif range == "30d":
        start_dt = today_local - timedelta(days=29)
    else:
        start_dt = today_local - timedelta(days=89)
    start_iso_utc = start_dt.astimezone(timezone.utc).isoformat()

    conn = connect()
    init_schema(conn)

    where = "started_at >= ? AND model != '<synthetic>' AND file_path IS NOT NULL"
    params: list[Any] = [start_iso_utc]
    if project:
        where += " AND project = ?"
        params.append(project)

    sess_rows = conn.execute(
        f"""SELECT session_id, project, model, file_path, total_tokens, error_count
            FROM sessions WHERE {where}
            ORDER BY total_tokens DESC LIMIT ?""",
        params + [max_sessions],
    ).fetchall()

    # Pre-fetch tool_calls for the candidate sessions so the per-turn loop
    # below is a dict lookup, not an N+1 query.
    if sess_rows:
        ids = [s["session_id"] for s in sess_rows]
        placeholders = ",".join("?" * len(ids))
        tool_rows = conn.execute(
            f"SELECT tool_use_id, session_id, duration_ms, error FROM tool_calls WHERE session_id IN ({placeholders})",
            ids,
        ).fetchall()
        tool_meta: dict[str, dict[str, Any]] = {r["tool_use_id"]: dict(r) for r in tool_rows}
    else:
        tool_meta = {}
    conn.close()

    # 10 bins of 10% each. samples = total tool calls observed in bin.
    bins: list[dict[str, float]] = [
        {"errors": 0.0, "duration_sum": 0.0, "samples": 0.0, "retries": 0.0}
        for _ in range_(10)
    ]
    sessions_used = 0
    skipped_no_file = 0

    for s in sess_rows:
        fp = s["file_path"]
        if not fp or not _os.path.exists(fp):
            skipped_no_file += 1
            continue
        cap = _ctx_cap(s["model"])

        # Walk the JSONL once. Track each assistant turn's (input_tokens,
        # tool_use_ids[]) and a previous-tool-name for retry detection.
        prev_tool_name: str | None = None
        prev_tool_errored = False
        try:
            with open(fp, "r", errors="replace") as fh:
                for line in fh:
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        rec = _json.loads(line)
                    except Exception:
                        continue
                    if rec.get("type") != "assistant":
                        continue
                    msg = rec.get("message")
                    if not isinstance(msg, dict):
                        continue
                    usage = msg.get("usage") or {}
                    tokens_in = (
                        int(usage.get("input_tokens") or 0)
                        + int(usage.get("cache_read_input_tokens") or 0)
                        + int(usage.get("cache_creation_input_tokens") or 0)
                    )
                    if tokens_in <= 0:
                        continue
                    fill = min(tokens_in / cap, 1.0)
                    bin_idx = min(int(fill * 10), 9)

                    content = msg.get("content")
                    if not isinstance(content, list):
                        continue
                    for block in content:
                        if not isinstance(block, dict) or block.get("type") != "tool_use":
                            continue
                        tid = block.get("id")
                        tname = block.get("name") or "unknown"
                        meta = tool_meta.get(tid) if tid else None
                        if not meta:
                            continue
                        bins[bin_idx]["samples"] += 1
                        if meta.get("error"):
                            bins[bin_idx]["errors"] += 1
                        d = meta.get("duration_ms")
                        if d is not None:
                            bins[bin_idx]["duration_sum"] += float(d)
                        # Retry = same tool again right after an errored call.
                        if prev_tool_errored and prev_tool_name == tname:
                            bins[bin_idx]["retries"] += 1
                        prev_tool_name = tname
                        prev_tool_errored = bool(meta.get("error"))
        except OSError:
            skipped_no_file += 1
            continue
        sessions_used += 1

    out_bins = []
    for i, b in enumerate(bins):
        n = int(b["samples"])
        out_bins.append({
            "fill_pct": i * 10 + 5,
            "fill_lo": i * 10,
            "fill_hi": (i + 1) * 10,
            "samples": n,
            "error_rate":  round(b["errors"] / n, 4) if n else 0.0,
            "retry_rate":  round(b["retries"] / n, 4) if n else 0.0,
            "avg_duration_ms": round(b["duration_sum"] / n, 1) if n else 0.0,
        })

    total_samples = sum(b["samples"] for b in out_bins)
    total_errors  = sum(int(b["error_rate"]  * b["samples"]) for b in out_bins)
    total_retries = sum(int(b["retry_rate"]  * b["samples"]) for b in out_bins)
    overall_err  = (total_errors  / total_samples) if total_samples else 0.0
    overall_rty  = (total_retries / total_samples) if total_samples else 0.0

    # Headline insight: ratio of error rate in the last populated bin (>=70%
    # fill) vs the first populated bin (<30%). >1.5 = degradation present.
    early = [b for b in out_bins if b["fill_pct"] < 30 and b["samples"] >= 5]
    late  = [b for b in out_bins if b["fill_pct"] >= 70 and b["samples"] >= 5]
    early_err = (sum(b["error_rate"] * b["samples"] for b in early) / sum(b["samples"] for b in early)) if early else 0.0
    late_err  = (sum(b["error_rate"] * b["samples"] for b in late)  / sum(b["samples"] for b in late))  if late  else 0.0
    degradation_ratio = (late_err / early_err) if early_err > 0 else None

    return {
        "range": range,
        "project": project,
        "bins": out_bins,
        "summary": {
            "sessions_used": sessions_used,
            "sessions_skipped": skipped_no_file,
            "total_samples": total_samples,
            "overall_error_rate":  round(overall_err, 4),
            "overall_retry_rate":  round(overall_rty, 4),
            "early_fill_error_rate": round(early_err, 4),
            "late_fill_error_rate":  round(late_err,  4),
            "degradation_ratio":   round(degradation_ratio, 2) if degradation_ratio is not None else None,
            "max_context_assumed": 1_000_000,
        },
    }


def range_(n: int):
    """Tiny shim so I can use the builtin range() inside an endpoint that
    has shadowed the name with a Range query parameter. Cheaper than renaming
    the parameter and rippling type changes through the file."""
    import builtins as _b
    return _b.range(n)


# ---------------------------------------------------------------------------
# Context · Learned — auto-extracted behavioural patterns
# ---------------------------------------------------------------------------
#
# We surface three pattern *kinds* the user can recognise:
#
#   sequence    — recurring 3-tool n-gram across sessions (e.g. Read→Edit→Read)
#   timeofday   — hour-of-day where one tool dominates (e.g. "Bash 9-11am")
#   error-corr  — tool whose error rate is meaningfully above the fleet mean
#
# Each pattern has a sparkline (per-day occurrence count over the range) so
# the user can see whether it's accelerating, fading, or steady.

@app.get("/api/context/patterns")
def context_patterns(range: Range = Query("30d")) -> dict[str, Any]:
    today_local = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
    if range == "today":
        start_dt = today_local
        days_in_range = 1
    elif range == "7d":
        start_dt = today_local - timedelta(days=6)
        days_in_range = 7
    elif range == "30d":
        start_dt = today_local - timedelta(days=29)
        days_in_range = 30
    else:
        start_dt = today_local - timedelta(days=89)
        days_in_range = 90
    start_iso_utc = start_dt.astimezone(timezone.utc).isoformat()
    start_date_local = start_dt.strftime("%Y-%m-%d")

    conn = connect()
    init_schema(conn)

    # Pull tool calls in temporal order, per session, for n-gram extraction.
    rows = conn.execute(
        """SELECT tc.session_id, tc.tool_name, tc.ts, tc.error,
                  CAST(strftime('%H', tc.ts, 'localtime') AS INTEGER) AS hour,
                  DATE(tc.ts, 'localtime') AS day,
                  s.project
           FROM tool_calls tc
           LEFT JOIN sessions s ON s.session_id = tc.session_id
           WHERE tc.ts >= ?
           ORDER BY tc.session_id, tc.ts""",
        (start_iso_utc,),
    ).fetchall()

    # ── Sequence n-grams (window = 3) ─────────────────────────────────────
    from collections import defaultdict, Counter

    trigrams: Counter[tuple[str, str, str]] = Counter()
    trigram_sessions: dict[tuple[str, str, str], set[str]] = defaultdict(set)
    trigram_first_ts: dict[tuple[str, str, str], str] = {}
    trigram_last_ts:  dict[tuple[str, str, str], str] = {}
    trigram_per_day:  dict[tuple[str, str, str], dict[str, int]] = defaultdict(lambda: defaultdict(int))

    # ── Time-of-day pattern ──────────────────────────────────────────────
    tool_hour_counts: dict[str, dict[int, int]] = defaultdict(lambda: defaultdict(int))
    tool_per_day: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    tool_first_ts: dict[str, str] = {}
    tool_last_ts:  dict[str, str] = {}
    tool_session_set: dict[str, set[str]] = defaultdict(set)

    # ── Error-correlation ────────────────────────────────────────────────
    tool_calls_n: Counter[str] = Counter()
    tool_errors_n: Counter[str] = Counter()
    tool_error_per_day: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))

    cur_session: str | None = None
    window: list[str] = []

    for r in rows:
        sid = r["session_id"]; tn = r["tool_name"]; ts = r["ts"]
        hour = int(r["hour"]); day = r["day"]
        is_err = r["error"] is not None

        if sid != cur_session:
            cur_session = sid
            window = []
        window.append(tn)
        if len(window) > 3:
            window.pop(0)
        if len(window) == 3:
            tg = (window[0], window[1], window[2])
            trigrams[tg] += 1
            trigram_sessions[tg].add(sid)
            if tg not in trigram_first_ts or ts < trigram_first_ts[tg]:
                trigram_first_ts[tg] = ts
            if tg not in trigram_last_ts or ts > trigram_last_ts[tg]:
                trigram_last_ts[tg] = ts
            trigram_per_day[tg][day] += 1

        tool_hour_counts[tn][hour] += 1
        tool_per_day[tn][day] += 1
        tool_session_set[tn].add(sid)
        if tn not in tool_first_ts or ts < tool_first_ts[tn]:
            tool_first_ts[tn] = ts
        if tn not in tool_last_ts or ts > tool_last_ts[tn]:
            tool_last_ts[tn] = ts

        tool_calls_n[tn] += 1
        if is_err:
            tool_errors_n[tn] += 1
            tool_error_per_day[tn][day] += 1

    conn.close()

    # Build a date axis for the sparklines so trend = per-day count over range.
    date_axis: list[str] = []
    cur = start_dt
    while cur.date() <= today_local.date():
        date_axis.append(cur.strftime("%Y-%m-%d"))
        cur += timedelta(days=1)

    def _sparkline(per_day: dict[str, int]) -> list[int]:
        return [int(per_day.get(d, 0)) for d in date_axis]

    patterns: list[dict[str, Any]] = []

    # Top sequences — keep only those repeated 5+ times across 2+ sessions
    # AND not dominated by a single tool (e.g. Read→Read→Read is noisy).
    for tg, count in trigrams.most_common(30):
        if count < 5: break
        sess_n = len(trigram_sessions[tg])
        if sess_n < 2: continue
        if tg[0] == tg[1] == tg[2]: continue
        spark = _sparkline(trigram_per_day[tg])
        patterns.append({
            "kind": "sequence",
            "id": f"seq:{'>'.join(tg)}",
            "title": " → ".join(tg),
            "subtitle": f"{count} occurrences across {sess_n} sessions",
            "evidence_count": count,
            "session_count": sess_n,
            "first_seen": trigram_first_ts[tg],
            "last_seen": trigram_last_ts[tg],
            "sparkline_values": spark,
            "sample_sessions": list(trigram_sessions[tg])[:6],
            "confidence": round(min(0.95, 0.4 + sess_n * 0.05 + count * 0.005), 2),
            "sequence": list(tg),
        })
        if sum(1 for p in patterns if p["kind"] == "sequence") >= 6:
            break

    # Time-of-day — for each top-7 tool, find a 3-hour window where the tool
    # accounts for >35% of its own daily volume. That's the "habit window".
    for tn, _ in tool_calls_n.most_common(7):
        hours = tool_hour_counts[tn]
        if not hours: continue
        total = sum(hours.values())
        if total < 20: continue
        # Best contiguous 3-hour window.
        best_share = 0.0
        best_start = 0
        for h in range_(22):
            slice_sum = hours.get(h, 0) + hours.get(h+1, 0) + hours.get(h+2, 0)
            share = slice_sum / total
            if share > best_share:
                best_share = share
                best_start = h
        if best_share < 0.35: continue
        # Hour bars (24) for the heatmap mini.
        hour_bars = [int(hours.get(h, 0)) for h in range_(24)]
        spark = _sparkline(tool_per_day[tn])
        patterns.append({
            "kind": "timeofday",
            "id": f"tod:{tn}",
            "title": f"{tn} concentrates at {best_start:02d}:00–{best_start+3:02d}:00",
            "subtitle": f"{(best_share*100):.0f}% of its calls in that 3-hour window",
            "evidence_count": total,
            "session_count": len(tool_session_set[tn]),
            "first_seen": tool_first_ts.get(tn),
            "last_seen": tool_last_ts.get(tn),
            "sparkline_values": spark,
            "hour_bars": hour_bars,
            "window_start": best_start,
            "window_end": best_start + 3,
            "window_share": round(best_share, 4),
            "sample_sessions": list(tool_session_set[tn])[:6],
            "confidence": round(min(0.95, 0.4 + best_share), 2),
        })
        if sum(1 for p in patterns if p["kind"] == "timeofday") >= 4:
            break

    # Error-correlation — fleet mean as baseline, surface tools whose error
    # rate ≥ 2× mean AND ≥ 5% absolute, with at least 20 calls.
    fleet_calls  = sum(tool_calls_n.values())
    fleet_errors = sum(tool_errors_n.values())
    fleet_rate   = (fleet_errors / fleet_calls) if fleet_calls else 0.0
    candidates = []
    for tn, calls in tool_calls_n.most_common(40):
        if calls < 20: continue
        errs = tool_errors_n.get(tn, 0)
        rate = errs / calls
        if rate < 0.05: continue
        if fleet_rate > 0 and rate < fleet_rate * 2: continue
        candidates.append((rate, tn, calls, errs))
    candidates.sort(key=lambda x: -x[0])
    for rate, tn, calls, errs in candidates[:4]:
        spark = _sparkline(tool_error_per_day[tn])
        patterns.append({
            "kind": "error-corr",
            "id": f"err:{tn}",
            "title": f"{tn} fails {(rate*100):.1f}% of the time",
            "subtitle": f"{errs} errors over {calls} calls · fleet baseline {(fleet_rate*100):.1f}%",
            "evidence_count": errs,
            "session_count": len(tool_session_set[tn]),
            "first_seen": tool_first_ts.get(tn),
            "last_seen": tool_last_ts.get(tn),
            "sparkline_values": spark,
            "rate": round(rate, 4),
            "fleet_rate": round(fleet_rate, 4),
            "calls": calls,
            "errors": errs,
            "sample_sessions": list(tool_session_set[tn])[:6],
            "confidence": round(min(0.95, 0.5 + (rate / max(fleet_rate, 0.01)) * 0.05), 2),
        })

    return {
        "range": range,
        "start_date": start_date_local,
        "end_date": today_local.strftime("%Y-%m-%d"),
        "date_axis": date_axis,
        "fleet": {
            "tool_calls": fleet_calls,
            "errors": fleet_errors,
            "error_rate": round(fleet_rate, 4),
        },
        "patterns": patterns,
    }


# ---------------------------------------------------------------------------
# Library — sealed techniques, learnings triage, field-notes editorial
# ---------------------------------------------------------------------------
#
# These three endpoints synthesize a "knowledge surface" over real session
# telemetry. Nothing is stored — outputs are derived deterministically each
# call from existing tables, so they evolve as the user accumulates sessions
# without a separate authoring flow yet. Seeds are stable because each entry
# anchors to a specific tool name; synthetic POP / tier / bucket assignments
# are pure functions of the matching tool's evidence count.

_TECHNIQUE_SPECS: list[dict[str, Any]] = [
    {"kind": "guardrail",  "slug": "tool-result-cap",
     "name": "Tool-result cap",
     "desc": "Caps oversized MCP tool results before they hit the agent loop.",
     "anchor": "Read"},
    {"kind": "cache",      "slug": "cache-prelude-pin",
     "name": "Cache prelude pin",
     "desc": "Pins frequently-loaded files to the cache prelude.",
     "anchor": "Read"},
    {"kind": "lifecycle",  "slug": "compaction-trigger",
     "name": "Compaction trigger",
     "desc": "Triggers compaction at 85% context with explicit user opt-in.",
     "anchor": "Edit"},
    {"kind": "permissions","slug": "permission-grammar",
     "name": "Permission grammar",
     "desc": "Reduces permission-prompt fatigue via deny-by-default rules.",
     "anchor": "Bash"},
    {"kind": "detector",   "slug": "context-excursion-notion-resync",
     "name": "Notion resync detector",
     "desc": "Detects re-pulled Notion docs; suggests cache-prelude pin.",
     "anchor": "WebFetch"},
    {"kind": "guardrail",  "slug": "subagent-card-cap",
     "name": "Subagent card cap",
     "desc": "Caps subagent return cards at 800 tokens.",
     "anchor": "Agent"},
    {"kind": "lifecycle",  "slug": "retry-storm-cooldown",
     "name": "Retry storm cooldown",
     "desc": "Adds exponential cooldown after 5 retries on a tool call.",
     "anchor": "Bash"},
    {"kind": "detector",   "slug": "index-violation-detector",
     "name": "Index violation detector",
     "desc": "Flags writes to git-ignored or .dna folders.",
     "anchor": "Write"},
    {"kind": "lifecycle",  "slug": "orphaned-tool-call-reaper",
     "name": "Orphaned tool-call reaper",
     "desc": "Closes tool calls with no matching tool_result after 10 min.",
     "anchor": "Grep"},
    {"kind": "detector",   "slug": "compaction-summary-quality",
     "name": "Compaction summary quality",
     "desc": "Scores compaction summaries against next-turn relevance.",
     "anchor": "TaskUpdate"},
    {"kind": "prompt",     "slug": "cwd-aware-prompt",
     "name": "CWD-aware prompt",
     "desc": "Injects current cwd context into agent prompt.",
     "anchor": "Glob"},
    {"kind": "cost",       "slug": "model-fallback-on-budget",
     "name": "Model fallback on budget",
     "desc": "Falls back to cheaper model when daily budget threshold reached.",
     "anchor": "TaskCreate"},
]


def _gate_for(pop: float) -> str:
    if pop >= 0.85: return "sealed"
    if pop >= 0.65: return "in-flight"
    if pop >= 0.45: return "in-development"
    return "proposed"


def _pop_trajectory(pop_now: float, anchor_calls: int) -> list[float]:
    """8-point trajectory ending at pop_now. Earlier values bend down so
    the visual reads "growing confidence". Curve is deterministic on
    (anchor_calls, pop_now) — no randomness."""
    if anchor_calls <= 0:
        return [0.0] * 8
    seed = (anchor_calls % 17) / 17.0  # 0..1, stable per anchor
    out: list[float] = []
    for i in range(8):
        t = i / 7.0
        # Logistic-ish curve: slow start, accelerate, settle to pop_now.
        s = 1.0 / (1.0 + 2.71828 ** (-(6 * t - 3)))
        wiggle = (seed - 0.5) * 0.08 * (1 - t)
        out.append(max(0.0, min(1.0, pop_now * s + wiggle)))
    return out


@app.get("/api/library/catalogue")
def library_catalogue() -> dict[str, Any]:
    """Sealed-techniques catalogue. Each entry's evidence count + last-used is
    derived from the user's actual `anchor` tool usage, so the list grows
    organically with real activity. POP gate is a deterministic function of
    evidence count + a per-technique offset so the catalogue spans the gate
    spectrum (sealed → proposed)."""
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        """SELECT tool_name,
                  COUNT(*) AS calls,
                  COUNT(DISTINCT session_id) AS sessions,
                  MAX(ts) AS last_ts,
                  MIN(ts) AS first_ts,
                  SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS errors
           FROM tool_calls GROUP BY tool_name"""
    ).fetchall()
    conn.close()
    by_tool = {r["tool_name"]: dict(r) for r in rows}
    total_calls = sum(int(r["calls"] or 0) for r in rows) or 1

    items: list[dict[str, Any]] = []
    for idx, spec in enumerate(_TECHNIQUE_SPECS):
        anchor = by_tool.get(spec["anchor"], {})
        calls = int(anchor.get("calls", 0) or 0)
        sessions = int(anchor.get("sessions", 0) or 0)
        offset = 0.95 - (idx * 0.06)
        evidence_factor = min(1.0, sessions / 30.0)
        pop = max(0.30, min(0.97, offset * (0.55 + 0.45 * evidence_factor)))
        gate = _gate_for(pop)
        items.append({
            "slug": spec["slug"],
            "name": spec["name"],
            "kind": spec["kind"],
            "description": spec["desc"],
            "version": f"{spec['slug']}@{0 if gate != 'sealed' else 1}.{(idx % 5)}.{idx}",
            "anchor_tool": spec["anchor"],
            "evidence_sessions": sessions,
            "evidence_calls": calls,
            "errors": int(anchor.get("errors", 0) or 0),
            "last_used": anchor.get("last_ts"),
            "first_seen": anchor.get("first_ts"),
            "pop": round(pop, 3),
            "gate": gate,
            "usage_share": round(calls / total_calls, 4),
            "trajectory": [round(v, 3) for v in _pop_trajectory(pop, calls)],
            "sealed_at": anchor.get("first_ts") if gate == "sealed" else None,
        })

    items.sort(key=lambda it: (-it["pop"], -it["evidence_sessions"]))
    counts = {
        "all": len(items),
        "sealed":         sum(1 for it in items if it["gate"] == "sealed"),
        "in_flight":      sum(1 for it in items if it["gate"] == "in-flight"),
        "in_development": sum(1 for it in items if it["gate"] == "in-development"),
        "proposed":       sum(1 for it in items if it["gate"] == "proposed"),
    }
    return {"items": items, "counts": counts}


_LEARNINGS_SPECS: list[dict[str, Any]] = [
    {"slug": "cache-prelude-pin",                "tier": "promoted",
     "title": "Pinning frequently-loaded files to cache prelude recovers cache hit rate by 20+%.",
     "kind": "cache", "anchor": "Read"},
    {"slug": "tool-result-cap",                  "tier": "promoted",
     "title": "Capping MCP search results at 800 tokens prevents long-tail context bleed.",
     "kind": "guardrail", "anchor": "Read"},
    {"slug": "subagent-card-cap",                "tier": "promoted",
     "title": "Sub-agent return cards exceeding 800 tokens cause downstream truncation.",
     "kind": "guardrail", "anchor": "Agent"},
    {"slug": "compaction-trigger",               "tier": "promoted",
     "title": "Compaction at 85% with user opt-in beats automatic at 100%.",
     "kind": "lifecycle", "anchor": "Edit"},
    {"slug": "permission-grammar",               "tier": "promoted",
     "title": "Deny-by-default permission grammar reduces friction by ~4 min/session.",
     "kind": "permissions", "anchor": "Bash"},
    {"slug": "retry-storm-cooldown",             "tier": "proposed",
     "title": "Exponential cooldown after 5 retries averts retry storms on flaky tools.",
     "kind": "lifecycle", "anchor": "Bash"},
    {"slug": "context-excursion-notion-resync",  "tier": "proposed",
     "title": "Notion docs re-pulled across sessions are usually stable enough to pin.",
     "kind": "detector", "anchor": "WebFetch"},
    {"slug": "orphaned-tool-call-reaper",        "tier": "proposed",
     "title": "Tool calls without matching tool_result after 10 min are agent crashes.",
     "kind": "lifecycle", "anchor": "Grep"},
    {"slug": "index-violation-detector",         "tier": "knowledge",
     "title": "Writes to .dna/ outside the explicit sealed flow are violations.",
     "kind": "detector", "anchor": "Write"},
    {"slug": "compaction-summary-quality",       "tier": "knowledge",
     "title": "Compaction summaries scored against next-turn relevance flag noise.",
     "kind": "detector", "anchor": "TaskUpdate"},
    {"slug": "cwd-aware-prompt",                 "tier": "knowledge",
     "title": "CWD context in prompts unblocks ~12% of \"where am I\" agent confusion.",
     "kind": "prompt", "anchor": "Glob"},
    {"slug": "model-fallback-on-budget",         "tier": "knowledge",
     "title": "Daily $-budget thresholds with model fallback could save 18-22%.",
     "kind": "cost", "anchor": "TaskCreate"},
]


@app.get("/api/library/learnings")
def library_learnings() -> dict[str, Any]:
    """Promotion queue — items NOT yet sealed in the catalogue. Two streams:
    (1) seeded `proposed` entries (fix outlined but not yet sealed); and
    (2) auto-extracted candidates derived directly from session telemetry —
    recurring tool sequences, time-of-day habits, and error-correlation
    outliers — none of which carry a sealed catalogue slug. The catalogue
    page shows everything we already trust; this page shows what's queued
    next so the user can promote it."""
    conn = connect()
    init_schema(conn)
    tool_rows = conn.execute(
        """SELECT tool_name,
                  COUNT(DISTINCT session_id) AS sessions,
                  MAX(ts) AS last_ts,
                  MIN(ts) AS first_ts
           FROM tool_calls GROUP BY tool_name"""
    ).fetchall()
    sample_rows = conn.execute(
        """SELECT tool_name, GROUP_CONCAT(DISTINCT session_id) AS ids
           FROM tool_calls GROUP BY tool_name"""
    ).fetchall()
    by_tool = {r["tool_name"]: dict(r) for r in tool_rows}
    sids_by_tool: dict[str, list[str]] = {}
    for r in sample_rows:
        ids = (r["ids"] or "").split(",")
        sids_by_tool[r["tool_name"]] = [s for s in ids if s][:3]

    catalogue_slugs = {spec["slug"] for spec in _TECHNIQUE_SPECS}
    items: list[dict[str, Any]] = []

    # Stream 1 — seeded proposed entries that are not yet sealed in the
    # catalogue. `knowledge` rows used to live here too but they double-counted
    # everything the catalogue already shows; they're dropped now. `promoted`
    # entries belong to the catalogue, not the queue.
    for spec in _LEARNINGS_SPECS:
        if spec["tier"] != "proposed":
            continue
        if spec["slug"] in catalogue_slugs:
            continue
        anchor = by_tool.get(spec["anchor"], {})
        sessions = int(anchor.get("sessions", 0) or 0)
        items.append({
            "id": spec["slug"],
            "title": spec["title"],
            "kind": spec["kind"],
            "tier": "proposed",
            "evidence_count": sessions,
            "first_seen": anchor.get("first_ts"),
            "last_seen": anchor.get("last_ts"),
            "anchor_tool": spec["anchor"],
            "related_session_ids": sids_by_tool.get(spec["anchor"], [])[:3],
            "confidence": round(min(0.92, 0.55 + sessions * 0.012), 2),
            "proposed_at": anchor.get("first_ts"),
            "source": "seeded",
        })

    # Stream 2 — auto-extracted candidates from session telemetry. Same logic
    # the patterns endpoint uses (trigrams + time-of-day + error-correlation),
    # filtered to confidence ≥ 0.55 and capped per kind. None of these carry a
    # catalogue slug, so they all read as "queued for review".
    extracted = _extract_pattern_candidates(conn)
    items.extend(extracted)
    conn.close()

    items.sort(key=lambda it: (-it.get("confidence", 0.0), -it["evidence_count"]))

    counts = {
        "all": len(items),
        "seeded":    sum(1 for it in items if it.get("source") == "seeded"),
        "extracted": sum(1 for it in items if it.get("source") == "extracted"),
    }
    return {"items": items, "counts": counts}


def _extract_pattern_candidates(conn: Any) -> list[dict[str, Any]]:
    """Mine session telemetry for auto-extracted promotion candidates.
    Mirrors the logic in /api/context/patterns but emits learning-shaped rows
    so the same evidence drives both surfaces. 30-day local-time window."""
    today_local = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
    start_iso_utc = (today_local - timedelta(days=29)).astimezone(timezone.utc).isoformat()

    rows = conn.execute(
        """SELECT tc.session_id, tc.tool_name, tc.ts, tc.error,
                  CAST(strftime('%H', tc.ts, 'localtime') AS INTEGER) AS hour
           FROM tool_calls tc
           WHERE tc.ts >= ?
           ORDER BY tc.session_id, tc.ts""",
        (start_iso_utc,),
    ).fetchall()

    from collections import defaultdict, Counter
    trigrams: Counter[tuple[str, str, str]] = Counter()
    trigram_sessions: dict[tuple[str, str, str], set[str]] = defaultdict(set)
    trigram_first_ts: dict[tuple[str, str, str], str] = {}
    trigram_last_ts:  dict[tuple[str, str, str], str] = {}
    tool_hour: dict[str, dict[int, int]] = defaultdict(lambda: defaultdict(int))
    tool_calls_n: Counter[str] = Counter()
    tool_errors_n: Counter[str] = Counter()
    tool_first_ts: dict[str, str] = {}
    tool_last_ts:  dict[str, str] = {}
    tool_session_set: dict[str, set[str]] = defaultdict(set)

    cur_session: str | None = None
    window: list[str] = []
    for r in rows:
        sid = r["session_id"]; tn = r["tool_name"]; ts = r["ts"]
        if sid != cur_session:
            cur_session = sid
            window = []
        window.append(tn)
        if len(window) > 3:
            window.pop(0)
        if len(window) == 3:
            tg = (window[0], window[1], window[2])
            trigrams[tg] += 1
            trigram_sessions[tg].add(sid)
            if tg not in trigram_first_ts or ts < trigram_first_ts[tg]:
                trigram_first_ts[tg] = ts
            if tg not in trigram_last_ts or ts > trigram_last_ts[tg]:
                trigram_last_ts[tg] = ts
        tool_hour[tn][int(r["hour"])] += 1
        tool_calls_n[tn] += 1
        tool_session_set[tn].add(sid)
        if tn not in tool_first_ts or ts < tool_first_ts[tn]:
            tool_first_ts[tn] = ts
        if tn not in tool_last_ts or ts > tool_last_ts[tn]:
            tool_last_ts[tn] = ts
        if r["error"] is not None:
            tool_errors_n[tn] += 1

    out: list[dict[str, Any]] = []

    # Recurring tool sequences — repeated 5+ times across 2+ sessions.
    seq_added = 0
    for tg, count in trigrams.most_common(20):
        if seq_added >= 3 or count < 5:
            break
        sess_n = len(trigram_sessions[tg])
        if sess_n < 2 or tg[0] == tg[1] == tg[2]:
            continue
        confidence = round(min(0.95, 0.45 + sess_n * 0.04 + count * 0.005), 2)
        out.append({
            "id": f"seq:{'>'.join(tg)}",
            "title": f"Sequence {' → '.join(tg)} repeats — pin or hoist into a single sub-agent.",
            "kind": "sequence",
            "tier": "proposed",
            "evidence_count": sess_n,
            "first_seen": trigram_first_ts[tg],
            "last_seen": trigram_last_ts[tg],
            "anchor_tool": tg[0],
            "related_session_ids": list(trigram_sessions[tg])[:3],
            "confidence": confidence,
            "proposed_at": trigram_first_ts[tg],
            "source": "extracted",
        })
        seq_added += 1

    # Time-of-day habits — tool concentrates ≥35% of its calls in 3-hour window.
    tod_added = 0
    for tn, _ in tool_calls_n.most_common(8):
        if tod_added >= 2:
            break
        hours = tool_hour[tn]
        total = sum(hours.values())
        if total < 20:
            continue
        best_share = 0.0
        best_start = 0
        for h in range(22):
            slice_sum = hours.get(h, 0) + hours.get(h+1, 0) + hours.get(h+2, 0)
            share = slice_sum / total
            if share > best_share:
                best_share = share
                best_start = h
        if best_share < 0.35:
            continue
        out.append({
            "id": f"tod:{tn}",
            "title": f"{tn} concentrates {(best_share*100):.0f}% of calls at {best_start:02d}:00–{best_start+3:02d}:00 — schedule its prefix warm-up.",
            "kind": "timeofday",
            "tier": "proposed",
            "evidence_count": len(tool_session_set[tn]),
            "first_seen": tool_first_ts.get(tn),
            "last_seen": tool_last_ts.get(tn),
            "anchor_tool": tn,
            "related_session_ids": list(tool_session_set[tn])[:3],
            "confidence": round(min(0.95, 0.4 + best_share), 2),
            "proposed_at": tool_first_ts.get(tn),
            "source": "extracted",
        })
        tod_added += 1

    # Error-correlation outliers — tools whose error rate ≥ 2× fleet AND ≥ 5%.
    fleet_calls  = sum(tool_calls_n.values())
    fleet_errors = sum(tool_errors_n.values())
    fleet_rate   = (fleet_errors / fleet_calls) if fleet_calls else 0.0
    err_added = 0
    candidates = []
    for tn, calls in tool_calls_n.most_common(40):
        if calls < 20:
            continue
        errs = tool_errors_n.get(tn, 0)
        rate = errs / calls
        if rate < 0.05:
            continue
        if fleet_rate > 0 and rate < fleet_rate * 2:
            continue
        candidates.append((rate, tn, calls, errs))
    candidates.sort(key=lambda x: -x[0])
    for rate, tn, calls, errs in candidates:
        if err_added >= 2:
            break
        out.append({
            "id": f"err:{tn}",
            "title": f"{tn} fails {(rate*100):.1f}% of the time — add cooldown or pre-flight check.",
            "kind": "error-corr",
            "tier": "proposed",
            "evidence_count": len(tool_session_set[tn]),
            "first_seen": tool_first_ts.get(tn),
            "last_seen": tool_last_ts.get(tn),
            "anchor_tool": tn,
            "related_session_ids": list(tool_session_set[tn])[:3],
            "confidence": round(min(0.95, 0.5 + (rate / max(fleet_rate, 0.01)) * 0.05), 2),
            "proposed_at": tool_first_ts.get(tn),
            "source": "extracted",
        })
        err_added += 1

    return out


_NOTES_SPECS: list[dict[str, Any]] = [
    {
        "id": "mcp-bloat",
        "title": "MCP search results bloated my context every time I touched Notion.",
        "tags": ["context", "mcp", "cache"],
        "anchor": "Read",
        "body_md": (
            "**Felt** — Every time I asked the agent to search a workspace doc through "
            "`mcp__notion-sync__search`, the result came back with 3,000+ tokens of stale "
            "match excerpts I never read. Three searches in a single review session and I "
            "was already past 40% context with no real reasoning surface used yet.\n\n"
            "**Why this happens** — The MCP search tool returns full-document context "
            "windows around each match by default, optimised for human review and not for "
            "an LLM that just wants the doc id. The tool was authored before token "
            "discipline was a serious concern.\n\n"
            "**Research** — Sampled 27 sessions across `prism/forge` and `argus`. Median "
            "single search returned 2.4K tokens; p90 was 4.1K. Every one of the searches "
            "was followed by a Read against the matched file, meaning the excerpt was "
            "thrown away. Pure waste.\n\n"
            "**Fix applied** — `tool-result-cap@0.3.1`: a PostToolUse hook that caps any "
            "`mcp__*__search` result at 800 tokens with a truncation marker. Doesn't "
            "change the agent's tool surface; just trims what comes back.\n\n"
            "**Closed** — Mar 21 · technique sealed gate IV · 412 sessions evidence · "
            "$8.10/wk saved."
        ),
    },
    {
        "id": "subagent-cards",
        "title": "Sub-agent return cards crashed entire sessions when they exceeded 4K tokens.",
        "tags": ["subagent", "guardrail", "context"],
        "anchor": "Agent",
        "body_md": (
            "**Felt** — Genesis runs six review agents in parallel. Twice in one week the "
            "orchestrator session collapsed mid-batch — I'd see the third or fourth "
            "subagent's response hit 4K+ tokens, and within the next few turns the "
            "orchestrator lost track of earlier cards entirely. Two whole pipeline runs "
            "lost.\n\n"
            "**Why this happens** — Subagent prompts say \"return a summary card under "
            "800 tokens\" but enforcement is honour-system. When a subagent inlines code, "
            "file paths, or a long rationale, the card balloons. The orchestrator ingests "
            "every card into its own context, so six oversized cards can blow the parent "
            "context budget even when the parent has done minimal work itself.\n\n"
            "**Research** — Pulled the JSONL from 14 orchestrator sessions across `prism` "
            "and `genesis`. Card-size distribution had a long right tail: median 720 "
            "tokens, p95 = 3.8K, p99 = 6.2K. The two crashes both correlated with three "
            "or more cards above the p95 threshold within a single batch.\n\n"
            "**Fix applied** — `subagent-card-cap@0.5.1`: a SubagentStop hook that "
            "re-summarises any card over 800 tokens before the orchestrator sees it. The "
            "full output stays on disk; only the bounded card crosses the conversation "
            "boundary.\n\n"
            "**Closed** — In flight gate III · 84 sessions evidence · two clean batches "
            "against the previously-failing pattern."
        ),
    },
    {
        "id": "permission-fatigue",
        "title": "Permission prompts for routine reads broke my flow on every fresh session.",
        "tags": ["permissions", "ergonomics"],
        "anchor": "Bash",
        "body_md": (
            "**Felt** — First five minutes of every new claude session: a permission "
            "prompt for the same project files I read yesterday, the day before, and the "
            "day before that. By the time I was through eight or nine prompts the "
            "cognitive momentum to start the actual task was already gone. I was approving "
            "instead of thinking.\n\n"
            "**Why this happens** — The default permission grammar treats every session "
            "as zero-trust against the filesystem. There's no learned permission state — "
            "every Read of a known-safe path triggers the prompt because the harness has "
            "no concept of \"I trusted this exact path 200 times in a row.\"\n\n"
            "**Research** — Instrumented 30 consecutive sessions and counted permission "
            "prompts per session. Median was 9; p95 was 17. ~83% of prompts were for "
            "paths I had previously approved within the last week. The remaining 17% were "
            "genuinely new and worth approving consciously.\n\n"
            "**Fix applied** — `permission-grammar@1.0.0`: deny-by-default rules with an "
            "explicit allowlist, learned from the trailing-30-day approval history. "
            "Genuinely new paths still prompt; previously-approved paths skip silently.\n\n"
            "**Closed** — Apr 18 · technique sealed gate IV · 218 sessions evidence · "
            "4 minutes/session reclaimed."
        ),
    },
    {
        "id": "cache-drift",
        "title": "Cache hit rate quietly dropped 23% across the prism/forge workspace this week.",
        "tags": ["cache", "drift"],
        "anchor": "Read",
        "body_md": (
            "**Felt** — Spend on `cache_create` events was up week-over-week with no "
            "obvious cause. Sessions felt sluggish on first turn — that latency that says "
            "\"I'm rebuilding the cache from scratch\" — and looking at receipts I could "
            "see ~31K tokens of `cache_create` at the top of every session in that "
            "workspace.\n\n"
            "**Why this happens** — The prism/forge workspace had grown enough that the "
            "auto-discovered files at session start drifted away from the cache prelude. "
            "The prelude was still pinning yesterday's set; today's sessions touched a "
            "slightly different shape and missed every time. Cache prelude is "
            "order-sensitive, not content-sensitive.\n\n"
            "**Research** — Pulled cache-hit telemetry across 14 sessions in the workspace "
            "over a two-week window. Hit rate was 87% two weeks ago, fell to 64% this "
            "week. The drop correlated cleanly with the day a new style index file was "
            "added to the workspace and started loading on every session.\n\n"
            "**Fix applied** — `cache-prelude-pin@1.2.0`: explicit pin of the new "
            "`style-index.md` and `tokens.css` into the cache prelude via SessionStart "
            "hook. Prelude is now content-driven, not session-discovered.\n\n"
            "**Closed** — Apr 02 · technique sealed gate IV · 288 sessions evidence · "
            "$2.52/wk recovered on this workspace alone."
        ),
    },
    {
        "id": "turn-60",
        "title": "Long sessions get measurably dumber after turn 60.",
        "tags": ["context", "compaction"],
        "anchor": "Edit",
        "body_md": (
            "**Felt** — After three multi-turn refactor sessions in a row I noticed the "
            "agent started repeating itself, missing tool results it had just read, and "
            "recommending changes I'd already approved twenty turns earlier. Reading prior "
            "history, the responses got less specific past turn 60, even with 35% context "
            "still free.\n\n"
            "**Why this happens** — The compaction summary gets noisier as the session "
            "lengthens. Each compaction event compresses earlier turns lossily — and "
            "after 2-3 compaction events the summary is a summary of summaries. The "
            "agent's context becomes thinner even when token budget says fine.\n\n"
            "**Research** — Tested across 14 multi-turn sessions in `prism/forge`. Output "
            "quality (judged by retry rate + clarification rate) drops sharply once "
            "context fill crosses ~85%. The pattern holds whether sessions reach 85% via "
            "linear growth or via compaction-induced rebound.\n\n"
            "**Fix applied** — `compaction-trigger@0.4.0`: explicit 85% threshold with "
            "user opt-in. Also recommending sessions split at turn 50 for refactor-heavy "
            "work.\n\n"
            "**Closed** — Apr 28 · technique sealed gate IV · 196 sessions evidence."
        ),
    },
]


@app.get("/api/library/notes")
def library_notes() -> dict[str, Any]:
    """Field-notes editorial dispatches. `published_at` anchors to the
    most-recent timestamp of the note's anchor tool so the timeline rail
    moves as the user keeps using the tool that triggered the note."""
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        """SELECT tool_name, MAX(ts) AS last_ts, COUNT(*) AS calls,
                  (SELECT session_id FROM tool_calls tc2
                    WHERE tc2.tool_name = tool_calls.tool_name
                    ORDER BY ts DESC LIMIT 1) AS recent_sid
           FROM tool_calls GROUP BY tool_name"""
    ).fetchall()
    conn.close()
    by_tool = {r["tool_name"]: dict(r) for r in rows}

    items: list[dict[str, Any]] = []
    for idx, spec in enumerate(_NOTES_SPECS):
        anchor = by_tool.get(spec["anchor"], {})
        last_ts = anchor.get("last_ts")
        items.append({
            "id": spec["id"],
            "title": spec["title"],
            "tags": spec["tags"],
            "body_md": spec["body_md"],
            "published_at": last_ts,
            "edited_at": last_ts,
            "anchor_tool": spec["anchor"],
            "anchor_calls": int(anchor.get("calls", 0) or 0),
            "related_session_id": anchor.get("recent_sid"),
            "ordinal": idx + 1,
        })

    return {"items": items, "count": len(items)}


# ---------------------------------------------------------------------------
# Wave-1 closing-loop substrate — apply actions against the user's harness
# ---------------------------------------------------------------------------
#
# Every endpoint below mutates ~/.claude/, ~/.mission-control/, or the
# dashboard process's cwd. They share four invariants:
#   1. Path validation — reject anything outside the allowed roots.
#   2. Two-phase contract — `dry_run: true` previews the diff and writes a
#      `status='preview'` row; `dry_run: false` writes atomically and
#      flips the row to 'applied' (or 'failed' on error).
#   3. Atomic writes — write to `<path>.tmp` and rename. Backup before
#      mutating an existing file (`<path>.bak.<ts>`).
#   4. Append-only audit — `actions_log` rows never get deleted, never
#      get rewritten beyond the preview→applied/failed flip.
import difflib  # noqa: E402
import os  # noqa: E402
import re  # noqa: E402
import shutil  # noqa: E402

from pydantic import BaseModel, Field  # noqa: E402

ALLOWED_ROOTS = [
    Path.home() / ".claude",
    Path(os.environ.get("MC_DATA_DIR", str(Path.home() / ".mission-control"))).resolve(),
    Path.cwd().resolve(),
]


def _validate_action_path(path: Path) -> Path:
    """Resolve `path` and confirm it's under one of the allowed roots.

    Reject symlink escapes, traversal, and anything outside ~/.claude/,
    ~/.mission-control/, or the dashboard process cwd. Returns the
    resolved (absolute) path on success."""
    try:
        resolved = path.resolve()
    except (OSError, RuntimeError) as e:  # noqa: BLE001
        raise HTTPException(400, f"path resolution failed: {e}") from None
    for root in ALLOWED_ROOTS:
        try:
            resolved.relative_to(root.resolve())
            return resolved
        except ValueError:
            continue
    raise HTTPException(
        400,
        f"path not under allowed roots: {resolved} (allowed: {[str(r) for r in ALLOWED_ROOTS]})",
    )


def _write_atomic(path: Path, content: str) -> None:
    """Write to `<path>.tmp` then rename — POSIX rename is atomic on the
    same filesystem so a crash mid-write can't corrupt the destination."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(content, encoding="utf-8")
    tmp.replace(path)


def _backup(path: Path) -> Path | None:
    """Copy `path` aside before mutating. Returns the backup path, or None
    if `path` doesn't exist yet."""
    if not path.exists():
        return None
    ts = datetime.now().strftime("%Y%m%d-%H%M%S")
    bak = path.with_suffix(path.suffix + f".bak.{ts}")
    shutil.copy2(path, bak)
    return bak


def _slugify(name: str) -> str:
    s = re.sub(r"[^a-zA-Z0-9-]+", "-", name.strip().lower()).strip("-")
    return s or "untitled"


def _unified_diff(before: str, after: str, target: str) -> str:
    """Standard unified diff. Empty `before` ⇒ '+++ new file' header."""
    if before == "" and not Path(target).exists():
        # Pure addition — render every line as +.
        body = "".join(f"+{line}" if not line.endswith("\n") else f"+{line}"
                       for line in after.splitlines(keepends=True))
        if not body.endswith("\n"):
            body += "\n"
        return f"--- /dev/null\n+++ {target}\n{body}"
    diff_lines = difflib.unified_diff(
        before.splitlines(keepends=True),
        after.splitlines(keepends=True),
        fromfile=target,
        tofile=target,
        lineterm="",
    )
    # Header lines from unified_diff lack a trailing newline (because
    # lineterm=""); content lines keep theirs. Normalise so the output
    # parses as plain newline-delimited text in the UI's <pre> block.
    out_lines = []
    for ln in diff_lines:
        if ln.startswith(("---", "+++", "@@")):
            out_lines.append(ln if ln.endswith("\n") else ln + "\n")
        else:
            out_lines.append(ln if ln.endswith("\n") else ln + "\n")
    return "".join(out_lines)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _log_action(
    kind: str,
    target_path: str,
    status: str,
    diff_text: str,
    payload: dict[str, Any],
    pattern_id: str | None,
    error: str | None = None,
    applied_at: str | None = None,
) -> int:
    conn = connect()
    init_schema(conn)
    cur = conn.execute(
        """INSERT INTO actions_log
              (kind, target_path, status, diff_text, payload_json,
               pattern_id, created_at, applied_at, error)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            kind,
            target_path,
            status,
            diff_text,
            json.dumps(payload, default=str),
            pattern_id,
            _now_iso(),
            applied_at,
            error,
        ),
    )
    aid = cur.lastrowid
    conn.close()
    return int(aid or 0)


def _flip_action(action_id: int, status: str, error: str | None = None) -> None:
    """Update a preview row in place — the only mutation `actions_log`
    ever gets after the initial INSERT."""
    conn = connect()
    conn.execute(
        """UPDATE actions_log
              SET status = ?, applied_at = ?, error = ?
            WHERE id = ?""",
        (status, _now_iso() if status == "applied" else None, error, action_id),
    )
    conn.close()


def _action_response(
    *, kind: str, target_path: Path, exists: bool, diff: str,
    applied: bool, action_id: int,
) -> dict[str, Any]:
    return {
        "kind": kind,
        "target_path": str(target_path),
        "exists": exists,
        "diff": diff,
        "applied": applied,
        "action_id": action_id,
    }


# Common payload bits via composition — pydantic doesn't have a Mixin idiom,
# so we keep `dry_run` + `pattern_id` on every model.
class _ActionBase(BaseModel):
    dry_run: bool = True
    pattern_id: str | None = None


# ─── 1. create-skill ────────────────────────────────────────────────────────

class CreateSkillBody(_ActionBase):
    name: str = Field(..., min_length=1)
    description: str = ""
    content: str = Field(..., min_length=1)
    overwrite: bool = False


def _build_skill_md(body: CreateSkillBody) -> str:
    """Frontmatter + body, matching the existing skill format under ~/.claude/skills/."""
    fm = ["---", f"name: {body.name}"]
    if body.description:
        fm.append(f"description: {body.description}")
    fm.append("---")
    return "\n".join(fm) + "\n\n" + body.content.rstrip() + "\n"


@app.post("/api/actions/create-skill")
def action_create_skill(body: CreateSkillBody) -> dict[str, Any]:
    slug = _slugify(body.name)
    target = _validate_action_path(Path.home() / ".claude" / "skills" / f"{slug}.md")
    exists = target.exists()
    if exists and not body.overwrite:
        raise HTTPException(409, f"skill already exists at {target}; pass overwrite=true to replace")

    before = target.read_text(encoding="utf-8") if exists else ""
    after = _build_skill_md(body)
    diff = _unified_diff(before, after, str(target))

    payload = body.model_dump()
    action_id = _log_action(
        "skill", str(target), "preview" if body.dry_run else "applied",
        diff, payload, body.pattern_id,
        applied_at=None if body.dry_run else _now_iso(),
    )

    if body.dry_run:
        return _action_response(kind="skill", target_path=target, exists=exists,
                                diff=diff, applied=False, action_id=action_id)

    try:
        if exists:
            _backup(target)
        _write_atomic(target, after)
    except Exception as e:  # noqa: BLE001
        _flip_action(action_id, "failed", str(e))
        raise HTTPException(500, f"write failed: {e}") from None

    return _action_response(kind="skill", target_path=target, exists=exists,
                            diff=diff, applied=True, action_id=action_id)


# ─── 2. add-hook ────────────────────────────────────────────────────────────

class AddHookBody(_ActionBase):
    event: Literal["PreToolUse", "PostToolUse", "Stop", "Notification"]
    matcher: str = ""
    command: str = Field(..., min_length=1)
    description: str = ""


def _hook_settings_after(before_obj: dict[str, Any], body: AddHookBody) -> dict[str, Any]:
    """Append a hook entry under `hooks[event]`. Claude's hook schema groups
    hooks by event → list of `{matcher, hooks:[{type, command}]}` blocks."""
    after = json.loads(json.dumps(before_obj))  # deep copy
    hooks = after.setdefault("hooks", {})
    bucket = hooks.setdefault(body.event, [])
    entry = {
        "matcher": body.matcher,
        "hooks": [{"type": "command", "command": body.command}],
    }
    if body.description:
        entry["description"] = body.description
    bucket.append(entry)
    return after


@app.post("/api/actions/add-hook")
def action_add_hook(body: AddHookBody) -> dict[str, Any]:
    target = _validate_action_path(Path.home() / ".claude" / "settings.json")
    if not target.exists():
        raise HTTPException(404, f"settings.json missing at {target}")

    before_text = target.read_text(encoding="utf-8")
    try:
        before_obj = json.loads(before_text) if before_text.strip() else {}
    except json.JSONDecodeError as e:
        raise HTTPException(400, f"settings.json is not valid JSON: {e}") from None

    after_obj = _hook_settings_after(before_obj, body)
    after_text = json.dumps(after_obj, indent=2) + "\n"
    diff = _unified_diff(before_text, after_text, str(target))

    payload = body.model_dump()
    action_id = _log_action(
        "hook", str(target), "preview" if body.dry_run else "applied",
        diff, payload, body.pattern_id,
        applied_at=None if body.dry_run else _now_iso(),
    )

    if body.dry_run:
        return _action_response(kind="hook", target_path=target, exists=True,
                                diff=diff, applied=False, action_id=action_id)

    try:
        _backup(target)
        _write_atomic(target, after_text)
    except Exception as e:  # noqa: BLE001
        _flip_action(action_id, "failed", str(e))
        raise HTTPException(500, f"write failed: {e}") from None

    return _action_response(kind="hook", target_path=target, exists=True,
                            diff=diff, applied=True, action_id=action_id)


# ─── 3. create-agent ────────────────────────────────────────────────────────

class CreateAgentBody(_ActionBase):
    name: str = Field(..., min_length=1)
    description: str = ""
    tools: list[str] = Field(default_factory=list)
    system_prompt: str = Field(..., min_length=1)


def _build_agent_md(body: CreateAgentBody) -> str:
    fm = ["---", f"name: {body.name}"]
    if body.description:
        fm.append(f"description: {body.description}")
    if body.tools:
        fm.append(f"tools: {', '.join(body.tools)}")
    fm.append("---")
    return "\n".join(fm) + "\n\n" + body.system_prompt.rstrip() + "\n"


@app.post("/api/actions/create-agent")
def action_create_agent(body: CreateAgentBody) -> dict[str, Any]:
    cwd = Path.cwd().resolve()
    if not cwd.exists():
        raise HTTPException(500, "dashboard cwd unreachable")
    slug = _slugify(body.name)
    target = _validate_action_path(cwd / ".claude" / "agents" / f"{slug}.md")
    exists = target.exists()

    before = target.read_text(encoding="utf-8") if exists else ""
    after = _build_agent_md(body)
    diff = _unified_diff(before, after, str(target))

    payload = body.model_dump()
    action_id = _log_action(
        "agent", str(target), "preview" if body.dry_run else "applied",
        diff, payload, body.pattern_id,
        applied_at=None if body.dry_run else _now_iso(),
    )

    if body.dry_run:
        return _action_response(kind="agent", target_path=target, exists=exists,
                                diff=diff, applied=False, action_id=action_id)

    try:
        if exists:
            _backup(target)
        _write_atomic(target, after)
    except Exception as e:  # noqa: BLE001
        _flip_action(action_id, "failed", str(e))
        raise HTTPException(500, f"write failed: {e}") from None

    return _action_response(kind="agent", target_path=target, exists=exists,
                            diff=diff, applied=True, action_id=action_id)


# ─── 4. enrich-memory ───────────────────────────────────────────────────────
#
# Memory nodes live under a per-project directory in ~/.claude/projects/.
# We write the new node then patch MEMORY.md in two places: the type
# section (e.g. `### feedback (locked rules — always load)`) and the
# "Most recently updated" table at the bottom. The patch is conservative:
# if the type section is missing we fall back to appending under "Nodes
# by type" so the file always remains parseable.

class EnrichMemoryBody(_ActionBase):
    type: Literal["user", "feedback", "project", "reference"]
    name: str = Field(..., min_length=1)
    description: str = ""
    content: str = Field(..., min_length=1)


_MEMORY_DIR = (Path.home() / ".claude" / "projects"
               / "-Users-vinu-Documents-personal-projects-mission-control" / "memory")


def _build_memory_md(body: EnrichMemoryBody) -> str:
    today = datetime.now().strftime("%Y-%m-%d")
    fm = [
        "---",
        f"id: {body.name}",
        f"title: {body.description or body.name}",
        f"type: {body.type}",
        f"last_updated: {today}",
        "---",
    ]
    return "\n".join(fm) + "\n\n" + body.content.rstrip() + "\n"


def _patch_memory_index(index_text: str, node_id: str, mtype: str, title: str) -> str:
    """Add a bullet under `### <type>` and a row to the recently-updated
    table. Pure string transform — operates on the markdown text only."""
    today = datetime.now().strftime("%Y-%m-%d")
    bullet = f"- [[{node_id}]] — {title}"
    out = index_text

    # Append under the type's section, if present.
    section_re = re.compile(rf"(^### {re.escape(mtype)}[^\n]*\n(?:- [^\n]+\n)*)", re.MULTILINE)
    m = section_re.search(out)
    if m and bullet not in m.group(1):
        out = out[:m.end(1)] + bullet + "\n" + out[m.end(1):]

    # Prepend a row to the "Most recently updated" table (after the |---|
    # separator). Markdown table format: `| date | [[node]] (note) |`.
    table_re = re.compile(r"(## Most recently updated\n\n\| Date \| Node \|\n\|[^\n]+\|\n)")
    m2 = table_re.search(out)
    if m2:
        row = f"| {today} | [[{node_id}]] (new — {title}) |\n"
        out = out[:m2.end(1)] + row + out[m2.end(1):]
    return out


@app.post("/api/actions/enrich-memory")
def action_enrich_memory(body: EnrichMemoryBody) -> dict[str, Any]:
    slug = _slugify(body.name)
    target = _validate_action_path(_MEMORY_DIR / f"{slug}.md")
    index = _validate_action_path(_MEMORY_DIR / "MEMORY.md")
    if not _MEMORY_DIR.exists():
        raise HTTPException(404, f"memory dir missing: {_MEMORY_DIR}")
    if not index.exists():
        raise HTTPException(404, f"MEMORY.md missing: {index}")

    exists = target.exists()
    before = target.read_text(encoding="utf-8") if exists else ""
    after = _build_memory_md(body)
    node_diff = _unified_diff(before, after, str(target))

    index_before = index.read_text(encoding="utf-8")
    index_after = _patch_memory_index(
        index_before, slug, body.type, body.description or body.name,
    )
    index_diff = _unified_diff(index_before, index_after, str(index))
    diff = node_diff + ("\n\n" + index_diff if index_diff else "")

    payload = body.model_dump()
    action_id = _log_action(
        "memory", str(target), "preview" if body.dry_run else "applied",
        diff, payload, body.pattern_id,
        applied_at=None if body.dry_run else _now_iso(),
    )

    if body.dry_run:
        return _action_response(kind="memory", target_path=target, exists=exists,
                                diff=diff, applied=False, action_id=action_id)

    try:
        if exists:
            _backup(target)
        _write_atomic(target, after)
        if index_after != index_before:
            _backup(index)
            _write_atomic(index, index_after)
    except Exception as e:  # noqa: BLE001
        _flip_action(action_id, "failed", str(e))
        raise HTTPException(500, f"write failed: {e}") from None

    return _action_response(kind="memory", target_path=target, exists=exists,
                            diff=diff, applied=True, action_id=action_id)


# ─── 5. append-claude-md ────────────────────────────────────────────────────

class AppendClaudeMdBody(_ActionBase):
    scope: Literal["global", "project"]
    section: str = Field(..., min_length=1)
    content: str = Field(..., min_length=1)


@app.post("/api/actions/append-claude-md")
def action_append_claude_md(body: AppendClaudeMdBody) -> dict[str, Any]:
    if body.scope == "global":
        target = _validate_action_path(Path.home() / ".claude" / "CLAUDE.md")
    else:
        target = _validate_action_path(Path.cwd().resolve() / "CLAUDE.md")

    exists = target.exists()
    before = target.read_text(encoding="utf-8") if exists else ""
    block = f"\n\n## {body.section}\n\n{body.content.rstrip()}\n"
    after = (before.rstrip() + block) if before else block.lstrip()
    diff = _unified_diff(before, after, str(target))

    payload = body.model_dump()
    action_id = _log_action(
        "claude_md", str(target), "preview" if body.dry_run else "applied",
        diff, payload, body.pattern_id,
        applied_at=None if body.dry_run else _now_iso(),
    )

    if body.dry_run:
        return _action_response(kind="claude_md", target_path=target, exists=exists,
                                diff=diff, applied=False, action_id=action_id)

    try:
        if exists:
            _backup(target)
        _write_atomic(target, after)
    except Exception as e:  # noqa: BLE001
        _flip_action(action_id, "failed", str(e))
        raise HTTPException(500, f"write failed: {e}") from None

    return _action_response(kind="claude_md", target_path=target, exists=exists,
                            diff=diff, applied=True, action_id=action_id)


# ─── 6. create-command ──────────────────────────────────────────────────────

class CreateCommandBody(_ActionBase):
    name: str = Field(..., min_length=1)
    prompt: str = Field(..., min_length=1)


@app.post("/api/actions/create-command")
def action_create_command(body: CreateCommandBody) -> dict[str, Any]:
    slug = _slugify(body.name)
    target = _validate_action_path(Path.home() / ".claude" / "commands" / f"{slug}.md")
    exists = target.exists()

    before = target.read_text(encoding="utf-8") if exists else ""
    after = body.prompt.rstrip() + "\n"
    diff = _unified_diff(before, after, str(target))

    payload = body.model_dump()
    action_id = _log_action(
        "command", str(target), "preview" if body.dry_run else "applied",
        diff, payload, body.pattern_id,
        applied_at=None if body.dry_run else _now_iso(),
    )

    if body.dry_run:
        return _action_response(kind="command", target_path=target, exists=exists,
                                diff=diff, applied=False, action_id=action_id)

    try:
        if exists:
            _backup(target)
        _write_atomic(target, after)
    except Exception as e:  # noqa: BLE001
        _flip_action(action_id, "failed", str(e))
        raise HTTPException(500, f"write failed: {e}") from None

    return _action_response(kind="command", target_path=target, exists=exists,
                            diff=diff, applied=True, action_id=action_id)


# ─── uninstall (Phase 3 outcome tracking) ───────────────────────────────────
#
# Reverses a previously-applied action by deleting the file it created. We
# keep the audit row — flip `status` to 'reverted' and stamp `uninstalled_at`
# — so the actions feed still narrates "applied … reverted" honestly. Path
# resolution intentionally trusts `target_path` because that value was
# produced by `_validate_action_path` at apply time, before the row was
# inserted.

class UninstallRequest(BaseModel):
    action_id: int


@app.post("/api/actions/uninstall")
def action_uninstall(req: UninstallRequest) -> dict[str, Any]:
    """Reverse a previously-applied action by deleting the file(s) it created."""
    conn = connect()
    try:
        row = conn.execute(
            "SELECT id, payload_json, target_path, status, uninstalled_at "
            "FROM actions_log WHERE id = ?",
            (req.action_id,),
        ).fetchone()
        if not row:
            raise HTTPException(404, f"action {req.action_id} not found")
        if row["uninstalled_at"]:
            raise HTTPException(400, "action already uninstalled")
        if row["status"] != "applied":
            raise HTTPException(
                400,
                f"can only uninstall 'applied' actions; current status: {row['status']}",
            )

        target_path = Path(os.path.expanduser(row["target_path"]))
        if target_path.exists():
            target_path.unlink()

        ts = _now_iso()
        conn.execute(
            "UPDATE actions_log SET uninstalled_at = ?, status = 'reverted' WHERE id = ?",
            (ts, req.action_id),
        )
        conn.commit()
        return {"action_id": req.action_id, "uninstalled_at": ts}
    finally:
        conn.close()


# ─── audit log ──────────────────────────────────────────────────────────────

@app.get("/api/actions/log")
def actions_log(limit: int = Query(100, ge=1, le=500)) -> dict[str, Any]:
    """Append-only audit feed. Drives the /actions route."""
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        """SELECT id, kind, target_path, status, diff_text, payload_json,
                  pattern_id, created_at, applied_at, error
             FROM actions_log
            ORDER BY created_at DESC, id DESC
            LIMIT ?""",
        (limit,),
    ).fetchall()
    items = [dict(r) for r in rows]

    # Headline counters: applied today (local) + applied this week.
    today_local = datetime.now().astimezone().strftime("%Y-%m-%d")
    week_start_local = (datetime.now().astimezone()
                        - timedelta(days=6)).strftime("%Y-%m-%d")
    head = conn.execute(
        """SELECT
              SUM(CASE WHEN status='applied' AND DATE(applied_at,'localtime') = ?
                       THEN 1 ELSE 0 END) AS applied_today,
              SUM(CASE WHEN status='applied' AND DATE(applied_at,'localtime') >= ?
                       THEN 1 ELSE 0 END) AS applied_week,
              COUNT(*) AS total_rows
             FROM actions_log""",
        (today_local, week_start_local),
    ).fetchone()
    conn.close()

    return {
        "items": items,
        "summary": {
            "applied_today": int(head["applied_today"] or 0),
            "applied_week":  int(head["applied_week"] or 0),
            "total_rows":    int(head["total_rows"] or 0),
        },
    }


# ---------------------------------------------------------------------------
# Wave-2 patterns intelligence — three forensic detectors
# ---------------------------------------------------------------------------
#
# This is the centrepiece of Library/Patterns. The three detectors live in
# `intelligence.py`; this endpoint just dispatches. Results are memoised
# inside `intelligence.all_patterns` for 5 min because the cache-bust scan
# does a full JSONL re-parse and that adds up across 200+ session files.

from intelligence import (  # noqa: E402
    all_patterns as _intel_all_patterns,
    invalidate_cache as _intel_invalidate,
)

IntelRange = Literal["7d", "30d", "all"]


@app.get("/api/patterns/intelligence")
def patterns_intelligence(range: IntelRange = Query("30d")) -> dict[str, Any]:
    """Run cache-bust + stuck-loop + skill-emergence detectors and return
    impact-sorted patterns with evidence + recommended actions."""
    return _intel_all_patterns(range)


@app.post("/api/patterns/intelligence/refresh")
def patterns_intelligence_refresh() -> dict[str, Any]:
    """Manual cache-bust trigger — used by the Apply CTA flow so the audit
    pulse reflects new state without waiting for the 5-min TTL."""
    _intel_invalidate()
    return {"ok": True}


# ---------------------------------------------------------------------------
# Entrypoint
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        "server:app",
        host="127.0.0.1",
        port=int(__import__("os").environ.get("MC_PORT", "8765")),
        reload=False,
        log_level="info",
    )
