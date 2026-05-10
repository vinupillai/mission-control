---
purpose: every HTTP endpoint, namespace, mandatory runtime parameter, response shape
canonical_for: API integration
loads_with: 11-database-schema.md (response columns) · 15-multi-runtime-seam.md (runtime param contract)
---

# API reference

Bind: `127.0.0.1:8765`. No auth. CORS allows `127.0.0.1:5173` (Vite dev) and `127.0.0.1:4173` (Vite preview).

**`runtime` is a mandatory query parameter on every data-reading endpoint** (missing → 422). The agnostic endpoints listed at the bottom don't take it.

## Health & system

| Endpoint | Purpose | Runtime |
|---|---|---|
| `GET /api/health` | Server liveness, last-sync metadata, sessions/tool-calls counts | agnostic |
| `GET /api/rates` | Rate-card cache status (last refresh, freshness, source) | agnostic |
| `POST /api/rates/refresh?force=true` | Refresh model-rate card from upstream | agnostic |

## Runtime registry & lifecycle

| Endpoint | Purpose | Runtime |
|---|---|---|
| `GET /api/runtimes` | Every runtime: detect state, lifecycle status, version, capabilities, ingesting | agnostic |
| `GET /api/runtime/manifest?id=<rt>` | Full manifest — vocab, substrate, action paths, capabilities, models, primitives | path param |
| `GET /api/runtimes/{id}/preview` | Pre-ingest substrate stat sweep | path param |
| `POST /api/runtimes/{id}/lifecycle?action=add\|activate\|deactivate` | State transitions | path param |
| `DELETE /api/runtimes/{id}/data` | Wipe + return to discovered | path param |

→ `13-runtime-lifecycle.md`.

## Sync

| Endpoint | Purpose | Runtime |
|---|---|---|
| `POST /api/sync` | Trigger ingest pass (`force=true` and `runtime=<id>` optional) | agnostic |

## Summary & usage

| Endpoint | Purpose | Range param |
|---|---|---|
| `GET /api/summary` | KPI tile values for one range | `today / 7d / 30d / all` |
| `GET /api/usage/tokens` | Daily token rollup | yes |
| `GET /api/usage/heatmap` | 30/60/90d activity heatmap cells | days param |
| `GET /api/usage/baseline` | Weekday baseline ratio | (range fixed at 30d) |
| `GET /api/usage/cumulative` | Cumulative-month gauge data | (today) |

## Sessions

| Endpoint | Purpose |
|---|---|
| `GET /api/sessions?range=&limit=&sort=&project=&model=&q=` | Filtered session list with summary aggregates |
| `GET /api/sessions/facets?range=` | Distinct projects + models for filter dropdowns |
| `GET /api/sessions/by-project?range=&limit=` | Sessions grouped by project |
| `GET /api/sessions/{id}` | Per-session drill — metadata, per-tool breakdown, daily rollup |
| `GET /api/sessions/{id}/errors` | Errored tool calls for one session |
| `GET /api/sessions/{id}/replay?max_events=` | Time-travel events + context-fill (`max_events`: 1–20000, default 3000; UI exposes a 3k/5k/10k/20k picker) |
| `GET /api/sessions/{id}/composition` | Lightweight role-event composition (counts + first-appearance order + total_events + truncated). ~250 bytes regardless of session size; powers `/session/{id}` row-2 highlight and BucketDrillSheet's lazy glimpse. |
| `GET /api/sessions/live` | In-flight sessions for the cockpit |

## Activity

