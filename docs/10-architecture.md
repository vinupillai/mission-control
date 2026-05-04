---
purpose: system shape — how Mission Control's processes, storage, and data flow fit together
canonical_for: high-level architecture
loads_with: 11-database-schema.md (tables) · 14-ingest.md (data flow detail) · 15-multi-runtime-seam.md (cross-runtime invariants)
---

# Architecture

Two-process system. Single laptop. Single SQLite file. No cloud, no auth, no network egress.

## System diagram

```
                         ~/.claude/projects/<hash>/<sid>.jsonl
                         ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl
                                       │
                                       │ (every 120 s ingest)
                                       ▼
   ┌──────────────────────────────────────────────────────┐
   │  scripts/server.py — FastAPI on 127.0.0.1:8765       │
   │                                                      │
   │   /api/* (60+ endpoints)        /v1/logs /v1/metrics │
   │   ui/dist (static files)        OTLP from Claude     │
   │                                                      │
   │   3 lifespan loops:                                  │
   │     • JSONL sync         every 120 s                 │
   │     • Notifier (Telegram out)  every 30 s            │
   │     • Live session watcher     every 5 s             │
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
   │   runtime_lifecycle  ops_tasks  ops_decisions        │
   └──────────────────────────────────────────────────────┘
                          ▲
                          │ launchd-driven, separate process
                          │
   ┌──────────────────────────────────────────────────────┐
   │  scripts/.../mission-control/heartbeat.py            │
   │  + dispatcher.py                                     │
   │                                                      │
   │  Every 120 s: claim pending ops_tasks rows           │
   │  Spawn `claude -p` children:                         │
   │    classic mode  — one-shot, captures stdout         │
   │    stream mode   — interactive HITL                  │
   │  Writes DECISION: / INBOX: markers to ops_decisions  │
   └──────────────────────────────────────────────────────┘

                                       ▲
                                       │  (server proxies API and serves dist)
                                       │
   ┌──────────────────────────────────────────────────────┐
   │  ui/ (React + Vite + TanStack Router + React Query)  │
   │                                                      │
   │   workspace switcher (per-runtime cache lanes)       │
   │   five hubs + tabs                                   │
   │   ⌘K command palette                                 │
   │   drill sheets                                       │
   └──────────────────────────────────────────────────────┘
```

## Two processes — why

| Process | Role | Lifecycle |
|---|---|---|
| `server.py` (FastAPI) | Read-only with respect to runtime substrates. Owns the dashboard's HTTP surface. Runs the JSONL sync loop, the notifier outbound loop, the live-session watcher. | User-controlled — `python3 scripts/server.py` or run as a service. |
| `heartbeat.py` (launchd) | The task dispatcher. Claims pending `ops_tasks` rows atomically, spawns `claude -p` children. Mutates the runtime substrate when applies happen. | Auto-started by launchd (`com.missioncontrol.dispatcher`). |

Two processes because the dispatcher needs to be alive even when the dashboard isn't open — pending tasks must run on schedule. The split also isolates blast radius: a hung dispatcher child can't take down the read API.

## Data flow

### Sources

1. **Session log files** on disk:
   - Claude Code: `~/.claude/projects/<hash>/<sid>.jsonl` (one file per session).
   - Codex: `~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl`.

2. **OTLP push** from Claude Code (when `setup_otel.py` has been run): real-time tool-event stream to `/v1/logs` and `/v1/metrics`.

### Ingest

The 120-s lifespan loop walks every active runtime's adapter and calls `adapter.ingest(conn, force=False)`. Each adapter:

1. Walks its session log directory.
2. Skip-if-unchanged: stat each file, compare against `sync_state.(file_mtime, file_size)`.
3. For changed files: parse → in-memory `RolloutAggregate` / `SessionAggregate` → write rows to `sessions`, `tool_calls`, `session_token_deltas`.
4. Update `sync_state` with the new `(mtime, size)`.

Only runtimes with `lifecycle_status='active'` participate. A runtime in `inactive`, `discovered`, or `not_detected` is skipped silently. → `13-runtime-lifecycle.md`.

`force=True` (the per-runtime Rescan button) clears that runtime's `sync_state` rows first, then re-parses every file end-to-end.

### Reads

