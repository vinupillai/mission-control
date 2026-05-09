"""Per-date rate history — DB-backed.

Why this exists: the user-facing principle is "tokens consumed at price X
on day D stay at price X forever; future provider rate changes only apply
to sessions ingested after the change". The in-memory `loader.find_rate`
returns the *current* rate, so any session re-ingest after a vendor price
change would silently rewrite historical costs.

Design:

  * Table `rate_history` carries `(provider, model, effective_from, …)`
    rows. The fetcher diffs the freshly-fetched cache against the latest
    history row per (provider, model); on change, it appends a new row
    with `effective_from = today`. On the very first sight of a model
    we backdate to `1970-01-01` so any pre-existing session has *some*
    rate to look up.

  * `find_rate_at(conn, provider, model, on_date)` resolves the rate that
    was in effect on a given calendar date. It tolerates the same model-
    name normalisations as `loader.find_rate` (`[1m]` extended-context
    suffix, `-YYYYMMDD` date suffix).

  * `compute_cost_at(conn, …)` is the cost calculator that ingest paths
    must use. It returns 0.0 when no rate row exists for the date — the
    audit feed surfaces no-cost rows so the user can spot gaps.

  * `RateHistoryCache` batches the table into memory at the start of an
    ingest pass so per-message lookups don't hit SQLite ~60k times. Rate
    rows are tiny; the whole table fits in a few KB.

  * `record_history(conn, items)` is what the fetcher calls after a
    successful upstream fetch. Idempotent — only writes a new row when
    the rate genuinely changed. No-change refreshes leave the table
    untouched, which matters for the "is the rate stable?" audit.

No prices live in this file. Every value comes from the LiteLLM upstream
or a future authoritative source.
"""
from __future__ import annotations

import re
import sqlite3
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Optional


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS rate_history (
    provider           TEXT NOT NULL,
    model              TEXT NOT NULL,
    effective_from     TEXT NOT NULL,
    input_per_m        REAL,
    output_per_m       REAL,
    cache_read_per_m   REAL,
    cache_write_per_m  REAL,
    context_window     INTEGER,
    source             TEXT,
    recorded_at        TEXT,
    PRIMARY KEY (provider, model, effective_from)
);
CREATE INDEX IF NOT EXISTS idx_rate_history_lookup
    ON rate_history (provider, model, effective_from DESC);
