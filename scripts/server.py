"""Mission Control backend — FastAPI on 127.0.0.1:8765.

Phase 2.0 endpoints (the Today loop):
  GET  /api/health          — server liveness + DB row counts
  POST /api/sync            — manual JSONL re-scan trigger
  GET  /api/summary?range=  — KPI tiles (sessions, tokens, tools, errors, cost)
  GET  /api/usage/tokens?range=  — daily token rollup for sparklines + heatmap
  GET  /api/sessions?limit=&range=  — recent sessions for the live-now strip

Lifespan: on startup, run sync once eagerly (so first request returns real data),
then schedule a 10s background sync (override via `MC_SYNC_INTERVAL` env).
"""
from __future__ import annotations

import asyncio
import json
import math
import re
import sys
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Literal, Optional

# Resolve sibling modules — the script may be run from any cwd.
sys.path.insert(0, str(Path(__file__).resolve().parent))

# Load `.env` from the repo root before anything else looks at os.environ.
# python-dotenv is intentionally optional — if a deployment doesn't have it
# installed we silently fall back to whatever the parent shell already set.
# Existing values in os.environ are NOT overridden (override=False) so a
# CI / launchd / docker env-var still wins over the dotfile.
try:
    from dotenv import load_dotenv  # type: ignore[import-not-found]
    _repo_root = Path(__file__).resolve().parent.parent
    load_dotenv(_repo_root / ".env", override=False)
except ImportError:
    pass

from fastapi import BackgroundTasks, FastAPI, HTTPException, Query  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402

from db import connect, init_schema, transaction  # noqa: E402
from charter import compute_state as charter_compute_state  # noqa: E402
from runtimes import REGISTRY as RUNTIME_REGISTRY  # noqa: E402
from runtimes.rates import (  # noqa: E402
    cache_age_seconds as _rates_cache_age,
    cache_source as _rates_cache_source,
    fetch_and_cache as _rates_fetch_and_cache,
    reset_cache as _rates_reset_cache,
    upstream_url as _rates_upstream_url,
)

# `sync_sessions.sync` is no longer called directly from server.py — every
# ingest now flows through `RuntimeAdapter.ingest()`. ClaudeCodeAdapter
# lazy-imports it internally so cold-start doesn't pay the tokenizer load.

# How often the lifespan loop checks the rate cache + refreshes from
# upstream. 24 hours by default; override via env for testing. The
# fetcher itself is cheap (a single HTTPS GET, ~250 KB JSON) but pricing
# data doesn't change minute-to-minute, so daily is the right cadence.
RATES_REFRESH_INTERVAL_S = int(__import__("os").environ.get("MC_RATES_REFRESH_S", "86400"))

# Instruction-decay sweep cadence — fires the heuristic-gated batch
# analysis. 30 minutes by default (matches §3.3 of the spec); override
# via env for testing. Per-sweep work is bounded (max 5 sessions, daily
# budget cap) so the cost ceiling is independent of cadence.
DECAY_SWEEP_INTERVAL_S = int(__import__("os").environ.get("MC_DECAY_SWEEP_S", "1800"))


SYNC_INTERVAL_SECONDS = int(__import__("os").environ.get("MC_SYNC_INTERVAL", "10"))
START_TIME = time.time()
LAST_SYNC: dict[str, Any] = {"at": None, "counts": None, "duration_ms": None}

# In-progress ingest tracker. Populated when an adapter.ingest() is mid-call;
# cleared as soon as it returns or raises. Surfaces as `ingesting: true` on
# `/api/runtimes` so every UI surface (workspace switcher dot, Discovery
# badge, Today empty state) can show a "Ingesting" pulsating state instead
# of "Active" while data is actively being written. Module-level set is
# fine — Python's GIL makes single-element add/discard atomic, and the
# ingest loop is sequential per runtime.
INGESTING_RUNTIMES: set[str] = set()
LAST_RATES_SYNC: dict[str, Any] = {
    "at": None, "duration_ms": None, "ok": None, "error": None,
    "skipped": None, "source": None, "upstream": None, "age_seconds": None,
}


# ---------------------------------------------------------------------------
# Lifespan
# ---------------------------------------------------------------------------

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Rates refresh hook — runs before the first sync. Cheap when the
    # cache is fresh (no network call); fetches when stale or missing.
    # Non-fatal: if the network is down, sync still runs and prior rate
    # history (if any) keeps cost lookups working until the next refresh.
    await asyncio.to_thread(_rates_refresh_if_stale)

    # Seed rate_history from the loaded cache. Idempotent — only writes
    # rows for (provider, model) pairs that don't already have history.
    # Required on the first boot after the per-date pricing feature lands
    # so existing cache contents map onto the new history table.
    await asyncio.to_thread(_seed_rate_history)

    # Eager startup sync — block until DB has data so the first request
    # doesn't hand back zeros.
    await asyncio.to_thread(_sync_once)

    stop = asyncio.Event()
    last_rates_refresh = time.monotonic()
    last_decay_sweep = time.monotonic() - DECAY_SWEEP_INTERVAL_S  # Fire once early after boot

    async def loop():
        nonlocal last_rates_refresh, last_decay_sweep
        while not stop.is_set():
            try:
                await asyncio.wait_for(stop.wait(), timeout=SYNC_INTERVAL_SECONDS)
            except asyncio.TimeoutError:
                await asyncio.to_thread(_sync_once)
                # Rates refresh — separate cadence from session ingest.
                # The hook decides: only fire when the cache age exceeds
                # the configured threshold. Default 24h; environments
                # that need fresher rates set MC_RATES_REFRESH_S lower.
                if (time.monotonic() - last_rates_refresh) >= RATES_REFRESH_INTERVAL_S:
                    last_rates_refresh = time.monotonic()
                    await asyncio.to_thread(_rates_refresh_if_stale)
                # Instruction-decay sweep — runs every DECAY_SWEEP_INTERVAL_S.
                # No-ops cleanly when the SDK isn't installed; per-sweep
                # work is bounded by `max_per_sweep` + daily budget cap.
                # Iterates registered runtimes; each adapter's sweep is
                # independent.
                if (time.monotonic() - last_decay_sweep) >= DECAY_SWEEP_INTERVAL_S:
                    last_decay_sweep = time.monotonic()
                    await asyncio.to_thread(_decay_sweep_all_runtimes)

    task = asyncio.create_task(loop())
    try:
        yield
    finally:
        stop.set()
        await task


def _seed_rate_history() -> None:
    """One-shot lifespan hook — seeds `rate_history` from the loaded
    rate cache when the table is empty for any (provider, model) pair.
    Idempotent: existing history rows are never rewritten."""
    try:
        from runtimes.rates import seed_rate_history_from_loader  # noqa: PLC0415
    except ImportError:
        return
    conn = connect()
    init_schema(conn)
    try:
        seed_rate_history_from_loader(conn)
    except Exception:
        # Non-fatal — the lifespan loop already swallows rate-fetch errors;
        # a seed failure would only mean cost lookups return 0 for one
        # cycle while the next fetch retries. Surfaced via /api/rates.
        pass
    finally:
        conn.close()


def _rates_refresh_if_stale() -> None:
    """The rate-refresh hook. Fires from the lifespan loop on a 24h
    cadence and at server boot. Skips when the cache is younger than the
    threshold; fetches when stale or missing. All errors are swallowed
    and recorded in `LAST_RATES_SYNC` for the Discovery screen to surface."""
    age = _rates_cache_age()
    threshold = float(RATES_REFRESH_INTERVAL_S)
    if age is not None and age < threshold:
        # Cache is fresh enough — leave it alone. The sync path is
        # idempotent so this branch costs nothing.
        LAST_RATES_SYNC.update({
            "skipped": True,
            "age_seconds": age,
            "source": _rates_cache_source(),
        })
        return
    t0 = time.monotonic()
    ok, err = _rates_fetch_and_cache()
    if ok:
        _rates_reset_cache()  # next load_rates() reads the fresh cache
    LAST_RATES_SYNC.update({
        "at": datetime.now(timezone.utc).isoformat(),
        "duration_ms": int((time.monotonic() - t0) * 1000),
        "ok": ok,
        "error": err,
        "skipped": False,
        "source": _rates_cache_source(),
        "upstream": _rates_upstream_url(),
    })


def _decay_sweep_all_runtimes() -> None:
    """Lifespan hook — runs the instruction-decay sweep across every
    active runtime once per cadence tick. Failures are isolated per-
    runtime; a Codex SDK error doesn't block Claude Code's sweep.

    No-ops cleanly:
      * Inactive runtimes are skipped (same active_ids gate as ingest).
      * Runtimes whose provider SDK isn't installed return blocked_by
        marker — no LLM call attempted.
      * Per-day budget cap enforced inside `run_sweep`.
    """
    gate_conn = connect()
    init_schema(gate_conn)
    try:
        active_ids = set(RUNTIME_REGISTRY.active_ids(gate_conn))
    finally:
        gate_conn.close()

    for adapter in [RUNTIME_REGISTRY.get(rid) for rid in RUNTIME_REGISTRY.ids()]:
        if adapter.id not in active_ids:
            continue
        try:
            import llm_kit  # type: ignore[import-not-found]
            deps = llm_kit.check_dependencies(adapter.id)
            if deps.get("missing") or not deps.get("engineer360_supported"):
                continue
            from instruction_decay import run_sweep
            result = run_sweep(adapter.id)
            if result.get("analyzed", 0) > 0:
                sys.stderr.write(
                    f"[decay-sweep] {adapter.id}: analyzed={result['analyzed']} "
                    f"skipped={result['skipped']} budget=${result.get('budget_used', 0):.2f}\n"
                )
        except Exception as e:  # noqa: BLE001
            sys.stderr.write(f"[decay-sweep] {adapter.id} failed: {e}\n")


def _sync_once(only: list[str] | None = None, force: bool = False) -> None:
    """Per-cycle ingest pass — iterates registered runtimes and runs each
    adapter's `ingest()`. Each adapter writes runtime-tagged rows into the
    runtime-agnostic tables; the workspace switcher then surfaces them
    through the `runtime` query parameter we already plumbed through.

    `only` filters which runtimes run — when None, every registered
    runtime ingests (the default for the lifespan loop). When set to a
    list of runtime ids, only those run. Used by the per-runtime
    "Rescan this runtime" button on the Discovery screen so the user can
    re-parse one runtime's data without paying the cost of re-walking
    every other runtime's session history.

    `force=True` propagates to each adapter; adapters with an incremental
    cursor (Claude Code's sync_state) reset their cursor before walking.

    First-run note: the lifespan loop calls this with no filter, so a
    fresh install with multiple runtimes populates them all on first boot
    without any user-driven setup step.
    """
    t0 = time.monotonic()
    per_runtime: dict[str, Any] = {}
    errors: dict[str, str] = {}
    # Lifecycle gate: only runtimes the user has activated participate in
    # the ingest pass. Inactive / discovered / not_detected runtimes are
    # skipped silently — no row in `per_runtime` so the IngestSection only
    # reports what's actually being tracked. The `only` filter is honored
    # downstream (per-runtime rescan still works for active runtimes).
    gate_conn = connect()
    init_schema(gate_conn)
    try:
        active_ids = set(RUNTIME_REGISTRY.active_ids(gate_conn))
    finally:
        gate_conn.close()
    for adapter in [RUNTIME_REGISTRY.get(rid) for rid in RUNTIME_REGISTRY.ids()]:
        if only is not None and adapter.id not in only:
            continue
        if adapter.id not in active_ids:
            continue
        rt0 = time.monotonic()
        conn = connect()
        init_schema(conn)
        INGESTING_RUNTIMES.add(adapter.id)
        try:
            counts = adapter.ingest(conn, force=force)
        except Exception as e:  # noqa: BLE001
            errors[adapter.id] = str(e)
            counts = None
        finally:
            INGESTING_RUNTIMES.discard(adapter.id)
            conn.close()
        per_runtime[adapter.id] = {
            "counts": counts,
            "duration_ms": int((time.monotonic() - rt0) * 1000),
        }

    # Merge — never replace — so a per-runtime rescan ({runtime:codex})
    # doesn't wipe Claude Code's previous counts from the IngestSection.
    # `LAST_SYNC.per_runtime` represents "latest known state per runtime",
    # which is what the dashboard wants to show; the alternative ("last
    # pass that ran") loses information across partial passes.
    merged_per_runtime: dict[str, Any] = dict(LAST_SYNC.get("per_runtime") or {})
    merged_per_runtime.update(per_runtime)
    LAST_SYNC.update({
        "at": datetime.now(timezone.utc).isoformat(),
        "per_runtime": merged_per_runtime,
        "duration_ms": int((time.monotonic() - t0) * 1000),
        "ran": list(per_runtime.keys()),
        "error": (None if not errors
                  else "; ".join(f"{rid}: {msg}" for rid, msg in errors.items())),
        # Backwards-compat — the existing /api/health response still surfaces
        # `counts` from the legacy single-runtime shape; populate it from
        # claude_code (latest known) so downstream UI doesn't break until it
        # migrates to the per-runtime shape.
        "counts": (merged_per_runtime.get("claude_code", {}).get("counts")
                   if "claude_code" in merged_per_runtime else None),
    })

    # ── Push live-payload events to SSE subscribers. We compute payloads
    #    only for runtimes that have at least one subscriber — no point
    #    building JSON nobody is listening for. Each event is a typed
    #    `{type, data}` envelope; the client patches its React Query
    #    cache directly so the affected cards re-render in place.
    try:
        from events import BROKER  # noqa: PLC0415
    except Exception:
        BROKER = None  # type: ignore[assignment]
    if BROKER is not None:
        for runtime_id in list(per_runtime.keys()):
            if BROKER.subscriber_count(runtime_id) <= 0:
                continue
            try:
                _publish_post_sync_payloads(runtime_id)
            except Exception as e:  # noqa: BLE001
                # Never let payload-build errors break the sync loop.
                # Worst case: one event is missed; client's slow polling
                # fallback (60 s) catches the next change.
                pass


def _publish_post_sync_payloads(runtime_id: str) -> None:
    """Build and publish the SSE payloads for a runtime after a sync.
    Called once per runtime per sync, only when subscribers exist.
    Each payload mirrors the shape of its corresponding REST endpoint
    so `setQueryData` can drop it straight into the React Query cache.

    Coverage map — every surface a live session can change:

      Live-card surfaces:
        live-sessions, summary(today/7d/30d/all),
        today-cost-timeline, now-pulse, attention,
        decisions-pending, sessions(today/30d).

      Aggregate surfaces (Context hub + Today hub):
        cache-insights(today/7d/30d/all),
        context-health(today/7d/30d/all),
        context-degradation(7d/30d/all),
        context-decay(default),
        usage-tokens(today/7d/30d/all),
        usage-heatmap(default),
        model-fit(7d), patterns-intelligence(default).

      Per-live-session surfaces (only for ids in the live list):
        session, session-series, session-errors, session-composition,
        session-replay.

      Harness:
        harness-charter (current state — heavy enough that we cap to
                         when a session is active to avoid every-tick
                         recomputation).

    Errors are swallowed per-publish so one broken handler doesn't
    cancel the rest. The client's polling fallback (60 s) recovers any
    skipped event."""
    from events import BROKER  # noqa: PLC0415

    def _push(event_type: str, data: Any, **extra: Any) -> None:
        BROKER.publish(runtime_id, {"type": event_type, "data": data, **extra})

    def _try(event_type: str, fn: Any, **extra: Any) -> None:
        try:
            data = fn()
            if data is not None:
                _push(event_type, data, **extra)
        except Exception:
            pass

    # ── Live-card / hero surfaces ──────────────────────────────────────
    # FastAPI Query() defaults don't resolve when endpoints are called
    # as plain Python functions — every Query()-defaulted arg must be
    # passed explicitly here, or the function body sees a Query instance
    # in place of the int/str/None and blows up on first arithmetic.
    _try("live-sessions",       lambda: sessions_live(runtime=runtime_id))
    _try("today-cost-timeline", lambda: today_cost_timeline(runtime=runtime_id))
    _try("now-pulse",           lambda: now_pulse(window_seconds=60, baseline_days=30, session_id=None, model=None, runtime=runtime_id))
    _try("attention",           lambda: attention(runtime=runtime_id))
    _try("decisions-pending",   lambda: decisions_pending())

    # ── Range-parameterised surfaces — push every range the UI consumes
    # so the client's setQueryData hits whichever queryKey is mounted.
    for rng in ("today", "7d", "30d", "all"):
        _try("summary", lambda r=rng: summary(range=r, runtime=runtime_id), range=rng)
        _try("cache-insights", lambda r=rng: cache_insights(range=r, runtime=runtime_id), range=rng)
        _try("context-health", lambda r=rng: context_health(range=r, runtime=runtime_id), range=rng)
        _try("usage-tokens", lambda r=rng: usage_tokens(range=r, runtime=runtime_id), range=rng)
    for rng in ("7d", "30d", "all"):
        _try("context-degradation",
             lambda r=rng: context_degradation(range=r, project=None, max_sessions=40, runtime=runtime_id),
             range=rng)

    # ── Single-config aggregate surfaces ───────────────────────────────
    # context_decay's range param is aliased to `window` in the Python
    # signature — FastAPI's alias only applies to HTTP binding.
    _try("context-decay",          lambda: context_decay(window="30d", bucket_size=50, max_sessions=60, runtime=runtime_id))
    _try("usage-heatmap",          lambda: heatmap(days=30, runtime=runtime_id))
    _try("model-fit",              lambda: model_fit(range="7d", runtime=runtime_id, calibration="percentile"))
    _try("patterns-intelligence",  lambda: patterns_intelligence(range="30d", runtime=runtime_id))
    _try("harness-charter",        lambda: harness_charter(runtime=runtime_id))

    # ── Sessions list — drives /today's recent-sessions card and the
    # Library history tab. Push the most-mounted shape (last 30d, 20 rows).
    _try("sessions",
         lambda: sessions(range="30d", limit=20, offset=0, project=None, model=None, q=None, sort="recent", runtime=runtime_id),
         range="30d", limit=20)
    _try("sessions",
         lambda: sessions(range="today", limit=20, offset=0, project=None, model=None, q=None, sort="recent", runtime=runtime_id),
         range="today", limit=20)

    # ── Per-live-session surfaces ─────────────────────────────────────
    # Only sessions that are currently live can have new data; closed
    # sessions are frozen and don't need pushed updates. Walking the
    # live list is bounded (typically 1–3 sessions) so this is cheap.
    try:
        live_list = sessions_live(runtime=runtime_id)
        live_ids = [s.get("session_id") for s in (live_list.get("items") or []) if s.get("session_id")]
    except Exception:
        live_ids = []
    for sid in live_ids:
        _try("session",
             lambda i=sid: session_detail(i, runtime=runtime_id),
             session_id=sid)
        _try("session-series",
             lambda i=sid: session_series(i, runtime=runtime_id),
             session_id=sid)
        _try("session-errors",
             lambda i=sid: session_errors(i, runtime=runtime_id),
             session_id=sid)
        _try("session-composition",
             lambda i=sid: session_composition(i, runtime=runtime_id),
             session_id=sid)
        _try("session-replay",
             lambda i=sid: session_replay(i, max_events=3000, runtime=runtime_id),
             session_id=sid)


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

@app.get("/api/system")
def system_identity() -> dict[str, Any]:
    """Local machine identity for the sidebar avatar block.

    Cheap, runtime-agnostic, no DB read. Resolved once per request from
    `pwd` + `socket` — both are stdlib and microsecond-fast on macOS.
    Initials come from the username so a local clone for "alice" doesn't
    inherit hardcoded "VP" from the previous owner.

    Returns plain text only — no email, no UID, no group list. The
    dashboard is local-only so leaking the username here is no different
    from `whoami` in the same shell, but we still keep the surface tight.
    """
    import os as _os                                        # noqa: PLC0415
    import pwd as _pwd                                      # noqa: PLC0415
    import socket as _socket                                # noqa: PLC0415
    try:
        username = _pwd.getpwuid(_os.getuid()).pw_name
    except KeyError:
        username = _os.environ.get("USER") or "user"
    hostname = _socket.gethostname().split(".")[0] or "localhost"
    # Initials: first 2 letters of the username, uppercased. "vinu" → "VI".
    # If the username has a dot or hyphen, take the first letter of each
    # segment (e.g. "vinu.pillai" → "VP", "ada-lovelace" → "AL").
    parts = [p for p in username.replace(".", "-").split("-") if p]
    if len(parts) >= 2:
        initials = (parts[0][0] + parts[1][0]).upper()
    else:
        initials = username[:2].upper() or "MC"
    return {
        "username": username,
        "hostname": hostname,
        "display": f"{username} @ {hostname}",
        "initials": initials,
    }


@app.get("/api/events/stream")
async def event_stream(runtime: str = Query(...)):
    """Server-Sent Events stream of typed payloads.

    Replaces the per-surface polling that used to drive live cards.
    Each event is `{"type": "...", "data": ...}` and the client patches
    its React Query cache via `setQueryData` so the corresponding card
    re-renders in place — no full-page refetch, no polling traffic
    when nothing has changed.

    The stream is runtime-scoped: only events for the requested runtime
    are delivered. The browser's `EventSource` auto-reconnects on
    disconnect; we send a `keep-alive` comment every 15 s so any
    intermediate proxy or load-balancer doesn't time out the stream.
    """
    import asyncio as _asyncio  # noqa: PLC0415
    from fastapi.responses import StreamingResponse  # noqa: PLC0415
    from events import BROKER  # noqa: PLC0415

    async def gen():
        # Hello so the client knows the connection is open. Client uses
        # this to flip from "connecting" to "live".
        yield f"event: connected\ndata: {json.dumps({'runtime': runtime})}\n\n"

        # On connect, we don't emit a snapshot — the client already
        # bootstrapped from the REST endpoints (still the source of
        # truth on first paint). SSE only delivers UPDATES.

        keep_alive_interval = 15.0
        async with _SubscribeContext(runtime) as feed:
            while True:
                try:
                    event = await _asyncio.wait_for(feed.__anext__(), timeout=keep_alive_interval)
                except _asyncio.TimeoutError:
                    # SSE comment line. Browsers / proxies treat this as
                    # a no-op heartbeat. Without it, idle minutes can
                    # cause some HTTP intermediaries to drop the stream.
                    yield ":keep-alive\n\n"
                    continue
                except StopAsyncIteration:
                    break
                yield f"data: {json.dumps(event, default=str)}\n\n"
        # Subscriber removed on context exit.

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            # Disable buffering on any reverse-proxy that respects this header.
            "X-Accel-Buffering": "no",
        },
    )


class _SubscribeContext:
    """Tiny async context manager around BROKER.subscribe so we can use
    `async with` for guaranteed cleanup of the subscriber slot when the
    client disconnects mid-stream."""

    def __init__(self, runtime: str) -> None:
        self.runtime = runtime
        self._iter = None

    async def __aenter__(self):
        from events import BROKER  # noqa: PLC0415
        self._iter = BROKER.subscribe(self.runtime).__aiter__()
        return self._iter

    async def __aexit__(self, exc_type, exc, tb):
        if self._iter is not None:
            try:
                await self._iter.aclose()  # type: ignore[attr-defined]
            except (StopAsyncIteration, RuntimeError):
                pass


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


@app.get("/api/rates")
def rates_status() -> dict[str, Any]:
    """Current rate-cache state. Drives the Discovery screen's
    "rates last refreshed" indicator + the warning that fires when the
    bootstrap fallback is in use."""
    age = _rates_cache_age()
    return {
        "source": _rates_cache_source(),
        "cache_age_seconds": age,
        "upstream": _rates_upstream_url(),
        "last_refresh": LAST_RATES_SYNC,
    }


def _model_family(provider: str, model: str) -> Optional[str]:
    """Group a model name into its tier family. Same family = same product
    tier across versions, so "scope=used" can include sibling versions
    (you ran Opus 4-7; show Opus 4-6, 4-5, etc. so model-switching
    decisions have context).

    Anthropic: any of the variant naming styles collapses to its tier:
        claude-opus-4-7              → claude-opus
        claude-3-opus-20240229       → claude-opus
        claude-4-opus-20250514       → claude-opus
        claude-3-5-sonnet-20241022   → claude-sonnet
        claude-haiku-4-5             → claude-haiku

    OpenAI: tier name + size modifier, with trailing date stamps stripped:
        gpt-4o-2024-08-06            → gpt-4o
        gpt-4o-mini                  → gpt-4o-mini   (its own tier, NOT gpt-4o)
        o3-mini                      → o3-mini
        o3-2025-01-31                → o3

    Returns None when no family rule applies — caller should treat the
    model as its own family of one.
    """
    if not provider or not model:
        return None
    p = provider.lower()
    if p == "anthropic":
        m = re.search(r"claude-(?:\d+(?:-\d+)*-)?(opus|sonnet|haiku)", model)
        if m:
            return f"claude-{m.group(1)}"
        return None
    if p == "openai":
        # Strip trailing -YYYY-MM-DD or -YYYYMMDD or -latest.
        return re.sub(r"(-\d{4}-\d{2}-\d{2}|-\d{8}|-latest)$", "", model)
    return None


@app.get("/api/rates/models")
def rates_models(
    scope: Literal["used", "provider", "all"] = Query("used"),
    provider: Optional[str] = Query(None),
    runtime: Optional[str] = Query(None),
) -> dict[str, Any]:
    """Current per-model rates that cost computation actually uses.

    Reads from `rate_history` (the canonical source — same table the
    ingest path resolves rates against), picking the latest
    `effective_from` row per (provider, model).

    `scope` controls which rows are returned:
      * `used` (default) — only models that appear in `sessions.model`
        for the current install. Each row carries `session_count` and
        `last_used_at` so the user sees "what they're actually paying for".
        When `runtime` is set, narrows further to that runtime's sessions.
      * `provider` — every model under the active runtime's provider.
        Useful when the user wants to see what other models cost (e.g.
        considering switching from Opus to Sonnet).
      * `all` — every (provider, model) row in `rate_history`.

    `provider` and `runtime` are independent filters layered on top of
    `scope`. The UI defaults to `scope=used` so the table shows only the
    handful of models the user has consumed, not the 173-row LiteLLM
    catalogue."""
    conn = connect()
    init_schema(conn)

    # Runtime ↔ provider map — built once, reused for both the "used" filter
    # AND the per-row `runtimes` annotation that attaches each rate row to
    # the runtimes that can actually invoke it. Routing-prefixed models
    # (vertex_ai/..., bedrock/...) are excluded from this attachment since
    # Claude Code's CLI talks to api.anthropic.com direct, not via cloud
    # routers — even though those rows live under provider=anthropic.
    runtime_to_provider: dict[str, str] = {}
    for rid in RUNTIME_REGISTRY.ids():
        try:
            rp = RUNTIME_REGISTRY.get(rid).rates_provider
            if rp:
                runtime_to_provider[rid] = rp
        except AttributeError:
            pass
    provider_to_runtimes: dict[str, list[str]] = {}
    for rid, prov in runtime_to_provider.items():
        provider_to_runtimes.setdefault(prov, []).append(rid)

    def _runtimes_for(row_provider: str, row_model: str) -> list[str]:
        if "/" in row_model:
            return []  # routing alias — no runtime in this dashboard uses it
        return sorted(provider_to_runtimes.get(row_provider, []))

    used_models: set[tuple[str, str]] = set()
    used_families: set[tuple[str, str]] = set()  # (provider, family)
    used_meta: dict[tuple[str, str], dict[str, Any]] = {}
    # Always compute usage metadata when a runtime is pinned — even in
    # scope=provider/all, the dropdown / table benefits from a "used Nx"
    # annotation so the user can spot their own models inside a longer
    # list. Filtering by scope is applied later, separately from
    # populating these maps.
    if scope == "used" or runtime:
        sess_where = "WHERE model IS NOT NULL AND model != '' AND model != '<synthetic>'"
        sess_params: list[Any] = []
        if runtime:
            sess_where += " AND runtime = ?"
            sess_params.append(runtime)
        used_rows = conn.execute(
            f"""SELECT runtime, model, COUNT(*) AS sessions, MAX(started_at) AS last_used
                FROM sessions
                {sess_where}
                GROUP BY runtime, model""",
            sess_params,
        ).fetchall()
        for r in used_rows:
            prov = runtime_to_provider.get(r["runtime"])
            if not prov:
                continue
            key = (prov, r["model"])
            used_models.add(key)
            fam = _model_family(prov, r["model"])
            if fam:
                used_families.add((prov, fam))
            # Multiple runtimes may map to the same provider in principle;
            # accumulate counts across them so "used" is provider-scoped.
            existing = used_meta.get(key, {"session_count": 0, "last_used_at": None})
            existing["session_count"] += int(r["sessions"] or 0)
            if r["last_used"] and (existing["last_used_at"] is None or r["last_used"] > existing["last_used_at"]):
                existing["last_used_at"] = r["last_used"]
            used_meta[key] = existing

    # When the caller hits scope=provider with a `runtime` and no explicit
    # `provider`, derive the provider from the runtime's adapter — that's
    # the "show me what the active runtime costs me to run" path. Avoids
    # the user having to know that claude_code maps to anthropic.
    if scope == "provider" and runtime and not provider:
        if RUNTIME_REGISTRY.has(runtime):
            adapter = RUNTIME_REGISTRY.get(runtime)
            try:
                resolved = (adapter.rates_provider or "").lower()
                if resolved:
                    provider = resolved
            except AttributeError:
                pass

    where_parts: list[str] = []
    where_params: list[Any] = []
    if provider:
        where_parts.append("rh.provider = ?")
        where_params.append(provider.lower())

    rows = conn.execute(
        f"""SELECT rh.provider, rh.model, rh.effective_from,
                   rh.input_per_m, rh.output_per_m,
                   rh.cache_read_per_m, rh.cache_write_per_m,
                   rh.context_window, rh.source, rh.recorded_at
            FROM rate_history rh
            INNER JOIN (
                SELECT provider, model, MAX(effective_from) AS max_eff
                FROM rate_history
                GROUP BY provider, model
            ) latest
              ON rh.provider = latest.provider
              AND rh.model = latest.model
              AND rh.effective_from = latest.max_eff
            {('WHERE ' + ' AND '.join(where_parts)) if where_parts else ''}
            ORDER BY rh.provider, rh.model""",
        where_params,
    ).fetchall()
    conn.close()

    items: list[dict[str, Any]] = []
    for r in rows:
        key = (r["provider"], r["model"])
        family = _model_family(r["provider"], r["model"])
        runtimes_for_row = _runtimes_for(r["provider"], r["model"])
        # In `scope=used` we include any rate row whose model is either
        # directly in the user's session history OR shares a family with
        # something in it. That way a user who's run Opus 4-7 also sees
        # Opus 4-6 / 4-5 / 4-1 / 3-opus for context — useful for "should
        # I downgrade?" decisions.
        if scope == "used":
            in_used = key in used_models
            in_family = (family is not None
                         and (r["provider"], family) in used_families
                         and "/" not in r["model"])
            if not (in_used or in_family):
                continue
        # When the caller pinned a runtime, exclude rate rows that no runtime
        # can actually invoke (routing aliases) — they're noise, not options.
        if scope in ("used", "provider") and runtime and not runtimes_for_row:
            continue
        meta = used_meta.get(key, {"session_count": 0, "last_used_at": None})
        items.append({
            "provider": r["provider"],
            "model": r["model"],
            "family": family,
            "runtimes": runtimes_for_row,
            "effective_from": r["effective_from"],
            "input_per_m": r["input_per_m"],
            "output_per_m": r["output_per_m"],
            "cache_read_per_m": r["cache_read_per_m"],
            "cache_write_per_m": r["cache_write_per_m"],
            "context_window": r["context_window"],
            "source": r["source"] or "cache",
            "recorded_at": r["recorded_at"],
            "session_count": meta["session_count"],
            "last_used_at":  meta["last_used_at"],
            "in_family":     family in {f for (_, f) in used_families} and meta["session_count"] == 0,
        })

    if scope == "used":
        items.sort(
            key=lambda d: (-(d.get("session_count") or 0), d["provider"], d["model"]),
        )
    # Surface "used but no rate row" as a separate diagnostic so the UI
    # can warn when an active model isn't in the rate table at all
    # (would compute zero cost).
    missing_rates = []
    if scope == "used":
        rate_keys = {(r["provider"], r["model"]) for r in rows}
        for key, meta in used_meta.items():
            if key not in rate_keys:
                missing_rates.append({
                    "provider": key[0],
                    "model": key[1],
                    "session_count": meta["session_count"],
                    "last_used_at": meta["last_used_at"],
                })
    from runtimes.rates import VENDOR_PRICING_URLS  # noqa: PLC0415
    return {
        "scope": scope,
        "items": items,
        "missing_rates": missing_rates if scope == "used" else [],
        "upstream": _rates_upstream_url(),
        "upstream_label": "LiteLLM (community-maintained machine-readable mirror)",
        "vendor_pricing_urls": VENDOR_PRICING_URLS,
        "cache_state": _rates_cache_source(),
        "cache_age_seconds": _rates_cache_age(),
        "last_refresh": LAST_RATES_SYNC,
    }