Every UI panel issues HTTP requests to `/api/*` endpoints. Each endpoint:

- Is **runtime-scoped** (the active runtime is a mandatory query parameter).
- Joins `sessions` whenever it touches `tool_calls` or `session_token_deltas` (those tables don't carry runtime — the FK inherits it).
- Returns runtime-isolated numbers: switching workspaces never bleeds Claude data into a Codex view.

The runtime-agnostic endpoints (health, runtimes registry, runtime manifest, sync trigger, OTLP ingest) are explicitly enumerated in [`15-multi-runtime-seam.md`](15-multi-runtime-seam.md).

## Storage

| File | Format | Purpose |
|---|---|---|
| `~/.mission-control/mission-control.db` | SQLite (WAL mode) | Everything: sessions, tool calls, deltas, lifecycle, audit log, dispatcher tasks |
| `~/.mission-control/rates-cache.json` | JSON | Per-vendor model rate cards; refreshed every 24 h |
| `~/.mission-control/.tmp/queue/` | Files | Live-message FIFO for HITL responses (one file per session id) |
| `/tmp/mission-control-server.log` | Plain text | When started via the bundled launch script |

WAL mode lets readers proceed without blocking writers — important because the FastAPI handlers may be reading mid-ingest.

Schema details: [`11-database-schema.md`](11-database-schema.md).

## Runtime adapter pattern

Each AI coding runtime is implemented as one self-contained file under `scripts/runtimes/`. The contract (`base.py:RuntimeAdapter`) requires:

| Method | Purpose |
|---|---|
| `id` (property) | Stable id persisted in `sessions.runtime` (e.g. `"claude_code"`, `"codex"`). |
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

Full contract + how to add a new runtime: [`12-runtime-adapter.md`](12-runtime-adapter.md).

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
| JSONL sync | 120 s | Ingest pass over every active runtime |
| Notifier outbound | 30 s | Send queued Telegram notifications |
| Live session watcher | 5 s | Tail-scan in-flight session JSONLs to populate `peek_session_state` for the Now Pulse |

Each loop uses `asyncio.to_thread` so a blocking call doesn't stall the event loop.

Plus a startup eager-pass: `_sync_once(only=None, force=False)` runs once at startup so the first request returns real data without waiting for the first 120-s tick.

## Capability gating

Five-layer protection so a tab that requires a capability the runtime doesn't have stays hidden:

1. **`lib/routes.ts`** — every tab declares `requires: RuntimeCapability[]`.
2. **`tabsByHub` filter** — the hub component filters tabs against `manifest.capabilities` before rendering the tab list.
3. **Sidebar nav** — same filter applied to the side menu.
4. **Command palette (⌘K)** — same filter.
5. **Route component redirect** — the route component itself redirects to its hub when the capability is absent (deep-link protection).

If you find yourself writing `if (runtime === 'codex')` in a component, you're doing it wrong — switch to a capability flag. → `15-multi-runtime-seam.md`.

## Polling cadence per surface

Hot surfaces (Live, Now Pulse) refresh at 5–8 s. Warm surfaces (KPIs, sessions list, summary) at 10–15 s. Cold surfaces (heatmap, patterns) at 30–60 s. All polling pauses on tab blur (TanStack Query default).

The runtime registry (`useRuntimes`) polls at 5 s — fast enough to catch the typical 3–8-s `ingesting` flag flip.

## File layout

```
mission-control/
├── scripts/
│   ├── server.py          # FastAPI + lifespan loops
│   ├── db.py              # schema + transaction helper
│   ├── sync_sessions.py   # legacy Claude Code ingest path; runtime-tagged
│   ├── runtimes/
│   │   ├── base.py        # RuntimeAdapter contract
│   │   ├── manifest.py    # the seam
│   │   ├── registry.py    # process-wide registry
│   │   ├── claude_code.py
│   │   ├── codex.py
│   │   └── rates.py       # rate-card cache + cost calc
│   ├── intelligence.py    # patterns intelligence pipeline
│   ├── charter.py         # harness charter compute
│   └── setup_otel.py      # additive merge into ~/.claude/settings.json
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

What each test asserts and how to extend: [`91-playwright-harness.md`](91-playwright-harness.md).