"""

EPOCH = "1970-01-01"


@dataclass(frozen=True)
class HistoricalRate:
    provider: str
    model: str
    effective_from: str
    input_per_m: float
    output_per_m: float
    cache_read_per_m: Optional[float]
    cache_write_per_m: Optional[float]
    context_window: Optional[int]


def init_schema(conn: sqlite3.Connection) -> None:
    """Idempotent. Safe to call on every server boot."""
    for stmt in SCHEMA_SQL.strip().split(";"):
        s = stmt.strip()
        if s:
            conn.execute(s)


def _row_to_rate(row: sqlite3.Row) -> HistoricalRate:
    return HistoricalRate(
        provider=row["provider"],
        model=row["model"],
        effective_from=row["effective_from"],
        input_per_m=float(row["input_per_m"] or 0.0),
        output_per_m=float(row["output_per_m"] or 0.0),
        cache_read_per_m=(
            float(row["cache_read_per_m"]) if row["cache_read_per_m"] is not None else None
        ),
        cache_write_per_m=(
            float(row["cache_write_per_m"]) if row["cache_write_per_m"] is not None else None
        ),
        context_window=(
            int(row["context_window"]) if row["context_window"] is not None else None
        ),
    )


def _strip_variants(model: str) -> list[str]:
    """Yield candidate model names for the lookup, in priority order:
    exact, then `[1m]` suffix stripped, then trailing `-YYYYMMDD` stripped."""
    candidates = [model]
    no_bracket = model.split("[")[0]
    if no_bracket != model:
        candidates.append(no_bracket)
    no_date = re.sub(r"-\d{8}$", "", no_bracket)
    if no_date != no_bracket:
        candidates.append(no_date)
    # Deduplicate while preserving order.
    seen: set[str] = set()
    out: list[str] = []
    for c in candidates:
        if c and c not in seen:
            seen.add(c)
            out.append(c)
    return out


def find_rate_at(
    conn: sqlite3.Connection,
    provider: str,
    model: str,
    on_date: str,
) -> Optional[HistoricalRate]:
    """Return the rate in effect for (provider, model) on `on_date`
    ('YYYY-MM-DD'). None if no row covers that date — caller should
    surface 0 cost + flag for the audit feed."""
    if not provider or not model or not on_date:
        return None
    p = provider.lower()
    for candidate in _strip_variants(model):
        row = conn.execute(
            """SELECT * FROM rate_history
               WHERE provider = ? AND model = ? AND effective_from <= ?
               ORDER BY effective_from DESC LIMIT 1""",
            (p, candidate, on_date),
        ).fetchone()
        if row is not None:
            return _row_to_rate(row)
    return None


def compute_cost_at(
    conn: sqlite3.Connection,
    provider: str,
    model: str,
    on_date: str,
    input_tokens: int,
    output_tokens: int,
    cache_read_tokens: int = 0,
    cache_create_tokens: int = 0,
) -> float:
    """Cost in USD for the given token mix on `on_date`. Returns 0.0
    when no rate is on file for that (provider, model, date)."""
    rate = find_rate_at(conn, provider, model, on_date)
    if rate is None:
        return 0.0
    return (
        input_tokens * rate.input_per_m / 1_000_000
        + output_tokens * rate.output_per_m / 1_000_000
        + cache_read_tokens * (rate.cache_read_per_m or 0.0) / 1_000_000
        + cache_create_tokens * (rate.cache_write_per_m or 0.0) / 1_000_000
    )


# ----------------------------------------------------------------------------
# In-memory cache for the hot path
# ----------------------------------------------------------------------------


class RateHistoryCache:
    """Snapshot of `rate_history` keyed by (provider, model). Built once
    at the start of an ingest pass; per-message lookups hit RAM, not
    SQLite. Each (provider, model) holds its rows in descending
    `effective_from` order, so finding the row that covers a date is
    a linear scan over (typically 1–3) entries."""

    __slots__ = ("_by_key",)

    def __init__(self, conn: sqlite3.Connection) -> None:
        rows = conn.execute(
            """SELECT provider, model, effective_from,
                      input_per_m, output_per_m,
                      cache_read_per_m, cache_write_per_m,
                      context_window
               FROM rate_history
               ORDER BY provider, model, effective_from DESC"""
        ).fetchall()
        by_key: dict[tuple[str, str], list[HistoricalRate]] = defaultdict(list)
        for r in rows:
            by_key[(r["provider"], r["model"])].append(
                HistoricalRate(
                    provider=r["provider"],
                    model=r["model"],
                    effective_from=r["effective_from"],
                    input_per_m=float(r["input_per_m"] or 0.0),
                    output_per_m=float(r["output_per_m"] or 0.0),
                    cache_read_per_m=(
                        float(r["cache_read_per_m"])
                        if r["cache_read_per_m"] is not None
                        else None
                    ),
                    cache_write_per_m=(
                        float(r["cache_write_per_m"])
                        if r["cache_write_per_m"] is not None
                        else None
                    ),
                    context_window=(
                        int(r["context_window"]) if r["context_window"] is not None else None
                    ),
                )
            )
        self._by_key = by_key

    def find(self, provider: str, model: str, on_date: str) -> Optional[HistoricalRate]:
        if not provider or not model or not on_date:
            return None
        p = provider.lower()
        for candidate in _strip_variants(model):
            rows = self._by_key.get((p, candidate))
            if not rows:
                continue
            for r in rows:  # already sorted desc
                if r.effective_from <= on_date:
                    return r
        return None

    def cost(
        self,
        provider: str,
        model: str,
        on_date: str,
        input_tokens: int,
        output_tokens: int,
        cache_read_tokens: int = 0,
        cache_create_tokens: int = 0,
    ) -> float:
        rate = self.find(provider, model, on_date)
        if rate is None:
            return 0.0
        return (
            input_tokens * rate.input_per_m / 1_000_000
            + output_tokens * rate.output_per_m / 1_000_000
            + cache_read_tokens * (rate.cache_read_per_m or 0.0) / 1_000_000
            + cache_create_tokens * (rate.cache_write_per_m or 0.0) / 1_000_000
        )


# ----------------------------------------------------------------------------
# Writer — called by the fetcher after a successful upstream pull
# ----------------------------------------------------------------------------


def _rates_equal(row: sqlite3.Row, item: dict) -> bool:
    """Treat a rate row as 'unchanged' when every priced bucket matches.
    Floats compared with strict equality — LiteLLM uses canonical decimal
    representation so noise (e.g. 0.099999...) is upstream-side, not ours."""
    def _f(v: Any) -> Optional[float]:  # type: ignore[name-defined]
        if v is None:
            return None
        try:
            return float(v)
        except (TypeError, ValueError):
            return None

    return (
        _f(row["input_per_m"]) == _f(item.get("inputPricePerMToken"))
        and _f(row["output_per_m"]) == _f(item.get("outputPricePerMToken"))
        and _f(row["cache_read_per_m"]) == _f(item.get("cacheReadPricePerMToken"))
        and _f(row["cache_write_per_m"]) == _f(item.get("cacheWritePricePerMToken"))
    )


def record_history(conn: sqlite3.Connection, items: list[dict]) -> dict[str, int]:
    """Diff the fresh-fetched rates against the most recent history row
    per (provider, model). Append a new row only when the rate genuinely
    changed. First sight of a model writes with `effective_from='1970-01-01'`
    so any session ingested afterwards (regardless of date) finds a rate.

    **Manual override precedence**: when the latest row for (provider, model)
    is `source='manual'`, the cache fetcher does NOT overwrite it. The user
    has explicitly told us they trust their value over LiteLLM's; subsequent
    cache fetches for that pair are no-ops until the user runs `mc rates
    unset` (or manually deletes the override row).

    Returns a small counts dict for telemetry: {seeded, changed, unchanged,
    skipped_manual}."""
    init_schema(conn)
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    recorded_at = datetime.now(timezone.utc).isoformat()
    counts = {"seeded": 0, "changed": 0, "unchanged": 0, "skipped_manual": 0}

    for item in items:
        provider = (item.get("provider") or "").lower()
        model = item.get("model") or ""
        if not provider or not model:
            continue
        latest = conn.execute(
            """SELECT input_per_m, output_per_m, cache_read_per_m, cache_write_per_m,
                      effective_from, source
               FROM rate_history
               WHERE provider = ? AND model = ?
               ORDER BY effective_from DESC LIMIT 1""",
            (provider, model),
        ).fetchone()
        if latest is not None and (latest["source"] or "") == "manual":
            # Manual override is sticky — never overwritten by cache fetches.
            counts["skipped_manual"] += 1
            continue
        if latest is None:
            effective_from = EPOCH
            counts["seeded"] += 1
        elif _rates_equal(latest, item):
            counts["unchanged"] += 1
            continue
        else:
            effective_from = today
            counts["changed"] += 1
        conn.execute(
            """INSERT OR REPLACE INTO rate_history
               (provider, model, effective_from,
                input_per_m, output_per_m,
                cache_read_per_m, cache_write_per_m,
                context_window, source, recorded_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                provider, model, effective_from,
                item.get("inputPricePerMToken"),
                item.get("outputPricePerMToken"),
                item.get("cacheReadPricePerMToken"),
                item.get("cacheWritePricePerMToken"),
                item.get("contextWindow"),
                "cache",
                recorded_at,
            ),
        )

    return counts


