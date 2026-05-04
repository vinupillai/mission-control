"""Per-runtime pricing rate cards.

Two layers:

  1. Bundled JSON  (rates.json)
        Multi-provider rate table — schemaVersion + lastUpdated header,
        one entry per (provider, model). Adopted verbatim from
        sift/packages/core/src/providers/pricing.json so both projects
        stay aligned. Manually edited when vendors rotate prices.

  2. Lookup module (loader.py)
        Reads the JSON once, caches in memory, exposes `find_rate()` and
        `compute_cost()`. Each runtime adapter calls `compute_cost()`
        through the shared loader — no adapter ever reads the JSON
        directly, no caller outside the adapter sees a model name.

Future enrichment paths use environment variables — never hardcoded:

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

__all__ = [
    "cache_age_seconds",
    "cache_source",
    "compute_cost",
    "fetch_and_cache",
    "find_rate",
    "load_rates",
    "ModelRate",
    "rates_for_provider",
    "reset_cache",
    "upstream_url",
    "CACHE_PATH",
]
