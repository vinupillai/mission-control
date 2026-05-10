---
purpose: rate cards — sources, manual overrides, change log, what-if simulator
canonical_for: /rates page · pricing model · cost computation
loads_with: features/today-hub.md (what-if simulator surface) · architecture/database.md (rate_history table)
---

# Rates

The `/rates` surface owns every model rate card the dashboard knows
about. It's the only place rates are authored — every cost figure on
every screen flows through these tables via `RateHistoryCache.cost(...)`.
Zero hardcoded prices anywhere else.

Reachable from the sidebar System group (System → Rates) or the Cost
detail drill page.

## Anatomy

![&#x60;/rates&#x60; — full page with sources, current rates, manual overrides, change log](../_screenshots/rates/page-full.png)


```
┌──────────────────────────────────────────────────────────────────┐
│ Rates                                            [active runtime]│
│ Pricing source authoritative + manual override · 24h auto-refresh│
├──────────────────────────────────────────────────────────────────┤
│ Sources                                                          │
│   Upstream  litellm/model_prices.json                           │
│   Authoritative  vendor pricing pages (linked per provider)     │
│   Manual overrides  any row you've pinned via the UI            │
├──────────────────────────────────────────────────────────────────┤
│ Current rates                                                    │
│   Provider  Model         Input   Output  Cache R  Cache W  Win │
│   ─────────────────────────────────────────────────────────────  │
│   anthropic claude-opus-4-7   $5     $25    $0.50   $6.25   200K│
│   anthropic claude-sonnet…    …      …      …       …       …  │
├──────────────────────────────────────────────────────────────────┤
│ Change log (last 30 entries)                                     │
│   2026-05-09 · claude-opus-4-7 · input $15 → $5 · LiteLLM         │
│   2026-05-08 · …                                                 │
└──────────────────────────────────────────────────────────────────┘
```

## Sources

![Current Rates table — per-runtime scoped, source attribution per row](../_screenshots/rates/source-table.png)


Three layers, evaluated in priority order at lookup time:

1. **Manual overrides** (`rate_history` rows with `source='manual'`) —
   highest priority. You typed these in via the UI override flow because
   you trust the vendor's pricing page over LiteLLM's transcription.
   They survive cache refresh — `_rates_fetch_and_cache()` doesn't
   overwrite manual rows.

2. **Vendor pricing pages** (linked per provider on the Sources panel) —
   the canonical authority. Anthropic's pricing page, OpenAI's pricing
   page, etc. The *source of truth* if you spot a divergence — type the
   vendor's number into the manual override.

3. **LiteLLM upstream** (`scripts/runtimes/rates/_litellm_loader.py`)
   — the pulled cache. Refreshed every 24 h via the lifespan loop's
   `_rates_refresh_if_stale()`. Source for ~95% of model rates;
   community-curated, occasionally lags vendor pages.

The merge happens in `RateHistoryCache.cost(provider, model, on_date, …)`
which queries `rate_history` ordered by `effective_from DESC` and picks
the row whose `effective_from <= on_date`. Per-date lookups: a session
from April prices at April's rate, not today's.

## Per-runtime scope filter

The Current Rates table is scoped to the active runtime's provider —
Claude Code shows only Anthropic models. Once Codex support ships, that
workspace will scope to OpenAI models only; the workspace switcher
controls the scope and pools nothing across providers.

This separation matters because runtimes' cache concepts have different
cost shapes — Anthropic's explicit `cache_create + cache_read` split
versus the OpenAI-style implicit-cache single line item. Pooling them
would produce nonsense totals.

## Refresh cadence

- **Auto** — every 24 h via the lifespan loop. `_rates_refresh_if_stale()`
  checks the cache age; skips when fresh, fetches when stale or missing.
- **Manual** — `mc rates --refresh` or the Refresh button on `/rates`.
- **Force** — `mc rates --refresh --force` bypasses the freshness check.

The cache lives at `~/.mission-control/rates-cache.json` so a server
restart never re-fetches gratuitously.

## Manual override flow

![Manual-override sheet — new effective_from rate with optional sunset](../_screenshots/rates/manual-override-sheet.png)


When LiteLLM and the vendor disagree (or you negotiated an enterprise
rate), pin the vendor's number:

1. Click "Override" next to a row in Current Rates.
2. Enter the new input/output/cache-read/cache-write per-million rate.
3. Optionally set `effective_from` (defaults to today) so historical
   sessions keep pricing at the old rate, not the new one.
4. Submit → writes a `rate_history` row with `source='manual'`.

The Change Log surfaces every override + every LiteLLM-driven rate
change so you can audit what happened when.

## Change log

![Change log — every effective_from rate change, who set it, when](../_screenshots/rates/change-log.png)


Append-only `rate_history` table. Every new rate (LiteLLM refresh,
manual override, or seed) gets a row with `(provider, model,
effective_from, source, input_per_m, output_per_m, cache_read_per_m,
cache_write_per_m, context_window)`. The Change Log panel renders the
last 30 entries with source attribution and inline diff vs the
previous row for the same (provider, model).

## What-if simulator

![What-if simulator — re-price today on a different model in seconds](../_screenshots/rates/what-if-simulator.png)


Folded into the Today hub's cost tile (click to expand). Lets you
re-price your day on a different model:

> *"If I'd used Sonnet today instead of Opus, today would have cost..."*

Powered by the same `RateHistoryCache.cost(...)` lookup the model-fit
card uses. Caveats are identical (token mix held constant; cache reuse
held constant; number of turns held constant — see
[Model fit](model-fit.md) for the full disclaimer).

## CLI

```bash
mc rates                         # current source, cache age, upstream
mc rates --refresh               # trigger a refresh
mc rates --refresh --force       # bypass freshness check

mc rates set --provider anthropic \
             --model claude-opus-4-7 \
             --input 5 --output 25 \
             --cache-read 0.5 --cache-write 6.25 \
             --effective-from 2026-05-09     # manual override

mc rates unset --provider anthropic --model claude-opus-4-7
```

## Endpoints (runtime-agnostic)

| Endpoint | Purpose |
|---|---|
| `GET  /api/rates` | Cache age, source, upstream URL, last refresh |
| `GET  /api/rates/models?provider=…` | Models for a provider |
| `GET  /api/rates/history?provider=…&model=…` | Change log for a (provider, model) |
| `POST /api/rates/refresh` | Trigger refresh (`?force=true` to bypass freshness) |
| `POST /api/rates/manual` | Insert a manual override row |
| `POST /api/rates/manual/clear` | Remove a manual override (revert to LiteLLM) |