@app.get("/api/rates/history")
def rates_history(
    provider: Optional[str] = Query(None),
    model: Optional[str] = Query(None),
    limit: int = Query(200, ge=1, le=2000),
) -> dict[str, Any]:
    """Per-(provider, model) rate change log.

    Every row in `rate_history` is one rate row that took effect on a
    given date. The very first sight of a model is recorded with
    `effective_from='1970-01-01'` (the EPOCH seed); subsequent rows
    represent genuine vendor price changes. The fetcher diffs each
    refresh and only writes a new row when at least one rate field
    changed.

    For each non-EPOCH row we also surface the previous row's values
    (when one exists) so the UI can render the change as `before →
    after` without a second query per row. EPOCH rows return `delta`
    fields = None — they're seeds, not changes."""
    conn = connect()
    init_schema(conn)
    where_parts: list[str] = []
    params: list[Any] = []
    if provider:
        where_parts.append("provider = ?")
        params.append(provider.lower())
    if model:
        where_parts.append("model = ?")
        params.append(model)
    where_sql = ("WHERE " + " AND ".join(where_parts)) if where_parts else ""
    rows = conn.execute(
        f"""SELECT provider, model, effective_from,
                   input_per_m, output_per_m,
                   cache_read_per_m, cache_write_per_m,
                   context_window, source, recorded_at
            FROM rate_history
            {where_sql}
            ORDER BY recorded_at DESC, provider, model
            LIMIT ?""",
        params + [limit],
    ).fetchall()

    # Build the "previous values per (provider, model)" map for delta
    # computation. Cheap — single pass over the table sorted by
    # effective_from. Lets the UI render `5.00 → 5.50` without firing N
    # extra queries.
    chronological = conn.execute(
        """SELECT provider, model, effective_from,
                  input_per_m, output_per_m,
                  cache_read_per_m, cache_write_per_m
           FROM rate_history
           ORDER BY provider, model, effective_from"""
    ).fetchall()
    conn.close()

    prev_index: dict[tuple[str, str, str], dict[str, Optional[float]]] = {}
    last_for_key: dict[tuple[str, str], dict[str, Optional[float]]] = {}
    for r in chronological:
        key = (r["provider"], r["model"])
        if key in last_for_key:
            prev_index[(r["provider"], r["model"], r["effective_from"])] = last_for_key[key]
        last_for_key[key] = {
            "input_per_m": r["input_per_m"],
            "output_per_m": r["output_per_m"],
            "cache_read_per_m": r["cache_read_per_m"],
            "cache_write_per_m": r["cache_write_per_m"],
        }

    items = []
    EPOCH_SEED = "1970-01-01"
    for r in rows:
        prev = prev_index.get((r["provider"], r["model"], r["effective_from"]))
        kind = "seed" if r["effective_from"] == EPOCH_SEED else "change"
        items.append({
            "provider":          r["provider"],
            "model":             r["model"],
            "effective_from":    r["effective_from"],
            "kind":              kind,
            "source":            r["source"] or "cache",
            "recorded_at":       r["recorded_at"],
            "input_per_m":       r["input_per_m"],
            "output_per_m":      r["output_per_m"],
            "cache_read_per_m":  r["cache_read_per_m"],
            "cache_write_per_m": r["cache_write_per_m"],
            "context_window":    r["context_window"],
            "previous":          prev,
        })

    return {
        "items": items,
        "upstream": _rates_upstream_url(),
    }


@app.post("/api/rates/manual")
def rates_manual_set(body: dict[str, Any]) -> dict[str, Any]:
    """Set a manual rate override for (provider, model). Subsequent cache
    fetches won't overwrite it — `record_history` skips rows whose latest
    history entry is `source='manual'`. Use when LiteLLM's transcription
    disagrees with the vendor's pricing page and you trust the vendor.

    Body: {provider, model, input_per_m?, output_per_m?, cache_read_per_m?,
    cache_write_per_m?, context_window?, effective_from?}. Missing rate
    fields inherit from the most recent existing row, so partial updates
    work (e.g. `{provider, model, cache_write_per_m: 7.50}` to bump only
    one bucket)."""
    provider = (body.get("provider") or "").strip().lower()
    model = (body.get("model") or "").strip()
    if not provider or not model:
        raise HTTPException(status_code=400, detail="provider + model required")

    def _f(k: str) -> Optional[float]:
        v = body.get(k)
        if v is None or v == "":
            return None
        try:
            return float(v)
        except (TypeError, ValueError) as e:
            raise HTTPException(status_code=400, detail=f"{k} must be numeric: {e}")

    def _i(k: str) -> Optional[int]:
        v = body.get(k)
        if v is None or v == "":
            return None
        try:
            return int(v)
        except (TypeError, ValueError) as e:
            raise HTTPException(status_code=400, detail=f"{k} must be integer: {e}")

    from runtimes.rates import set_manual_rate  # noqa: PLC0415
    conn = connect()
    init_schema(conn)
    try:
        try:
            row = set_manual_rate(
                conn, provider, model,
                input_per_m=_f("input_per_m"),
                output_per_m=_f("output_per_m"),
                cache_read_per_m=_f("cache_read_per_m"),
                cache_write_per_m=_f("cache_write_per_m"),
                context_window=_i("context_window"),
                effective_from=body.get("effective_from"),
            )
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
    finally:
        conn.close()
    return {"ok": True, "row": row}


@app.delete("/api/rates/manual")
def rates_manual_unset(
    provider: str = Query(...),
    model: str = Query(...),
) -> dict[str, Any]:
    """Remove every manual override row for (provider, model). After this,
    the next cache fetch is allowed to write rows again — control returns
    to LiteLLM. Returns the count of rows deleted (0 = nothing to remove)."""
    from runtimes.rates import unset_manual_rate  # noqa: PLC0415
    conn = connect()
    init_schema(conn)
    try:
        result = unset_manual_rate(conn, provider, model)
    finally:
        conn.close()
    return {"ok": True, **result}


@app.post("/api/rates/refresh")
async def rates_refresh(force: bool = Query(False)) -> dict[str, Any]:
    """Manually trigger a rate-card refresh from upstream. `force=true`
    bypasses the staleness check and always fetches; without it, the
    behaviour matches the lifespan hook (skip when cache is fresh).
    Used by Discovery's "Refresh rates" button."""
    if force:
        # Pretend the cache doesn't exist for this call — go straight to fetch.
        async def _do() -> tuple[bool, Optional[str]]:
            t0 = time.monotonic()
            ok, err = await asyncio.to_thread(_rates_fetch_and_cache)
            if ok:
                await asyncio.to_thread(_rates_reset_cache)
            LAST_RATES_SYNC.update({
                "at": datetime.now(timezone.utc).isoformat(),
                "duration_ms": int((time.monotonic() - t0) * 1000),
                "ok": ok, "error": err, "skipped": False,
                "source": _rates_cache_source(),
                "upstream": _rates_upstream_url(),
            })
            return ok, err
        ok, err = await _do()
        return {"ok": ok, "error": err, "forced": True, "last_refresh": LAST_RATES_SYNC}
    # Non-force path — same logic the lifespan loop runs.
    await asyncio.to_thread(_rates_refresh_if_stale)
    return {"ok": True, "forced": False, "last_refresh": LAST_RATES_SYNC}


@app.get("/api/runtimes")
def runtimes() -> dict[str, Any]:
    """List every registered runtime with detection state, lifecycle status,
    and capabilities.

    Drives the workspace switcher and Discovery page. Each adapter probes
    cheaply at request time so version / activity / lifecycle changes
    propagate within one poll cycle. The client filters its own queries by
    the active runtime; this endpoint is the source of truth for what
    runtimes are detectable on this machine, which the user has activated,
    and what each can do."""
    conn = connect()
    init_schema(conn)
    try:
        snap = RUNTIME_REGISTRY.snapshot(conn)
    finally:
        conn.close()
    items = [
        {
            "id": m.id,
            "label": m.label,
            "present": m.present,
            "version": m.version,
            "last_activity": m.last_activity,
            "capabilities": sorted(m.capabilities),
            "lifecycle_status": m.lifecycle_status,
            "added_at": m.added_at,
            "deactivated_at": m.deactivated_at,
            # `ingesting=true` means an adapter.ingest() call is in-flight
            # for this runtime right now (background sync loop, scoped
            # rescan, or post-Activate fire-and-forget). UI surfaces use
            # this to render an "Ingesting" pulsating state — distinct
            # from the steady-state "Active" green dot — until the ingest
            # finishes and the data is available.
            "ingesting": m.id in INGESTING_RUNTIMES,
        }
        for m in snap
    ]
    return {"items": items}


@app.get("/api/runtimes/{runtime_id}/preview")
def runtime_preview(runtime_id: str) -> dict[str, Any]:
    """Cheap pre-ingest peek of a runtime's substrate. Powers the Discovery
    card's "X session files found · ~Y MB · last active Z" hint shown
    before the user clicks Add. No DB writes — pure stat() against the
    session log glob."""
    if not RUNTIME_REGISTRY.has(runtime_id):
        raise HTTPException(status_code=404, detail=f"unknown runtime: {runtime_id!r}")
    adapter = RUNTIME_REGISTRY.get(runtime_id)
    return adapter.peek_substrate()


@app.post("/api/runtimes/{runtime_id}/lifecycle")
async def runtime_lifecycle(
    runtime_id: str,
    action: str = Query(..., description="One of: 'add', 'activate', 'deactivate'."),
) -> dict[str, Any]:
    """Mutate the runtime's lifecycle state. The four-state machine is:

        not_detected → (install CLI) → discovered → Add → inactive
        inactive ⇄ active                              (Activate / Deactivate)
        any non-discovered → (DELETE /data) → discovered

    Verbs:
      - add        : discovered → inactive  (records added_at)
      - activate   : inactive   → active    (clears deactivated_at)
                     also accepted on discovered as a one-shot Add+Activate
      - deactivate : active     → inactive  (records deactivated_at)

    On `activate`, an immediate scoped ingest pass is fired in the
    background so the dashboard populates without waiting for the next
    lifespan tick (default 10s; configurable via `MC_SYNC_INTERVAL`).
    The endpoint returns synchronously; the ingest
    completes a few seconds later and is reflected on the next poll."""
    if not RUNTIME_REGISTRY.has(runtime_id):
        raise HTTPException(status_code=404, detail=f"unknown runtime: {runtime_id!r}")
    if action not in ("add", "activate", "deactivate"):
        raise HTTPException(status_code=400, detail=f"unknown action: {action!r}")

    now_iso = datetime.now(timezone.utc).isoformat()
    conn = connect()
    init_schema(conn)
    try:
        with transaction(conn):
            row = conn.execute(
                "SELECT status FROM runtime_lifecycle WHERE id = ?",
                (runtime_id,),
            ).fetchone()
            current = row["status"] if row else None
            if action == "add":
                if current is not None:
                    raise HTTPException(
                        status_code=409,
                        detail=f"runtime already added (status={current!r})",
                    )
                conn.execute(
                    "INSERT INTO runtime_lifecycle (id, status, added_at) VALUES (?, 'inactive', ?)",
                    (runtime_id, now_iso),
                )
                new_status = "inactive"
            elif action == "activate":
                if current is None:
                    # One-shot Add+Activate convenience for first-run flow.
                    conn.execute(
                        "INSERT INTO runtime_lifecycle (id, status, added_at) VALUES (?, 'active', ?)",
                        (runtime_id, now_iso),
                    )
                else:
                    conn.execute(
                        "UPDATE runtime_lifecycle SET status='active', deactivated_at=NULL WHERE id=?",
                        (runtime_id,),
                    )
                new_status = "active"
            else:  # deactivate
                if current is None:
                    raise HTTPException(
                        status_code=409,
                        detail="runtime is not added; nothing to deactivate",
                    )
                conn.execute(
                    "UPDATE runtime_lifecycle SET status='inactive', deactivated_at=? WHERE id=?",
                    (now_iso, runtime_id),
                )
                new_status = "inactive"
    finally:
        conn.close()

    # Activate fires a scoped ingest immediately so Today populates without
    # waiting for the next sync tick. Done as a fire-and-forget thread; the
    # response returns the new status and the client invalidates its cache.
    if action == "activate":
        asyncio.create_task(asyncio.to_thread(_sync_once, [runtime_id], False))

    return {"id": runtime_id, "status": new_status, "action": action}


@app.delete("/api/runtimes/{runtime_id}/data")
def runtime_remove(runtime_id: str) -> dict[str, Any]:
    """Permanently wipe a runtime's data and lifecycle row. Returns the
    runtime to `discovered` (if still detected on disk) or `not_detected`.

    Single transaction across sessions, tool_calls, session_token_deltas,
    actions_log, sync_state (path-prefixed to this runtime's substrate),
    and runtime_lifecycle. The session log files on disk are NOT touched
    — re-adding the runtime later rebuilds from JSONL.

    Two-step UX confirmation lives client-side (type-to-confirm sheet);
    server enforces only the existence check."""
    if not RUNTIME_REGISTRY.has(runtime_id):
        raise HTTPException(status_code=404, detail=f"unknown runtime: {runtime_id!r}")
    adapter = RUNTIME_REGISTRY.get(runtime_id)
    substrate_home = adapter.manifest().substrate.home

    conn = connect()
    init_schema(conn)
    try:
        with transaction(conn):
            sessions_deleted = conn.execute(
                "SELECT COUNT(*) AS n FROM sessions WHERE runtime = ?",
                (runtime_id,),
            ).fetchone()["n"]
            tool_calls_deleted = conn.execute(
                """
                SELECT COUNT(*) AS n FROM tool_calls
                WHERE session_id IN (SELECT session_id FROM sessions WHERE runtime = ?)
                """,
                (runtime_id,),
            ).fetchone()["n"]
            deltas_deleted = conn.execute(
                """
                SELECT COUNT(*) AS n FROM session_token_deltas
                WHERE session_id IN (SELECT session_id FROM sessions WHERE runtime = ?)
                """,
                (runtime_id,),
            ).fetchone()["n"]
            actions_deleted = conn.execute(
                "SELECT COUNT(*) AS n FROM actions_log WHERE runtime = ?",
                (runtime_id,),
            ).fetchone()["n"]

            # Order matters: child rows first, then sessions, then audit /
            # cursor / lifecycle. token_usage is a daily rollup that's
            # rebuilt from session_token_deltas on the next sync — leaving
            # its rows alone keeps the math idempotent (next ingest pass
            # reseeds from the surviving runtime's deltas).
            conn.execute(
                """
                DELETE FROM session_token_deltas
                WHERE session_id IN (SELECT session_id FROM sessions WHERE runtime = ?)
                """,
                (runtime_id,),
            )
            conn.execute(
                """
                DELETE FROM tool_calls
                WHERE session_id IN (SELECT session_id FROM sessions WHERE runtime = ?)
                """,
                (runtime_id,),
            )
            conn.execute("DELETE FROM sessions WHERE runtime = ?", (runtime_id,))
            conn.execute("DELETE FROM actions_log WHERE runtime = ?", (runtime_id,))
            # Cursor scoping — substrate_home is the per-runtime root
            # (~/.claude or ~/.codex etc). Expand the leading ~ in case
            # the manifest uses the abbreviated form.
            home_expanded = str(Path(substrate_home).expanduser())
            conn.execute(
                "DELETE FROM sync_state WHERE file_path LIKE ?",
                (home_expanded + "%",),
            )
            conn.execute("DELETE FROM runtime_lifecycle WHERE id = ?", (runtime_id,))
    finally:
        conn.close()

    # Drop this runtime's per_runtime stats so the IngestSection no longer
    # surfaces stale "142 sessions written" after the data is gone.
    pr = LAST_SYNC.get("per_runtime")
    if isinstance(pr, dict) and runtime_id in pr:
        del pr[runtime_id]

    return {
        "id": runtime_id,
        "removed": True,
        "counts": {
            "sessions_deleted": sessions_deleted,
            "tool_calls_deleted": tool_calls_deleted,
            "session_token_deltas_deleted": deltas_deleted,
            "actions_log_deleted": actions_deleted,
        },
    }


@app.get("/api/runtime/manifest")
def runtime_manifest(id: str = Query(..., description="Runtime id, e.g. 'claude_code' or 'codex'.")) -> dict[str, Any]:
    """Full manifest for one runtime — vocab, substrate, action paths,
    capabilities, models, primitives. The UI's `useRuntimeManifest()` hook
    fetches this on workspace load + every switch; every component reads
    its labels / paths / gating off the response.

    The endpoint is the only seam between the runtime adapter and the rest
    of the system. No other endpoint or component is allowed to inspect
    runtime ids — they consume the manifest payload instead."""
    if not RUNTIME_REGISTRY.has(id):
        raise HTTPException(status_code=404, detail=f"unknown runtime: {id!r}")
    adapter = RUNTIME_REGISTRY.get(id)
    m = adapter.manifest()

    def _pack_models(models):
        return [
            {
                "name": x.name,
                "context_window": x.context_window,
                "input_per_m": x.input_per_m,
                "output_per_m": x.output_per_m,
                "cache_read_per_m": x.cache_read_per_m,
                "cache_create_per_m": x.cache_create_per_m,
            }
            for x in models
        ]

    return {
        "id": m.id,
        "label": m.label,
        "version": m.version,
        "last_activity": m.last_activity,
        "capabilities": sorted(m.capabilities),
        "vocab": {
            "runtime_brand": m.vocab.runtime_brand,
            "agent_pronoun": m.vocab.agent_pronoun,
            "vendor_name": m.vocab.vendor_name,
            "package_name": m.vocab.package_name,
            "dispatcher_cli": m.vocab.dispatcher_cli,
            "memory_file": m.vocab.memory_file,
            "settings_file": m.vocab.settings_file,
            "skill_catalogue_label": m.vocab.skill_catalogue_label,
            "cache_vendor_label": m.vocab.cache_vendor_label,
            "rates_attribution": m.vocab.rates_attribution,
            "reset_command": m.vocab.reset_command,
            "empty_session_hint": m.vocab.empty_session_hint,
        },
        "substrate": {
            "home": m.substrate.home,
            "session_log_glob": m.substrate.session_log_glob,
            "settings_path": m.substrate.settings_path,
            "allowed_write_roots": m.substrate.allowed_write_roots,
        },
        "action_paths": {
            "create_skill": m.action_paths.create_skill,
            "add_hook": m.action_paths.add_hook,
            "create_agent": m.action_paths.create_agent,
            "create_command": m.action_paths.create_command,
            "append_memory_global": m.action_paths.append_memory_global,
            "append_memory_project": m.action_paths.append_memory_project,
            "enrich_memory": m.action_paths.enrich_memory,
        },
        "models": _pack_models(m.models),
        "primitives": m.primitives,
    }


@app.post("/api/sync")
async def sync_now(
    force: bool = Query(False),
    runtime: str | None = Query(
        None,
        description="When set, only this runtime's adapter runs. Used by the per-runtime 'Rescan this runtime' button on Discovery so a force-rescan of one runtime doesn't re-parse the others.",
    ),
) -> dict[str, Any]:
    """Trigger an immediate ingest pass.

    Without parameters: every registered runtime runs an incremental
    ingest (same path the lifespan loop fires every 10 s by default;
    configurable via `MC_SYNC_INTERVAL`).

    `force=true` requests a full re-parse — adapters with an incremental
    cursor clear it before walking. Scoped to the runtime(s) being run,
    so a force-rescan of Claude Code never wipes Codex's cursor (and vice
    versa).

    `runtime=<id>` restricts the pass to one adapter. Combine with
    `force=true` for "rescan only this runtime, end-to-end" — cheaper
    than the all-runtimes rescan when the user just wants to re-ingest
    one CLI's history (e.g. after upgrading it).
    """
    only = [runtime] if runtime else None
    await asyncio.to_thread(_sync_once, only, force)
    return {"ok": True, "force": force, "runtime": runtime, "last_sync": LAST_SYNC}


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


# ────────────────────────────────────────────────────────────────────────────
# Runtime isolation — every data-reading endpoint takes a `runtime` query
# parameter (defaults 'claude_code' so pre-multi-runtime callers still
# work) and filters by it. The default is intentionally NOT looked up from
# the registry; if a request comes in with an unknown runtime id, the
# query simply returns no rows — the caller will see an empty surface
# rather than silently inheriting another runtime's data.
#
# Two helpers cover the common shapes:
#   _runtime_clause(alias='s')  → returns the WHERE fragment 'AND <alias>.runtime = ?'
#                                 to AND into queries that already SELECT FROM sessions
#   _runtime_clause_actions()   → 'AND runtime = ?' for actions_log queries
#
# Endpoints that filter via tool_calls or session_token_deltas join sessions
# explicitly (those tables don't carry runtime — the foreign key inherits it).
# ────────────────────────────────────────────────────────────────────────────

def _runtime_clause(alias: str = "s") -> str:
    """SQL fragment that filters `sessions` (or aliased) by runtime. The
    caller binds the runtime string into the parameter list."""
    return f" AND {alias}.runtime = ?"


def _runtime_param() -> tuple[str, str, str]:
    """FastAPI Query() spec for runtime — used as `runtime: str = Depends(_runtime_param)`
    or inlined as `runtime: str = Query(..., description="…")`. Kept
    as a tuple here so endpoints can write a one-liner."""
    return ("claude_code", "Active runtime id; defaults to claude_code so pre-multi-runtime callers still work.", "runtime")


