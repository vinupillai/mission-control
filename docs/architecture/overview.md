---
purpose: system shape — how Mission Control's processes, storage, and data flow fit together
canonical_for: high-level architecture
loads_with: database.md (tables) · ingest-pipeline.md (data flow detail) · multi-runtime-seam.md (cross-runtime invariants)
---

# Architecture

Two-process system. Single laptop. Single SQLite file. No cloud, no auth, no network egress.

## System diagram

```
                         ~/.claude/projects/<hash>/<sid>.jsonl
                         (Codex's ~/.codex/sessions/ lands here once support ships)
                                       │
                                       │ (every 10 s ingest)
                                       ▼
   ┌──────────────────────────────────────────────────────┐
   │  scripts/server.py — FastAPI on 127.0.0.1:8765       │
   │  (loaded by launchd: com.missioncontrol.server)      │
   │                                                      │
   │   /api/* (~80 endpoints)                             │
   │   /api/events/stream  (SSE)                          │
   │   ui/dist (static files)                             │
   │                                                      │
   │   3 lifespan loops:                                  │
   │     • JSONL sync         every 10 s (MC_SYNC_INTERVAL)│
   │     • Live session watcher     every 5 s             │
   │     • Rates refresh        every 24 h                │
   │                                                      │
   │   After every sync pass:                             │
   │     EventBroker.publish(runtime, event)              │
   │     → SSE-subscribed browsers patch React Query cache│
   │                                                      │
   │   adapter calls into runtimes.{REGISTRY}             │
   └──────────────────────┬───────────────────────────────┘
                          │
                          ▼
   ┌──────────────────────────────────────────────────────┐
   │  ~/.mission-control/mission-control.db               │
   │  SQLite, WAL mode, raw SQL only (no ORM)             │
   │                                                      │
   │   sessions  tool_calls  session_token_deltas         │
   │   token_usage  sync_state  actions_log               │
   │   runtime_lifecycle  rate_history                    │
   └──────────────────────────────────────────────────────┘

                                       ▲
                                       │  REST + SSE
                                       │
   ┌──────────────────────────────────────────────────────┐
   │  ui/ (React + Vite + TanStack Router + React Query)  │
   │                                                      │
   │   <EventStreamGateway/> — one EventSource per tab    │
   │     onmessage → setQueryData([keyparts, runtime], …) │
   │                                                      │
   │   workspace switcher (per-runtime cache lanes)       │
   │   five hubs + tabs                                   │
   │   ⌘K command palette                                 │
   │   drill sheets                                       │
   └──────────────────────────────────────────────────────┘
```

![App shell — sidebar in expanded state with workspace switcher visible](../_screenshots/architecture/sidebar-shell.png)

![Workspace switcher — dropdown open showing per-runtime entries](../_screenshots/architecture/workspace-switcher.png)

![⌘K command palette — open with search results](../_screenshots/architecture/command-palette.png)

## Single process

`server.py` is the entire backend. Read-only with respect to runtime
substrates — owns the dashboard's HTTP surface and runs the JSONL
sync loop, the notifier outbound loop, and the live-session watcher.
Loaded by launchd as `com.missioncontrol.server` (`RunAtLoad=true`,
`KeepAlive=true`) so it auto-starts at login and respawns on crash.

## Data flow

### Sources

1. **Session log files** on disk:
   - Claude Code: `~/.claude/projects/<hash>/<sid>.jsonl` (one file per session).
   - Codex *(planned)*: `~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl` once Codex support ships.

2. **OTLP push** (reserved) — a real-time tool-event stream from Claude Code to `/v1/logs` and `/v1/metrics`. Documented in `otel-ingest.md` but not currently wired in `scripts/server.py`.

### Ingest

The 120-s lifespan loop walks every active runtime's adapter and calls `adapter.ingest(conn, force=False)`. Each adapter:

1. Walks its session log directory.
2. Skip-if-unchanged: stat each file, compare against `sync_state.(file_mtime, file_size)`.
3. For changed files: parse → in-memory `RolloutAggregate` / `SessionAggregate` → write rows to `sessions`, `tool_calls`, `session_token_deltas`.
4. Update `sync_state` with the new `(mtime, size)`.