def set_manual_rate(
    conn: sqlite3.Connection,
    provider: str,
    model: str,
    *,
    input_per_m: Optional[float] = None,
    output_per_m: Optional[float] = None,
    cache_read_per_m: Optional[float] = None,
    cache_write_per_m: Optional[float] = None,
    context_window: Optional[int] = None,
    effective_from: Optional[str] = None,
) -> dict[str, Any]:
    """Write a `source='manual'` row to `rate_history`. Subsequent cache
    fetches for this (provider, model) are skipped (see `record_history`),
    so the manual value sticks until the user runs `unset_manual_rate`.

    Missing rate fields inherit from the most recent existing row for the
    same (provider, model) — lets the user say "Anthropic raised cache_write
    on Opus 4-7 to $7.50/M, leave the others alone" without retyping the
    full set.

    `effective_from` defaults to today (UTC). Pass an older date to
    backdate the override (rare; useful when reconciling a session that
    was billed at a known historical rate that LiteLLM had wrong)."""
    init_schema(conn)
    provider = provider.lower()
    on_date = effective_from or datetime.now(timezone.utc).strftime("%Y-%m-%d")

    # Inherit unspecified fields from the latest row for this (provider, model).
    latest = conn.execute(
        """SELECT input_per_m, output_per_m, cache_read_per_m, cache_write_per_m,
                  context_window
           FROM rate_history
           WHERE provider = ? AND model = ?
           ORDER BY effective_from DESC LIMIT 1""",
        (provider, model),
    ).fetchone()
    final = {
        "input_per_m":       input_per_m       if input_per_m       is not None else (latest["input_per_m"]       if latest else None),
        "output_per_m":      output_per_m      if output_per_m      is not None else (latest["output_per_m"]      if latest else None),
        "cache_read_per_m":  cache_read_per_m  if cache_read_per_m  is not None else (latest["cache_read_per_m"]  if latest else None),
        "cache_write_per_m": cache_write_per_m if cache_write_per_m is not None else (latest["cache_write_per_m"] if latest else None),
        "context_window":    context_window    if context_window    is not None else (latest["context_window"]    if latest else None),
    }
    if final["input_per_m"] is None and final["output_per_m"] is None:
        # No prior history and no values supplied — refuse rather than write
        # an all-null row that would compute zero cost.
        raise ValueError(
            f"no prior rate row for {provider}/{model}; supply at least "
            "--input and --output to define a baseline"
        )
    conn.execute(
        """INSERT OR REPLACE INTO rate_history
           (provider, model, effective_from,
            input_per_m, output_per_m,
            cache_read_per_m, cache_write_per_m,
            context_window, source, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            provider, model, on_date,
            final["input_per_m"], final["output_per_m"],
            final["cache_read_per_m"], final["cache_write_per_m"],
            final["context_window"],
            "manual",
            datetime.now(timezone.utc).isoformat(),
        ),
    )
    return {
        "provider": provider,
        "model": model,
        "effective_from": on_date,
        **final,
        "source": "manual",
    }


def unset_manual_rate(
    conn: sqlite3.Connection,
    provider: str,
    model: str,
) -> dict[str, int]:
    """Delete every `source='manual'` row for (provider, model). After this
    runs, the next cache fetch can write rows again — control returns to
    LiteLLM. Returns the count of rows deleted."""
    init_schema(conn)
    cur = conn.execute(
        """DELETE FROM rate_history
           WHERE provider = ? AND model = ? AND source = 'manual'""",
        (provider.lower(), model),
    )
    return {"deleted": cur.rowcount}


def seed_from_loader(conn: sqlite3.Connection) -> dict[str, int]:
    """Idempotent seed of `rate_history` from the in-memory rate cache
    (`loader.load_rates()`). Used at server startup so the very first
    ingest after a fresh install — or the first ingest after this
    feature lands on an existing install — has rates to look up,
    backdated to 1970-01-01 so every historical session resolves.

    Subsequent fetches from upstream only write new rows when rates
    actually change — `record_history` is the canonical writer."""
    init_schema(conn)
    # Lazy import to avoid module-level circular: history.py is imported
    # by loader.py via __init__.py, and loader is what we'd be calling.
    from .loader import load_rates  # noqa: PLC0415
    rates = load_rates()
    if not rates:
        return {"seeded": 0, "changed": 0, "unchanged": 0}
    items = [
        {
            "provider": r.provider,
            "model": r.model,
            "inputPricePerMToken": r.input_per_m,
            "outputPricePerMToken": r.output_per_m,
            "cacheReadPricePerMToken": r.cache_read_per_m,
            "cacheWritePricePerMToken": r.cache_write_per_m,
            "contextWindow": r.context_window,
        }
        for r in rates
    ]
    return record_history(conn, items)


# Re-import Any here — kept this module dependency-free at the top so
# typing imports stay scoped to the helper that uses them.
from typing import Any  # noqa: E402
