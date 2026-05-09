"""Per-runtime pricing rate cards.

Source of truth: LiteLLM's `model_prices_and_context_window.json`,
fetched on a 24-hour cadence into `~/.mission-control/rates.cache.json`.
No prices are hardcoded anywhere in the repo — if the cache is missing
and the network is unreachable, costs render 0 with a "rates unavailable"
flag rather than a silent best-effort fallback.

Two layers:

  1. Fetched cache (`rates.cache.json`) — populated by `fetcher.py`,
     read by `loader.py` for the in-memory snapshot the dashboard's
     "current rates" surfaces (manifest model lists, /api/rates).

  2. Per-date history (`rate_history` table, written by `history.py`)
     — every successful fetch diffs against the previous snapshot and
     appends a new row when rates change. Cost computation for an
     ingested session resolves the rate that was in effect ON THAT
     SESSION'S DATE, not today's rate. A future vendor price change
     writes a new history row with `effective_from=today`; sessions
     consumed before that day keep the rate they were charged at.

Override paths use environment variables — still no hardcoded values:

  * `ANTHROPIC_API_KEY`   → enables `/v1/models` refresh of model ids
  * `OPENAI_API_KEY`      → same for OpenAI model list
  * `LITELLM_PRICING_URL` → override the upstream LiteLLM JSON when the
                            user runs Discovery → "Refresh rates"

Both keys live in `.env` at the repo root; python-dotenv loads them at
server boot. See `.env.example` for the template.
"""
from .loader import (
    cache_source,
    compute_cost,
    find_rate,
    load_rates,
    ModelRate,
    rates_for_provider,
    reset_cache,
)
from .fetcher import (
    cache_age_seconds,
    fetch_and_cache,
    upstream_url,
    CACHE_PATH,
)
from .history import (
    HistoricalRate,
    RateHistoryCache,
    compute_cost_at,
    find_rate_at,
    init_schema as init_history_schema,
    record_history,
    seed_from_loader as seed_rate_history_from_loader,
)

__all__ = [
    "cache_age_seconds",
    "cache_source",
    "compute_cost",
    "compute_cost_at",
    "fetch_and_cache",
    "find_rate",
    "find_rate_at",
    "HistoricalRate",
    "init_history_schema",
    "load_rates",
    "ModelRate",
    "RateHistoryCache",
    "rates_for_provider",
    "record_history",
    "reset_cache",
    "seed_rate_history_from_loader",
    "upstream_url",
    "CACHE_PATH",
]