@app.get("/api/summary")
def summary(
    range: Range = Query("today"),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """KPI numbers for the Today hub. Runtime-scoped so the workspace
    switcher pivots the entire dashboard's KPI strip — Codex tokens
    don't leak into Claude Code's daily totals.

    Tokens / cost / cache route through `session_token_deltas` (per-session
    daily) joined to `sessions` for runtime — `token_usage` is a daily
    rollup that's runtime-agnostic by construction, so we can't filter it
    directly. Tool counts come from tool_calls JOINed to sessions for the
    same reason. Active-session count = distinct sessions with activity
    in range, scoped to the active runtime.
    """
    conn = connect()
    init_schema(conn)
    start, end = _date_range(range)

    tk = conn.execute(
        f"""SELECT
                COALESCE(SUM(d.input_tokens),0)        AS input_tokens,
                COALESCE(SUM(d.output_tokens),0)       AS output_tokens,
                COALESCE(SUM(d.cache_read_tokens),0)   AS cache_read_tokens,
                COALESCE(SUM(d.cache_create_tokens),0) AS cache_create_tokens,
                COALESCE(SUM(d.cost_usd),0)            AS cost_usd
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE d.date BETWEEN ? AND ?{_runtime_clause('s')}""",
        (start, end, runtime),
    ).fetchone()

    sess = conn.execute(
        f"""SELECT COUNT(DISTINCT tc.session_id) AS sessions
           FROM tool_calls tc
           JOIN sessions s ON s.session_id = tc.session_id
           WHERE DATE(tc.ts,'localtime') BETWEEN ? AND ?{_runtime_clause('s')}""",
        (start, end, runtime),
    ).fetchone()

    # Sessions w/o tool calls (rare but possible) — fall back to started_at,
    # still runtime-scoped.
    if sess["sessions"] == 0:
        where, params = _range_filter(range)
        sess = conn.execute(
            f"SELECT COUNT(*) AS sessions FROM sessions WHERE {where} AND runtime = ?",
            [*params, runtime],
        ).fetchone()

    tool = conn.execute(
        f"""SELECT COUNT(*) AS tool_calls,
                  COALESCE(SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END),0) AS errors
           FROM tool_calls tc
           JOIN sessions s ON s.session_id = tc.session_id
           WHERE DATE(tc.ts,'localtime') BETWEEN ? AND ?{_runtime_clause('s')}""",
        (start, end, runtime),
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
def usage_tokens(
    range: Range = Query("30d"),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Daily token rollup. Drives sparklines on Today KPI tiles + the 30-day
    calendar heatmap + Library/History.

    Runtime-scoped via session_token_deltas → sessions join. The legacy
    `token_usage` rollup table is per-(date, model, source) and isn't
    keyed by runtime; we sum the per-session deltas instead and pivot
    sessions by runtime. Slightly heavier query but a tiny price for
    correct multi-runtime isolation."""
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
        f"""SELECT d.date,
                  SUM(d.input_tokens)        AS input_tokens,
                  SUM(d.output_tokens)       AS output_tokens,
                  SUM(d.cache_read_tokens)   AS cache_read_tokens,
                  SUM(d.cache_create_tokens) AS cache_create_tokens,
                  SUM(d.cost_usd)            AS cost_usd,
                  COUNT(DISTINCT d.session_id) AS sessions
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE d.date >= ?{_runtime_clause('s')}
           GROUP BY d.date
           ORDER BY d.date ASC""",
        (start_date, runtime),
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
    runtime: str = Query(...),
) -> dict[str, Any]:
    conn = connect()
    init_schema(conn)
    where, params = _range_filter(range)
    where += " AND runtime = ?"
    params.append(runtime)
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
def sessions_facets(
    range: Range = Query("30d"),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Distinct projects + models for the filter dropdowns, runtime-scoped.
    Without the runtime filter, a Codex workspace would surface Claude's
    project + model names in its facets dropdown."""
    where, params = _range_filter(range)
    conn = connect()
    init_schema(conn)
    projects = conn.execute(
        f"""SELECT project, COUNT(*) AS n FROM sessions
            WHERE {where} AND project IS NOT NULL AND runtime = ?
            GROUP BY project ORDER BY n DESC""", (*params, runtime),
    ).fetchall()
    models = conn.execute(
        f"""SELECT model, COUNT(*) AS n FROM sessions
            WHERE {where} AND model IS NOT NULL AND runtime = ?
            GROUP BY model ORDER BY n DESC""", (*params, runtime),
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


@app.get("/api/now-pulse")
def now_pulse(
    window_seconds: int = Query(60, ge=10, le=600),
    baseline_days: int = Query(30, ge=1, le=90),
    session_id: str | None = Query(None, description="Scope every metric + risk signal to a single session. Without this, risk signals (loop, latency creep, etc.) are pooled across all live sessions in the window — a loop in session A would fire alerts on session B."),
    model: str | None = Query(None, description="Filter the personal baseline (latency P50, error rate, calls-per-min) to past sessions on this model. Used together with session_id so a session's metrics are calibrated against past runs of the same model, not a pooled global baseline."),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Last-{window_seconds} activity metrics paired with personal {baseline_days}d
    baselines. Answers "is what's happening right now unusual *for me*?".

    When `session_id` is supplied: every current-window metric AND every risk
    signal is scoped to that session — no cross-session bleed. When `model`
    is supplied alongside, baselines (latency P50, error rate, calls/min
    distribution) are calibrated against past sessions on the same model so
    Speed-Index-style ratios stay honest across mixed-model usage.

    Risk signals are conditional — a key absent means the risk isn't firing.
    """
    now_utc = datetime.now(timezone.utc)
    window_start = (now_utc - timedelta(seconds=window_seconds)).isoformat()
    baseline_start = (now_utc - timedelta(days=baseline_days)).isoformat()

    conn = connect()
    init_schema(conn)

    # -- Current window: optionally scoped to one session --
    # Runtime-scoped: tool_calls inherits runtime via session_id, so we
    # JOIN sessions to filter. When session_id is given the join is
    # redundant for filtering (the id is unique across runtimes) but we
    # keep it for cheap consistency — the join uses the indexed PK.
    sid_clause = " AND tc.session_id = ?" if session_id else ""
    sid_params = (session_id,) if session_id else ()
    cur_rows = conn.execute(
        f"""SELECT tc.tool_name, tc.duration_ms, tc.error, tc.ts
            FROM tool_calls tc
            JOIN sessions s ON s.session_id = tc.session_id
            WHERE tc.ts >= ?{sid_clause}{_runtime_clause('s')}
            ORDER BY tc.ts""",
        (window_start, *sid_params, runtime),
    ).fetchall()

    cur_calls = len(cur_rows)
    cur_errors = sum(1 for r in cur_rows if r["error"] is not None)
    cur_durs = [float(r["duration_ms"]) for r in cur_rows if r["duration_ms"] is not None]
    def _med(vs: list[float]) -> float | None:
        if not vs: return None
        s = sorted(vs)
        n = len(s)
        return float(s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2)
    cur_p50_ms = _med(cur_durs)

    # -- Baseline: per-minute call counts, optionally restricted by model --
    # When `model` is supplied, we join sessions to filter; when not, plain
    # query. Per-model baselines matter because Sonnet sessions chunk through
    # tool calls faster than Opus on average — pooling them yields a calls/min
    # baseline that's too high for Opus and too low for Sonnet.
    if model:
        min_rows = conn.execute(
            f"""SELECT strftime('%Y-%m-%dT%H:%M', tc.ts) AS minute, COUNT(*) AS n
               FROM tool_calls tc
               JOIN sessions s ON s.session_id = tc.session_id
               WHERE tc.ts >= ? AND s.model = ?{_runtime_clause('s')}
               GROUP BY minute
               HAVING n > 0""",
            (baseline_start, model, runtime),
        ).fetchall()
    else:
        min_rows = conn.execute(
            f"""SELECT strftime('%Y-%m-%dT%H:%M', tc.ts) AS minute, COUNT(*) AS n
               FROM tool_calls tc
               JOIN sessions s ON s.session_id = tc.session_id
               WHERE tc.ts >= ?{_runtime_clause('s')}
               GROUP BY minute
               HAVING n > 0""",
            (baseline_start, runtime),
        ).fetchall()
    per_min = sorted([int(r["n"]) for r in min_rows])
    def _q(vs: list[int], q: float) -> float:
        if not vs: return 0.0
        idx = max(0, min(len(vs) - 1, int(q * (len(vs) - 1))))
        return float(vs[idx])
    baseline_cpm_p50 = _q(per_min, 0.50)
    baseline_cpm_p25 = _q(per_min, 0.25)
    baseline_cpm_p75 = _q(per_min, 0.75)

    # Latency + error baselines — model-scoped when applicable, runtime-scoped
    # always. Same join pattern as the calls/min query above.
    if model:
        base_durs = conn.execute(
            f"""SELECT tc.duration_ms FROM tool_calls tc
               JOIN sessions s ON s.session_id = tc.session_id
               WHERE tc.duration_ms IS NOT NULL AND tc.ts >= ? AND s.model = ?{_runtime_clause('s')}
               ORDER BY tc.duration_ms""",
            (baseline_start, model, runtime),
        ).fetchall()
        err_row = conn.execute(
            f"""SELECT COUNT(*) AS total,
                      SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errs
               FROM tool_calls tc
               JOIN sessions s ON s.session_id = tc.session_id
               WHERE tc.ts >= ? AND s.model = ?{_runtime_clause('s')}""",
            (baseline_start, model, runtime),
        ).fetchone()
    else:
        base_durs = conn.execute(
            f"""SELECT tc.duration_ms FROM tool_calls tc
               JOIN sessions s ON s.session_id = tc.session_id
               WHERE tc.duration_ms IS NOT NULL AND tc.ts >= ?{_runtime_clause('s')}
               ORDER BY tc.duration_ms""",
            (baseline_start, runtime),
        ).fetchall()
        err_row = conn.execute(
            f"""SELECT COUNT(*) AS total,
                      SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errs
               FROM tool_calls tc
               JOIN sessions s ON s.session_id = tc.session_id
               WHERE tc.ts >= ?{_runtime_clause('s')}""",
            (baseline_start, runtime),
        ).fetchone()
    bdurs = [float(r["duration_ms"]) for r in base_durs]
    baseline_latency_p50 = _med(bdurs) or 0.0
    baseline_err_rate = (err_row["errs"] / err_row["total"]) if err_row and err_row["total"] else 0.0

    # Calls / min in the current window — normalized to per-minute even when
    # the window is shorter or longer than 60s. Lets the comparator stay
    # apples-to-apples regardless of window choice.
    cur_calls_per_min = (cur_calls / window_seconds) * 60.0
    cur_err_rate = (cur_errors / cur_calls) if cur_calls else 0.0

    # -- Risk signals --
    risk: dict[str, Any] = {}

    # Loop: ≥3 consecutive identical tool names at the head (most recent).
    desc = list(reversed(cur_rows))  # most recent first
    if desc:
        run_n = 1
        run_name = desc[0]["tool_name"]
        for r in desc[1:]:
            if r["tool_name"] == run_name:
                run_n += 1
            else:
                break
        if run_n >= 3:
            risk["loop"] = {"tool": run_name, "count": run_n}

    # Latency creep — split window in half by ts, compare medians.
    if len(cur_durs) >= 8:
        half = len(cur_durs) // 2
        # cur_rows is sorted ASC by ts so cur_durs roughly mirrors that order
        # since it's the same iteration; we slice on time-order, not value.
        early = [float(r["duration_ms"]) for r in cur_rows[:half] if r["duration_ms"] is not None]
        late = [float(r["duration_ms"]) for r in cur_rows[-half:] if r["duration_ms"] is not None]
        e50 = _med(early) or 0.0
        l50 = _med(late) or 0.0
        if e50 > 0 and l50 / e50 >= 1.5:
            risk["latency_creep"] = {
                "early_ms": round(e50, 1),
                "late_ms": round(l50, 1),
                "ratio": round(l50 / e50, 2),
            }

    # Error spike — current err_rate ≥ 3× baseline (and baseline > 0.5%).
    if cur_calls >= 5 and baseline_err_rate > 0.005 and cur_err_rate >= 3 * baseline_err_rate:
        risk["error_spike"] = {
            "count": cur_errors,
            "current_rate": round(cur_err_rate, 4),
            "baseline_rate": round(baseline_err_rate, 4),
            "ratio": round(cur_err_rate / baseline_err_rate, 2),
        }

    # Calls-per-min runs hot — current ≥1.5× P75 of baseline. Could be a
    # win or a problem depending on context, so it's "hot" not "alert".
    if baseline_cpm_p75 > 0 and cur_calls_per_min >= 1.5 * baseline_cpm_p75:
        risk["pace_hot"] = {
            "calls_per_min": round(cur_calls_per_min, 1),
            "baseline_p75": round(baseline_cpm_p75, 1),
            "ratio": round(cur_calls_per_min / max(baseline_cpm_p75, 0.1), 2),
        }

    # Latency hot — current p50 ≥1.5× baseline.
    if cur_p50_ms is not None and baseline_latency_p50 > 0 and cur_p50_ms >= 1.5 * baseline_latency_p50:
        risk["latency_hot"] = {
            "current_ms": round(cur_p50_ms, 1),
            "baseline_ms": round(baseline_latency_p50, 1),
            "ratio": round(cur_p50_ms / baseline_latency_p50, 2),
        }

    conn.close()

    return {
        "window_seconds": window_seconds,
        "baseline_days": baseline_days,
        "session_id": session_id,
        "model": model,
        "current": {
            "calls_in_window": cur_calls,
            "calls_per_min":   round(cur_calls_per_min, 2),
            "p50_latency_ms":  round(cur_p50_ms, 1) if cur_p50_ms is not None else None,
            "errors":          cur_errors,
            "err_rate":        round(cur_err_rate, 4),
        },
        "baseline": {
            "calls_per_min_p25": round(baseline_cpm_p25, 1),
            "calls_per_min_p50": round(baseline_cpm_p50, 1),
            "calls_per_min_p75": round(baseline_cpm_p75, 1),
            "latency_p50_ms":    round(baseline_latency_p50, 1),
            "err_rate":          round(baseline_err_rate, 4),
            "active_minutes":    len(per_min),
        },
        "risk": risk,
    }


@app.get("/api/activity/timeline")
def activity_timeline(
    granularity: Literal["second", "minute", "hour", "day"] = Query("minute"),
    buckets: int = Query(60, ge=1, le=720),
    start_iso: str | None = Query(None, description="Anchors the leftmost cell. Used by Day filter (today's midnight)."),
    bucket_seconds: int | None = Query(None, ge=1, le=86400 * 7, description="Cell width in seconds. Overrides granularity. Lets front-end keep ~60 bars regardless of window."),
    session_id: str | None = Query(None, description="Filter to a single session — used by the per-session timeline on /session/{id}."),
    runtime: str = Query(...),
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
    # Runtime-scoped via JOIN sessions — tool_calls inherits runtime from
    # its parent session, so the join is cheap (PK index lookup) and
    # keeps Codex tool calls out of a Claude Code timeline.
    sid_clause = " AND tc.session_id = ?" if session_id else ""
    sid_params = [session_id] if session_id else []
    rows = conn.execute(
        f"""SELECT CAST((CAST(strftime('%s', tc.ts) AS INTEGER) - ?) / ? AS INTEGER) AS idx,
                   COUNT(*) AS calls,
                   COUNT(DISTINCT tc.session_id) AS sessions,
                   SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors
            FROM tool_calls tc
            JOIN sessions s ON s.session_id = tc.session_id
            WHERE tc.ts >= ? AND tc.ts < ?{sid_clause}{_runtime_clause('s')}
            GROUP BY idx""",
        (start_unix, width,
         start_anchor.astimezone(timezone.utc).isoformat(),
         end_excl.astimezone(timezone.utc).isoformat(),
         *sid_params, runtime),
    ).fetchall()
    by_idx = {r["idx"]: r for r in rows}

    # Pull every tool_name + duration_ms for the window — same join.
    detail_rows = conn.execute(
        f"""SELECT CAST((CAST(strftime('%s', tc.ts) AS INTEGER) - ?) / ? AS INTEGER) AS idx,
                   tc.tool_name, tc.duration_ms
            FROM tool_calls tc
            JOIN sessions s ON s.session_id = tc.session_id
            WHERE tc.ts >= ? AND tc.ts < ?{sid_clause}{_runtime_clause('s')}""",
        (start_unix, width,
         start_anchor.astimezone(timezone.utc).isoformat(),
         end_excl.astimezone(timezone.utc).isoformat(),
         *sid_params, runtime),
    ).fetchall()
    per_cell_durs: dict[int, list[float]] = {}
    per_cell_tools: dict[int, dict[str, int]] = {}
    for d in detail_rows:
        i = int(d["idx"])
        if d["duration_ms"] is not None:
            per_cell_durs.setdefault(i, []).append(float(d["duration_ms"]))
        if d["tool_name"]:
            slot = per_cell_tools.setdefault(i, {})
            slot[d["tool_name"]] = slot.get(d["tool_name"], 0) + 1

    def _p50(vs: list[float]) -> float | None:
        if not vs:
            return None
        s = sorted(vs)
        n = len(s)
        return float(s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2)

    now_idx = (int(now_anchor.timestamp()) - start_unix) // width
    cells: list[dict[str, Any]] = []
    for i in range(buckets):
        cell_start = start_anchor + timedelta(seconds=i * width)
        r = by_idx.get(i)
        durs = per_cell_durs.get(i, [])
        tools = per_cell_tools.get(i, {})
        top_tool = max(tools.items(), key=lambda kv: kv[1])[0] if tools else None
        cells.append({
            "ts": cell_start.isoformat(),
            "label": cell_start.strftime("%Y-%m-%dT%H:%M:%S"),
            "tool_calls": int(r["calls"]) if r else 0,
            "sessions":   int(r["sessions"]) if r else 0,
            "errors":     int(r["errors"]) if r else 0,
            "is_now": i == now_idx,
            "p50_ms":   round(_p50(durs), 1) if durs else None,
            "top_tool": top_tool,
        })

    # Recent tools tape — last 30 tool calls in the window. Independently
    # scoped from the cells so even a sparse window still yields a useful
    # tape of what just happened. Aliases tool_calls as `tc` to share the
    # `sid_clause` (which references `tc.session_id`) and joins sessions
    # for runtime scoping — without the join a Codex tool call could leak
    # into a Claude Code timeline.
    recent_rows = conn.execute(
        f"""SELECT tc.session_id, tc.ts, tc.tool_name, tc.duration_ms, tc.error
            FROM tool_calls tc
            JOIN sessions s ON s.session_id = tc.session_id
            WHERE tc.ts >= ? AND tc.ts < ?{sid_clause}{_runtime_clause('s')}
            ORDER BY tc.ts DESC
            LIMIT 30""",
        (start_anchor.astimezone(timezone.utc).isoformat(),
         end_excl.astimezone(timezone.utc).isoformat(),
         *sid_params, runtime),
    ).fetchall()
    recent_tools = [
        {
            "session_id":   r["session_id"],
            "ts":           r["ts"],
            "tool_name":    r["tool_name"],
            "duration_ms":  float(r["duration_ms"]) if r["duration_ms"] is not None else None,
            "error":        r["error"] is not None,
        }
        for r in recent_rows
    ]

    # One window-wide aggregate for distinct sessions + avg duration. Same
    # `tc` alias + sessions join as the cell + recent-tools queries above so
    # `sid_clause` and `_runtime_clause('s')` apply uniformly.
    summary_row = conn.execute(
        f"""SELECT COUNT(DISTINCT tc.session_id) sessions, AVG(tc.duration_ms) avg_ms
            FROM tool_calls tc
            JOIN sessions s ON s.session_id = tc.session_id
            WHERE tc.ts >= ? AND tc.ts < ?{sid_clause}{_runtime_clause('s')}""",
        (start_anchor.astimezone(timezone.utc).isoformat(),
         end_excl.astimezone(timezone.utc).isoformat(),
         *sid_params, runtime),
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
        "recent_tools": recent_tools,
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
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Drill into a single bucket: tools fired, sessions touched, errors.
    Optional `session_id` narrows to one session (SessionTimeline drill).

    Every subquery joins `sessions` and filters by runtime so a Codex
    workspace drill never surfaces Claude Code sessions (and vice versa).
    Without the join, `tool_calls` is runtime-agnostic and a bucket that
    happens to span both runtimes' activity leaks across the seam."""
    width = _resolve_width(granularity, bucket_seconds)
    try:
        anchor = datetime.fromisoformat(ts)
    except ValueError:
        raise HTTPException(status_code=400, detail="invalid ts; expected ISO 8601")
    if anchor.tzinfo is None:
        anchor = anchor.astimezone()
    start_utc = anchor.astimezone(timezone.utc)
    end_utc = start_utc + timedelta(seconds=width)
    sid_clause = " AND tc.session_id = ?" if session_id else ""
    sid_params = [session_id] if session_id else []

    conn = connect()
    init_schema(conn)

    # Runtime filter is the universal predicate — all five queries below
    # consume it. Build params once with the runtime value at the end so
    # the WHERE/AND ordering stays consistent across queries.
    base_params = (start_utc.isoformat(), end_utc.isoformat(), *sid_params, runtime)

    summary_row = conn.execute(
        f"""SELECT COUNT(*) AS tool_calls,
                   COUNT(DISTINCT tc.session_id) AS sessions,
                   SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                   AVG(tc.duration_ms) AS avg_duration_ms,
                   MAX(tc.duration_ms) AS max_duration_ms
            FROM tool_calls tc JOIN sessions s ON s.session_id = tc.session_id
            WHERE tc.ts >= ? AND tc.ts < ?{sid_clause} AND s.runtime = ?""",
        base_params,
    ).fetchone()

    tools = conn.execute(
        f"""SELECT tc.tool_name,
                   COUNT(*) AS calls,
                   SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                   AVG(tc.duration_ms) AS avg_ms
            FROM tool_calls tc JOIN sessions s ON s.session_id = tc.session_id
            WHERE tc.ts >= ? AND tc.ts < ?{sid_clause} AND s.runtime = ?
            GROUP BY tc.tool_name
            ORDER BY calls DESC
            LIMIT 20""",
        base_params,
    ).fetchall()

    sessions_in_bucket = conn.execute(
        f"""SELECT tc.session_id, s.project, s.cwd, s.model,
                   COUNT(*) AS calls,
                   SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                   MIN(tc.ts) AS first_ts, MAX(tc.ts) AS last_ts,
                   s.total_tokens, s.cost_usd, s.input_tokens,
                   s.output_tokens, s.cache_read_tokens, s.cache_create_tokens
            FROM tool_calls tc JOIN sessions s ON s.session_id = tc.session_id
            WHERE tc.ts >= ? AND tc.ts < ?{sid_clause} AND s.runtime = ?
            GROUP BY tc.session_id ORDER BY calls DESC LIMIT 20""",
        base_params,
    ).fetchall()

    # Per-session top tools — drives nested rendering in the drill sheet.
    per_session_tools = conn.execute(
        f"""SELECT tc.session_id, tc.tool_name, COUNT(*) AS calls,
                   SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors
            FROM tool_calls tc JOIN sessions s ON s.session_id = tc.session_id
            WHERE tc.ts >= ? AND tc.ts < ?{sid_clause} AND s.runtime = ?
            GROUP BY tc.session_id, tc.tool_name ORDER BY tc.session_id, calls DESC""",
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

# Module-level observed-max cache. Tracks the maximum single-turn input
# context observed per model across this server's lifetime. Populated by
# `/api/sessions/live` on every poll; also seeded the first time a long
# session is parsed elsewhere. Used to detect 1M-tier subscription on a
# model whose JSONL doesn't carry the `[1m]` suffix (Opus 4.7 stores the
# bare name even when the user is on the 1M tier). Exceeding the base cap
# is a one-way ratchet — once a model has been seen above 200K, every
# session of that model uses 1M denominator from then on, so the cockpit,
# now-pulse, gauges, decay bins, and sidebar alerts all agree.
_OBSERVED_MAX_INPUT_PER_MODEL: dict[str, int] = {}


def _record_observed_input(model: str | None, ctx: int | None) -> None:
    if not model or ctx is None or ctx <= 0:
        return
    if ctx > _OBSERVED_MAX_INPUT_PER_MODEL.get(model, 0):
        _OBSERVED_MAX_INPUT_PER_MODEL[model] = ctx


def _context_window_for(model: str | None) -> int:
    """Resolve the input-window cap for a model name. `[1m]` suffix forces 1M.
    Falls back to the observed-max cache when the suffix is missing — so a
    1M-tier user on `claude-opus-4-7` (no suffix in JSONL) still gets the
    correct denominator across every endpoint after one observation."""
    if not model:
        return _CONTEXT_DEFAULT
    if "[1m]" in model.lower():
        return 1_000_000
    base = model.lower().split("[")[0]
    base_cap = _CONTEXT_WINDOWS.get(base, _CONTEXT_DEFAULT)
    if _OBSERVED_MAX_INPUT_PER_MODEL.get(model, 0) > base_cap:
        return 1_000_000
    return base_cap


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


def _live_session_cost_series(
    file_path: Optional[str],
    provider: str,
    rates_cache: Any,
    max_points: int = 80,
) -> list[dict[str, Any]]:
    """Walk a session's JSONL once and build a cumulative cost-over-time
    series (one point per assistant turn). The point is to show *where*
    cost accumulated within the session — bursts vs steady, late spike
    vs constant — as a glanceable sparkline. Honors `rate_history`
    keyed by the turn's date so a multi-day session prices each turn at
    its own day's rate.

    Heavy when called naively each poll, so the result is mtime-cached
    in `_LIVE_COST_CACHE` — re-parses only when the JSONL has actually
    grown."""
    if not file_path:
        return []
    p = Path(file_path)
    try:
        mtime = p.stat().st_mtime
    except OSError:
        return []
    cached = _LIVE_COST_CACHE.get(file_path)
    if cached and cached[0] == mtime:
        return cached[1]

    points: list[dict[str, Any]] = []
    cumulative = 0.0
    try:
        with p.open("r", encoding="utf-8", errors="replace") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if not isinstance(rec, dict) or rec.get("type") != "assistant":
                    continue
                msg = rec.get("message") or {}
                if not isinstance(msg, dict):
                    continue
                model = msg.get("model")
                if not model or model == "<synthetic>":
                    continue
                ts = rec.get("timestamp")
                if not ts:
                    continue
                usage = msg.get("usage") or {}
                if not isinstance(usage, dict):
                    continue
                i = int(usage.get("input_tokens") or 0)
                o = int(usage.get("output_tokens") or 0)
                r_ = int(usage.get("cache_read_input_tokens") or 0)
                c_ = int(usage.get("cache_creation_input_tokens") or 0)
                if not (i or o or r_ or c_):
                    continue
                day = _local_date(ts) if "_local_date" in globals() else str(ts).split("T", 1)[0]
                turn_cost = rates_cache.cost(provider, model, day, i, o, r_, c_)
                cumulative += turn_cost
                points.append({"ts": ts, "cost_usd": round(cumulative, 6)})
    except OSError:
        return []

    # Downsample for the sparkline. Pick evenly-spaced indices so the
    # shape (ramps + plateaus) is preserved.
    if len(points) > max_points:
        step = max(1, len(points) // max_points)
        points = points[::step]
        # Ensure the final point is the true cumulative (last burst is
        # what the user is most likely to glance at).
        last = points[-1]
        if last["ts"] != points[-1]["ts"]:
            points.append(last)

    # Bound the cache; evict the oldest entry once we cross 50.
    if len(_LIVE_COST_CACHE) > 50:
        _LIVE_COST_CACHE.pop(next(iter(_LIVE_COST_CACHE)), None)
    _LIVE_COST_CACHE[file_path] = (mtime, points)
    return points


_LIVE_COST_CACHE: dict[str, tuple[float, list[dict[str, Any]]]] = {}


def _session_series(
    file_path: Optional[str],
    provider: str,
    rates_cache: Any,
    max_points: int = 80,
) -> list[dict[str, Any]]:
    """Per-turn cumulative series across all KPI dimensions for the
    session-detail KPI tile sparklines. Each point corresponds to one
    assistant turn and carries the running total of tokens / cost /
    tool calls / errors and the cumulative cache hit rate.

    Replaces the daily-aggregate input that the KPI sparklines used to
    render — for a same-day session, the daily series has exactly one
    row, so the sparkline could only ever be a single dot. With this
    series, the line evolves turn-by-turn and refreshes live for
    in-progress sessions.

    Mtime-cached in `_SESSION_SERIES_CACHE` so the per-poll cost is
    bounded even for long replay buffers."""
    if not file_path:
        return []
    p = Path(file_path)
    try:
        mtime = p.stat().st_mtime
    except OSError:
        return []
    cached = _SESSION_SERIES_CACHE.get(file_path)
    if cached and cached[0] == mtime:
        return cached[1]

    points: list[dict[str, Any]] = []
    cum_total = 0
    cum_input = 0
    cum_cache_read = 0
    cum_cache_create = 0
    cum_cost = 0.0
    cum_tools = 0
    cum_errors = 0

    try:
        with p.open("r", encoding="utf-8", errors="replace") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if not isinstance(rec, dict):
                    continue
                t = rec.get("type")
                ts = rec.get("timestamp")
                if not ts:
                    continue

                # User-side: count tool_result errors so the Tool-calls
                # KPI sparkline reflects friction over time.
                if t == "user":
                    msg = rec.get("message") or {}
                    if isinstance(msg, dict):
                        content = msg.get("content")
                        if isinstance(content, list):
                            for block in content:
                                if isinstance(block, dict) and block.get("type") == "tool_result":
                                    if block.get("is_error"):
                                        cum_errors += 1
                    continue

                if t != "assistant":
                    continue

                msg = rec.get("message") or {}
                if not isinstance(msg, dict):
                    continue
                model = msg.get("model")
                if not model or model == "<synthetic>":
                    continue

                usage = msg.get("usage") or {}
                if isinstance(usage, dict):
                    i = int(usage.get("input_tokens") or 0)
                    o = int(usage.get("output_tokens") or 0)
                    r_ = int(usage.get("cache_read_input_tokens") or 0)
                    c_ = int(usage.get("cache_creation_input_tokens") or 0)
                    cum_total += i + o + r_ + c_
                    cum_input += i
                    cum_cache_read += r_
                    cum_cache_create += c_
                    day = _local_date(ts)
                    cum_cost += rates_cache.cost(provider, model, day, i, o, r_, c_)

                # Count tool_use blocks emitted by this turn.
                for block in msg.get("content") or []:
                    if isinstance(block, dict) and block.get("type") == "tool_use":
                        cum_tools += 1

                billable = cum_input + cum_cache_read + cum_cache_create
                cache_hit = (cum_cache_read / billable) if billable > 0 else 0.0
                points.append({
                    "ts": ts,
                    "total_tokens": cum_total,
                    "cost_usd": round(cum_cost, 6),
                    "tool_count": cum_tools,
                    "error_count": cum_errors,
                    "cache_hit_rate": round(cache_hit, 4),
                })
    except OSError:
        return []

    if len(points) > max_points:
        step = max(1, len(points) // max_points)
        sampled = points[::step]
        if sampled and sampled[-1] is not points[-1]:
            sampled.append(points[-1])
        points = sampled

    if len(_SESSION_SERIES_CACHE) > 50:
        _SESSION_SERIES_CACHE.pop(next(iter(_SESSION_SERIES_CACHE)), None)
    _SESSION_SERIES_CACHE[file_path] = (mtime, points)
    return points


_SESSION_SERIES_CACHE: dict[str, tuple[float, list[dict[str, Any]]]] = {}


@app.get("/api/sessions/{session_id}/series")
def session_series(
    session_id: str,
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Per-turn cumulative series for one session — drives the KPI tile
    sparklines on `/session/$id` so they evolve within-session rather
    than collapsing to a single point of daily-aggregate data."""
    conn = connect()
    init_schema(conn)
    row = conn.execute(
        f"""SELECT file_path FROM sessions
            WHERE session_id = ?{_runtime_clause('s')}""".replace(" s.", " sessions."),
        (session_id, runtime),
    ).fetchone() if False else conn.execute(
        "SELECT file_path FROM sessions WHERE session_id = ? AND runtime = ?",
        (session_id, runtime),
    ).fetchone()
    if not row:
        conn.close()
        return {"items": []}
    file_path = row["file_path"]
    from runtimes.rates import RateHistoryCache as _RateCache  # noqa: PLC0415
    rates_cache = _RateCache(conn)
    adapter = RUNTIME_REGISTRY.get(runtime) if RUNTIME_REGISTRY.has(runtime) else None
    provider = (getattr(adapter, "rates_provider", "") or "anthropic")
    conn.close()
    series = _session_series(file_path, provider, rates_cache)
    return {"items": series}


def _local_date(ts_iso: str) -> str:
    """Mirror of sync_sessions._local_date — kept duplicated here so
    the live endpoint doesn't pull in the heavier sync module."""
    if not ts_iso:
        return "1970-01-01"
    if ts_iso.endswith("Z"):
        ts_iso = ts_iso[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(ts_iso)
    except ValueError:
        return "1970-01-01"
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone().strftime("%Y-%m-%d")


# ---------------------------------------------------------------------------
# Model-fit recommendation — observable-signal heuristic
# ---------------------------------------------------------------------------

# Tier thresholds. We use **output tokens** (the model's actual generated
# work) — not total_tokens, which is dominated by `cache_read` and bears
# no relationship to session complexity. A Claude Code session that
# re-reads a 200K cached prefix on every turn has billions of total
# tokens but the work signal lives in `output_tokens`.
#
# Two threshold modes, controlled by the `?calibration=...` query param:
#
#   * `static`    — fixed cutoffs anchored to typical Claude Code session
#                   profiles. Same for every user. Used when the session
#                   sample is too small to derive percentiles, or when
#                   the user explicitly requests it.
#
#   * `percentile` (default) — cutoffs are this user's session-distribution
#                   percentiles, so the recommendation adapts to each user's
#                   actual pattern. The bottom 30% of YOUR sessions by output
#                   tokens become Haiku candidates; the bottom 80% Sonnet;
#                   the rest stay Opus. Same for distinct_tools. errors stays
#                   absolute (zero errors is universally a Haiku signal,
#                   not a percentile thing).
#
# Plain dicts so the criteria are readable in code review and explainable
# to the user via the `reasons` field.
_FIT_STATIC_THRESHOLDS: dict[str, dict[str, float]] = {
    "haiku": {
        "max_output_tokens": 100_000,
        "max_distinct_tools": 5,
        "max_errors": 0,
    },
    "sonnet": {
        "max_output_tokens": 2_000_000,
        "max_distinct_tools": 12,
        "max_errors": 10,
    },
    # Anything that fails sonnet → opus.
}


def _percentile(values: list[float], p: float) -> float:
    """Linear-interpolated percentile. Pure-Python so it doesn't pull
    numpy. Returns 0 for empty input — caller treats that as "no data,
    use static fallback"."""
    if not values:
        return 0.0
    s = sorted(values)
    if len(s) == 1:
        return s[0]
    idx = (len(s) - 1) * p
    lo = int(idx)
    hi = min(lo + 1, len(s) - 1)
    frac = idx - lo
    return s[lo] + (s[hi] - s[lo]) * frac


def _percentile_thresholds(
    output_tokens_per_session: list[int],
    distinct_tools_per_session: list[int],
) -> dict[str, dict[str, float]]:
    """Derive tier thresholds from this user's own session distribution.
    Used when `?calibration=percentile`. Falls back to the static table
    when the sample is too small to be meaningful (< 5 sessions)."""
    if len(output_tokens_per_session) < 5:
        return _FIT_STATIC_THRESHOLDS
    return {
        "haiku": {
            # Bottom 30% by output tokens AND by tool variety.
            "max_output_tokens": _percentile(
                [float(v) for v in output_tokens_per_session], 0.30,
            ),
            "max_distinct_tools": max(
                3.0,
                _percentile(
                    [float(v) for v in distinct_tools_per_session], 0.30,
                ),
            ),
            # Errors stays absolute — zero errors is a universal signal,
            # not a percentile-of-this-user.
            "max_errors": 0,
        },
        "sonnet": {
            # Bottom 80% by output tokens AND tool variety.
            "max_output_tokens": _percentile(
                [float(v) for v in output_tokens_per_session], 0.80,
            ),
            "max_distinct_tools": max(
                8.0,
                _percentile(
                    [float(v) for v in distinct_tools_per_session], 0.80,
                ),
            ),
            "max_errors": 10,
        },
    }


def _tier_of_model(model: Optional[str]) -> Optional[str]:
    """Map a model name to its tier (haiku/sonnet/opus) by family. None
    when the model doesn't fit a known anthropic tier."""
    if not model:
        return None
    m = model.lower()
    if "haiku" in m:
        return "haiku"
    if "sonnet" in m:
        return "sonnet"
    if "opus" in m:
        return "opus"
    return None


def _classify_session(
    output_tokens: int,
    distinct_tools: int,
    error_count: int,
    thinking_count: int,
    cache_hit_rate: float,
    tool_mix: str,  # 'explore' | 'code' | 'mixed'
    thresholds: dict[str, dict[str, float]],
) -> tuple[str, str, list[str]]:
    """Return (recommended_tier, confidence, reasons[]) for a session.

    Inputs (transparent so the user can read the logic):
      * `output_tokens`   — model's actual generated work (excludes cache_read).
      * `distinct_tools`  — variety of tool kinds invoked.
      * `error_count`     — friction signal.
      * `thinking_count`  — number of `{type:"thinking"}` content blocks.
                            Strong "do not downgrade" gate — extended_thinking
                            usage means the model was reasoning hard, switch to
                            a smaller tier risks losing that capability.
      * `cache_hit_rate`  — cache_read / (input + cache_read + cache_create).
                            High hit rate (≥ 0.95) on a low-complexity profile
                            promotes to Haiku — stable context + repetitive
                            work is a Haiku sweet spot.
      * `tool_mix`        — 'explore' (Read/Grep dominated), 'code'
                            (Edit/Write/Bash dominated), or 'mixed'. Pure
                            exploration profile is downgrade-friendly.
      * `thresholds`      — tier cutoffs (static or percentile-derived).
    """
    h = thresholds["haiku"]
    s = thresholds["sonnet"]

    # Confidence tracker — starts "high" and downgrades when a signal is
    # ambiguous (close to a threshold) or contradictory (low complexity but
    # heavy thinking).
    confidence = "high"
    booster_reasons: list[str] = []

    # ── Thinking gate (heavy-reasoning short-circuit): if the model
    # used extended_thinking on > 50 turns OR thinking is a large share
    # of total assistant work, don't downgrade. Sonnet supports
    # extended_thinking too, but very thinking-heavy sessions tend to
    # benefit from Opus's depth-of-reasoning advantage.
    #
    # The threshold is intentionally high — most Claude Code users have
    # extended_thinking on by default, so a 3-turn floor would catch
    # essentially every session. 50+ thinking blocks indicates a
    # reasoning-dominant session, not just "thinking-enabled".
    if thinking_count >= 50:
        return (
            "opus",
            "high",
            [
                f"{thinking_count} extended-thinking turns (heavy reasoning load)",
                f"{output_tokens:,} output tokens",
                f"{distinct_tools} distinct tools",
            ],
        )

    # ── Tool-mix soft hint: pure-exploration profiles loosen the gate
    # toward Haiku/Sonnet (less generative work). Code-heavy profiles
    # tighten it (more orchestration). Mixed → no change.
    if tool_mix == "explore":
        booster_reasons.append("read/grep-heavy (exploration)")
    elif tool_mix == "code":
        # Slightly raise the bar for downgrade — code work tends to need
        # higher quality per token. We do this by NOT relaxing other
        # thresholds (a noop today; future: bump the error threshold up
        # by 1 to be stricter).
        pass

    # ── Cache hit booster: very high reuse on a small session is a strong
    # Haiku candidate even if a single signal is borderline. Surface this
    # ONLY when output_tokens is also low (high cache + huge output =
    # iterating on a long doc, not a quick lookup).
    cache_promotes_haiku = (
        cache_hit_rate >= 0.95
        and output_tokens < h["max_output_tokens"] * 1.2  # 20% slack
        and distinct_tools < h["max_distinct_tools"]
        and error_count <= h["max_errors"]
        and thinking_count == 0
    )
    if cache_promotes_haiku:
        booster_reasons.append(
            f"cache hit {cache_hit_rate*100:.0f}% (stable context, repetitive work)"
        )
        return (
            "haiku",
            "high",
            booster_reasons + [
                f"{output_tokens:,} output tokens",
                f"{distinct_tools} distinct tools",
                "no errors · no thinking blocks",
            ],
        )

    # ── Standard tier gates (all three primary signals + thinking soft).
    # Haiku requires no thinking at all — the lowest tier doesn't have
    # extended_thinking parity, so any thinking blocks block the downgrade.
    if (
        output_tokens < h["max_output_tokens"]
        and distinct_tools < h["max_distinct_tools"]
        and error_count <= h["max_errors"]
        and thinking_count == 0
    ):
        return (
            "haiku",
            confidence,
            booster_reasons + [
                f"{output_tokens:,} output tokens (< {int(h['max_output_tokens']):,})",
                f"{distinct_tools} distinct tool(s) (< {int(h['max_distinct_tools'])})",
                "no errors · no thinking blocks",
            ],
        )

    # Sonnet supports extended_thinking, so thinking_count is INFORMATIONAL
    # at this tier — the recommendation passes through, but high thinking
    # counts (10–50) drop confidence to "medium" so the UI can mark the
    # row as "consider, but verify" rather than a confident green light.
    if (
        output_tokens < s["max_output_tokens"]
        and distinct_tools < s["max_distinct_tools"]
        and error_count <= s["max_errors"]
    ):
        why_not_haiku: list[str] = []
        if output_tokens >= h["max_output_tokens"]:
            why_not_haiku.append(f"{output_tokens:,} output tokens > {int(h['max_output_tokens']):,}")
        if distinct_tools >= h["max_distinct_tools"]:
            why_not_haiku.append(f"{distinct_tools} distinct tools > {int(h['max_distinct_tools'])}")
        if error_count > h["max_errors"]:
            why_not_haiku.append(f"{error_count} errors")
        if thinking_count > 0:
            why_not_haiku.append(f"{thinking_count} thinking turns (Sonnet supports them)")
        # Confidence drop conditions.
        near_boundary = (
            output_tokens > s["max_output_tokens"] * 0.9
            or distinct_tools >= s["max_distinct_tools"] - 1
            or error_count >= s["max_errors"] - 1
        )
        moderate_thinking = thinking_count >= 10
        if near_boundary or moderate_thinking:
            confidence = "medium"
        return ("sonnet", confidence, booster_reasons + (why_not_haiku or ["mid-complexity profile"]))

    # Opus territory.
    blockers: list[str] = []
    if output_tokens >= s["max_output_tokens"]:
        blockers.append(f"{output_tokens:,} output tokens > {int(s['max_output_tokens']):,}")
    if distinct_tools >= s["max_distinct_tools"]:
        blockers.append(f"{distinct_tools} distinct tools > {int(s['max_distinct_tools'])}")
    if error_count > s["max_errors"]:
        blockers.append(f"{error_count} errors > {int(s['max_errors'])}")
    if thinking_count > 0:
        blockers.append(f"{thinking_count} extended-thinking turns")
    return ("opus", "high", blockers or ["high-complexity profile"])


def _tool_mix(distinct_kinds: dict[str, int]) -> str:
    """Categorise the session's tool usage shape:
    * 'explore' — Read/Grep/Glob/LS dominate (≥ 70% of calls)
    * 'code'    — Edit/Write/Bash/MultiEdit dominate (≥ 70% of calls)
    * 'mixed'   — anything else
    Drives a soft confidence adjustment in the classifier; a pure-explore
    session is more downgrade-friendly than a pure-code one."""
    if not distinct_kinds:
        return "mixed"
    total = sum(distinct_kinds.values()) or 1
    EXPLORE = {"Read", "Grep", "Glob", "LS"}
    CODE    = {"Edit", "Write", "Bash", "MultiEdit"}
    explore_n = sum(distinct_kinds.get(k, 0) for k in EXPLORE)
    code_n = sum(distinct_kinds.get(k, 0) for k in CODE)
    if explore_n / total >= 0.70:
        return "explore"
    if code_n / total >= 0.70:
        return "code"
    return "mixed"


def _latest_in_tier(conn, provider: str, tier: str) -> Optional[str]:
    """Pick the latest model for a tier by walking rate_history. Excludes
    routing aliases (model names containing '/') and date-stamped duplicates
    so the chosen anchor is the canonical version-only name."""
    rows = conn.execute(
        """SELECT rh.model FROM rate_history rh
           INNER JOIN (
             SELECT provider, model, MAX(effective_from) AS max_eff
             FROM rate_history GROUP BY provider, model
           ) latest
             ON rh.provider = latest.provider
             AND rh.model = latest.model
             AND rh.effective_from = latest.max_eff
           WHERE rh.provider = ?""",
        (provider,),
    ).fetchall()
    candidates = []
    for r in rows:
        m = r["model"]
        if "/" in m:
            continue
        if re.search(r"-\d{4}-\d{2}-\d{2}$", m) or re.search(r"-\d{8}$", m):
            continue
        if tier not in m.lower():
            continue
        candidates.append(m)
    if not candidates:
        return None
    # Lex sort puts higher version numbers later (claude-opus-4-7 > 4-6).
    return sorted(candidates)[-1]


@app.get("/api/model-fit")
def model_fit(
    range: Range = Query("7d"),
    runtime: str = Query(...),
    calibration: Literal["static", "percentile"] = Query("percentile"),
) -> dict[str, Any]:
    """Per-session model-tier recommendation + retro-savings rollup.

    For each session in the range, classify the session by observable
    signals (tokens, distinct tool kinds, error count, duration). The
    recommendation is the cheapest tier that comfortably handles the
    session profile. We then re-price the session's actual token mix at
    the recommended tier's latest model — historical-rate-aware via
    `RateHistoryCache.cost(...)` so a multi-day window prices each
    session at its own day's rate.

    Honest framing surfaced via the `disclaimer` field: token counts and
    cache hit rate are held constant, so the savings figure is an upper
    bound — a real switch could shift cache reuse and may need more
    turns. Same caveat the what-if simulator carries, scaled across
    sessions instead of a single window."""
    if not RUNTIME_REGISTRY.has(runtime):
        raise HTTPException(status_code=404, detail=f"unknown runtime: {runtime!r}")
    adapter = RUNTIME_REGISTRY.get(runtime)
    provider = adapter.rates_provider or ""
    if not provider:
        raise HTTPException(status_code=404, detail=f"runtime has no rates_provider: {runtime!r}")

    start, end = _date_range(range)
    conn = connect()
    init_schema(conn)
    try:
        # Latest canonical model per tier — drives re-pricing.
        tier_models: dict[str, Optional[str]] = {
            t: _latest_in_tier(conn, provider, t) for t in ("haiku", "sonnet", "opus")
        }

        sessions = conn.execute(
            f"""SELECT s.session_id, s.project, s.model,
                       s.total_tokens, s.input_tokens, s.output_tokens,
                       s.cache_read_tokens, s.cache_create_tokens,
                       s.tool_count, s.error_count, s.duration_ms, s.cost_usd,
                       s.started_at, s.thinking_count,
                       (SELECT COUNT(DISTINCT tool_name) FROM tool_calls tc
                          WHERE tc.session_id = s.session_id) AS distinct_tools
                FROM sessions s
                WHERE DATE(s.started_at, 'localtime') BETWEEN ? AND ?{_runtime_clause('s')}
                AND s.model IS NOT NULL AND s.model != '<synthetic>'
                ORDER BY s.started_at DESC""",
            (start, end, runtime),
        ).fetchall()

        # Per-session tool-mix shape — single query that returns
        # tool-name → call-count per session, used to categorise the
        # session as explore / code / mixed for the classifier.
        tool_mix_rows = conn.execute(
            f"""SELECT tc.session_id, tc.tool_name, COUNT(*) AS n
                FROM tool_calls tc
                JOIN sessions s ON s.session_id = tc.session_id
                WHERE DATE(s.started_at, 'localtime') BETWEEN ? AND ?{_runtime_clause('s')}
                GROUP BY tc.session_id, tc.tool_name""",
            (start, end, runtime),
        ).fetchall()
        tool_mix_by_session: dict[str, dict[str, int]] = {}
        for r in tool_mix_rows:
            tool_mix_by_session.setdefault(r["session_id"], {})[r["tool_name"]] = int(r["n"] or 0)

        from runtimes.rates import RateHistoryCache as _RateCache  # noqa: PLC0415
        rates_cache = _RateCache(conn)

        # Derive thresholds. Percentile mode adapts to this user's own
        # distribution; static mode uses fixed cutoffs.
        if calibration == "percentile":
            thresholds = _percentile_thresholds(
                [int(s["output_tokens"] or 0) for s in sessions],
                [int(s["distinct_tools"] or 0) for s in sessions],
            )
            calibration_used = (
                "percentile"
                if thresholds is not _FIT_STATIC_THRESHOLDS
                else "static (sample too small)"
            )
        else:
            thresholds = _FIT_STATIC_THRESHOLDS
            calibration_used = "static"

        items: list[dict[str, Any]] = []
        sum_actual = 0.0
        sum_recommended = 0.0
        sum_savings = 0.0
        by_tier = {"haiku": 0, "sonnet": 0, "opus": 0}
        for s in sessions:
            current_tier = _tier_of_model(s["model"])
            in_t = int(s["input_tokens"] or 0)
            cr_t = int(s["cache_read_tokens"] or 0)
            cw_t = int(s["cache_create_tokens"] or 0)
            denom = in_t + cr_t + cw_t
            cache_hit_rate = (cr_t / denom) if denom > 0 else 0.0
            tool_mix_value = _tool_mix(tool_mix_by_session.get(s["session_id"], {}))
            rec_tier, confidence, reasons = _classify_session(
                int(s["output_tokens"] or 0),
                int(s["distinct_tools"] or 0),
                int(s["error_count"] or 0),
                int(s["thinking_count"] or 0),
                cache_hit_rate,
                tool_mix_value,
                thresholds,
            )
            rec_model = tier_models.get(rec_tier)

            # Re-price at the recommended tier's latest model, using the
            # rate that was in effect on this session's date — same path
            # the ingest pipeline uses, so the simulated cost is consistent
            # with how `session.cost_usd` was computed.
            on_date = (s["started_at"] or "").split("T", 1)[0] or None
            actual_cost = float(s["cost_usd"] or 0)
            if rec_model and on_date:
                rec_cost = rates_cache.cost(
                    provider, rec_model, on_date,
                    int(s["input_tokens"] or 0),
                    int(s["output_tokens"] or 0),
                    int(s["cache_read_tokens"] or 0),
                    int(s["cache_create_tokens"] or 0),
                )
            else:
                rec_cost = actual_cost

            savings = max(0.0, actual_cost - rec_cost) if current_tier != rec_tier else 0.0
            items.append({
                "session_id": s["session_id"],
                "project": s["project"],
                "started_at": s["started_at"],
                "current_model": s["model"],
                "current_tier": current_tier,
                "recommended_tier": rec_tier,
                "recommended_model": rec_model,
                "confidence": confidence,
                "reasons": reasons,
                "current_cost": round(actual_cost, 6),
                "recommended_cost": round(rec_cost, 6),
                "savings": round(savings, 6),
                "tokens": int(s["total_tokens"] or 0),
                "output_tokens": int(s["output_tokens"] or 0),
                "tool_count": int(s["tool_count"] or 0),
                "distinct_tools": int(s["distinct_tools"] or 0),
                "error_count": int(s["error_count"] or 0),
                "thinking_count": int(s["thinking_count"] or 0),
                "cache_hit_rate": round(cache_hit_rate, 4),
                "tool_mix": tool_mix_value,
                "duration_ms": int(s["duration_ms"] or 0),
            })
            sum_actual += actual_cost
            sum_recommended += rec_cost
            sum_savings += savings
            by_tier[rec_tier] += 1
    finally:
        conn.close()

    savings_pct = (sum_savings / sum_actual * 100.0) if sum_actual > 0 else 0.0
    return {
        "range": range,
        "items": items,
        "tier_models": tier_models,
        "summary": {
            "sessions": len(items),
            "total_actual_cost": round(sum_actual, 2),
            "total_recommended_cost": round(sum_recommended, 2),
            "potential_savings": round(sum_savings, 2),
            "savings_pct": round(savings_pct, 1),
            "by_recommended_tier": by_tier,
        },
        "thresholds": thresholds,
        "calibration": calibration_used,
        "disclaimer": (
            "Heuristic recommendation. Pricing-only — no latency/quality "
            "simulation; cache hit rate held constant. A real switch could "
            "shift cache reuse and may need more turns. Use as an upper-bound "
            "savings estimate, not a switching commitment."
        ),
    }


@app.get("/api/today/cost-timeline")
def today_cost_timeline(runtime: str = Query(...)) -> dict[str, Any]:
    """Unified cost-over-time series for today, across every session
    that had activity in the local day. Drives the live-cost sparkline
    on Today's hero strip — same `LiveCostLine` component used on the
    Live card, but aggregated.

    For each contributing session we reuse the per-session cost series
    helper (mtime-cached, so this is cheap on the polling cadence),
    then merge by timestamp into a single cumulative-spend timeline.
    Result is downsampled to ≤ 120 points so the SVG path stays light.

    Runtime-scoped — Codex sessions never bleed into a Claude Code
    timeline, same invariant as the Live card.
    """
    from runtimes.rates import RateHistoryCache as _RateCache  # noqa: PLC0415

    today_local = datetime.now().astimezone().strftime("%Y-%m-%d")
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        f"""SELECT s.session_id, s.file_path, s.model
            FROM sessions s
            WHERE s.file_path IS NOT NULL{_runtime_clause('s')}
            AND (
                DATE(s.started_at, 'localtime') = ?
                OR EXISTS (
                    SELECT 1 FROM tool_calls tc
                    WHERE tc.session_id = s.session_id
                    AND DATE(tc.ts, 'localtime') = ?
                )
            )""",
        (runtime, today_local, today_local),
    ).fetchall()

    rates_cache = _RateCache(conn)
    adapter = (
        RUNTIME_REGISTRY.get(runtime)
        if RUNTIME_REGISTRY.has(runtime)
        else RUNTIME_REGISTRY.get("claude_code")
    )
    provider = (getattr(adapter, "rates_provider", "") or "anthropic")
    conn.close()

    # Pull each session's per-turn series, then keep only points that
    # land on today (multi-day sessions contribute partial timelines)
    # and re-anchor cumulative to start at $0 for today. Date comparison
    # uses _local_date(ts) — `ts[:10]` would be UTC and skews the
    # midnight boundary for any timezone other than UTC, dropping
    # sessions whose first today-turn happens after local-midnight but
    # before UTC-midnight.
    per_session: dict[str, list[tuple[str, float]]] = {}
    for r in rows:
        sid = r["session_id"]
        series = _live_session_cost_series(r["file_path"], provider, rates_cache)
        if not series:
            continue
        baseline = 0.0
        today_pts: list[tuple[str, float]] = []
        for p in series:
            if _local_date(p["ts"]) < today_local:
                baseline = p["cost_usd"]
            elif _local_date(p["ts"]) == today_local:
                today_pts.append((p["ts"], p["cost_usd"] - baseline))
            # _local_date > today_local shouldn't happen for the live
            # tail, but skip cleanly if it does.
        if today_pts:
            per_session[sid] = today_pts

    if not per_session:
        return {"items": [], "today_total": 0.0, "today": today_local}

    # Merge into a unified timeline. Each session contributes its own
    # delta-from-yesterday curve; sum across sessions at each timestamp.
    # Strategy: sort by ts, walk forward maintaining per-session-latest-
    # value, sum of latest-values is "fleet cumulative at this moment".

    timeline_points: list[dict[str, Any]] = []
    latest_per_session: dict[str, float] = {sid: 0.0 for sid in per_session}
    # Iterate every (ts, sid, val) sorted by ts.
    flat: list[tuple[str, str, float]] = []
    for sid, pts in per_session.items():
        for ts, val in pts:
            flat.append((ts, sid, val))
    flat.sort(key=lambda t: t[0])
    for ts, sid, val in flat:
        latest_per_session[sid] = val
        cum = sum(latest_per_session.values())
        timeline_points.append({"ts": ts, "cost_usd": round(cum, 6)})

    # Downsample. Preserve the last point so the curve's right edge
    # aligns with the authoritative total — naive `[::step]` slicing
    # can drop the final sample, which would visually understate the
    # current burn relative to other surfaces.
    MAX_POINTS = 120
    if len(timeline_points) > MAX_POINTS:
        step = max(1, len(timeline_points) // MAX_POINTS)
        sampled = timeline_points[::step]
        if sampled and sampled[-1] is not timeline_points[-1]:
            sampled.append(timeline_points[-1])
        timeline_points = sampled

    # Authoritative today_total — same SQL the /api/summary endpoint uses,
    # so the "now" label on the sparkline reconciles to the hero KPI exactly.
    # (The curve itself walks JSONLs for shape; that path can drift by a
    # few dollars from session_token_deltas because sync runs on a 30s
    # cadence and the JSONL has fresher writes.)
    auth_conn = connect()
    try:
        auth_row = auth_conn.execute(
            f"""SELECT COALESCE(SUM(d.cost_usd), 0) AS total
                FROM session_token_deltas d
                JOIN sessions s ON s.session_id = d.session_id
                WHERE d.date = ?{_runtime_clause('s')}""",
            (today_local, runtime),
        ).fetchone()
        auth_total = float(auth_row["total"] or 0.0)
    finally:
        auth_conn.close()

    return {
        "items": timeline_points,
        "today_total": auth_total,
        "today": today_local,
    }


@app.get("/api/sessions/live")
def sessions_live(runtime: str = Query(...)) -> dict[str, Any]:
    """Currently-open sessions, including idle ones.

    A session is "currently open" if its JSONL file was modified in the last
    OPEN_MINUTES (15 by default). That captures sessions where the user has
    Claude Code running but isn't actively firing tools right now — they
    should appear in the cockpit, just greyed out.

    `tools_recent` and `last_activity` come from tool_calls (not file_mtime),
    so the client can decide active vs idle independently — typical
    threshold is 60 seconds since last tool call.

    Runtime-scoped: only returns sessions belonging to the active runtime.
    The cockpit, Now Pulse, and sidebar fly-in all pivot on this endpoint —
    pooling Codex sessions into a Claude view (or vice-versa) would silently
    miscompute every cockpit metric downstream.
    """
    OPEN_MINUTES = 30
    ACTIVE_MINUTES = 5
    open_cutoff_unix = (datetime.now(timezone.utc) - timedelta(minutes=OPEN_MINUTES)).timestamp()
    active_cutoff = (datetime.now(timezone.utc) - timedelta(minutes=ACTIVE_MINUTES)).isoformat()
    conn = connect()
    init_schema(conn)
    # Subqueries instead of JOIN so a session with zero recent tool calls
    # still appears (it would be filtered out by an INNER JOIN). Sort first
    # by last_activity DESC so the freshest session is index 0 (matches the
    # cockpit's focused-by-default behaviour); idle-only sessions fall to
    # the bottom of the list.
    rows = conn.execute(
        f"""SELECT s.session_id, s.project, s.cwd, s.model, s.started_at, s.file_path,
                  (SELECT COUNT(*) FROM tool_calls
                     WHERE session_id = s.session_id AND ts >= ?) AS tools_recent,
                  (SELECT MAX(ts) FROM tool_calls
                     WHERE session_id = s.session_id) AS last_activity,
                  (SELECT tool_name FROM tool_calls
                     WHERE session_id = s.session_id ORDER BY ts DESC LIMIT 1) AS last_tool
           FROM sessions s
           WHERE s.file_mtime IS NOT NULL AND s.file_mtime >= ?{_runtime_clause('s')}
           ORDER BY COALESCE(
             (SELECT MAX(ts) FROM tool_calls WHERE session_id = s.session_id),
             ''
           ) DESC,
           s.file_mtime DESC""",
        (active_cutoff, open_cutoff_unix, runtime),
    ).fetchall()
    conn.close()

    # Adapter dispatch — each runtime knows how to tail-read its own
    # session log. /api/sessions/live used to hard-code Claude's JSONL
    # shape via _last_assistant_input_tokens; that meant Codex sessions
    # showed null in the cockpit gauge. Now the adapter's
    # `peek_session_state(file_path, model)` returns
    # (current_input_tokens, max_context_tokens) per its own format.
    #
    # Two-pass build kept: pass 1 reads each session's state via its
    # adapter and feeds the observed-max cache (Claude Code's 1M-tier
    # auto-detect); pass 2 emits each row with the cap resolved through
    # the same cache. Codex doesn't share that cache (its cap comes from
    # the rollout file directly), but the API shape stays uniform.
    adapter_for_claude = RUNTIME_REGISTRY.get("claude_code")
    # Single rate-history snapshot — feeds every per-session cost series
    # in this response. Re-querying per session would be wasteful.
    from runtimes.rates import RateHistoryCache as _RateCache  # noqa: PLC0415
    rates_cache = _RateCache(connect())  # local conn, closed by GC
    raw: list[tuple[dict[str, Any], int | None, int, list[dict[str, Any]]]] = []
    for r in rows:
        d = dict(r)
        rt = d.get("runtime") or "claude_code"
        adapter = RUNTIME_REGISTRY.get(rt) if RUNTIME_REGISTRY.has(rt) else adapter_for_claude
        file_path = d.pop("file_path", None)
        state = adapter.peek_session_state(file_path, d.get("model"))
        ctx = state.get("current_input_tokens")
        adapter_max = int(state.get("max_context_tokens") or 0)
        # Claude Code's observed-max cache promotes a model from 200K to
        # 1M when ANY session crosses the base cap. The cache is
        # claude_code-specific (Codex publishes its cap per-session).
        if rt == "claude_code":
            _record_observed_input(d.get("model"), ctx)
        # Cost series — cumulative per-assistant-turn cost. mtime-cached
        # so polling at 5s isn't a re-parse storm.
        provider = (getattr(adapter, "rates_provider", "") or "anthropic")
        cost_series = _live_session_cost_series(file_path, provider, rates_cache)
        raw.append((d, ctx, adapter_max, cost_series))

    items: list[dict[str, Any]] = []
    for d, ctx, adapter_max, cost_series in raw:
        rt = d.get("runtime") or "claude_code"
        if rt == "claude_code":
            # Resolve via _context_window_for so the observed-max cache
            # bypass kicks in (1M-tier on the same model).
            max_ctx = _context_window_for(d.get("model"))
        else:
            max_ctx = adapter_max if adapter_max > 0 else 0
        d["current_input_tokens"] = ctx
        d["max_context_tokens"] = max_ctx
        d["context_fill_pct"] = (
            round((ctx / max_ctx) * 100, 2) if (ctx is not None and max_ctx > 0) else None
        )
        d["cost_series"] = cost_series
        d["cost_usd"] = cost_series[-1]["cost_usd"] if cost_series else 0.0
        items.append(d)
    return {"items": items}


@app.get("/api/attention")
def attention(runtime: str = Query(...)) -> dict[str, Any]:
    """Aggregator for things needing user action right now. Runtime-scoped:
    Codex tool errors don't fire alerts on the Claude Code dashboard view."""
    cutoff = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
    conn = connect()
    init_schema(conn)
    err = conn.execute(
        f"""SELECT COUNT(*) AS errors, COUNT(DISTINCT tc.session_id) AS sessions
           FROM tool_calls tc
           JOIN sessions s ON s.session_id = tc.session_id
           WHERE tc.error IS NOT NULL AND tc.ts >= ?{_runtime_clause('s')}""",
        (cutoff, runtime),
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


def _ensure_ops_tasks(conn) -> None:
    """Lazy creation of the dispatcher's task queue. The dispatcher claims
    rows atomically; the dashboard only writes new pending rows.

    Runtime column added so a Codex task and a Claude Code task share
    the same queue table but the workspace switcher can scope which
    queue is currently visible. Existing rows backfill to claude_code
    via the column default."""
    from db import _migrate_add_column  # noqa: PLC0415
    conn.execute("""
        CREATE TABLE IF NOT EXISTS ops_tasks (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            prompt       TEXT NOT NULL,
            mode         TEXT NOT NULL DEFAULT 'stream',
            status       TEXT NOT NULL DEFAULT 'pending',
            cwd          TEXT,
            model        TEXT,
            created_at   TEXT NOT NULL,
            claimed_at   TEXT,
            completed_at TEXT,
            session_id   TEXT,
            error        TEXT
        )
    """)
    _migrate_add_column(conn, "ops_tasks", "runtime", "TEXT NOT NULL DEFAULT 'claude_code'")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_ops_tasks_status ON ops_tasks(status, created_at)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_ops_tasks_runtime ON ops_tasks(runtime)")


@app.get("/api/tasks")
def list_tasks(
    limit: int = Query(50, ge=1, le=200),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Recent ops_tasks rows. Runtime-scoped — a Codex task queue and a
    Claude Code task queue share the table but the dashboard only shows
    the active runtime's tasks."""
    conn = connect()
    init_schema(conn)
    _ensure_ops_tasks(conn)
    rows = conn.execute(
        """SELECT id, prompt, mode, status, cwd, model,
                  created_at, claimed_at, completed_at, session_id, error, runtime
           FROM ops_tasks WHERE runtime = ?
           ORDER BY created_at DESC LIMIT ?""",
        (runtime, limit),
    ).fetchall()
    conn.close()
    return {"items": [dict(r) for r in rows]}


@app.post("/api/tasks")
def create_task(
    body: dict[str, Any],
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Enqueue a task for the dispatcher to claim. `prompt` is required;
    `mode` defaults to 'stream' (interactive — supports HITL via DECISION:),
    'classic' is one-shot. `cwd` and `model` are optional overrides.

    Runtime is stamped at create time so the dispatcher can claim only
    tasks targeted at the runtime it can drive (a Codex task can't be
    fulfilled by `claude -p`)."""
    prompt = (body.get("prompt") or "").strip()
    if not prompt:
        raise HTTPException(status_code=400, detail="prompt required")
    mode = body.get("mode") or "stream"
    if mode not in ("stream", "classic"):
        raise HTTPException(status_code=400, detail="mode must be 'stream' or 'classic'")
    cwd = body.get("cwd")
    model = body.get("model")
    conn = connect()
    init_schema(conn)
    _ensure_ops_tasks(conn)
    cur = conn.execute(
        """INSERT INTO ops_tasks (prompt, mode, status, cwd, model, created_at, runtime)
           VALUES (?, ?, 'pending', ?, ?, ?, ?)""",
        (prompt, mode, cwd, model, datetime.now(timezone.utc).isoformat(), runtime),
    )
    new_id = cur.lastrowid
    conn.close()
    return {"id": new_id, "status": "pending", "runtime": runtime}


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


@app.get("/api/decisions/{decision_id}")
def decision_detail(decision_id: int) -> dict[str, Any]:
    """Single HITL decision — prompt + session context. The dispatcher writes
    `ops_decisions` rows when it sees a `DECISION:` marker; this returns one
    by id along with the originating session's project + recent activity so
    the responder has context."""
    conn = connect()
    init_schema(conn)
    exists = conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='ops_decisions'"
    ).fetchone()
    if not exists:
        conn.close()
        raise HTTPException(status_code=404, detail="no decisions yet")
    row = conn.execute(
        """SELECT id, session_id, prompt, created_at, status
           FROM ops_decisions WHERE id = ?""",
        (decision_id,),
    ).fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="decision not found")

    sess = conn.execute(
        """SELECT session_id, project, model, started_at, ended_at,
                  total_tokens, cost_usd, tool_count, error_count
           FROM sessions WHERE session_id = ?""",
        (row["session_id"],),
    ).fetchone()
    conn.close()
    return {
        "decision": dict(row),
        "session": dict(sess) if sess else None,
    }


@app.get("/api/sessions/by-project")
def sessions_by_project(
    range: Range = Query("today"),
    limit: int = Query(8, ge=1, le=50),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Top projects by activity *within* the range — driven by session_token_deltas
    (per-day per-session) so a session that started yesterday but is still
    doing work today still shows up under today's window. Tool-call counts
    are per-day too (joined via tool_calls.ts).

    Runtime-scoped: a project might have been worked on under both Claude
    Code and Codex (the user's stated convention is `~/projects/` for cc
    and `~/codex_projects/` parallel for codex), but the dashboard's
    project page is single-runtime per render — pooling would conflate the
    two. Cross-runtime project comparison is a deliberate Compare action.
    """
    start, end = _date_range(range)
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        f"""SELECT s.project,
                  COUNT(DISTINCT d.session_id) AS sessions,
                  SUM(d.input_tokens + d.output_tokens
                      + d.cache_read_tokens + d.cache_create_tokens) AS tokens,
                  SUM(d.cost_usd) AS cost,
                  COALESCE((
                    SELECT COUNT(*) FROM tool_calls tc
                    JOIN sessions sf ON sf.session_id = tc.session_id
                    WHERE tc.session_id IN (
                      SELECT d2.session_id FROM session_token_deltas d2
                      JOIN sessions s2 ON s2.session_id = d2.session_id
                      WHERE s2.project = s.project
                        AND d2.date BETWEEN ? AND ?
                        AND s2.runtime = ?
                    ) AND DATE(tc.ts, 'localtime') BETWEEN ? AND ?
                      AND sf.runtime = ?
                  ), 0) AS tool_calls
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE d.date BETWEEN ? AND ? AND s.project IS NOT NULL{_runtime_clause('s')}
           GROUP BY s.project
           ORDER BY tokens DESC
           LIMIT ?""",
        (start, end, runtime, start, end, runtime, start, end, runtime, limit),
    ).fetchall()
    conn.close()
    total = sum(r["tokens"] or 0 for r in rows) or 1
    return {"items": [
        {**dict(r), "share": round((r["tokens"] or 0) / total, 4)}
        for r in rows
    ]}


@app.get("/api/tools/by-count")
def tools_by_count(
    range: Range = Query("today"),
    limit: int = Query(8, ge=1, le=50),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Top tools by call count in the range. Per-tool token attribution isn't
    tracked (tokens are per-message, not per-tool); count is the proxy.

    Runtime-scoped: Codex tools (exec_command, etc.) and Claude Code tools
    (Read, Edit, Bash, MCP) live in distinct namespaces — pooling them
    would tank both rankings."""
    start, end = _date_range(range)
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        f"""SELECT tc.tool_name, COUNT(*) AS calls,
                  COUNT(DISTINCT tc.session_id) AS sessions,
                  SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                  AVG(tc.duration_ms) AS avg_ms
           FROM tool_calls tc
           JOIN sessions s ON s.session_id = tc.session_id
           WHERE DATE(tc.ts,'localtime') BETWEEN ? AND ?{_runtime_clause('s')}
           GROUP BY tc.tool_name ORDER BY calls DESC LIMIT ?""",
        (start, end, runtime, limit),
    ).fetchall()
    conn.close()
    total = sum(r["calls"] for r in rows) or 1
    return {"items": [
        {**dict(r), "share": round(r["calls"] / total, 4)}
        for r in rows
    ]}


@app.get("/api/tools/{tool_name}")
def tool_detail(tool_name: str, runtime: str = Query(...)) -> dict[str, Any]:
    """Per-tool drill — totals, daily call trend (14d), latency percentiles,
    top projects using this tool, and recent errors. Runtime-scoped — every
    query joins `sessions` so a Bash drill in the Claude workspace doesn't
    pool Codex's bash invocations into the same numbers."""
    conn = connect()
    init_schema(conn)

    # Lifetime totals — cheap; we want the drill to read full posture, not
    # window-bounded numbers.
    totals = conn.execute(
        """SELECT COUNT(*) AS calls,
                  COUNT(DISTINCT tc.session_id) AS sessions,
                  SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                  AVG(tc.duration_ms) AS avg_ms,
                  MIN(tc.ts) AS first_seen,
                  MAX(tc.ts) AS last_seen
           FROM tool_calls tc JOIN sessions s ON s.session_id = tc.session_id
           WHERE tc.tool_name = ? AND s.runtime = ?""",
        (tool_name, runtime),
    ).fetchone()
    if not totals or (totals["calls"] or 0) == 0:
        conn.close()
        raise HTTPException(status_code=404, detail="tool not found")

    # Latency percentiles — done in Python because SQLite has no PERCENTILE_CONT.
    durations = [r["d"] for r in conn.execute(
        """SELECT tc.duration_ms AS d
           FROM tool_calls tc JOIN sessions s ON s.session_id = tc.session_id
           WHERE tc.tool_name = ? AND tc.duration_ms IS NOT NULL AND s.runtime = ?""",
        (tool_name, runtime),
    ).fetchall()]
    durations.sort()
    def pct(p: float) -> float | None:
        if not durations: return None
        idx = max(0, min(len(durations) - 1, int(p * (len(durations) - 1))))
        return float(durations[idx])

    # 14-day daily trend within the requested range.
    today_local = datetime.now().astimezone().strftime("%Y-%m-%d")
    end_dt = datetime.strptime(today_local, "%Y-%m-%d")
    start_dt = end_dt - timedelta(days=13)
    daily_rows = conn.execute(
        """SELECT DATE(tc.ts,'localtime') AS date,
                  COUNT(*) AS calls,
                  SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors
           FROM tool_calls tc JOIN sessions s ON s.session_id = tc.session_id
           WHERE tc.tool_name = ? AND DATE(tc.ts,'localtime') BETWEEN ? AND ?
                 AND s.runtime = ?
           GROUP BY date""",
        (tool_name, start_dt.strftime("%Y-%m-%d"), today_local, runtime),
    ).fetchall()
    by_date = {r["date"]: r for r in daily_rows}
    trend_14d = []
    for i in range(14):
        d = start_dt + timedelta(days=i)
        iso = d.strftime("%Y-%m-%d")
        r = by_date.get(iso)
        trend_14d.append({
            "date": iso,
            "calls": int(r["calls"] or 0) if r else 0,
            "errors": int(r["errors"] or 0) if r else 0,
        })

    # Top projects using this tool — already joined sessions; just add filter.
    by_project = conn.execute(
        """SELECT s.project, COUNT(*) AS calls,
                  SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors
           FROM tool_calls tc
           JOIN sessions s ON s.session_id = tc.session_id
           WHERE tc.tool_name = ? AND s.project IS NOT NULL AND s.runtime = ?
           GROUP BY s.project ORDER BY calls DESC LIMIT 8""",
        (tool_name, runtime),
    ).fetchall()

    # Recent errors with text.
    recent_errors = conn.execute(
        """SELECT tc.tool_use_id, tc.session_id, tc.ts, tc.duration_ms, tc.error_text
           FROM tool_calls tc JOIN sessions s ON s.session_id = tc.session_id
           WHERE tc.tool_name = ? AND tc.error IS NOT NULL AND s.runtime = ?
           ORDER BY tc.ts DESC LIMIT 10""",
        (tool_name, runtime),
    ).fetchall()

    conn.close()

    total_calls = int(totals["calls"] or 0)
    total_errors = int(totals["errors"] or 0)
    return {
        "tool_name": tool_name,
        "totals": {
            "calls":    total_calls,
            "sessions": int(totals["sessions"] or 0),
            "errors":   total_errors,
            "error_rate": round(total_errors / total_calls, 4) if total_calls > 0 else 0.0,
            "avg_ms":   float(totals["avg_ms"]) if totals["avg_ms"] is not None else None,
            "p50_ms":   pct(0.50),
            "p95_ms":   pct(0.95),
            "p99_ms":   pct(0.99),
            "first_seen": totals["first_seen"],
            "last_seen":  totals["last_seen"],
        },
        "trend_14d": trend_14d,
        "by_project": [dict(r) for r in by_project],
        "recent_errors": [dict(r) for r in recent_errors],
    }


@app.get("/api/usage/baseline")
def usage_baseline(runtime: str = Query(...)) -> dict[str, Any]:
    """Today's cost/tokens vs. weekday baseline (last 21 days, weekdays only,
    excluding today). Runtime-scoped via session_token_deltas join — the
    legacy `token_usage` rollup isn't keyed by runtime."""
    today_local = datetime.now().astimezone()
    today_iso = today_local.strftime("%Y-%m-%d")
    cutoff_iso = (today_local - timedelta(days=21)).strftime("%Y-%m-%d")

    conn = connect()
    init_schema(conn)
    today_row = conn.execute(
        f"""SELECT SUM(d.input_tokens + d.output_tokens + d.cache_read_tokens + d.cache_create_tokens) AS tokens,
                  SUM(d.cost_usd) AS cost
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE d.date = ?{_runtime_clause('s')}""",
        (today_iso, runtime),
    ).fetchone()
    rows = conn.execute(
        f"""SELECT d.date, SUM(d.cost_usd) AS cost
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE d.date >= ? AND d.date < ?{_runtime_clause('s')}
           GROUP BY d.date""",
        (cutoff_iso, today_iso, runtime),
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
def activity_hour_of_day(
    days: int = Query(14, ge=1, le=90),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Tool calls bucketed by hour-of-day across the last N days, runtime-scoped."""
    cutoff = (datetime.now().astimezone() - timedelta(days=days)).astimezone(timezone.utc).isoformat()
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        f"""SELECT CAST(strftime('%H', tc.ts, 'localtime') AS INTEGER) AS hour,
                  COUNT(*) AS calls,
                  COUNT(DISTINCT DATE(tc.ts,'localtime')) AS active_days
           FROM tool_calls tc
           JOIN sessions s ON s.session_id = tc.session_id
           WHERE tc.ts >= ?{_runtime_clause('s')}
           GROUP BY hour""",
        (cutoff, runtime),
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
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Drill into a single hour-of-day across the last N days, runtime-scoped.
    Returns per-day calls, top tools used in that hour, top sessions
    that touched that hour. Every query joins `sessions` to filter by
    runtime so the drill never bleeds across the workspace seam."""
    cutoff = (datetime.now().astimezone() - timedelta(days=days)).astimezone(timezone.utc).isoformat()
    conn = connect()
    init_schema(conn)

    daily = conn.execute(
        """SELECT DATE(tc.ts, 'localtime') AS date, COUNT(*) AS calls,
                  SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                  COUNT(DISTINCT tc.session_id) AS sessions
           FROM tool_calls tc JOIN sessions s ON s.session_id = tc.session_id
           WHERE tc.ts >= ? AND CAST(strftime('%H', tc.ts, 'localtime') AS INTEGER) = ?
                 AND s.runtime = ?
           GROUP BY date ORDER BY date""",
        (cutoff, hour, runtime),
    ).fetchall()

    # Weekday breakdown — 0=Sun..6=Sat from SQLite strftime('%w').
    weekday_rows = conn.execute(
        """SELECT CAST(strftime('%w', tc.ts, 'localtime') AS INTEGER) AS weekday,
                  COUNT(*) AS calls,
                  SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                  COUNT(DISTINCT tc.session_id) AS sessions,
                  COUNT(DISTINCT DATE(tc.ts, 'localtime')) AS active_days
           FROM tool_calls tc JOIN sessions s ON s.session_id = tc.session_id
           WHERE tc.ts >= ? AND CAST(strftime('%H', tc.ts, 'localtime') AS INTEGER) = ?
                 AND s.runtime = ?
           GROUP BY weekday""",
        (cutoff, hour, runtime),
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
        """SELECT tc.tool_name, COUNT(*) AS calls,
                  SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                  AVG(tc.duration_ms) AS avg_ms
           FROM tool_calls tc JOIN sessions s ON s.session_id = tc.session_id
           WHERE tc.ts >= ? AND CAST(strftime('%H', tc.ts, 'localtime') AS INTEGER) = ?
                 AND s.runtime = ?
           GROUP BY tc.tool_name ORDER BY calls DESC LIMIT 12""",
        (cutoff, hour, runtime),
    ).fetchall()

    sessions = conn.execute(
        """SELECT tc.session_id, s.project, s.model,
                  COUNT(*) AS calls,
                  SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors
           FROM tool_calls tc JOIN sessions s ON s.session_id = tc.session_id
           WHERE tc.ts >= ? AND CAST(strftime('%H', tc.ts, 'localtime') AS INTEGER) = ?
                 AND s.runtime = ?
           GROUP BY tc.session_id ORDER BY calls DESC LIMIT 10""",
        (cutoff, hour, runtime),
    ).fetchall()

    summary = conn.execute(
        """SELECT COUNT(*) AS calls,
                  COUNT(DISTINCT tc.session_id) AS sessions,
                  COUNT(DISTINCT DATE(tc.ts, 'localtime')) AS active_days,
                  SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                  AVG(tc.duration_ms) AS avg_ms
           FROM tool_calls tc JOIN sessions s ON s.session_id = tc.session_id
           WHERE tc.ts >= ? AND CAST(strftime('%H', tc.ts, 'localtime') AS INTEGER) = ?
                 AND s.runtime = ?""",
        (cutoff, hour, runtime),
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
def activity_hour_matrix(
    days: int = Query(14, ge=1, le=90),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """7×24 matrix: weekday × hour-of-day tool-call counts over the last N days.
    Drives the heatmap on Today's Hour signature card. Runtime-scoped."""
    cutoff = (datetime.now().astimezone() - timedelta(days=days)).astimezone(timezone.utc).isoformat()
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        f"""SELECT CAST(strftime('%w', tc.ts, 'localtime') AS INTEGER) AS weekday,
                  CAST(strftime('%H', tc.ts, 'localtime') AS INTEGER) AS hour,
                  COUNT(*) AS calls,
                  COUNT(DISTINCT DATE(tc.ts, 'localtime')) AS active_days,
                  SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors
           FROM tool_calls tc
           JOIN sessions s ON s.session_id = tc.session_id
           WHERE tc.ts >= ?{_runtime_clause('s')}
           GROUP BY weekday, hour""",
        (cutoff, runtime),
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
def usage_cumulative(runtime: str = Query(...)) -> dict[str, Any]:
    """Rolling 30-day cost trajectory + 30-day forward projection.
    Runtime-scoped via session_token_deltas → sessions join.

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
        f"""SELECT d.date, SUM(d.cost_usd) AS cost
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE d.date >= ?{_runtime_clause('s')}
           GROUP BY d.date""",
        (fetch_from, runtime),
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
def session_detail(
    session_id: str,
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Single session — metadata + per-tool breakdown + per-day rollup.
    Powers the /session/{id} drill page. Runtime-scoped — a deep link to a
    Codex session id while in the Claude workspace returns 404, so the
    workspace seam is enforced even on direct-URL navigation."""
    conn = connect()
    init_schema(conn)
    s = conn.execute(
        "SELECT * FROM sessions WHERE session_id = ? AND runtime = ?",
        (session_id, runtime),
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

    # 14-day project (or fleet) trend ending on the session's last activity
    # day — gives the KPI sparklines a stable horizon. A single-day session's
    # own daily array collapses to one point, which renders nothing useful;
    # the surrounding 14 days answers "is this session typical for this work?"
    project = s["project"]
    end_iso = (s["ended_at"] or s["started_at"] or datetime.now().astimezone().isoformat())[:10]
    try:
        end_dt = datetime.strptime(end_iso, "%Y-%m-%d")
    except ValueError:
        end_dt = datetime.now()
    start_dt = end_dt - timedelta(days=13)
    start_iso = start_dt.strftime("%Y-%m-%d")
    end_iso_q = end_dt.strftime("%Y-%m-%d")

    if project:
        scope_sql = "s2.project = ?"
        scope_p: list = [project]
    else:
        scope_sql = "1=1"
        scope_p = []

    daily_tok = conn.execute(
        f"""SELECT d.date,
                   SUM(d.input_tokens)        AS input_tokens,
                   SUM(d.output_tokens)       AS output_tokens,
                   SUM(d.cache_read_tokens)   AS cache_read_tokens,
                   SUM(d.cache_create_tokens) AS cache_create_tokens,
                   SUM(d.cost_usd)            AS cost_usd
            FROM session_token_deltas d
            JOIN sessions s2 ON s2.session_id = d.session_id
            WHERE {scope_sql} AND d.date BETWEEN ? AND ?
            GROUP BY d.date""",
        scope_p + [start_iso, end_iso_q],
    ).fetchall()
    daily_tools = conn.execute(
        f"""SELECT DATE(tc.ts, 'localtime') AS date,
                   COUNT(*) AS calls,
                   SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors
            FROM tool_calls tc
            JOIN sessions s2 ON s2.session_id = tc.session_id
            WHERE {scope_sql} AND DATE(tc.ts, 'localtime') BETWEEN ? AND ?
            GROUP BY date""",
        scope_p + [start_iso, end_iso_q],
    ).fetchall()

    tok_by_date = {r["date"]: r for r in daily_tok}
    tools_by_date = {r["date"]: r for r in daily_tools}
    trend_14d: list[dict[str, Any]] = []
    for i in range(14):
        d = start_dt + timedelta(days=i)
        iso = d.strftime("%Y-%m-%d")
        tk = tok_by_date.get(iso)
        tc = tools_by_date.get(iso)
        inp = int(tk["input_tokens"] or 0) if tk else 0
        out = int(tk["output_tokens"] or 0) if tk else 0
        rd  = int(tk["cache_read_tokens"] or 0) if tk else 0
        cr  = int(tk["cache_create_tokens"] or 0) if tk else 0
        billable = inp + rd + cr
        cache_hit = (rd / billable * 100.0) if billable > 0 else 0.0
        trend_14d.append({
            "date": iso,
            "tokens": inp + out + rd + cr,
            "cost": round(float(tk["cost_usd"] or 0.0) if tk else 0.0, 6),
            "cache_hit": round(cache_hit, 2),
            "calls": int(tc["calls"] or 0) if tc else 0,
            "errors": int(tc["errors"] or 0) if tc else 0,
        })

    total_calls = sum(t["calls"] for t in tools) or 1

    # Cost breakdown via the runtime's adapter — endpoint never branches
    # on provider names. Adapter resolves rates against its registered
    # provider and returns either the cache-decomposition triple or
    # the full record (which includes output rate). UI just renders
    # the numbers — no hardcoded constants.
    sess_dict = dict(s)
    sess_runtime = sess_dict.get("runtime") or "claude_code"
    sess_adapter = (
        RUNTIME_REGISTRY.get(sess_runtime)
        if RUNTIME_REGISTRY.has(sess_runtime)
        else RUNTIME_REGISTRY.get("claude_code")
    )
    # Pricing for the breakdown is resolved against the rate that was in
    # effect on this session's start date — so the per-bucket decomposition
    # always adds up to the locked `session.cost_usd`, even after a vendor
    # changes upstream rates. Falls back to current rates only when there's
    # no history row for the date (typical only on a brand-new install
    # before the first fetch lands a `rate_history` row).
    #
    # Provider id comes from `adapter.rates_provider` — no runtime-id →
    # provider map lives in this endpoint. New runtime adapters declare
    # their own provider once and every cost surface uses it.
    from runtimes.rates import find_rate_at as _find_rate_at  # noqa: PLC0415
    sess_date = (sess_dict.get("started_at") or "").split("T", 1)[0] or None
    provider = sess_adapter.rates_provider or None
    hist = None
    if provider and sess_date and sess_dict.get("model"):
        hist = _find_rate_at(conn, provider, sess_dict["model"], sess_date)
    if hist is not None:
        p_in     = hist.input_per_m
        p_out    = hist.output_per_m
        p_read   = hist.cache_read_per_m or 0.0
        p_create = hist.cache_write_per_m or 0.0
    else:
        p_in, p_read, p_create = sess_adapter.rates_for(sess_dict.get("model"))
        rate_row = sess_adapter.rate_record(sess_dict.get("model"))
        # No hardcoded "input × N" ratio when the model isn't in the rate
        # cache — every per-token rate is 0 and the UI flags it as
        # 'rates unavailable' rather than fabricating a decomposition.
        p_out = rate_row.output_per_m if rate_row else 0.0

    conn.close()
    cost_breakdown = {
        "input_cost":        round(int(sess_dict.get("input_tokens") or 0)        * p_in     / 1_000_000, 6),
        "output_cost":       round(int(sess_dict.get("output_tokens") or 0)       * p_out    / 1_000_000, 6),
        "cache_read_cost":   round(int(sess_dict.get("cache_read_tokens") or 0)   * p_read   / 1_000_000, 6),
        "cache_create_cost": round(int(sess_dict.get("cache_create_tokens") or 0) * p_create / 1_000_000, 6),
        "rates_per_m": {
            "input":        p_in,
            "output":       p_out,
            "cache_read":   p_read,
            "cache_create": p_create,
        },
    }

    return {
        "session": sess_dict,
        "tools": [
            {**dict(t), "share": round(t["calls"] / total_calls, 4)}
            for t in tools
        ],
        "daily": [dict(d) for d in daily],
        "deltas": [dict(d) for d in deltas],
        "rank": rank,
        "trend_14d": trend_14d,
        "trend_scope": "project" if project else "fleet",
        "cost_breakdown": cost_breakdown,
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
def cache_insights(
    range: Range = Query("30d"),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """One-fetch payload for the Context · Cache tab.

    Combines: current-period cache stats, daily trend, by-model + by-project
    breakdowns, and total $ saved (counterfactual: cache_read priced as input,
    minus cache_create premium over input).

    Runtime-scoped via session_token_deltas → sessions join. Codex doesn't
    surface a cache_create stream today (its `total_token_usage.cached_input_tokens`
    is read-only), so the cache view stays meaningful even when the user
    pivots to Codex — just shows zero create / cache_read flowing through."""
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
        f"""SELECT d.date,
                  SUM(d.input_tokens)        AS input_tokens,
                  SUM(d.output_tokens)       AS output_tokens,
                  SUM(d.cache_read_tokens)   AS cache_read_tokens,
                  SUM(d.cache_create_tokens) AS cache_create_tokens,
                  SUM(d.cost_usd)            AS cost_usd
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE d.date BETWEEN ? AND ?{_runtime_clause('s')}
           GROUP BY d.date ORDER BY d.date""",
        (start_iso, today_local, runtime),
    ).fetchall()

    # Adapter for the active runtime — drives all cache math + per-model
    # rate lookups. No hardcoded constants below this line.
    adapter = RUNTIME_REGISTRY.get(runtime) if RUNTIME_REGISTRY.has(runtime) else RUNTIME_REGISTRY.get("claude_code")

    def hit_rate(i: int, r: int, c: int) -> float:
        denom = i + r + c
        return r / denom if denom else 0.0

    def savings_usd(model: str, r_tokens: int, c_tokens: int) -> float:
        """Per-model counterfactual savings: route through the active
        adapter's `compute_cache_summary` so the math respects this
        runtime's cache shape (Anthropic explicit-create vs OpenAI
        implicit-only). The adapter resolves the model-specific rate via
        its own provider lookup."""
        p_in, p_read, p_create = adapter.rates_for(model)
        rates_local = {"input": p_in, "cache_read": p_read, "cache_create": p_create}
        # Synthesise a fake input-tokens value so cache_savings comes back
        # equivalent to "cache_read saved minus cache_create premium" —
        # which is what this card has always meant. Subtracting the
        # premium = (would_have − actual) collapses to the right delta.
        return adapter.compute_cache_summary(
            {"input_tokens": 0, "cache_read_tokens": r_tokens, "cache_create_tokens": c_tokens},
            rates_local,
        )["cache_savings"]

    # Per-model breakdown — runtime-scoped via session_token_deltas → sessions.
    model_rows = conn.execute(
        f"""SELECT d.model,
                  SUM(d.input_tokens)        AS input_tokens,
                  SUM(d.cache_read_tokens)   AS cache_read_tokens,
                  SUM(d.cache_create_tokens) AS cache_create_tokens,
                  SUM(d.cost_usd)            AS cost_usd,
                  COUNT(DISTINCT d.session_id) AS sessions
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE d.date BETWEEN ? AND ? AND d.model != '<synthetic>'{_runtime_clause('s')}
           GROUP BY d.model
           ORDER BY (SUM(d.input_tokens) + SUM(d.cache_read_tokens) + SUM(d.cache_create_tokens)) DESC""",
        (start_iso, today_local, runtime),
    ).fetchall()

    # Per-project breakdown — pivots through session_token_deltas → sessions.
    project_rows = conn.execute(
        f"""SELECT s.project,
                  SUM(d.input_tokens)        AS input_tokens,
                  SUM(d.cache_read_tokens)   AS cache_read_tokens,
                  SUM(d.cache_create_tokens) AS cache_create_tokens,
                  SUM(d.cost_usd)            AS cost_usd,
                  COUNT(DISTINCT d.session_id) AS sessions
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE d.date BETWEEN ? AND ? AND s.project IS NOT NULL{_runtime_clause('s')}
           GROUP BY s.project
           ORDER BY (SUM(d.input_tokens) + SUM(d.cache_read_tokens) + SUM(d.cache_create_tokens)) DESC
           LIMIT 12""",
        (start_iso, today_local, runtime),
    ).fetchall()

    # Hours worked in range — sum of tool-call durations (capped at 10 min per call
    # by sync, so this is "active compute time", not session wall-clock).
    hours_row = conn.execute(
        f"""SELECT COALESCE(SUM(tc.duration_ms), 0) AS ms
           FROM tool_calls tc
           JOIN sessions s ON s.session_id = tc.session_id
           WHERE DATE(tc.ts, 'localtime') BETWEEN ? AND ?{_runtime_clause('s')}""",
        (start_iso, today_local, runtime),
    ).fetchone()

    # Daily savings priced via the active runtime's dominant-model rates.
    # The session_token_deltas table is model-agnostic per row, so we pick
    # the most-tokens model in the window and use its rates as a proxy —
    # the adapter resolves the right cache-concept formula (Anthropic
    # explicit-create vs OpenAI implicit-only). MUST run before conn.close().
    dominant_row = conn.execute(
        f"""SELECT s.model, SUM(d.input_tokens + d.cache_read_tokens + d.cache_create_tokens) AS toks
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE d.date BETWEEN ? AND ? AND s.model IS NOT NULL{_runtime_clause('s')}
           GROUP BY s.model ORDER BY toks DESC LIMIT 1""",
        (start_iso, today_local, runtime),
    ).fetchone()
    conn.close()
    daily_dominant_model = dominant_row["model"] if dominant_row else None
    p_in_d, p_read_d, p_create_d = adapter.rates_for(daily_dominant_model)
    daily_rates = {"input": p_in_d, "cache_read": p_read_d, "cache_create": p_create_d}

    # Build daily trend with hit rate + savings.
    daily: list[dict[str, Any]] = []
    total_savings = 0.0
    for r in daily_rows:
        i = int(r["input_tokens"] or 0)
        rd = int(r["cache_read_tokens"] or 0)
        cr = int(r["cache_create_tokens"] or 0)
        day_summary = adapter.compute_cache_summary(
            {"input_tokens": i, "cache_read_tokens": rd, "cache_create_tokens": cr},
            daily_rates,
        )
        save = day_summary["cache_savings"]
        total_savings += save
        daily.append({
            "date": r["date"],
            "input_tokens": i,
            "cache_read_tokens": rd,
            "cache_create_tokens": cr,
            "billable_tokens": day_summary["billable_tokens"],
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
def context_health(
    range: Range = Query("7d"),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """One-fetch payload for the Context · Health tab.

    Surfaces the *leak* — what you actually paid on input vs. an idealised
    95% cache-reuse counterfactual — plus the per-day composition for the
    streamgraph and the per-session breakdown for the bubble plot.

    Per-token rates come from the active runtime's adapter via
    `rates_for(model)`. Adapter resolves the runtime's provider
    (anthropic / openai / …) and routes through the shared rate loader.
    The endpoint stays runtime-agnostic — no provider branching here.
    """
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

    # Per-token rates come from the active runtime's adapter. The adapter
    # resolves the dominant model from this window's data and looks up
    # the corresponding rate via the shared rate loader. No provider
    # branching here — the endpoint asks the adapter for a triple and
    # uses it.
    adapter = RUNTIME_REGISTRY.get(runtime) if RUNTIME_REGISTRY.has(runtime) else RUNTIME_REGISTRY.get("claude_code")
    dominant_model_row = conn.execute(
        f"""SELECT s.model, SUM(d.input_tokens + d.cache_read_tokens + d.cache_create_tokens) AS toks
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE d.date BETWEEN ? AND ? AND s.model IS NOT NULL{_runtime_clause('s')}
           GROUP BY s.model ORDER BY toks DESC LIMIT 1""",
        (start_iso, today_iso, runtime),
    ).fetchone()
    dominant_model = dominant_model_row["model"] if dominant_model_row else None
    PRICE_INPUT, PRICE_CACHE_READ, PRICE_CACHE_CREATE = adapter.rates_for(dominant_model)

    # Daily composition for streamgraph + leak math — runtime-scoped via
    # session_token_deltas → sessions join.
    daily_rows = conn.execute(
        f"""SELECT d.date,
                  SUM(d.input_tokens)        AS input_tokens,
                  SUM(d.output_tokens)       AS output_tokens,
                  SUM(d.cache_read_tokens)   AS cache_read_tokens,
                  SUM(d.cache_create_tokens) AS cache_create_tokens,
                  SUM(d.cost_usd)            AS cost_usd
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE d.date BETWEEN ? AND ? AND d.model != '<synthetic>'{_runtime_clause('s')}
           GROUP BY d.date ORDER BY d.date""",
        (start_iso, today_iso, runtime),
    ).fetchall()

    # Cache-leak math comes from the adapter — it knows whether the runtime
    # uses Anthropic-style explicit cache_create/cache_read or OpenAI-style
    # implicit cached_tokens. Endpoint stays runtime-agnostic.
    rates_dict = {"input": PRICE_INPUT, "cache_read": PRICE_CACHE_READ, "cache_create": PRICE_CACHE_CREATE}

    daily: list[dict[str, Any]] = []
    cur = start_dt
    by_date = {r["date"]: r for r in daily_rows}
    while cur.date() <= today_local.date():
        key = cur.strftime("%Y-%m-%d")
        r = by_date.get(key)
        i  = int(r["input_tokens"] or 0)         if r else 0
        rd = int(r["cache_read_tokens"] or 0)    if r else 0
        cr = int(r["cache_create_tokens"] or 0)  if r else 0
        day_summary = adapter.compute_cache_summary(
            {"input_tokens": i, "cache_read_tokens": rd, "cache_create_tokens": cr},
            rates_dict,
        )
        # Ideal = pay only for cache (read + create); fresh-input is the leak.
        # Computed from the adapter's per-bucket costs so the formula stays
        # in lockstep with the rest of the math.
        ideal = day_summary["cache_read_cost"] + day_summary["cache_create_cost"]
        daily.append({
            "date": key,
            "input_tokens": i,
            "cache_read_tokens": rd,
            "cache_create_tokens": cr,
            "billable_tokens": day_summary["billable_tokens"],
            "actual_input_cost": day_summary["actual_cost"],
            "ideal_input_cost":  round(ideal, 4),
            "leak_usd": day_summary["leak"],
            "fresh_share": day_summary["fresh_share"],
            "is_today": key == today_iso,
        })
        cur += timedelta(days=1)

    # Window totals + summary come from a single adapter call against the
    # accumulated counts. Daily rows get cache_concept stamped so the UI can
    # branch copy/charts on it without inspecting runtime ids.
    total_input = sum(d["input_tokens"] for d in daily)
    total_read  = sum(d["cache_read_tokens"] for d in daily)
    total_create = sum(d["cache_create_tokens"] for d in daily)
    window_summary = adapter.compute_cache_summary(
        {"input_tokens": total_input, "cache_read_tokens": total_read, "cache_create_tokens": total_create},
        rates_dict,
    )
    total_billable = window_summary["billable_tokens"]
    actual_cost = window_summary["actual_cost"]
    ideal_cost  = window_summary["cache_read_cost"] + window_summary["cache_create_cost"]
    leak = window_summary["leak"]
    fresh_share = window_summary["fresh_share"]
    cache_read_cost = window_summary["cache_read_cost"]
    cache_create_cost = window_summary["cache_create_cost"]
    fresh_input_cost = window_summary["fresh_input_cost"]
    would_have_cost = window_summary["would_have_cost"]
    cache_savings = window_summary["cache_savings"]
    cache_concept = window_summary["cache_concept"]

    # Active hours = sum of tool-call durations, runtime-scoped.
    hours_row = conn.execute(
        f"""SELECT COALESCE(SUM(tc.duration_ms), 0) AS ms
           FROM tool_calls tc
           JOIN sessions s ON s.session_id = tc.session_id
           WHERE DATE(tc.ts, 'localtime') BETWEEN ? AND ?{_runtime_clause('s')}""",
        (start_iso, today_iso, runtime),
    ).fetchone()
    hours_worked = (hours_row["ms"] or 0) / 1000.0 / 3600.0

    # Top sessions by total tokens, with cache breakdown for the bubble plot.
    session_rows = conn.execute(
        f"""SELECT s.session_id, s.project, s.model, s.started_at, s.total_tokens, s.cost_usd,
                  s.input_tokens, s.cache_read_tokens, s.cache_create_tokens, s.error_count
           FROM sessions s
           WHERE s.started_at >= ? AND s.model != '<synthetic>'{_runtime_clause('s')}
           ORDER BY s.total_tokens DESC
           LIMIT 60""",
        (start_iso, runtime),
    ).fetchall()

    sessions = []
    for s in session_rows:
        i  = int(s["input_tokens"] or 0)
        rd = int(s["cache_read_tokens"] or 0)
        cr = int(s["cache_create_tokens"] or 0)
        sess_summary = adapter.compute_cache_summary(
            {"input_tokens": i, "cache_read_tokens": rd, "cache_create_tokens": cr},
            rates_dict,
        )
        sessions.append({
            "session_id": s["session_id"],
            "project": s["project"],
            "model": s["model"],
            "started_at": s["started_at"],
            "total_tokens": int(s["total_tokens"] or 0),
            "billable_tokens": sess_summary["billable_tokens"],
            "input_tokens": i,
            "cache_read_tokens": rd,
            "cache_create_tokens": cr,
            "fresh_share": sess_summary["fresh_share"],
            "cost_usd": round(float(s["cost_usd"] or 0.0), 4),
            "leak_usd": sess_summary["leak"],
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
            # Counterfactual: full leak ceiling + realised savings, both
            # priced through the adapter so no UI hardcodes a $/M figure.
            "would_have_cost": round(would_have_cost, 4),
            "cache_savings":   round(cache_savings, 4),
            # Cache shape this runtime models — UI can branch copy/charts
            # on it ('prompt_cache_anthropic' vs 'prompt_cache_openai' vs …)
            # rather than inspecting runtime ids.
            "cache_concept": cache_concept,
            # Amortization (Anthropic-style cache_create payback). Adapters
            # whose cache has no separate create cost return None and the
            # UI hides AmortizationCard accordingly.
            "amortization": adapter.compute_amortization_summary(
                {"input_tokens": total_input, "cache_read_tokens": total_read, "cache_create_tokens": total_create},
                rates_dict,
            ),
            # Rates that drove this window's math — sent so the UI can
            # render legends / copy without baking in literals.
            "rates_per_m": {
                "input":        PRICE_INPUT,
                "cache_read":   PRICE_CACHE_READ,
                "cache_create": PRICE_CACHE_CREATE,
            },
            "dominant_model": dominant_model,
        },
        "daily": daily,
        "sessions": sessions,
    }


@app.get("/api/projects/{slug:path}")
def project_detail(
    slug: str,
    range: Range = Query("30d"),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Per-project aggregated view, runtime-scoped. Project slugs are NOT
    unique across runtimes — Codex `lumen` and Claude Code `lumen` are
    different work streams. Without the runtime filter their numbers
    would conflate, sessions list would intermix, and the cache breakdown
    would average two different cache vendors."""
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
           FROM sessions WHERE project = ? AND runtime = ?""",
        (slug, runtime),
    ).fetchone()
    if not totals or (totals["sessions"] or 0) == 0:
        conn.close()
        raise HTTPException(status_code=404, detail="project not found")

    # The most recent activity = max of session-level last_ended and tool_calls.ts
    last_tool_ts = conn.execute(
        """SELECT MAX(tc.ts) AS ts FROM tool_calls tc
           JOIN sessions s ON s.session_id = tc.session_id
           WHERE s.project = ? AND s.runtime = ?""",
        (slug, runtime),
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
           WHERE s.project = ? AND d.date BETWEEN ? AND ? AND s.runtime = ?""",
        (slug, start, end, runtime),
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
           WHERE s.project = ? AND d.date BETWEEN ? AND ? AND s.runtime = ?
           GROUP BY d.date ORDER BY d.date""",
        (slug, start, end, runtime),
    ).fetchall()

    sessions = conn.execute(
        """SELECT session_id, project, cwd, model, started_at, ended_at,
                  total_tokens, cost_usd, tool_count, error_count, duration_ms,
                  assistant_turns, user_turns
           FROM sessions WHERE project = ? AND runtime = ?
           ORDER BY started_at DESC LIMIT 30""",
        (slug, runtime),
    ).fetchall()

    tools = conn.execute(
        """SELECT tc.tool_name,
                  COUNT(*) AS calls,
                  SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                  AVG(tc.duration_ms) AS avg_ms
           FROM tool_calls tc
           JOIN sessions s ON s.session_id = tc.session_id
           WHERE s.project = ? AND s.runtime = ?
           GROUP BY tc.tool_name ORDER BY calls DESC LIMIT 10""",
        (slug, runtime),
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


@app.get("/api/sessions/{session_id}/errors")
def session_errors(
    session_id: str,
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Errored tool calls in a single session — list + summary stats.
    Runtime-scoped: a wrong-workspace lookup returns 404."""
    conn = connect()
    init_schema(conn)
    s = conn.execute(
        "SELECT session_id, project, started_at, ended_at, tool_count FROM sessions WHERE session_id = ? AND runtime = ?",
        (session_id, runtime),
    ).fetchone()
    if not s:
        conn.close()
        raise HTTPException(status_code=404, detail="session not found")

    rows = conn.execute(
        """SELECT tool_use_id, tool_name, ts, duration_ms, error_text
           FROM tool_calls
           WHERE session_id = ? AND error IS NOT NULL
           ORDER BY ts ASC""",
        (session_id,),
    ).fetchall()
    conn.close()

    errors = [dict(r) for r in rows]
    total = len(errors)
    by_tool: dict[str, int] = {}
    for e in errors:
        by_tool[e["tool_name"]] = by_tool.get(e["tool_name"], 0) + 1
    by_tool_sorted = sorted(
        ({"tool_name": k, "count": v} for k, v in by_tool.items()),
        key=lambda x: x["count"], reverse=True,
    )
    first_at = errors[0]["ts"] if errors else None
    last_at = errors[-1]["ts"] if errors else None
    span_ms: int | None = None
    if first_at and last_at:
        try:
            a = datetime.fromisoformat(first_at.replace("Z", "+00:00"))
            b = datetime.fromisoformat(last_at.replace("Z", "+00:00"))
            span_ms = max(0, int((b - a).total_seconds() * 1000))
        except ValueError:
            pass
    tool_count = int(s["tool_count"] or 0)
    error_rate = (total / tool_count) if tool_count > 0 else 0.0
    return {
        "session_id": session_id,
        "project": s["project"],
        "summary": {
            "total": total,
            "tool_calls": tool_count,
            "error_rate": round(error_rate, 4),
            "first_at": first_at,
            "last_at": last_at,
            "span_ms": span_ms,
            "by_tool": by_tool_sorted,
        },
        "errors": errors,
    }


@app.get("/api/sessions/{session_id}/replay")
def session_replay(
    session_id: str,
    max_events: int = Query(3000, ge=1, le=20000),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Per-turn event timeline parsed from the session's JSONL file.

    Runtime-scoped: a wrong-workspace lookup returns 404 even though the
    session row exists in the DB.

    Concept-shaped: each runtime's session log uses a different envelope
    (Claude Code's per-line typed records vs Codex's session_meta /
    turn_context / event_msg / response_item rollout). The parsing lives
    in `RuntimeAdapter.parse_replay()`; this endpoint orchestrates DB
    lookups + tool-call enrichment around the adapter call.
    """
    import os as _os

    conn = connect()
    init_schema(conn)
    s = conn.execute(
        "SELECT * FROM sessions WHERE session_id = ? AND runtime = ?",
        (session_id, runtime),
    ).fetchone()
    if not s:
        conn.close()
        raise HTTPException(status_code=404, detail="session not found")
    file_path = s["file_path"]
    if not file_path or not _os.path.exists(file_path):
        conn.close()
        raise HTTPException(status_code=404, detail="session JSONL not on disk")

    # Hand the file off to the runtime's adapter. Each adapter owns its
    # JSONL/rollout shape and returns the universal {events, context_fill,
    # truncated} structure the UI consumes.
    sess_runtime = (s["runtime"] if "runtime" in s.keys() else None) or "claude_code"
    sess_adapter = (
        RUNTIME_REGISTRY.get(sess_runtime)
        if RUNTIME_REGISTRY.has(sess_runtime)
        else RUNTIME_REGISTRY.get("claude_code")
    )
    parsed = sess_adapter.parse_replay(file_path, max_events=max_events)
    events: list[dict[str, Any]] = parsed.get("events") or []
    context_fill: list[dict[str, Any]] = parsed.get("context_fill") or []
    truncated: bool = bool(parsed.get("truncated"))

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
        "max_events": max_events,
        "events": events,
        "context_fill": context_fill,
        "counts": counts,
        "truncated": truncated,
    }


@app.get("/api/sessions/{session_id}/composition")
def session_composition(
    session_id: str,
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Lightweight role-event composition for a session — counts per event
    kind plus the order of first appearance, computed by walking the
    JSONL once. Returns ~200 bytes regardless of session size; doesn't
    pay the bandwidth cost of the full replay payload.

    The Session detail page renders the composition bar from this; the
    Replay page no longer hosts it (composition is a static character
    profile of the session, not a time-travel concern).
    """
    import os as _os

    conn = connect()
    init_schema(conn)
    s = conn.execute(
        "SELECT * FROM sessions WHERE session_id = ? AND runtime = ?",
        (session_id, runtime),
    ).fetchone()
    if not s:
        conn.close()
        raise HTTPException(status_code=404, detail="session not found")
    file_path = s["file_path"]
    if not file_path or not _os.path.exists(file_path):
        conn.close()
        raise HTTPException(status_code=404, detail="session JSONL not on disk")

    sess_runtime = (s["runtime"] if "runtime" in s.keys() else None) or "claude_code"
    sess_adapter = (
        RUNTIME_REGISTRY.get(sess_runtime)
        if RUNTIME_REGISTRY.has(sess_runtime)
        else RUNTIME_REGISTRY.get("claude_code")
    )
    # 20_000 is the ceiling on max_events; we want the COMPLETE composition,
    # so request the cap. Even on multi-megabyte JSONLs the parse is sub-second
    # and we discard the events array immediately.
    parsed = sess_adapter.parse_replay(file_path, max_events=20_000)
    events: list[dict[str, Any]] = parsed.get("events") or []
    truncated: bool = bool(parsed.get("truncated"))
    conn.close()

    counts: dict[str, int] = {}
    kind_order: list[str] = []
    for ev in events:
        k = ev.get("kind") or ""
        if k and k not in counts:
            kind_order.append(k)
        counts[k] = counts.get(k, 0) + 1

    return {
        "counts":      counts,
        "kind_order":  kind_order,
        "total_events": len(events),
        "truncated":   truncated,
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
def harness_detectors(runtime: str = Query(...)) -> dict[str, Any]:
    """Detector accuracy snapshot — confusion matrix per detector + tool-
    selection accuracy ribbon, runtime-scoped. Without the filter, the
    Codex workspace would derive its detector accuracy from Claude's
    tool-call error rate (different tool surfaces, different error
    profiles)."""
    conn = connect()
    init_schema(conn)

    start, end = _date_range("30d")
    tool_rows = conn.execute(
        """SELECT tc.tool_name,
                  COUNT(*) AS calls,
                  SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors
           FROM tool_calls tc JOIN sessions s ON s.session_id = tc.session_id
           WHERE DATE(tc.ts,'localtime') BETWEEN ? AND ? AND s.runtime = ?
           GROUP BY tc.tool_name
           ORDER BY calls DESC
           LIMIT 8""",
        (start, end, runtime),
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
        "SELECT COUNT(*) AS n FROM sessions WHERE runtime = ?", (runtime,),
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




@app.get("/api/usage/heatmap")
def heatmap(
    days: int = Query(30, ge=1, le=180),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Daily session/token counts for the calendar heatmap on Today.
    Runtime-scoped via session_token_deltas → sessions join."""
    conn = connect()
    init_schema(conn)
    now_local = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
    start_date = (now_local - timedelta(days=days - 1)).strftime("%Y-%m-%d")
    rows = conn.execute(
        f"""SELECT d.date,
                  COUNT(DISTINCT d.session_id) AS sessions,
                  SUM(d.input_tokens + d.output_tokens + d.cache_read_tokens + d.cache_create_tokens) AS tokens,
                  SUM(d.cost_usd) AS cost_usd
           FROM session_token_deltas d
           JOIN sessions s ON s.session_id = d.session_id
           WHERE d.date >= ?{_runtime_clause('s')}
           GROUP BY d.date""",
        (start_date, runtime),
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
def harness_skills(
    range: Range = Query("30d"),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Skill catalogue with usage + tier. The promotion column flags skills
    whose call count exceeds the threshold AND keep error rate under 5% — the
    naive but fail-closed rule for moving a skill up the autonomy ladder.

    Runtime-scoped: each runtime exposes a different tool surface
    (Claude Code's Read/Edit/Bash/Task vs Codex's exec_command and
    function-tool variants). Pooling would give Codex sessions credit
    for Claude Code skills they can't even invoke."""
    start, end = _date_range(range)
    conn = connect()
    init_schema(conn)

    # Aggregate per tool name in range, scoped to the active runtime.
    per_tool = {
        r["tool_name"]: r
        for r in conn.execute(
            f"""SELECT tc.tool_name, COUNT(*) AS calls,
                      COUNT(DISTINCT tc.session_id) AS sessions,
                      SUM(CASE WHEN tc.error IS NOT NULL THEN 1 ELSE 0 END) AS errors,
                      AVG(tc.duration_ms) AS avg_ms,
                      MAX(tc.ts) AS last_ts
               FROM tool_calls tc
               JOIN sessions s ON s.session_id = tc.session_id
               WHERE DATE(tc.ts,'localtime') BETWEEN ? AND ?{_runtime_clause('s')}
               GROUP BY tc.tool_name""",
            (start, end, runtime),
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


# Curated skill recommendations sourced from published runtime docs,
# established plugins (superpowers), and community patterns. Loaded from
# config/skills/recommendations.json; matched against the user's observed
# tool usage to surface "consider adding this" suggestions.
SKILLS_RECOMMENDATIONS_JSON = (
    Path(__file__).resolve().parent.parent / "config" / "skills" / "recommendations.json"
)


def _load_skill_recommendations() -> list[dict[str, Any]]:
    """Read curated recommendation catalog. Returns [] if file missing."""
    if not SKILLS_RECOMMENDATIONS_JSON.exists():
        return []
    try:
        data = json.loads(SKILLS_RECOMMENDATIONS_JSON.read_text())
        recs = data.get("recommendations") or []
        return [r for r in recs if isinstance(r, dict) and r.get("id")]
    except Exception:
        return []


@app.get("/api/harness/skill-recommendations")
def harness_skill_recommendations(
    range: Range = Query("30d"),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Curated external skill recommendations matched against the user's
    observed tool usage. For each candidate in the catalogue:

    - Skip when the user already has a skill with the same `id` in the
      detected catalogue (`_SKILL_CATALOGUE`).
    - Score = (count of candidate's tools the user has actually called in
      range) / len(candidate.tools). 0.5+ = high match, 0.25+ = medium,
      else low.

    The intent is to surface practices the user's workflow shape suggests
    they'd benefit from — not push every recommendation regardless of fit.
    Source URLs let the user inspect the original artifact before
    installing."""
    catalog = _load_skill_recommendations()
    if not catalog:
        return {"range": range, "items": []}

    # Filter out recommendations the user already has installed (same id).
    have_ids = {s["id"] for s in _SKILL_CATALOGUE}
    candidates = [r for r in catalog if r.get("id") not in have_ids]

    # User's tool usage in range — drives the match score.
    start, end = _date_range(range)
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        f"""SELECT t.tool_name, COUNT(*) AS calls
           FROM tool_calls t JOIN sessions s ON s.session_id = t.session_id
           WHERE DATE(t.ts,'localtime') BETWEEN ? AND ?{_runtime_clause('s')}
           GROUP BY t.tool_name""",
        (start, end, runtime),
    ).fetchall()
    conn.close()
    user_tools = {r["tool_name"]: int(r["calls"] or 0) for r in rows}
    used_set = {k for k, v in user_tools.items() if v > 0}

    items: list[dict[str, Any]] = []
    for r in candidates:
        tools = list(r.get("tools") or [])
        if not tools:
            continue
        overlap_tools = [t for t in tools if t in used_set]
        overlap = len(overlap_tools) / len(tools)
        if overlap >= 0.5:
            match = "high"
        elif overlap >= 0.25:
            match = "medium"
        else:
            match = "low"
        items.append({
            "id": r["id"],
            "label": r["label"],
            "description": r.get("description") or "",
            "tools": tools,
            "overlap_tools": overlap_tools,
            "tier": r.get("tier") or "supervised",
            "source": r.get("source") or "unknown",
            "source_url": r.get("source_url") or "",
            "rationale": r.get("rationale") or "",
            "overlap_score": round(overlap, 3),
            "match": match,
        })

    # Highest-match first; within match level, more-overlap-tools first.
    match_rank = {"high": 0, "medium": 1, "low": 2}
    items.sort(key=lambda x: (match_rank[x["match"]], -x["overlap_score"], x["label"]))
    return {"range": range, "items": items}


@app.get("/api/harness/mcp")
def harness_mcp(range: Range = Query("30d"), runtime: str = Query(...)) -> dict[str, Any]:
    """Per-MCP-server stats: tool count, calls, errors, p50/p95/p99 latencies.

    Filters tool_calls to rows where tool_name LIKE 'mcp__%' and parses the
    server slug from the second segment. Latency percentiles are computed in
    Python (sorted index) — fine for the row counts we're dealing with.

    Runtime-scoped: only the active runtime's tool_calls are considered.
    Codex's MCP servers are configured under ~/.codex/config.toml [mcp] and
    run independently of Claude Code's MCP set."""
    start, end = _date_range(range)
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        f"""SELECT tc.tool_name, tc.duration_ms, tc.error
           FROM tool_calls tc
           JOIN sessions s ON s.session_id = tc.session_id
           WHERE tc.tool_name LIKE 'mcp__%'
             AND DATE(tc.ts,'localtime') BETWEEN ? AND ?{_runtime_clause('s')}""",
        (start, end, runtime),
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
def harness_subagents(
    range: Range = Query("30d"),
    limit: int = Query(40, ge=1, le=200),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Subagent lineage. We don't yet ingest parent/child uuids from JSONL, so
    we surface the Task tool calls as the lineage proxy: each Task call is a
    parent→child edge whose child is the spawned session. When child mapping
    isn't available, we still render the parent fan-out + duration.

    Runtime-scoped: subagent lineage is filtered to the active runtime's
    parent sessions. Note: this concept is Anthropic-style; the
    HarnessSubagentsTab is gated by `subagents_anthropic_style` and won't
    render on Codex (which uses goals, a different model)."""
    start, end = _date_range(range)
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        f"""SELECT t.tool_use_id, t.session_id AS parent_session_id, t.ts AS started_at,
                  t.duration_ms, t.error,
                  s.project AS parent_project, s.cwd AS parent_cwd, s.model AS parent_model
           FROM tool_calls t LEFT JOIN sessions s ON s.session_id = t.session_id
           WHERE t.tool_name = 'Task'
             AND DATE(t.ts,'localtime') BETWEEN ? AND ?{_runtime_clause('s')}
           ORDER BY t.ts DESC
           LIMIT ?""",
        (start, end, runtime, limit),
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
def harness_charter(runtime: str = Query(...)) -> dict[str, Any]:
    """Charter hub state — primitives × deployed × pain × leverage.

    `runtime` filters the YAML primitives by their declared `runtimes:` field
    AND resolves `{{substrate_home}}` placeholders against the active
    runtime's adapter. A primitive whose runtimes list doesn't include the
    active runtime never appears in the response."""
    conn = connect()
    try:
        return charter_compute_state(conn, runtime)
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


# ────────────────────────────────────────────────────────────────────────
# Engineer 360° — monthly ceremonial reports
#
# Flow:
#   1. POST /estimate     — return cost + corpus stats (no LLM, no spawn)
#   2. POST /generate     — create row in 'generating' state, kick off
#                           BackgroundTask, return id immediately
#   3. GET  /status       — sidebar polls this; reports list + counts of
#                           'generating' rows
#   4. GET  /{id}         — fetch a finished report (rich data shape)
#   5. POST /{id}/viewed  — mark viewed (clears notification dot)
#   6. DELETE /{id}       — remove a report
# ────────────────────────────────────────────────────────────────────────


@app.post("/api/engineer-360/estimate")
def engineer_360_estimate(
    body: dict[str, Any],
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Compute cost + corpus stats for a user-picked window. No LLM spawn,
    no subprocess. Body: {period_start, period_end} — both ISO datetimes.
    Returns enough for the UI to render the consent panel."""
    import os as _os
    from engineer_360 import assemble_corpus, estimate_cost
    period_start = (body.get("period_start") or "").strip()
    period_end = (body.get("period_end") or "").strip()
    if not (period_start and period_end):
        raise HTTPException(status_code=400, detail="period_start and period_end required (ISO 8601)")
    if period_end <= period_start:
        raise HTTPException(status_code=400, detail="period_end must be > period_start")

    try:
        corpus = assemble_corpus(runtime, period_start, period_end)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"corpus assembly failed: {e}")

    # Per-preset estimates so the UI can show the cost-vs-quality picker.
    from engineer_360 import estimate_pipeline_cost, MODEL_PRESETS  # type: ignore[import-not-found]
    presets = {
        name: estimate_pipeline_cost(corpus["token_estimate"], name)
        for name in MODEL_PRESETS.keys()
    }
    # Default `cost` = balanced preset (most common pick).
    cost = presets["balanced"]["cost_usd"]
    # Honest pre-flight: --bare mode (which keeps costs predictable)
    # requires ANTHROPIC_API_KEY in mission-control/.env. Surface this
    # BEFORE the user clicks Generate.
    import sys as _sys
    _sys.path.insert(0, str(Path(__file__).parent))
    try:
        import mc_secrets  # type: ignore[import-not-found]
        key_present = mc_secrets.has_anthropic_key()
    except Exception:
        key_present = bool(_os.environ.get("ANTHROPIC_API_KEY"))
    return {
        "period_start": period_start,
        "period_end": period_end,
        "session_count": corpus["session_count"],
        "prompt_count": corpus["prompt_count"],
        "char_count": corpus["char_count"],
        "token_estimate": corpus["token_estimate"],
        "signature_hash": corpus["signature_hash"],
        "cost": estimate_cost(corpus["token_estimate"], model="opus"),  # legacy single-shot
        "presets": presets,
        "exceeds_safe_budget": cost > 2.0,
        "anthropic_key_set": key_present,
    }


@app.post("/api/engineer-360/generate")
def engineer_360_generate(
    body: dict[str, Any],
    background_tasks: BackgroundTasks,
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Kick off async report generation. Body: {period_start, period_end,
    period_label, budget_usd?}. Returns the new report_id immediately —
    actual generation runs in a BackgroundTask. Pre-flight: refuse if
    corpus is empty or estimate exceeds the budget seatbelt."""
    from engineer_360 import (
        assemble_corpus, estimate_cost, ensure_reports_table, run_report,
        check_dependencies,
    )
    period_start = (body.get("period_start") or "").strip()
    period_end = (body.get("period_end") or "").strip()
    period_label = (body.get("period_label") or "").strip()
    budget_usd = float(body.get("budget_usd") or 2.0)
    model_preset = (body.get("model_preset") or "balanced").strip().lower()
    if model_preset not in {"premium", "balanced", "economy"}:
        model_preset = "balanced"

    if not (period_start and period_end and period_label):
        raise HTTPException(
            status_code=400,
            detail="period_start, period_end, period_label required",
        )
    if period_end <= period_start:
        raise HTTPException(status_code=400, detail="period_end must be > period_start")

    # SDK pre-flight — refuse before we create a doomed row. Without this,
    # a retry against a runtime whose provider SDK isn't installed would
    # spawn a BackgroundTask that immediately fails inside run_report, and
    # the user would see a fresh 'failed' iteration appear in history with
    # the same root cause. Refusing here keeps the user on the hub long
    # enough to see the SetupRequiredCard and hit Install.
    deps = check_dependencies(runtime)
    if not deps.get("engineer360_supported"):
        raise HTTPException(
            status_code=400,
            detail={
                "code":         "runtime_unsupported",
                "message":      deps.get("reason", "Runtime not supported."),
                "dependencies": deps,
            },
        )
    if deps.get("missing"):
        m = deps["missing"][0]
        raise HTTPException(
            status_code=400,
            detail={
                "code":         "sdk_missing",
                "message":      f"{m['package']} SDK not installed. Click Install in the setup card to install it.",
                "package":      m["package"],
                "install_cmd":  m.get("install_cmd"),
                "dependencies": deps,
            },
        )

    # Pre-flight — estimate again on the server side. Refuses if corpus
    # too big for budget. The user has already seen this number; this is
    # the safety check, not the user-facing copy.
    try:
        corpus = assemble_corpus(runtime, period_start, period_end)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"corpus assembly failed: {e}")

    if corpus["session_count"] == 0:
        raise HTTPException(
            status_code=400,
            detail="no sessions in this period — pick a wider window",
        )
    est = estimate_cost(corpus["token_estimate"], model="opus")
    if est["cost_usd"] > budget_usd:
        raise HTTPException(
            status_code=400,
            detail=(
                f"estimate ${est['cost_usd']} exceeds budget ${budget_usd}. "
                f"Narrow the window or raise the budget."
            ),
        )

    # Insert the row with status='generating', kick off task, return id.
    conn = connect()
    init_schema(conn)
    ensure_reports_table(conn)
    cur = conn.execute(
        """INSERT INTO engineer_360_reports
                (runtime, period_label, period_start, period_end, status, model_preset)
           VALUES (?, ?, ?, ?, 'generating', ?)""",
        (runtime, period_label, period_start, period_end, model_preset),
    )
    report_id = cur.lastrowid
    conn.close()

    background_tasks.add_task(run_report, report_id)

    return {
        "id": report_id,
        "status": "generating",
        "period_label": period_label,
        "period_start": period_start,
        "period_end": period_end,
        "estimate": est,
    }


@app.get("/api/engineer-360/dependencies")
def engineer_360_dependencies(runtime: str = Query(...)) -> dict[str, Any]:
    """Report which optional provider SDK the active runtime needs +
    whether it's installed. Used by the hub to surface a 'Setup needed'
    card with the exact pip-install command before the user can hit
    Generate."""
    from engineer_360 import check_dependencies  # type: ignore[import-not-found]
    return check_dependencies(runtime)


@app.post("/api/engineer-360/install-sdk")
def engineer_360_install_sdk(runtime: str = Query(...)) -> dict[str, Any]:
    """One-click installer for the missing provider SDK. Runs
    `pip install` against the same Python that's running the server,
    captures stdout/stderr, and returns a fresh dependency check so the
    UI can flip its card without a manual re-check.

    Local-only: the server binds to 127.0.0.1, and we restrict the set of
    installable packages to those declared in `SDK_FOR_RUNTIME` — never
    an arbitrary name from the request."""
    from engineer_360 import install_sdk  # type: ignore[import-not-found]
    return install_sdk(runtime)


@app.get("/api/engineer-360/status")
def engineer_360_status(runtime: str = Query(...)) -> dict[str, Any]:
    """Sidebar polls this every ~10s while at least one report is
    'generating'. Returns the list of recent reports with status counts
    so the dot can show pending and the toast can fire on transition."""
    from engineer_360 import ensure_reports_table
    conn = connect()
    init_schema(conn)
    ensure_reports_table(conn)
    rows = conn.execute(
        """SELECT id, period_label, period_start, period_end, status,
                  generated_at, cost_usd, viewed_at, error
             FROM engineer_360_reports
            WHERE runtime = ?
            ORDER BY id DESC LIMIT 20""",
        (runtime,),
    ).fetchall()
    conn.close()
    items = [dict(r) for r in rows]
    pending = sum(1 for r in items if r["status"] == "generating")
    unviewed_ready = sum(1 for r in items if r["status"] == "ready" and not r["viewed_at"])
    return {
        "items": items,
        "pending": pending,
        "unviewed_ready": unviewed_ready,
    }


@app.get("/api/engineer-360/reports/{report_id}")
def engineer_360_get(report_id: int, runtime: str = Query(...)) -> dict[str, Any]:
    """Fetch one report by id. Both halves (aggregates + LLM) are returned
    so the infographic can render in a single hop."""
    from engineer_360 import ensure_reports_table, previous_period_summary
    conn = connect()
    init_schema(conn)
    ensure_reports_table(conn)
    row = conn.execute(
        """SELECT * FROM engineer_360_reports
            WHERE id = ? AND runtime = ?""",
        (report_id, runtime),
    ).fetchone()
    conn.close()
    if not row:
        raise HTTPException(status_code=404, detail="report not found")

    r = dict(row)

    def _decode(field: str, default):
        v = r.get(field)
        if not v:
            return default
        try:
            return json.loads(v)
        except Exception:
            return default

    aggregates  = _decode("aggregates_json", {})
    insights    = _decode("llm_insights_json", [])
    rich_report = _decode("rich_report_json", None)
    stage_progress = _decode("stage_progress_json", None)

    prev = previous_period_summary(runtime, r["period_start"], r["period_end"]) \
        if r["status"] == "ready" else None

    return {
        "id":            r["id"],
        "runtime":       r["runtime"],
        "period_label":  r["period_label"],
        "period_start":  r["period_start"],
        "period_end":    r["period_end"],
        "status":        r["status"],
        # Map-reduce pipeline state
        "stage":           r.get("stage"),
        "stage_progress":  stage_progress,
        # Final rich report (the renderer's input)
        "rich_report":     rich_report,
        # Legacy aggregate fields kept for back-compat
        "aggregates":    aggregates,
        "llm_insights":  insights,
        "llm_narrative": r["llm_narrative"],
        # Meta
        "generated_at":  r["generated_at"],
        "viewed_at":     r["viewed_at"],
        "cost_usd":      r["cost_usd"],
        "token_input":   r["token_input"],
        "token_output":  r["token_output"],
        "elapsed_ms":    r["elapsed_ms"],
        "model":         r["model"],
        "error":         r["error"],
        "previous":      prev,
    }


@app.post("/api/engineer-360/reports/{report_id}/viewed")
def engineer_360_mark_viewed(report_id: int, runtime: str = Query(...)) -> dict[str, Any]:
    """Mark a report as viewed — clears the sidebar notification dot."""
    from engineer_360 import ensure_reports_table
    conn = connect()
    init_schema(conn)
    ensure_reports_table(conn)
    conn.execute(
        "UPDATE engineer_360_reports SET viewed_at = ? WHERE id = ? AND runtime = ?",
        (datetime.now().isoformat(), report_id, runtime),
    )
    conn.close()
    return {"ok": True}


@app.delete("/api/engineer-360/reports/{report_id}")
def engineer_360_delete(report_id: int, runtime: str = Query(...)) -> dict[str, Any]:
    from engineer_360 import ensure_reports_table
    conn = connect()
    init_schema(conn)
    ensure_reports_table(conn)
    conn.execute(
        "DELETE FROM engineer_360_reports WHERE id = ? AND runtime = ?",
        (report_id, runtime),
    )
    conn.close()
    return {"ok": True}


@app.post("/api/engineer-360/reports/{report_id}/cancel")
def engineer_360_cancel(report_id: int, runtime: str = Query(...)) -> dict[str, Any]:
    """Cancel an in-progress retry. Marks the row as failed with
    error='cancelled by user'. The background task itself can't be
    killed cleanly from FastAPI (no reliable cancellation primitive
    across the threadpool synopsis stage), but `_update_stage` checks
    the cancel flag at every stage transition and bails early — so the
    pipeline drops out at the next checkpoint instead of finishing a
    doomed run.

    Only applies to rows whose status is currently 'generating'. We
    refuse on other statuses so the user can't accidentally clobber a
    'ready' or already-failed row."""
    from engineer_360 import ensure_reports_table
    conn = connect()
    init_schema(conn)
    ensure_reports_table(conn)
    row = conn.execute(
        "SELECT status FROM engineer_360_reports WHERE id = ? AND runtime = ?",
        (report_id, runtime),
    ).fetchone()
    if row is None:
        conn.close()
        raise HTTPException(status_code=404, detail="report not found")
    if row["status"] != "generating":
        conn.close()
        raise HTTPException(
            status_code=400,
            detail=f"cannot cancel — status is '{row['status']}', not 'generating'",
        )
    conn.execute(
        """UPDATE engineer_360_reports
              SET status = 'failed',
                  stage = 'cancelled',
                  error = 'cancelled by user',
                  generated_at = ?
            WHERE id = ? AND runtime = ?""",
        (datetime.now().isoformat(), report_id, runtime),
    )
    conn.close()
    return {"ok": True}


# ───────────────────────────────────────────────────────────────────────────
# Cache Insights — LLM-synthesised per-project cache-discipline plans.
# Built on `llm_kit.run_stage()`, persisted to `cache_insights_reports`.
# Reuses the engineer-360 dependency / install endpoints since both
# features need the same Anthropic SDK gate.
# ───────────────────────────────────────────────────────────────────────────


@app.get("/api/cache/insights/latest")
def cache_insights_latest(
    project: str = Query(...),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Most-recent insights report for this (runtime, project). Returns
    `{report: null, fresh: false}` when nothing's been generated yet —
    the UI knows to show the "Generate" button as the primary CTA."""
    from cache_insights import latest_report, is_fresh
    rep = latest_report(runtime, project)
    return {"report": rep, "fresh": is_fresh(rep)}


@app.post("/api/cache/insights/estimate")
def cache_insights_estimate(
    body: dict[str, Any],
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Per-preset cost estimate for one project. Lightweight — pure
    arithmetic against the live rate cache + the prompt-token shape
    we know we'll send. The sheet renders the concrete numbers on
    each preset button before the user clicks Generate."""
    from cache_insights import estimate_cost
    project = (body.get("project") or "").strip()
    if not project:
        raise HTTPException(status_code=400, detail="project required")
    aggregates = body.get("aggregates") or {}
    return estimate_cost(runtime, project, aggregates)


@app.get("/api/cache/insights/in-flight")
def cache_insights_in_flight(runtime: str = Query(...)) -> dict[str, Any]:
    """How many cache-insights generations are currently running. Drives
    the sidebar badge — when > 0, the dot pulses to remind the user."""
    from cache_insights import in_flight_count
    return {"count": in_flight_count(runtime)}


@app.post("/api/cache/insights/generate")
def cache_insights_generate(
    body: dict[str, Any],
    background_tasks: BackgroundTasks,
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Kick off async insights generation for one project. Body:
    `{project: string, aggregates: {reuse, fresh_share, create_share,
    billable, cost, sessions, avg_session_billable}, preset?: string}`.

    Pre-flight: refuse with `400 sdk_missing` when the active runtime's
    provider SDK isn't installed (same gate Engineer 360 uses)."""
    project = (body.get("project") or "").strip()
    if not project:
        raise HTTPException(status_code=400, detail="project required")
    aggregates = body.get("aggregates") or {}
    preset = (body.get("preset") or "balanced").strip().lower()
    if preset not in ("premium", "balanced", "economy"):
        preset = "balanced"

    import llm_kit  # type: ignore[import-not-found]
    deps = llm_kit.check_dependencies(runtime)
    if not deps.get("engineer360_supported"):
        raise HTTPException(
            status_code=400,
            detail={
                "code":         "runtime_unsupported",
                "message":      deps.get("reason", "Runtime not supported."),
                "dependencies": deps,
            },
        )
    if deps.get("missing"):
        m = deps["missing"][0]
        raise HTTPException(
            status_code=400,
            detail={
                "code":         "sdk_missing",
                "message":      f"{m['package']} SDK not installed. Click Install in the setup card.",
                "package":      m["package"],
                "install_cmd":  m.get("install_cmd"),
                "dependencies": deps,
            },
        )

    # Insert the placeholder row so the UI can poll while generating;
    # background task runs the synthesis and updates it.
    from cache_insights import ensure_table
    conn = connect()
    init_schema(conn)
    ensure_table(conn)
    cur = conn.execute(
        """INSERT INTO cache_insights_reports
              (runtime, project, preset, status, generated_at)
           VALUES (?, ?, ?, 'generating', ?)""",
        (runtime, project, preset, datetime.now().isoformat()),
    )
    report_id = cur.lastrowid
    conn.close()

    def _run():
        try:
            from cache_insights import generate_insights
            result = generate_insights(runtime, project, aggregates, preset=preset)
            conn = connect()
            conn.execute(
                """UPDATE cache_insights_reports SET
                      status        = 'ready',
                      generated_at  = ?,
                      cost_usd      = ?,
                      input_tokens  = ?,
                      output_tokens = ?,
                      cache_read    = ?,
                      cache_create  = ?,
                      elapsed_ms    = ?,
                      payload_json  = ?,
                      corpus_summary = ?
                    WHERE id = ?""",
                (
                    datetime.now().isoformat(),
                    result["cost_usd"],
                    result["input_tokens"], result["output_tokens"],
                    result["cache_read"], result["cache_create"],
                    result["elapsed_ms"],
                    json.dumps(result["payload"], ensure_ascii=False),
                    result["corpus_summary"],
                    report_id,
                ),
            )
            conn.close()
        except Exception as e:  # noqa: BLE001
            conn = connect()
            conn.execute(
                """UPDATE cache_insights_reports SET
                      status = 'failed',
                      error  = ?,
                      generated_at = ?
                    WHERE id = ?""",
                (str(e)[:1500], datetime.now().isoformat(), report_id),
            )
            conn.close()

    background_tasks.add_task(_run)
    return {
        "id":     report_id,
        "status": "generating",
        "preset": preset,
    }


# ───────────────────────────────────────────────────────────────────────────
# Instruction-decay detector — LLM-as-judge per-session quality check
# (spec: docs/designs/2026-05-08-instruction-decay-detector.md)
# Built on `llm_kit.run_stage()`, persisted to `instruction_decay_reports`.
# Reuses Engineer 360's SDK gate + dependency-check infrastructure.
# ───────────────────────────────────────────────────────────────────────────


@app.get("/api/instruction-decay/latest")
def instruction_decay_latest(
    session_id: str = Query(...),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Most-recent decay report for this (session_id, runtime). Returns
    `{report: null, fresh: false}` when nothing's been analyzed yet."""
    from instruction_decay import latest_report, is_fresh
    rep = latest_report(session_id, runtime)
    return {"report": rep, "fresh": is_fresh(rep)}


@app.post("/api/instruction-decay/estimate")
def instruction_decay_estimate(
    body: dict[str, Any],
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Per-preset cost estimate for analyzing one session before the user
    clicks force-analyze. Cheap — uses session metadata only."""
    from instruction_decay import estimate_cost
    session_id = (body.get("session_id") or "").strip()
    if not session_id:
        raise HTTPException(status_code=400, detail="session_id required")
    try:
        return estimate_cost(runtime, session_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.post("/api/instruction-decay/analyze")
def instruction_decay_analyze(
    body: dict[str, Any],
    background_tasks: BackgroundTasks,
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Force-analyze one session. Body: `{session_id: string, preset?: string}`.

    Pre-flight: refuse with `400 sdk_missing` when the runtime's provider
    SDK isn't installed (Engineer 360 + cache_insights gate). The analysis
    cost decrements the per-day budget — same accounting as auto-sweep."""
    session_id = (body.get("session_id") or "").strip()
    if not session_id:
        raise HTTPException(status_code=400, detail="session_id required")
    preset = (body.get("preset") or "balanced").strip().lower()
    if preset not in ("premium", "balanced", "economy"):
        preset = "balanced"

    import llm_kit  # type: ignore[import-not-found]
    deps = llm_kit.check_dependencies(runtime)
    if not deps.get("engineer360_supported"):
        raise HTTPException(
            status_code=400,
            detail={
                "code":         "runtime_unsupported",
                "message":      deps.get("reason", "Runtime not supported."),
                "dependencies": deps,
            },
        )
    if deps.get("missing"):
        m = deps["missing"][0]
        raise HTTPException(
            status_code=400,
            detail={
                "code":         "sdk_missing",
                "message":      f"{m['package']} SDK not installed. Click Install in the setup card.",
                "package":      m["package"],
                "install_cmd":  m.get("install_cmd"),
                "dependencies": deps,
            },
        )

    def _run():
        try:
            from instruction_decay import generate_decay_report, save_report, save_clean
            result = generate_decay_report(runtime, session_id, preset=preset)
            if result["severity"] == "none":
                save_clean(session_id, runtime, preset)
            else:
                save_report(result)
        except Exception as e:  # noqa: BLE001
            sys.stderr.write(f"[decay] analyze failed for {session_id}: {e}\n")

    background_tasks.add_task(_run)
    return {"session_id": session_id, "status": "analyzing", "preset": preset}


@app.post("/api/instruction-decay/sweep")
def instruction_decay_sweep(
    body: dict[str, Any] | None = None,
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Heuristic-gated batch sweep — find recently-closed at-risk sessions
    that haven't been analyzed yet, run them up to the daily budget cap.

    Synchronous (not BackgroundTask) so the lifespan loop's call awaits the
    result and can log the count. Per-sweep work is bounded (max 5 sessions
    by default, ~$0.25-0.75 worst case)."""
    body = body or {}
    cap = float(body.get("budget_cap_usd") or 0) or None
    preset = (body.get("preset") or "balanced").strip().lower()
    max_per_sweep = int(body.get("max_per_sweep") or 5)

    import llm_kit  # type: ignore[import-not-found]
    deps = llm_kit.check_dependencies(runtime)
    if deps.get("missing") or not deps.get("engineer360_supported"):
        # Sweep is a no-op when the SDK isn't ready — don't 4xx, this is
        # a background invocation, not user-initiated.
        return {
            "runtime": runtime, "analyzed": 0, "skipped": 0,
            "blocked_by": "sdk_missing",
        }

    from instruction_decay import run_sweep, DEFAULT_BUDGET_CAP_USD
    return run_sweep(
        runtime,
        budget_cap_usd=cap or DEFAULT_BUDGET_CAP_USD,
        preset=preset,
        max_per_sweep=max_per_sweep,
    )


@app.get("/api/harness/charter/cell")
def harness_charter_cell(
    component: str = Query(...),
    lens: str = Query(...),
    axis_val: str = Query(...),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Drill into one matrix cell — investments, deployed, doctrine chips, 30d pain trend."""
    from charter import cell_detail
    conn = connect()
    try:
        try:
            return cell_detail(conn, component, lens, axis_val, runtime)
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
def harness_charter_cell_deep(component: str, lens: str, runtime: str = Query(...)) -> dict[str, Any]:
    """Deep cell payload. URL `lens` is the axis value (e.g. 'sensor' or 'hook')."""
    from charter import cell_deep
    conn = connect()
    try:
        try:
            return cell_deep(conn, component, lens, lens, runtime)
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
    """Per-model context cap for fill-bin math. Mirrors `_context_window_for`
    by also consulting the observed-max cache, so the decay chart's bins
    use the same denominator as the cockpit gauges. Without this, a 1M-tier
    user's 150K-token turn shows as 75% fill in the decay chart but 15% in
    the cockpit — same number, two different scales."""
    if not model:
        return 200_000
    base = _MODEL_CONTEXT_CAP.get(model)
    if base is None:
        base = 1_000_000 if "1m" in model.lower() else 200_000
    if _OBSERVED_MAX_INPUT_PER_MODEL.get(model, 0) > base:
        return 1_000_000
    return base


@app.get("/api/context/decay")
def context_decay(
    window: Range = Query("30d", alias="range"),
    bucket_size: int = Query(50, ge=10, le=500),
    max_sessions: int = Query(60, ge=1, le=200),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Per-position decay curve and BEP1/BEP2 thresholds.

    Buckets each session's tool_calls by call-position (every {bucket_size}
    calls = 1 bucket). For each bucket computes error_rate and avg_latency.
    Efficiency = (1 - error_rate) × (baseline_latency / latency), normalized
    so the first bucket of each session = 1.0 and aggregated as the median
    across sessions.

    BEP1 = first bucket where median efficiency drops below 0.85.
    BEP2 = first bucket where median efficiency drops below 0.65.

    Tool-cocktail coefficient: per-tool linear regression of session-bucket
    efficiency against the share of THAT tool's calls in the bucket. A tool
    whose presence correlates with steeper drops gets a higher (more negative)
    coefficient — useful for the "X accelerates your plateau" copy.

    Computed entirely from `tool_calls` — no JSONL parsing needed."""
    start, end = _date_range(window)
    conn = connect()
    init_schema(conn)

    sessions = conn.execute(
        f"""SELECT s.session_id FROM sessions s
           WHERE EXISTS (
             SELECT 1 FROM tool_calls tc
             WHERE tc.session_id = s.session_id
               AND DATE(tc.ts,'localtime') BETWEEN ? AND ?
           ){_runtime_clause('s')}
           ORDER BY s.started_at DESC
           LIMIT ?""",
        (start, end, runtime, max_sessions),
    ).fetchall()
    sids = [r["session_id"] for r in sessions]
    if not sids:
        conn.close()
        return {
            "range": window,
            "bucket_size": bucket_size,
            "buckets": [],
            "bep1_idx": None,
            "bep2_idx": None,
            "by_tool": [],
            "sessions_used": 0,
        }

    # Gather all calls grouped by session, ordered by ts.
    placeholders = ",".join("?" * len(sids))
    rows = conn.execute(
        f"""SELECT session_id, tool_name, ts, duration_ms, error
            FROM tool_calls
            WHERE session_id IN ({placeholders})
              AND duration_ms IS NOT NULL
            ORDER BY session_id, ts""",
        sids,
    ).fetchall()
    conn.close()

    # Sessionize.
    by_session: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        by_session.setdefault(r["session_id"], []).append(dict(r))

    # Per-session per-bucket aggregation.
    per_session_buckets: list[list[dict[str, float]]] = []
    tool_per_bucket: list[dict[str, dict[str, float]]] = []
    max_buckets = 0

    for sid, calls in by_session.items():
        if len(calls) < bucket_size:
            continue  # Too short to model decay.
        buckets: list[dict[str, float]] = []
        tools: list[dict[str, dict[str, float]]] = []
        for i in range(0, len(calls), bucket_size):
            chunk = calls[i:i + bucket_size]
            if len(chunk) < bucket_size // 2:
                break  # Drop trailing fragment.
            errs = sum(1 for c in chunk if c["error"] is not None)
            avg_dur = sum(c["duration_ms"] for c in chunk) / len(chunk)
            err_rate = errs / len(chunk)
            buckets.append({
                "n": float(len(chunk)),
                "err_rate": err_rate,
                "avg_dur": avg_dur,
            })
            tool_share: dict[str, dict[str, float]] = {}
            for c in chunk:
                t = c["tool_name"]
                slot = tool_share.setdefault(t, {"calls": 0.0, "errs": 0.0})
                slot["calls"] += 1
                if c["error"] is not None:
                    slot["errs"] += 1
            for t in tool_share:
                tool_share[t]["share"] = tool_share[t]["calls"] / len(chunk)
            tools.append(tool_share)
        if not buckets:
            continue
        # Normalise each session's efficiency to its own bucket-0 baseline.
        b0_dur = buckets[0]["avg_dur"] or 1.0
        for b in buckets:
            eff = (1.0 - b["err_rate"]) * (b0_dur / max(b["avg_dur"], 1.0))
            b["eff"] = max(0.0, min(2.0, eff))
        per_session_buckets.append(buckets)
        tool_per_bucket.append(tools)
        max_buckets = max(max_buckets, len(buckets))

    # Aggregate: median efficiency at each bucket-index across sessions.
    def median(vs: list[float]) -> float:
        if not vs: return 0.0
        s = sorted(vs)
        n = len(s)
        return s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2

    def quantile(vs: list[float], q: float) -> float:
        if not vs: return 0.0
        s = sorted(vs)
        idx = max(0, min(len(s) - 1, int(q * (len(s) - 1))))
        return s[idx]

    out_buckets: list[dict[str, Any]] = []
    for idx in range(max_buckets):
        effs = [s[idx]["eff"] for s in per_session_buckets if idx < len(s)]
        errs = [s[idx]["err_rate"] for s in per_session_buckets if idx < len(s)]
        durs = [s[idx]["avg_dur"] for s in per_session_buckets if idx < len(s)]
        if not effs: continue
        out_buckets.append({
            "idx": idx,
            "calls_from": idx * bucket_size,
            "calls_to":   (idx + 1) * bucket_size,
            "n_sessions": len(effs),
            "median_eff": round(median(effs), 4),
            "p25_eff":    round(quantile(effs, 0.25), 4),
            "p75_eff":    round(quantile(effs, 0.75), 4),
            "median_err_rate": round(median(errs), 4),
            "median_latency_ms": round(median(durs), 1),
        })

    bep1_idx = next((b["idx"] for b in out_buckets if b["median_eff"] < 0.85), None)
    bep2_idx = next((b["idx"] for b in out_buckets if b["median_eff"] < 0.65), None)

    # Tool-cocktail decay coefficient: for each tool, slope of session-bucket
    # efficiency against the tool's share in that bucket. Negative slope =>
    # tool's heavy use accelerates decay. Computed via simple OLS on (share, eff)
    # pairs across all sessions+buckets.
    tool_pairs: dict[str, list[tuple[float, float]]] = {}
    for s_idx, buckets in enumerate(per_session_buckets):
        for b_idx, b in enumerate(buckets):
            shares = tool_per_bucket[s_idx][b_idx]
            for t, slot in shares.items():
                tool_pairs.setdefault(t, []).append((slot["share"], b["eff"]))

    def slope(pairs: list[tuple[float, float]]) -> float:
        n = len(pairs)
        if n < 8: return 0.0
        sx = sum(p[0] for p in pairs)
        sy = sum(p[1] for p in pairs)
        sxy = sum(p[0] * p[1] for p in pairs)
        sxx = sum(p[0] * p[0] for p in pairs)
        denom = n * sxx - sx * sx
        if denom <= 0: return 0.0
        return (n * sxy - sx * sy) / denom

    by_tool = []
    for tool, pairs in tool_pairs.items():
        if len(pairs) < 8: continue
        by_tool.append({
            "tool_name": tool,
            "samples": len(pairs),
            "decay_coefficient": round(slope(pairs), 4),
            "avg_share": round(sum(p[0] for p in pairs) / len(pairs), 4),
        })
    by_tool.sort(key=lambda r: r["decay_coefficient"])

    return {
        "range": window,
        "bucket_size": bucket_size,
        "buckets": out_buckets,
        "bep1_idx": bep1_idx,
        "bep2_idx": bep2_idx,
        "by_tool": by_tool,
        "sessions_used": len(per_session_buckets),
    }


# ---------------------------------------------------------------------------
# Personal envelope — recency-weighted P25/P50/P75 vs call-position
# ---------------------------------------------------------------------------
#
# Distinct from /api/context/decay in three load-bearing ways:
#   1. No artificial bucket-0 baseline. Y-axis is anchored to the *global*
#      median tool-call latency in the window — so eff = 1.0 means "as fast
#      as the median call across all my work," not "as fast as my own first
#      bucket." This is the fix for the "BEP at call 17" artefact: the curve
#      no longer starts at a forced 1.00 that interpolates a fake crossing.
#   2. Recency-weighted contributions: each session contributes with weight
#      exp(-age_days / half_life). Workflow drift gets absorbed automatically
#      without a hard cutoff that flips the envelope when it expires.
#   3. Sampled at every {step} calls along a {window}-call rolling window —
#      smooth, comparable to the live-session line that the cockpit chart
#      will overlay on top of this envelope.

def _weighted_quantile(sorted_vw: list[tuple[float, float]], q: float) -> float:
    """Quantile q of value-weight pairs already sorted by value ascending."""
    if not sorted_vw:
        return 0.0
    total = sum(w for _, w in sorted_vw)
    if total <= 0:
        return 0.0
    target = q * total
    cum = 0.0
    for v, w in sorted_vw:
        cum += w
        if cum >= target:
            return v
    return sorted_vw[-1][0]


@app.get("/api/personal-envelope")
def personal_envelope(
    range: Range = Query("30d"),
    step: int = Query(10, ge=5, le=50),
    window: int = Query(50, ge=20, le=200),
    min_window: int = Query(10, ge=2, le=100),
    max_position: int = Query(800, ge=100, le=2000),
    half_life_days: float = Query(30.0, ge=1.0, le=365.0),
    model: str | None = Query(None, description="Filter past sessions by model id (e.g. 'claude-opus-4-7'). Pooling envelopes across models lies — Opus and Sonnet have different inherent latencies, and the baseline tool-latency that anchors Speed Index = 1.0 must be calibrated per-model."),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Recency-weighted personal P25/P50/P75 efficiency envelope.

    Returns positions[] aligned with p25[]/p50[]/p75[]/effective_n[]. The
    live-cockpit chart pairs this envelope (faded band) with the live
    session's rolling efficiency (solid line) to grade THIS run against
    YOUR past — no cohort, no synthetic baseline.

    `effective_n[i]` is the sum of recency weights at position i; thin
    cohorts (effective_n < ~3) should be rendered faded — the envelope is
    untrustworthy when only a couple of recency-decayed sessions reached
    that depth.
    """
    start, end = _date_range(range)
    conn = connect()
    init_schema(conn)

    # Global baseline = median of all tool_call durations in window.
    # This is the anchor: eff = 1.0 means "as fast as a typical call."
    # Per-model filter — when `model` is supplied, both the baseline-latency
    # query (median across all calls) and the session loop are restricted to
    # sessions on that model. This is the load-bearing fix for multi-model
    # accuracy: without it, the y-axis of every cockpit chart is a lie for
    # non-median-model sessions.
    model_clause_sessions = " AND s.model = ?" if model else ""
    model_params: tuple[Any, ...] = (model,) if model else ()
    # Runtime filter is non-optional — pinned per-request. Combine with the
    # model clause for the sessions query below.
    runtime_clause = _runtime_clause('s')
    runtime_params: tuple[Any, ...] = (runtime,)

    if model:
        durs_row = conn.execute(
            f"""SELECT tc.duration_ms FROM tool_calls tc
                JOIN sessions s ON s.session_id = tc.session_id
                WHERE tc.duration_ms IS NOT NULL
                  AND DATE(tc.ts,'localtime') BETWEEN ? AND ?
                  AND s.model = ?{_runtime_clause('s')}
                ORDER BY tc.duration_ms""",
            (start, end, model, runtime),
        ).fetchall()
    else:
        durs_row = conn.execute(
            f"""SELECT tc.duration_ms FROM tool_calls tc
               JOIN sessions s ON s.session_id = tc.session_id
               WHERE tc.duration_ms IS NOT NULL
                 AND DATE(tc.ts,'localtime') BETWEEN ? AND ?{_runtime_clause('s')}
               ORDER BY tc.duration_ms""",
            (start, end, runtime),
        ).fetchall()
    if not durs_row:
        conn.close()
        return {
            "range": range, "step": step, "window": window,
            "max_position": max_position, "half_life_days": half_life_days,
            "model": model,
            "baseline_latency_ms": 0,
            "positions": [], "p25": [], "p50": [], "p75": [],
            "effective_n": [], "sessions_used": 0,
        }
    durs_all = [r["duration_ms"] for r in durs_row]
    n = len(durs_all)
    baseline = durs_all[n // 2] if n % 2 else (durs_all[n // 2 - 1] + durs_all[n // 2]) / 2
    baseline = max(float(baseline), 1.0)

    sessions = conn.execute(
        f"""SELECT s.session_id, s.started_at FROM sessions s
           WHERE EXISTS (
             SELECT 1 FROM tool_calls tc
             WHERE tc.session_id = s.session_id
               AND DATE(tc.ts,'localtime') BETWEEN ? AND ?
           ){model_clause_sessions}{runtime_clause}
           ORDER BY s.started_at DESC""",
        (start, end, *model_params, *runtime_params),
    ).fetchall()

    today = datetime.now()
    contributions: dict[int, list[tuple[float, float]]] = {}
    sessions_contributed = 0

    # Auto-extend max_position to the longest session in the window. If the
    # caller's default is 800 but a session ran for 1500 calls, the envelope
    # cuts off mid-chart and the cockpit silently extends live lines into a
    # no-comparison zone (reads as "chart broken"). Honest behaviour: cover
    # as far as past data allows, capped at the absolute safety ceiling so
    # we don't blow memory on a runaway session. The query parameter still
    # wins when the caller supplies a value above the data-derived bound.
    longest_session_calls = 0
    for s in sessions:
        n_for_max = conn.execute(
            "SELECT COUNT(*) AS n FROM tool_calls WHERE session_id = ? AND duration_ms IS NOT NULL",
            (s["session_id"],),
        ).fetchone()["n"]
        if n_for_max and n_for_max > longest_session_calls:
            longest_session_calls = n_for_max
    effective_max_position = max(max_position, min(longest_session_calls, 2000))

    for s in sessions:
        rows = conn.execute(
            """SELECT duration_ms, error FROM tool_calls
               WHERE session_id = ? AND duration_ms IS NOT NULL
               ORDER BY ts""",
            (s["session_id"],),
        ).fetchall()
        n_calls = len(rows)
        if n_calls < window:
            continue

        try:
            sa = s["started_at"]
            if sa:
                sdate = datetime.fromisoformat(sa.replace("Z", "+00:00")).replace(tzinfo=None)
                age_days = max(0.0, (today - sdate).total_seconds() / 86400.0)
            else:
                age_days = 0.0
        except (ValueError, AttributeError):
            age_days = 0.0
        weight = math.exp(-age_days / half_life_days)

        # Sliding-window MEDIAN duration (not mean). Median on both sides
        # (global + rolling) keeps the y-axis honest — a 30s Bash can't drag
        # a rolling mean into noise. From call min_window onward we sample
        # with rolling-min(window, pos): full window once available, partial
        # before that. The early-position curves are noisier — that's a
        # truthful representation, not a defect to hide.
        durs_col = [(r["duration_ms"] or 0.0) for r in rows]
        errs_col = [1 if r["error"] is not None else 0 for r in rows]
        prefix_err = [0] * (n_calls + 1)
        for i, e in enumerate(errs_col):
            prefix_err[i + 1] = prefix_err[i] + e

        contributed = False
        pos = min_window
        cap = min(n_calls, effective_max_position)
        while pos <= cap:
            w = min(window, pos)
            errs = prefix_err[pos] - prefix_err[pos - w]
            err_rate = errs / w
            window_durs = sorted(durs_col[pos - w:pos])
            md = window_durs[w // 2] if w % 2 else (window_durs[w // 2 - 1] + window_durs[w // 2]) / 2
            eff = (1.0 - err_rate) * (baseline / max(md, 1.0))
            eff = max(0.0, min(3.0, eff))
            contributions.setdefault(pos, []).append((eff, weight))
            contributed = True
            pos += step
        if contributed:
            sessions_contributed += 1

    conn.close()

    positions: list[int] = []
    p25_arr: list[float] = []
    p50_arr: list[float] = []
    p75_arr: list[float] = []
    eff_n_arr: list[float] = []
    for pos in sorted(contributions.keys()):
        vw = contributions[pos]
        eff_n = sum(w for _, w in vw)
        if eff_n < 0.5:
            continue
        sorted_vw = sorted(vw, key=lambda x: x[0])
        positions.append(pos)
        p25_arr.append(round(_weighted_quantile(sorted_vw, 0.25), 3))
        p50_arr.append(round(_weighted_quantile(sorted_vw, 0.50), 3))
        p75_arr.append(round(_weighted_quantile(sorted_vw, 0.75), 3))
        eff_n_arr.append(round(eff_n, 2))

    return {
        "range": range,
        "step": step,
        "window": window,
        "min_window": min_window,
        "max_position": effective_max_position,
        "half_life_days": half_life_days,
        "model": model,
        "baseline_latency_ms": round(baseline, 1),
        "positions": positions,
        "p25": p25_arr,
        "p50": p50_arr,
        "p75": p75_arr,
        "effective_n": eff_n_arr,
        "sessions_used": sessions_contributed,
    }


@app.get("/api/cockpit-baseline")
def cockpit_baseline(
    range: Range = Query("30d"),
    model: str | None = Query(None),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Personal degradation baselines used by the cockpit recommend() to
    replace hardcoded sigmoid anchors with quantile lookups against YOUR
    own past data. Per-model when `model` is supplied — the only correct
    way to read these baselines, since Opus and Sonnet have different
    inherent latencies, loop tendencies, and session lengths.

    Returns:
      per_tool_latency : { tool_name → { p50_ms, p90_ms, n } }
        Used to detect "this Bash is anomalously slow" instead of treating
        every slow tool the same. p90 is the threshold above which the tool
        is unusually slow for THIS user on THIS model.

      loop_lengths     : { p50, p75, p90, max, n }
        Distribution of consecutive same-tool runs in past sessions. A run
        of 4 is alarming for a user whose P90 is 2; routine for a user whose
        P90 is 6. recommend() compares the current loop count against this
        distribution rather than a hardcoded ≥3 threshold.

      session_lengths  : { p50, p75, p90, max, n }
        Total tool calls per past session. Recommend() uses this to scale
        "sustained streak" — a 10-call streak is meaningful for sessions
        that typically end at 200 calls, irrelevant for ones that run 1500.

      sample_size      : { sessions, tool_calls }
        Honesty: how much data this baseline is computed from. Below ~5
        sessions, the baseline is statistically thin and recommend()
        should down-weight its use accordingly.
    """
    start, end = _date_range(range)
    conn = connect()
    init_schema(conn)

    # Find sessions in window, optionally restricted by model, always
    # restricted by runtime — pooling Codex sessions into Claude's cockpit
    # baseline (or vice-versa) would calibrate every threshold off the
    # wrong distribution.
    if model:
        sessions = conn.execute(
            f"""SELECT s.session_id FROM sessions s
               WHERE s.model = ? AND EXISTS (
                 SELECT 1 FROM tool_calls tc
                 WHERE tc.session_id = s.session_id
                   AND DATE(tc.ts,'localtime') BETWEEN ? AND ?
               ){_runtime_clause('s')}""",
            (model, start, end, runtime),
        ).fetchall()
    else:
        sessions = conn.execute(
            f"""SELECT s.session_id FROM sessions s
               WHERE EXISTS (
                 SELECT 1 FROM tool_calls tc
                 WHERE tc.session_id = s.session_id
                   AND DATE(tc.ts,'localtime') BETWEEN ? AND ?
               ){_runtime_clause('s')}""",
            (start, end, runtime),
        ).fetchall()
    sids = [r["session_id"] for r in sessions]

    if not sids:
        conn.close()
        return {
            "range": range, "model": model,
            "per_tool_latency": {}, "loop_lengths": _empty_dist(),
            "session_lengths": _empty_dist(),
            "sample_size": {"sessions": 0, "tool_calls": 0},
        }

    # ── Per-tool latency P50/P90 ────────────────────────────────────────
    placeholders = ",".join("?" * len(sids))
    tool_rows = conn.execute(
        f"""SELECT tool_name, duration_ms FROM tool_calls
            WHERE duration_ms IS NOT NULL AND session_id IN ({placeholders})""",
        sids,
    ).fetchall()
    by_tool: dict[str, list[float]] = {}
    for r in tool_rows:
        by_tool.setdefault(r["tool_name"], []).append(float(r["duration_ms"]))
    per_tool_latency: dict[str, dict[str, Any]] = {}
    for name, ds in by_tool.items():
        if len(ds) < 5:
            continue  # too few to be a meaningful baseline
        ds_sorted = sorted(ds)
        per_tool_latency[name] = {
            "p50_ms": round(_pct(ds_sorted, 0.50), 1),
            "p90_ms": round(_pct(ds_sorted, 0.90), 1),
            "n":      len(ds),
        }

    # ── Loop length distribution ────────────────────────────────────────
    # For each session, walk tool calls in order, count runs of consecutive
    # identical tool names. Each run length contributes one observation —
    # but only runs >= 2 (single calls aren't loops). The resulting
    # distribution describes "when this user's tool repeats, how long does
    # the run typically go?".
    runs: list[int] = []
    for sid in sids:
        seq = conn.execute(
            """SELECT tool_name FROM tool_calls
               WHERE session_id = ? ORDER BY ts""",
            (sid,),
        ).fetchall()
        cur_n = 0
        cur_name: str | None = None
        for r in seq:
            if r["tool_name"] == cur_name:
                cur_n += 1
            else:
                if cur_n >= 2: runs.append(cur_n)
                cur_name = r["tool_name"]
                cur_n = 1
        if cur_n >= 2: runs.append(cur_n)

    loop_lengths = _dist(runs)

    # ── Session length distribution ─────────────────────────────────────
    sess_rows = conn.execute(
        f"""SELECT session_id, COUNT(*) AS n
            FROM tool_calls
            WHERE session_id IN ({placeholders})
            GROUP BY session_id""",
        sids,
    ).fetchall()
    sess_lengths = [int(r["n"]) for r in sess_rows]
    session_lengths = _dist(sess_lengths)

    total_calls = sum(sess_lengths)
    conn.close()

    return {
        "range": range,
        "model": model,
        "per_tool_latency": per_tool_latency,
        "loop_lengths": loop_lengths,
        "session_lengths": session_lengths,
        "sample_size": {"sessions": len(sids), "tool_calls": total_calls},
    }


def _pct(sorted_vs: list[float], q: float) -> float:
    if not sorted_vs: return 0.0
    idx = max(0, min(len(sorted_vs) - 1, int(q * (len(sorted_vs) - 1))))
    return float(sorted_vs[idx])


def _dist(vs: list[int]) -> dict[str, Any]:
    if not vs:
        return _empty_dist()
    s = sorted(vs)
    return {
        "p50":  int(_pct([float(x) for x in s], 0.50)),
        "p75":  int(_pct([float(x) for x in s], 0.75)),
        "p90":  int(_pct([float(x) for x in s], 0.90)),
        "max":  int(s[-1]),
        "n":    len(s),
    }


def _empty_dist() -> dict[str, Any]:
    return {"p50": 0, "p75": 0, "p90": 0, "max": 0, "n": 0}


@app.get("/api/live-session/{session_id}/rolling")
def live_session_rolling(
    session_id: str,
    window: int = Query(50, ge=20, le=200),
    min_window: int = Query(10, ge=2, le=100),
    step: int = Query(5, ge=1, le=25),
    baseline_range: Range = Query("30d"),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Live session rolling-{window} efficiency curve, runtime-scoped.

    Both the global baseline AND the per-session sample series are filtered
    by `runtime` so the curve compares the session against peers from the
    SAME runtime. Without scoping, a Codex session's latency curve would
    be measured against Claude's median tool latency — different model
    families, different latency profiles, an apples-to-oranges baseline.

    Uses the *same* global baseline as /api/personal-envelope so the live
    line and the envelope share a y-axis. Sample frequency is finer (default
    every 5 calls) — the live curve must read smoothly as calls accrue.
    """
    if not session_id or len(session_id) > 64 or not all(c.isalnum() or c in "-_" for c in session_id):
        raise HTTPException(status_code=400, detail="invalid session_id")

    bstart, bend = _date_range(baseline_range)
    conn = connect()
    init_schema(conn)

    durs_row = conn.execute(
        """SELECT tc.duration_ms FROM tool_calls tc
           JOIN sessions s ON s.session_id = tc.session_id
           WHERE tc.duration_ms IS NOT NULL
             AND DATE(tc.ts,'localtime') BETWEEN ? AND ?
             AND s.runtime = ?
           ORDER BY tc.duration_ms""",
        (bstart, bend, runtime),
    ).fetchall()
    if durs_row:
        durs_all = [r["duration_ms"] for r in durs_row]
        nb = len(durs_all)
        baseline = durs_all[nb // 2] if nb % 2 else (durs_all[nb // 2 - 1] + durs_all[nb // 2]) / 2
        baseline = max(float(baseline), 1.0)
    else:
        baseline = 1.0

    # Confirm the session itself belongs to the requested runtime — a
    # cross-workspace deep link returns an empty curve rather than data
    # from the wrong runtime.
    own_row = conn.execute(
        "SELECT 1 FROM sessions WHERE session_id = ? AND runtime = ?",
        (session_id, runtime),
    ).fetchone()
    if not own_row:
        conn.close()
        return {
            "session_id": session_id, "window": window, "min_window": min_window,
            "step": step, "baseline_latency_ms": round(baseline, 1),
            "positions": [], "efficiency": [], "err_rate": [], "median_ms": [],
            "partial_window": [], "current_pos": 0, "current_eff": None,
            "warming_up": True, "calls_until_warm": window, "scoring_locks_at": window,
        }

    rows = conn.execute(
        """SELECT duration_ms, error, ts FROM tool_calls
           WHERE session_id = ? AND duration_ms IS NOT NULL
           ORDER BY ts""",
        (session_id,),
    ).fetchall()
    conn.close()

    n_calls = len(rows)
    positions: list[int] = []
    eff_arr: list[float] = []
    err_arr: list[float] = []
    med_arr: list[float] = []
    partial_arr: list[bool] = []  # true while rolling window hasn't filled

    def sample(pos: int) -> tuple[float, float, float, bool]:
        w = min(window, pos)
        errs = prefix_err[pos] - prefix_err[pos - w]
        err_rate = errs / w
        wd = sorted(durs_col[pos - w:pos])
        md = wd[w // 2] if w % 2 else (wd[w // 2 - 1] + wd[w // 2]) / 2
        eff = (1.0 - err_rate) * (baseline / max(md, 1.0))
        return max(0.0, min(3.0, eff)), err_rate, md, w < window

    if n_calls >= min_window:
        durs_col = [(r["duration_ms"] or 0.0) for r in rows]
        errs_col = [1 if r["error"] is not None else 0 for r in rows]
        prefix_err = [0] * (n_calls + 1)
        for i, e in enumerate(errs_col):
            prefix_err[i + 1] = prefix_err[i] + e

        pos = min_window
        while pos <= n_calls:
            eff, er, md, partial = sample(pos)
            positions.append(pos)
            eff_arr.append(round(eff, 3))
            err_arr.append(round(er, 3))
            med_arr.append(round(md, 1))
            partial_arr.append(partial)
            pos += step
        # Always include the absolute last position so the head-dot lands at
        # the true current call, not at the most recent {step} multiple.
        if positions and positions[-1] != n_calls:
            eff, er, md, partial = sample(n_calls)
            positions.append(n_calls)
            eff_arr.append(round(eff, 3))
            err_arr.append(round(er, 3))
            med_arr.append(round(md, 1))
            partial_arr.append(partial)

    return {
        "session_id": session_id,
        "window": window,
        "min_window": min_window,
        "step": step,
        "baseline_latency_ms": round(baseline, 1),
        "positions": positions,
        "efficiency": eff_arr,
        "err_rate": err_arr,
        "median_ms": med_arr,
        "partial_window": partial_arr,
        "current_pos": n_calls,
        "current_eff": eff_arr[-1] if eff_arr else None,
        "warming_up": n_calls < window,
        "calls_until_warm": max(0, window - n_calls),
        "scoring_locks_at": window,
    }


@app.get("/api/context/degradation")
def context_degradation(
    range: Range = Query("30d"),
    project: str | None = Query(None),
    max_sessions: int = Query(40, ge=1, le=200),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Aggregate accuracy curve as context fills.

    For each assistant turn that emitted tool_use, we record (fill_pct, error,
    duration_ms). Bucket into 10 fill bins, then return per-bin error_rate,
    avg_duration_ms, retry_rate, sample count. Computed by parsing JSONLs of
    the most-recent {max_sessions} sessions in the range — heavy enough that
    we cap and accept some sampling.

    Runtime-scoped: only the active runtime's session JSONLs are sampled.
    Mixing Codex rollouts with Claude Code transcripts in one curve would be
    nonsensical (different schemas, different fill semantics).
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

    where = "started_at >= ? AND model != '<synthetic>' AND file_path IS NOT NULL AND runtime = ?"
    params: list[Any] = [start_iso_utc, runtime]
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
# Library — sealed techniques, learnings triage, field-notes editorial
# ---------------------------------------------------------------------------
#
# These three endpoints synthesize a "knowledge surface" over real session
# telemetry. Nothing is stored — outputs are derived deterministically each
# call from existing tables, so they evolve as the user accumulates sessions
# without a separate authoring flow yet. Seeds are stable because each entry
# anchors to a specific tool name; synthetic POP / tier / bucket assignments
# are pure functions of the matching tool's evidence count.

@app.get("/api/library/outcomes")
def library_outcomes(
    range: Range = Query("30d"),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Outcome ledger — what the user installed via Mission Control's
    closing-loop substrate, and whether each install actually earned its
    slot.

    Joins `actions_log` (the install record) with `detected_patterns` (the
    underlying signal that triggered the install). Per-row pre/post window
    is fixed at 14 days before vs 14 days after `applied_at`, mirroring
    `charter._pain_pre_post`. Verdict is derived from the delta:

      - `working`            — post < pre by ≥ 1 fire (the install
                                suppressed the signal).
      - `regression`         — post > pre by ≥ 1 fire (the install made
                                things noisier; worth investigating).
      - `steady`             — |delta| < 1; performance held flat.
      - `not_yet_measurable` — total signal across both windows is 0.
                                The install hasn't had a chance to prove
                                itself yet.
      - `orphaned`           — no `pattern_id` linkage, so there's no
                                detector signal to compare against. The
                                install was triggered manually or from
                                a Charter primitive that doesn't bind to
                                a detector.

    `range` filters by `applied_at` (when the install committed). The
    pre/post window remains 14 days regardless of range so a row's
    verdict doesn't shift just because the user picked a different
    range.

    Runtime-scoped: every `actions_log` row carries a `runtime` column
    set at install time, so the outcome ledger only shows actions taken
    on the active runtime's substrate.
    """
    conn = connect()
    init_schema(conn)

    range_cutoff: str | None
    if range == "7d":
        range_cutoff = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat()
    elif range == "30d":
        range_cutoff = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
    else:
        range_cutoff = None

    where = ["status = 'applied'", "runtime = ?"]
    params: list[Any] = [runtime]
    if range_cutoff is not None:
        where.append("applied_at >= ?")
        params.append(range_cutoff)
    where_sql = " AND ".join(where)

    rows = conn.execute(
        f"""SELECT id, kind, target_path, pattern_id, applied_at, uninstalled_at, payload_json
           FROM actions_log
           WHERE {where_sql}
           ORDER BY applied_at DESC""",
        tuple(params),
    ).fetchall()

    items: list[dict[str, Any]] = []
    for r in rows:
        action_id = int(r["id"])
        kind = str(r["kind"] or "")
        target_path = str(r["target_path"] or "")
        pattern_id = r["pattern_id"]
        applied_at = str(r["applied_at"] or "")
        uninstalled_at = r["uninstalled_at"]

        # Display name — prefer payload's name field, else basename of
        # target_path (skill / hook files use slugified names).
        display_name = ""
        if r["payload_json"]:
            try:
                payload = json.loads(r["payload_json"])
                if isinstance(payload, dict):
                    display_name = (
                        payload.get("name")
                        or payload.get("slug")
                        or payload.get("description", "")[:40]
                        or ""
                    )
            except (json.JSONDecodeError, TypeError):
                pass
        if not display_name and target_path:
            display_name = target_path.rsplit("/", 1)[-1]
        if not display_name:
            display_name = f"{kind} #{action_id}"

        # Pre/post — only meaningful when the install is linked to a
        # detector pattern. Orphaned installs (no pattern_id) skip the
        # query entirely.
        pre = 0
        post = 0
        verdict = "orphaned"
        if pattern_id and applied_at:
            try:
                pre_row = conn.execute(
                    """SELECT COUNT(*) AS n FROM detected_patterns
                       WHERE pattern_id = ?
                         AND created_at >= datetime(?, '-14 days')
                         AND created_at < ?""",
                    (pattern_id, applied_at, applied_at),
                ).fetchone()
                post_row = conn.execute(
                    """SELECT COUNT(*) AS n FROM detected_patterns
                       WHERE pattern_id = ?
                         AND created_at >= ?
                         AND created_at < datetime(?, '+14 days')""",
                    (pattern_id, applied_at, applied_at),
                ).fetchone()
                pre = int(pre_row["n"] if pre_row else 0)
                post = int(post_row["n"] if post_row else 0)
            except sqlite3.OperationalError:
                # detected_patterns table missing — treat as orphaned.
                pre = 0
                post = 0
            delta = post - pre
            if pre + post == 0:
                verdict = "not_yet_measurable"
            elif delta <= -1:
                verdict = "working"
            elif delta >= 1:
                verdict = "regression"
            else:
                verdict = "steady"

        items.append({
            "action_id": action_id,
            "kind": kind,
            "target_path": target_path,
            "display_name": display_name,
            "pattern_id": pattern_id,
            "applied_at": applied_at,
            "uninstalled_at": uninstalled_at,
            "signal_pre_14d": pre,
            "signal_post_14d": post,
            "delta": post - pre,
            "verdict": verdict,
        })

    conn.close()

    # Verdict-first sort — winners on top, regressions next (need attention),
    # then everything else by recency. Within a verdict, larger absolute
    # deltas come first so the most-impactful rows lead.
    verdict_rank = {"working": 0, "regression": 1, "not_yet_measurable": 2, "steady": 3, "orphaned": 4}
    items.sort(key=lambda it: (
        verdict_rank[it["verdict"]],
        -abs(it["delta"]),
        -(it["applied_at"] or "").__hash__() if False else 0,  # stable on applied_at desc handled by SQL ORDER BY
    ))

    counts = {
        "all":                 len(items),
        "working":             sum(1 for it in items if it["verdict"] == "working"),
        "regression":          sum(1 for it in items if it["verdict"] == "regression"),
        "steady":              sum(1 for it in items if it["verdict"] == "steady"),
        "not_yet_measurable":  sum(1 for it in items if it["verdict"] == "not_yet_measurable"),
        "orphaned":            sum(1 for it in items if it["verdict"] == "orphaned"),
    }
    return {"range": range, "items": items, "counts": counts}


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
#
# Claude Code's actual skill best practice (per docs.claude.com):
#   - Path: ~/.claude/skills/<skill-name>/SKILL.md (directory layout, NOT a
#     single .md file). The directory lets the skill ship supporting files
#     like references/, examples/, scripts/ alongside the entry point.
#   - Frontmatter:
#       * `name` — kebab-case, lowercase. Used as the discovery handle.
#       * `description` — a SHORT "when to use" hint. Claude reads this to
#         decide whether to invoke the skill on the current task. It is
#         NOT a generic blurb about what the skill does internally; it is
#         the condition under which the skill should fire. Good shape:
#         "Use when ___" / "Activates on ___ / Triggers when ___".
#   - Body: markdown instructions. Convention is to lead with a one-line
#     summary, then "When to use", then the procedure.

class CreateSkillBody(_ActionBase):
    name: str = Field(..., min_length=1)
    # The "when to use" trigger Claude reads at discovery time. Keep it
    # short and condition-shaped, e.g. "Use when the user is debugging a
    # failing test, or when a stack trace is shown." A vague description
    # prevents the agent from invoking the skill at the right moment.
    description: str = ""
    content: str = Field(..., min_length=1)
    overwrite: bool = False


_SKILL_TRIGGER_PREFIXES = (
    "use when",
    "use this when",
    "activates",
    "activate when",
    "when ",
    "fires when",
    "trigger",
    "on ",
)


def _is_trigger_shaped(desc: str) -> bool:
    """A condition-shaped description leads with a trigger phrase Claude
    can pattern-match at discovery time. Generic blurbs ('Validates X',
    'Auto-extracted from N occurrences') don't qualify — they describe
    what the skill is, not when to use it."""
    if not desc:
        return False
    head = desc.lstrip().lower()
    return any(head.startswith(p) for p in _SKILL_TRIGGER_PREFIXES)


def _extract_when_to_use(body: str) -> str | None:
    """Pull a trigger-shaped sentence from a `## When to use` section in
    the skill body — used as a fallback when the caller-supplied
    description isn't trigger-shaped.

    The section often opens with metadata ("You hand-rolled this 3-step
    sequence 511 times…") followed by the actual trigger ("When you
    notice yourself starting with Edit, invoke this skill"). We prefer
    the trigger sentence and fall back to the first sentence only when
    no trigger phrase is found."""
    m = re.search(
        r"^##\s+When to use\s*\n+(.+?)(?=\n##|\Z)",
        body,
        re.MULTILINE | re.DOTALL,
    )
    if not m:
        return None
    para = m.group(1).strip()
    if not para:
        return None
    # Sentence-split on terminal punctuation. Prefer the first sentence
    # that already leads with a trigger phrase (so we surface the
    # actual condition, not the metadata that sometimes precedes it).
    sentences = re.split(r"(?<=[.!?])\s+", para)
    for s in sentences:
        s = s.strip()
        if s and _is_trigger_shaped(s):
            return s
    # No trigger sentence found — fall back to the first non-empty.
    for s in sentences:
        s = s.strip()
        if s:
            return s
    return None


def _normalize_skill_description(raw: str, body: str) -> str:
    """Normalise a skill description into Claude Code's expected
    'when-to-use' shape. Holistic guard: every caller of
    /api/actions/create-skill flows through this, so no matter what a
    detector / charter primitive / curated catalogue passes in, the
    SKILL.md frontmatter ends up condition-shaped.

    Strategy:
      1. If the caller's description already leads with a trigger
         phrase, take it verbatim.
      2. Otherwise, try to extract the first sentence from the body's
         `## When to use` section — most generated skills include one.
      3. Fall through to prepending `Use when: ` so even an off-spec
         caller produces a description that matches at discovery time.
    """
    raw = (raw or "").strip()
    if raw and _is_trigger_shaped(raw):
        return raw
    extracted = _extract_when_to_use(body)
    if extracted:
        if _is_trigger_shaped(extracted):
            return extracted
        # Lower-case the first word so the prefix flows: "Use when you ..."
        first_char_lower = extracted[:1].lower() + extracted[1:]
        return f"Use when {first_char_lower}"
    # No body section to mine and the caller's description wasn't
    # trigger-shaped — last resort is to prefix with `Use when:` so the
    # text at least leads with a trigger phrase.
    return f"Use when: {raw}" if raw else ""


def _build_skill_md(body: CreateSkillBody) -> str:
    """Render the SKILL.md frontmatter + body. Frontmatter follows Claude
    Code's documented schema: kebab-case `name`, condition-shaped
    `description`. The description is normalised via
    `_normalize_skill_description` so that every install — regardless
    of which detector or catalogue produced the payload — emits a
    trigger-shaped description Claude can match against task language
    at discovery time."""
    description = _normalize_skill_description(body.description, body.content)
    fm = ["---", f"name: {_slugify(body.name)}"]
    if description:
        fm.append(f"description: {description}")
    fm.append("---")
    return "\n".join(fm) + "\n\n" + body.content.rstrip() + "\n"


@app.post("/api/actions/create-skill")
def action_create_skill(body: CreateSkillBody) -> dict[str, Any]:
    slug = _slugify(body.name)
    # Directory layout per Claude Code best practice — skills live at
    # `<skills-dir>/<slug>/SKILL.md`, not as a flat single file. The
    # directory lets the user (or a future MC migration) drop supporting
    # files (references/, scripts/) next to the SKILL.md entry point.
    target = _validate_action_path(Path.home() / ".claude" / "skills" / slug / "SKILL.md")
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
def actions_log(
    limit: int = Query(100, ge=1, le=500),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Append-only audit feed. Drives the /actions route.

    Runtime-scoped: substrate mutations live in different filesystems per
    runtime (~/.claude/ vs ~/.codex/ vs …), and an Apply on one runtime
    has no relevance to a user looking at the other. Pooling the audit feed
    would also misattribute counters — "applied today" must mean "applied
    today *to the runtime I'm looking at*".
    """
    conn = connect()
    init_schema(conn)
    rows = conn.execute(
        """SELECT id, kind, target_path, status, diff_text, payload_json,
                  pattern_id, created_at, applied_at, error
             FROM actions_log
            WHERE runtime = ?
            ORDER BY created_at DESC, id DESC
            LIMIT ?""",
        (runtime, limit),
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
             FROM actions_log
            WHERE runtime = ?""",
        (today_local, week_start_local, runtime),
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
def patterns_intelligence(
    range: IntelRange = Query("30d"),
    runtime: str = Query(...),
) -> dict[str, Any]:
    """Run cache-bust + stuck-loop + skill-emergence detectors and return
    impact-sorted patterns with evidence + recommended actions.

    Runtime-scoped: detectors mine the active runtime's sessions only. The
    intelligence cache is keyed by (range, runtime) so a workspace switch
    repaints with the correct runtime's patterns without re-running the
    detectors for the previously-selected runtime."""
    return _intel_all_patterns(range, runtime)


@app.post("/api/patterns/intelligence/refresh")
def patterns_intelligence_refresh() -> dict[str, Any]:
    """Manual cache-bust trigger — used by the Apply CTA flow so the audit
    pulse reflects new state without waiting for the 5-min TTL."""
    _intel_invalidate()
    return {"ok": True}


# ---------------------------------------------------------------------------
# UI static files — registered AFTER every API + OTLP route so the catch-all
# doesn't shadow /api/* or /v1/*. Two paths:
#   /assets/*  → mounted via StaticFiles so vite-hashed files keep their
#                long cache-control headers.
#   /<rest>    → catch-all that serves a real file when one exists, else
#                falls through to index.html for client-side SPA routes.
# An /api/* or /v1/* request that lands on the catch-all is a genuine 404
# (no handler matched), not a misdirected SPA route — return 404 so curl
# / jq users still see proper errors instead of HTML.
# ---------------------------------------------------------------------------

_UI_DIST = Path(__file__).resolve().parent.parent / "ui" / "dist"
if (_UI_DIST / "index.html").exists():
    from fastapi.responses import FileResponse           # noqa: PLC0415
    from fastapi.staticfiles import StaticFiles          # noqa: PLC0415

    if (_UI_DIST / "assets").exists():
        app.mount("/assets", StaticFiles(directory=str(_UI_DIST / "assets")), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def _serve_ui(full_path: str):
        if full_path.startswith(("api/", "v1/")):
            raise HTTPException(status_code=404, detail="not found")
        candidate = _UI_DIST / full_path
        if full_path and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(_UI_DIST / "index.html")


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