Only runtimes with `lifecycle_status='active'` participate. A runtime in `inactive`, `discovered`, or `not_detected` is skipped silently. → `runtime-lifecycle.md`.

`force=True` (the per-runtime Rescan button) clears that runtime's `sync_state` rows first, then re-parses every file end-to-end.

### Reads

Every UI panel issues HTTP requests to `/api/*` endpoints. Each endpoint:

- Is **runtime-scoped** (the active runtime is a mandatory query parameter).
- Joins `sessions` whenever it touches `tool_calls` or `session_token_deltas` (those tables don't carry runtime — the FK inherits it).
- Returns runtime-isolated numbers: switching workspaces never bleeds one runtime's data into another's view (Claude Code today; Codex once it ships).

The runtime-agnostic endpoints (health, runtimes registry, runtime manifest, sync trigger, decisions, actions) are explicitly enumerated in [`multi-runtime-seam.md`](multi-runtime-seam.md).

## Storage

| File | Format | Purpose |
|---|---|---|
| `~/.mission-control/mission-control.db` | SQLite (WAL mode) | Sessions, tool calls, deltas, lifecycle, audit log |
| `~/.mission-control/rates-cache.json` | JSON | Per-vendor model rate cards; refreshed every 24 h |
| `/tmp/mission-control-server.{log,err}` | Plain text | launchd-captured stdout / stderr from the server |

WAL mode lets readers proceed without blocking writers — important because the FastAPI handlers may be reading mid-ingest.

Schema details: [`database.md`](database.md).

## Runtime adapter pattern

Each AI coding runtime is implemented as one self-contained file under `scripts/runtimes/`. The contract (`base.py:RuntimeAdapter`) requires:

| Method | Purpose |
|---|---|
| `id` (property) | Stable id persisted in `sessions.runtime` (e.g. `"claude_code"`; future runtimes such as `"codex"` slot in the same way). |
| `label` (property) | Human-readable name shown in the workspace switcher. |
| `detect()` | Cheap probe: returns `(present, version, last_activity_iso)`. |
| `capabilities(version)` | Set of capability strings the runtime supports at this version. |
| `manifest()` | The single seam: vocab, substrate paths, action paths, models, primitives. |
| `peek_substrate()` | Pre-ingest substrate stat — drives the Discovery card preview. |
| `ingest(conn, force)` | Walk the substrate, parse logs, write rows. |
| `parse_replay(path)` | Concept-shaped: returns the universal `{events, context_fill, truncated}` for the Replay page. |
| `compute_cost(model, …)` | Provider-aware cost calc; routes through `runtimes/rates.py`. |
| `compute_cache_summary(totals, rates)` | Cache-leak summary; concept-shaped. Default = Anthropic style. |
| `compute_amortization_summary(totals, rates)` | Cache-payback ratio; returns `None` for runtimes without separate cache_create cost. |

Full contract + how to add a new runtime: [`runtime-adapter.md`](runtime-adapter.md).

## The manifest seam

The manifest is the single contract between an adapter and the rest of the system. Served at `GET /api/runtime/manifest?id=<id>`. Carries:

- **`vocab`** — every brand/vendor/file/command label that varies per runtime (`runtime_brand`, `agent_pronoun`, `vendor_name`, `dispatcher_cli`, `memory_file`, `settings_file`, `cache_vendor_label`, `rates_attribution`, `reset_command`, …).
- **`substrate`** — `home`, `session_log_glob`, `settings_path`, `allowed_write_roots`.
- **`action_paths`** — per `action_kind` (skill / hook / agent / command / memory), the resolved write-path template. `null` means the action doesn't apply to this runtime; UI hides the install affordance.
- **`capabilities`** — granular concept flags. Tabs and components gate on these.
- **`models`** — the runtime's model list with rates from the cache.
- **`primitives`** — filtered/path-resolved YAML primitives.

UI components read every label / path / gating off the manifest. **No component is allowed to inspect runtime ids directly.** A grep-gate in the test harness enforces this.

## Lifespan loops

Three loops run concurrently in the FastAPI app's lifespan context (declared in `server.py:lifespan`):

| Loop | Cadence | Purpose |
|---|---|---|
| JSONL sync | 10 s (override `MC_SYNC_INTERVAL`) | Ingest pass over every active runtime; publishes SSE events to subscribed browsers afterwards |
| Live session watcher | 5 s | Tail-scan in-flight session JSONLs to populate `peek_session_state` for the Now Pulse |
| Rates refresh | 24 h | Pull LiteLLM upstream into `~/.mission-control/rates-cache.json`; skips when fresh |

Each loop uses `asyncio.to_thread` so a blocking call doesn't stall the event loop.

Plus a startup eager-pass: `_sync_once(only=None, force=False)` runs once at startup so the first request returns real data without waiting for the first sync tick.

After every JSONL sync pass, `_publish_post_sync_payloads(runtime)` computes a small set of per-surface payloads and emits them via the in-memory `EventBroker` to every subscribed browser. See [event-stream.md](event-stream.md) for the full pipeline.

## Capability gating

Five-layer protection so a tab that requires a capability the runtime doesn't have stays hidden:

1. **`lib/routes.ts`** — every tab declares `requires: RuntimeCapability[]`.
2. **`tabsByHub` filter** — the hub component filters tabs against `manifest.capabilities` before rendering the tab list.
3. **Sidebar nav** — same filter applied to the side menu.
4. **Command palette (⌘K)** — same filter.
5. **Route component redirect** — the route component itself redirects to its hub when the capability is absent (deep-link protection).

If you find yourself writing `if (runtime === '<some_id>')` in a component, you're doing it wrong — switch to a capability flag. → `multi-runtime-seam.md`.

## Polling cadence per surface

Hot surfaces (Live, Now Pulse) refresh at 5–8 s. Warm surfaces (KPIs, sessions list, summary) at 10–15 s. Cold surfaces (heatmap, patterns) at 30–60 s. All polling pauses on tab blur (TanStack Query default).

The runtime registry (`useRuntimes`) polls at 5 s — fast enough to catch the typical 3–8-s `ingesting` flag flip.

## File layout

```
mission-control/
├── scripts/
│   ├── server.py          # FastAPI + lifespan loops
│   ├── db.py              # schema + transaction helper
│   ├── sync_sessions.py   # Claude Code JSONL ingest helper
│   ├── runtimes/
│   │   ├── base.py        # RuntimeAdapter contract
│   │   ├── manifest.py    # the seam
│   │   ├── registry.py    # process-wide registry
│   │   ├── claude_code.py
│   │   ├── codex.py       # scaffolded; full Codex adapter is a planned wave
│   │   └── rates.py       # rate-card cache + cost calc
│   ├── intelligence.py    # patterns intelligence pipeline
│   └── charter.py         # harness charter compute
├── ui/src/
│   ├── routes/            # TanStack Router file-based routes
│   ├── lib/
│   │   ├── api.ts         # typed fetch + withRuntime() injection
│   │   ├── routes.ts      # hub catalog + tabs + capabilities
│   │   ├── runtime.ts     # active-runtime context + manifest hook
│   │   ├── format.ts      # number formatters (rule 20a)
│   │   └── preferences.ts # localStorage prefs + migrate()
│   ├── hooks/
│   │   ├── useRuntimeQuery.ts  # the only data hook
│   │   └── useApi.ts           # per-endpoint hooks
│   └── components/
│       ├── shell/         # AppShell, AppSidebar, RuntimeSwitcher
│       ├── widgets/       # all panels
│       ├── widgets/charter/ # Harness charter sub-components
│       ├── charts/        # chart primitives
│       └── ui/            # shadcn primitives
└── ~/.mission-control/
    └── mission-control.db
```

## Parity harness

Three Playwright specs assert the multi-runtime invariants on every change:

1. **`runtime-parity.spec.ts`** — sweeps every surface × every runtime; asserts no error boundary, no console errors, no `undefined`/`NaN`/vendor leaks.
2. **`runtime-drill-ins.spec.ts`** — every drill-in page + adapter contract assertions (cache concept, vocab, action paths).
3. **`runtime-persistence.spec.ts`** — workspace switch survives `page.reload()` (catches `preferences.migrate()` regressions).

Run: `cd ui && npx playwright test`.

What each test asserts and how to extend: [`engineering/testing.md`](../engineering/testing.md).