| Endpoint | Purpose |
|---|---|
| `GET /api/activity/timeline?granularity=&buckets=&bucket_seconds=&start_iso=&session_id=` | N-bucket strip |
| `GET /api/activity/bucket?ts=&granularity=&bucket_seconds=&session_id=` | Drill into a single bucket. Each session row carries lifetime totals (`total_tokens`, `cost_usd`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_create_tokens`) so the BucketDrillSheet can render token-composition glimpses without per-row fetches. |
| `GET /api/activity/hour-of-day?days=` | Hour buckets across N days |
| `GET /api/activity/hour-detail?hour=&days=` | Single-hour drill (per-day, weekday, top tools, top sessions) |
| `GET /api/activity/hour-matrix?days=` | Weekday × hour heatmap matrix |

## Live cockpit

| Endpoint | Purpose |
|---|---|
| `GET /api/now-pulse?session_id=&model=` | 60-s window of tool firings, error rate, p95 |
| `GET /api/personal-envelope?range=&model=` | P10/P50/P90 efficiency band over range |
| `GET /api/cockpit-baseline?range=&model=` | Personal degradation baseline |
| `GET /api/live-session/{id}/rolling?window=&min_window=&step=&baseline_range=` | Rolling efficiency curve |

## Cache & context

| Endpoint | Purpose |
|---|---|
| `GET /api/cache/insights?range=` | Hit rate, amortization, by-model, breakpoint advisor |
| `GET /api/cache/insights/latest` | Most recent stored cache-insights run |
| `POST /api/cache/insights/estimate` | Per-session cost estimate before a `generate` call |
| `GET /api/cache/insights/in-flight` | Whether a cache-insights generation is currently running |
| `POST /api/cache/insights/generate` | Kick off a fresh cache-insights pass |
| `GET /api/context/health?range=` | Excursion attribution, composition stream, side-channel costs |
| `GET /api/context/decay?range=&bucket_size=` | Decay-by-fill curve |
| `GET /api/context/degradation?range=&project=` | System-side decay + tool-cocktail coefficients |
| `GET /api/instruction-decay/latest` | Most recent instruction-decay run |
| `POST /api/instruction-decay/estimate` | Cost estimate for a fresh instruction-decay pass |
| `POST /api/instruction-decay/analyze` | One-session instruction-decay analysis |
| `POST /api/instruction-decay/sweep` | Multi-session instruction-decay sweep |

## Projects & tools

| Endpoint | Purpose |
|---|---|
| `GET /api/projects/{slug}?range=` | Per-project drill |
| `GET /api/tools/by-count?range=&limit=` | Tool ranking |
| `GET /api/tools/{tool_name}` | Per-tool drill (totals, p50/p95/p99, recent errors) |

## Harness hub

| Endpoint | Purpose |
|---|---|
| `GET /api/harness/skills?range=` | Skill autonomy ladder + idle-skill detection |
| `GET /api/harness/skill-recommendations?range=` | Promotion candidates surfaced from session telemetry |
| `GET /api/harness/mcp?range=` | MCP-server fleet — latency violins, percentiles, idle-server insights |
| `GET /api/harness/subagents?range=&limit=` | Sub-agent dispatch pairs (project × agent-type), counts, durations |
| `GET /api/harness/charter` | Charter doctrine matrix |
| `GET /api/harness/charter/cell?component=&lens=&axis_val=` | Single matrix cell drill |
| `GET /api/harness/charter/cell/{component}/{lens}` | Deeper cell drill |
| `GET /api/harness/detectors` | Detector accuracy snapshot |
| `GET /api/harness/practice` | Personal harness-engineering scoreboard (runtime-agnostic — reads `~/dna/`) |

The Permissions, Graph, Experiments, and Cohorts endpoints were retired today (`/api/harness/permissions`, `/api/harness/graph`, `/api/harness/experiments`, `/api/harness/cohorts/preview`) — the surfaces they powered no longer exist.

## Library hub

| Endpoint | Purpose |
|---|---|
| `GET /api/library/outcomes?range=` | Closing-loop receipts — per-install pre/post detector signal over a 14-day window. Joins `actions_log` × `detected_patterns`. |
| `GET /api/patterns/intelligence?range=` | Forensic case files |
| `POST /api/patterns/intelligence/refresh` | Invalidate the 5-min server cache |

The older `/api/library/catalogue` (fictional `_TECHNIQUE_SPECS`), `/api/library/learnings`, `/api/library/notes` (`_NOTES_SPECS`), and `POST /api/library/promote/{id}` endpoints were retired with the Catalogue / Aggregates / Field notes / Cohorts tabs.

## Closing-loop actions

| Endpoint | Purpose | Runtime |
|---|---|---|
| `POST /api/actions/create-skill` | Apply a skill | agnostic (runtime carried in payload) |
| `POST /api/actions/add-hook` | Apply a hook | agnostic |
| `POST /api/actions/create-agent` | Apply an agent | agnostic |
| `POST /api/actions/create-command` | Apply a slash command | agnostic |
| `POST /api/actions/enrich-memory` | Append a memory entry | agnostic |
| `POST /api/actions/append-claude-md` | Append to the active runtime's memory file (CLAUDE.md today; future runtimes resolve their own memory file via `manifest.vocab.memory_file`) | agnostic |
| `POST /api/actions/uninstall` | Reverse a previously applied action | agnostic |
| `GET /api/actions/log?limit=` | Audit log | (runtime filter applied via query) |

## Engineer 360° reports

All endpoints take `runtime`. → `engineer-360.md`.

| Endpoint | Purpose |
|---|---|
| `GET /api/engineer-360/dependencies` | Which optional provider SDK the active runtime needs + whether it's installed |
| `POST /api/engineer-360/install-sdk` | One-click `pip install` for the missing SDK; returns log + fresh dependency check |
| `GET /api/engineer-360/status` | Recent reports for the sidebar dot + in-progress strip (pending count, unviewed-ready count) |
| `POST /api/engineer-360/estimate` | Per-preset cost estimate for a `{period_start, period_end}` window — no LLM spawn |
| `POST /api/engineer-360/generate` | Kick off async generation. Returns `report_id` immediately; refuses with `400 sdk_missing` when the SDK is missing |
| `GET /api/engineer-360/reports/{id}` | Full report — status, stage, stage_progress, aggregates, rich_report payload |
| `POST /api/engineer-360/reports/{id}/viewed` | Clear the sidebar notification dot |
| `POST /api/engineer-360/reports/{id}/cancel` | Stop an in-progress retry — flips status to `failed/cancelled` so the pipeline bails at the next stage checkpoint |
| `DELETE /api/engineer-360/reports/{id}` | Remove a report row |

## Top-of-page

| Endpoint | Purpose |
|---|---|
| `GET /api/attention` | Attention banner — anomaly callouts |

## Live updates (SSE)

| Endpoint | Purpose | Runtime |
|---|---|---|
| `GET /api/events/stream?runtime=<id>` | Server-Sent Events stream of typed payloads. After every JSONL sync pass, the server publishes ~22 distinct event types per runtime (`live-sessions`, `summary` × range, `session-replay` per live id, etc.). The browser patches React Query's cache via `setQueryData`. → [architecture/event-stream.md](../architecture/event-stream.md) | runtime via query (mandatory) |

## Rates

| Endpoint | Purpose | Runtime |
|---|---|---|
| `GET  /api/rates` | Cache age, source, upstream URL, last refresh | agnostic |
| `GET  /api/rates/models?provider=…` | Models for a provider | agnostic |
| `GET  /api/rates/history?provider=…&model=…` | Change log for one (provider, model) | agnostic |
| `POST /api/rates/refresh` | Trigger refresh (`?force=true` to bypass freshness) | agnostic |
| `POST /api/rates/manual` | Pin a manual override row (highest priority) | agnostic |
| `POST /api/rates/manual/clear` | Remove a manual override (revert to LiteLLM) | agnostic |

→ [features/rates.md](../features/rates.md) for sources, override flow, and the what-if simulator that consumes these rates.

## OTLP ingest

The OTLP fast path (`POST /v1/logs`, `POST /v1/metrics`) is referenced in the architecture overview and the SystemPage data-sources card, but no handlers are presently registered in `scripts/server.py` and there is no `setup_otel.py`. Treat OTLP as a documented design surface that is not currently wired — Live and Today derive from the JSONL sync loop. → `51-otel-ingest.md` for the original contract.

## Runtime-agnostic endpoints (no `runtime` parameter)

The complete agnostic list — every other endpoint requires `runtime`:

```
/api/health
/api/rates  /api/rates/refresh
/api/runtimes  /api/runtime/manifest
/api/runtimes/{id}/preview  /api/runtimes/{id}/lifecycle  /api/runtimes/{id}/data
/api/sync
/api/decisions/pending  /api/decisions/{id}
/api/actions/*  (POST endpoints; runtime carried in body)
/api/harness/practice
/api/patterns/intelligence/refresh
```

Frontend whitelist: `RUNTIME_AGNOSTIC_PREFIXES` in `ui/src/lib/api.ts`.

## Response shapes

Every response is JSON with `Content-Type: application/json`. List endpoints carry `items: T[]`; non-list endpoints return the resource at the root. Errors are `{detail: string | array}` with appropriate HTTP status:

- `400` — invalid parameter (e.g. malformed `ts`)
- `404` — resource not found (often runtime-scoped: a session id from another runtime)
- `409` — conflict (e.g. lifecycle Add when already added)
- `422` — missing or malformed query parameter (most commonly missing `runtime`)

## Polling cadences

The frontend `useRuntimeQuery` enforces per-surface cadences. → `30-visualizations.md` for the table.

## Curl snippets

```bash
# Health
curl -s 'http://127.0.0.1:8765/api/health'

# Today summary for Claude
curl -s 'http://127.0.0.1:8765/api/summary?range=today&runtime=claude_code' | jq .

# Lifecycle: deactivate the active runtime (replace `claude_code` with any registered id)
curl -s -X POST 'http://127.0.0.1:8765/api/runtimes/claude_code/lifecycle?action=deactivate'

# Force-rescan only Claude Code
curl -s -X POST 'http://127.0.0.1:8765/api/sync?force=true&runtime=claude_code'

# Per-runtime preview before Add
curl -s 'http://127.0.0.1:8765/api/runtimes/claude_code/preview' | jq .
```
