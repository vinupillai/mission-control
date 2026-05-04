"""Rate-card loader + cost calculator.

Two-tier read path — never serves hardcoded rates as the primary source:

  1. ~/.mission-control/rates.cache.json   (fetched from upstream)
       Refreshed on a 24h interval via the lifespan loop, or on demand
       via POST /api/rates/refresh. This is the canonical source — what
       adapters actually read 99% of the time.

  2. scripts/runtimes/rates/bootstrap.json (shipped fallback)
       Used only on first run before the fetcher has populated the
       cache, and as a safety net when the network is unreachable. Hand-
       maintained, intentionally minimal — just enough to keep the
       dashboard cost-aware while the fetcher figures itself out.

The bootstrap is NOT the source of truth — it's a "what to use if the
internet is down" fallback. Stale bootstrap values trigger a Discovery
warning telling the user the cache hasn't refreshed.

Adapters call `compute_cost(provider, model, …)` and never see the
table. Per-vendor model-name normalisation (Claude Code's `[1m]`
suffix, Anthropic's `-YYYYMMDD` date stamps) lives in `find_rate()`.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

# Shipped fallback (bootstrap only). Lives next to this module so packaging
# carries it along.
BOOTSTRAP_PATH = Path(__file__).resolve().parent / "bootstrap.json"

# Fetched cache — written by `runtimes.rates.fetcher`. Imported lazily to
# avoid a circular dep when fetcher imports from this module.
def _cache_path() -> Path:
    from .fetcher import CACHE_PATH  # noqa: PLC0415  (intentional lazy import)
    return CACHE_PATH


@dataclass(frozen=True)
class ModelRate:
    """One row of the rate table — the fields adapters use to compute cost.
    Mirrors the JSON schema exactly so a JSON refresh from upstream
    (LiteLLM, vendor scrape) drops in without conversion."""
    provider: str
    model: str
    input_per_m: float
    output_per_m: float
    cache_read_per_m: Optional[float]
    cache_write_per_m: Optional[float]
    context_window: int


_in_memory: Optional[list[ModelRate]] = None
_in_memory_source: Optional[str] = None  # 'cache' | 'bootstrap' | 'empty'


def load_rates() -> list[ModelRate]:
    """Resolve and cache the rate table in memory.

    Read order:
      1. `~/.mission-control/rates.cache.json` (fetched, primary)
      2. `runtimes/rates/bootstrap.json`       (shipped fallback)
      3. `[]`                                   (no data — every cost = 0)

    The lifespan loop kicks `fetcher.fetch_and_cache()` on a 24-hour
    interval, so under normal operation the cache is always populated
    and (1) wins. (2) only kicks in on first run before the first
    successful fetch, or when the user is offline."""
    global _in_memory, _in_memory_source
    if _in_memory is not None:
        return _in_memory
    cache_path = _cache_path()
    rates, source = _try_path(cache_path) or _try_path(BOOTSTRAP_PATH) or ([], "empty")
    _in_memory = rates
    _in_memory_source = source
    return _in_memory


def reset_cache() -> None:
    """Clear the in-memory cache so the next `load_rates()` re-reads
    from disk. Called by the fetcher after a successful refresh so
    adapters pick up the new data without restarting the server."""
    global _in_memory, _in_memory_source
    _in_memory = None
    _in_memory_source = None


def cache_source() -> Optional[str]:
    """Where the currently-loaded rates came from — 'cache', 'bootstrap',
    or 'empty'. Surfaced in /api/health so Discovery can warn when the
    fetcher hasn't populated the cache yet."""
    if _in_memory is None:
        load_rates()
    return _in_memory_source


def _try_path(path: Path) -> Optional[tuple[list[ModelRate], str]]:
    """Read one rate JSON file, normalise. Returns None when the file is
    missing/malformed — caller falls through to the next tier."""
    if not path.exists():
        return None
    try:
        with path.open() as f:
            data = json.load(f)
    except (OSError, json.JSONDecodeError):
        return None
    items = data.get("models") if isinstance(data, dict) else None
    if not isinstance(items, list):
        return None
    rates: list[ModelRate] = []
    for it in items:
        if not isinstance(it, dict):
            continue
        try:
            rates.append(ModelRate(
                provider=str(it.get("provider") or ""),
                model=str(it.get("model") or ""),
                input_per_m=float(it.get("inputPricePerMToken") or 0.0),
                output_per_m=float(it.get("outputPricePerMToken") or 0.0),
                cache_read_per_m=(
                    float(it["cacheReadPricePerMToken"])
                    if it.get("cacheReadPricePerMToken") is not None
                    else None
                ),
                cache_write_per_m=(
                    float(it["cacheWritePricePerMToken"])
                    if it.get("cacheWritePricePerMToken") is not None
                    else None
                ),
                context_window=int(it.get("contextWindow") or 0),
            ))
        except (TypeError, ValueError):
            continue
    if not rates:
        return None
    source = "cache" if path == _cache_path() else "bootstrap"
    return rates, source


def rates_for_provider(provider: str) -> list[ModelRate]:
    """Return all rate rows under a provider — used by the runtime manifest
    to publish a model list the UI can populate dropdowns from. No rate
    record means an empty list, never a hardcoded fallback."""
    if not provider:
        return []
    p = provider.lower()
    return [r for r in load_rates() if r.provider == p]


def find_rate(provider: str, model: str) -> Optional[ModelRate]:
    """Look up a rate row by (provider, model). Tolerates Claude Code's
    `[1m]` extended-context suffix (Anthropic doesn't price the 1M tier
    differently — same per-token cost) and Anthropic's `-YYYYMMDD` date
    stamps (bundled rate JSON only carries the canonical name).

    Returns None when the model isn't in the table — caller should fall
    back to cost=0 + log, never silently use a default rate."""
    if not provider or not model:
        return None
    rates = load_rates()
    p = provider.lower()
    # Pass 1 — exact match.
    for r in rates:
        if r.provider == p and r.model == model:
            return r
    # Pass 2 — strip Anthropic-style `[1m]` suffix.
    stripped = model.split("[")[0]
    if stripped != model:
        for r in rates:
            if r.provider == p and r.model == stripped:
                return r
    # Pass 3 — strip trailing `-YYYYMMDD` date suffix (Sift's heuristic).
    import re
    no_date = re.sub(r"-\d{8}$", "", stripped)
    if no_date != stripped:
        for r in rates:
            if r.provider == p and r.model == no_date:
                return r
    return None


def compute_cost(
    provider: str,
    model: str,
    input_tokens: int,
    output_tokens: int,
    cache_read_tokens: int = 0,
    cache_create_tokens: int = 0,
) -> float:
    """Compute USD cost from token mix. Returns 0.0 when the model isn't
    in the rate table — the audit feed surfaces no-cost rows so the user
    can spot models that need their rate sheet updated. Anthropic's
    `input_tokens` field excludes cache-read and cache-creation; we
    multiply each bucket against its dedicated rate."""
    rate = find_rate(provider, model)
    if rate is None:
        return 0.0
    cache_read_per_m = rate.cache_read_per_m if rate.cache_read_per_m is not None else 0.0
    cache_write_per_m = rate.cache_write_per_m if rate.cache_write_per_m is not None else 0.0
    return (
        input_tokens * rate.input_per_m / 1_000_000
        + output_tokens * rate.output_per_m / 1_000_000
        + cache_read_tokens * cache_read_per_m / 1_000_000
        + cache_create_tokens * cache_write_per_m / 1_000_000
    )
