"""Pull current model rates from upstream and write the local cache.

Source of truth: LiteLLM's `model_prices_and_context_window.json`. It's
community-maintained, updated within days of vendor pricing changes,
covers Anthropic + OpenAI + Google + Bedrock + ~1000 other models, and
is freely accessible at the GitHub raw URL. The fetcher reads that JSON,
normalises each entry into our `ModelRate` shape, and writes the result
to `~/.mission-control/rates.cache.json`.

URL is overridable via the `LITELLM_PRICING_URL` env var (already in the
.env template) so a fork or a pinned tag can be used for reproducibility.

This module never raises — every failure path returns a tuple of
`(success: bool, error: Optional[str])`. The caller decides whether to
warn or retry; with bootstrap rates removed (the strict "no hardcoded
prices" contract), a missing cache + offline state surfaces as
`source: 'empty'` and cost = 0 until the next successful fetch.
Crashing the lifespan loop over a network blip would be worse than
serving 0 cost for one cycle.
"""
from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional
from urllib.error import URLError
from urllib.request import Request, urlopen

DEFAULT_URL = (
    "https://raw.githubusercontent.com/BerriAI/litellm/main/"
    "model_prices_and_context_window.json"
)

# `or` (not .get default) — empty MC_DATA_DIR= in .env should fall through.
CACHE_DIR = Path(os.environ.get("MC_DATA_DIR") or str(Path.home() / ".mission-control"))
CACHE_PATH = CACHE_DIR / "rates.cache.json"


def upstream_url() -> str:
    """Resolved upstream URL — env override wins."""
    return os.environ.get("LITELLM_PRICING_URL") or DEFAULT_URL


def fetch_and_cache(timeout_s: float = 8.0) -> tuple[bool, Optional[str]]:
    """Fetch the LiteLLM JSON, normalise to our schema, write the cache.

    Returns (ok, error). On success, `~/.mission-control/rates.cache.json`
    is updated; on failure, the cache is left untouched (so a previous
    fetch's data continues to serve)."""
    url = upstream_url()
    try:
        req = Request(url, headers={"Accept": "application/json"})
        with urlopen(req, timeout=timeout_s) as resp:
            payload = resp.read()
    except (URLError, TimeoutError, OSError) as e:
        return False, f"fetch failed: {e}"

    try:
        upstream = json.loads(payload)
    except json.JSONDecodeError as e:
        return False, f"upstream JSON parse failed: {e}"

    rates = _normalise_litellm(upstream)
    if not rates:
        return False, "upstream returned no recognisable model rows"

    out = {
        "schemaVersion": "1",
        "lastUpdated": datetime.now(timezone.utc).isoformat(),
        "source": url,
        "models": rates,
    }
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        with CACHE_PATH.open("w") as f:
            json.dump(out, f, indent=2)
    except OSError as e:
        return False, f"cache write failed: {e}"

    # Record any rate changes into the per-date history table. This is the
    # source of truth for cost computation — `compute_cost_at(on_date)`
    # resolves rates from this table, not from the JSON cache, so a future
    # vendor price change writes a NEW history row instead of silently
    # rewriting historical session costs. First sight of a model backdates
    # to 1970-01-01 so any pre-existing session finds a rate.
    try:
        from db import connect            # noqa: PLC0415
        from .history import record_history  # noqa: PLC0415
        conn = connect()
        try:
            record_history(conn, rates)
        finally:
            conn.close()
    except Exception:
        # Best-effort — never block the fetcher on a history write failure.
        # The next fetch will retry. Cost computations fall back to 0 for
        # uncovered dates, which the audit feed already surfaces.
        pass

    return True, None


def _normalise_litellm(payload: Any) -> list[dict[str, Any]]:
    """Map LiteLLM's per-model dict to our `ModelRate` JSON shape.

    LiteLLM keys are model ids (sometimes with `@provider` suffix), values
    are dicts with `input_cost_per_token`, `output_cost_per_token`,
    `cache_read_input_token_cost`, `cache_creation_input_token_cost`,
    `litellm_provider`, `max_input_tokens`. Their costs are per-token in
    dollars; we multiply by 1e6 to match our per-M-token convention.

    We only emit rows for providers we actively support (anthropic,
    openai, google_ai) — keeping the cache lean and avoiding noise from
    Bedrock / Cohere / etc that the dashboard doesn't ingest yet."""
    if not isinstance(payload, dict):
        return []
    SUPPORTED = {"anthropic", "openai", "google_ai_studio", "vertex_ai-anthropic_models"}
    out: list[dict[str, Any]] = []
    for model_id, spec in payload.items():
        if model_id == "sample_spec" or not isinstance(spec, dict):
            continue
        provider = spec.get("litellm_provider")
        if provider not in SUPPORTED:
            continue
        # Strip LiteLLM's `@provider` suffix on some keys (e.g. `claude-3-5-sonnet@anthropic`).
        clean_model = model_id.split("@")[0]
        # Provider mapping — LiteLLM's `google_ai_studio` is our `google_ai`;
        # vertex anthropic models still map to `anthropic` for our dashboard.
        norm_provider = (
            "anthropic" if provider == "vertex_ai-anthropic_models"
            else "google_ai" if provider == "google_ai_studio"
            else provider
        )
        try:
            row = {
                "provider": norm_provider,
                "model": clean_model,
                "inputPricePerMToken": _per_million(spec.get("input_cost_per_token")),
                "outputPricePerMToken": _per_million(spec.get("output_cost_per_token")),
                "cacheReadPricePerMToken": _per_million_optional(spec.get("cache_read_input_token_cost")),
                "cacheWritePricePerMToken": _per_million_optional(spec.get("cache_creation_input_token_cost")),
                "contextWindow": int(spec.get("max_input_tokens") or spec.get("max_tokens") or 0),
            }
        except (TypeError, ValueError):
            continue
        # Skip rows that lack a primary input rate — useless for cost calc.
        if row["inputPricePerMToken"] <= 0:
            continue
        out.append(row)
    return out


def _per_million(v: Any) -> float:
    if v is None:
        return 0.0
    try:
        return float(v) * 1_000_000
    except (TypeError, ValueError):
        return 0.0


def _per_million_optional(v: Any) -> Optional[float]:
    if v is None:
        return None
    try:
        return float(v) * 1_000_000
    except (TypeError, ValueError):
        return None


def cache_age_seconds() -> Optional[float]:
    """Seconds since the cache file was last written. None when no cache
    exists yet (caller should fetch immediately)."""
    if not CACHE_PATH.exists():
        return None
    try:
        mtime = CACHE_PATH.stat().st_mtime
    except OSError:
        return None
    return max(0.0, datetime.now(timezone.utc).timestamp() - mtime)
