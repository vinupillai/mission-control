---
purpose: every domain term used across the mission-control docs in one place
canonical_for: vocabulary
loads_with: any other doc when a term reads unfamiliar
---

# Glossary

Each entry is one paragraph. If the entry needs a deeper treatment, it links to the doc that owns it.

### Adapter
A subclass of `RuntimeAdapter` (`scripts/runtimes/base.py`) that knows how to detect, parse, and cost-account one specific AI coding runtime. Each adapter is a single file under `scripts/runtimes/` (e.g. `claude_code.py`; the planned `codex.py` adapter is scaffolded). Self-registers in `registry.py` at import time. → [runtime-adapter.md](../architecture/runtime-adapter.md).

### Action
A closing-loop mutation against the active runtime's substrate: `create-skill`, `add-hook`, `create-agent`, `create-command`, `enrich-memory`, `append-claude-md`. Surfaced via the `<ActionConfirmSheet>` with a unified diff; logged append-only to `actions_log` with status `preview` / `applied` / `failed` / `reverted`. → [closing-loop-actions.md](../features/closing-loop-actions.md).

### Axiom
One of seven non-negotiable principles defined in `~/dna/harness-dna.md`: model-reasons-harness-enforces, graduated layering, append-only auditability, context-as-scarce-resource, fail-closed, coordination simplicity, harness-first. Applied to every architecture decision in this codebase.

### Charter
The 7-component × 2-lens (control / extension) doctrine matrix that organises the Harness hub. The components: agent loop, tool surface, permissions, context, extensibility, persistence, sub-agents. The Harness hub renders five of these as standalone tabs (Loop, Tools, MCP, Skills, Sub-agents); permissions / context / persistence / extensibility are surfaced inside Charter cells rather than as separate tabs. → [harness-engineering.md](../features/harness-engineering.md).

### Capability
A short string declared by a runtime adapter (`sessions`, `skills`, `mcp`, `goals`, `prompt_cache_anthropic`, etc.) that tabs and components gate on. The full set lives in `scripts/runtimes/manifest.py:EXTENDED_CAPABILITIES`; mirrored client-side in `ui/src/lib/api.ts:RuntimeCapability`. Tabs declare `requires: RuntimeCapability[]` in `lib/routes.ts`. → [runtime-adapter.md](../architecture/runtime-adapter.md).

### Capability gating
The mechanism that hides UI elements when the active runtime doesn't support the underlying concept. Once the planned Codex adapter ships, the Sub-agents tab will hide there (no `subagents_anthropic_style`) and the Goals tab will hide on Claude Code (no `goals_codex_style`). → [multi-runtime-seam.md](../architecture/multi-runtime-seam.md).

### Cache-savings donut
The three-slice donut on `/session/{id}`'s Cost composition card. Total = the no-cache counterfactual; slices = actual paid + cache savings (the "minus") + cache create premium (the "plus"). Legend mirrors the equation: No-cache total → − savings → + premium → = Actual paid. → [drill-pages.md](../features/drill-pages.md).

### Closing loop
The pattern: detector observes a defect → emits an action → user clicks Apply → file is written to the substrate → audit row inserted. The loop "closes" because the dashboard doesn't just observe; it acts. → [closing-loop-actions.md](../features/closing-loop-actions.md).

### Ceremonial report
An on-demand, opt-in synthesis of past prompts for a chosen window, produced by the Engineer 360° hub and rendered as a paged diary. "Ceremonial" because you generate one when you want a reckoning — never on a schedule. The report row persists forever; future views never re-pay the LLM. → [engineer-360.md](../features/engineer-360.md).

### Concept-shaped
An algorithm whose math differs across runtimes. The cache amortization is concept-shaped: Anthropic models split `cache_create` (premium) and `cache_read` (cheap); OpenAI's is implicit. Concept-shaped logic lives in the adapter (`compute_cache_summary`, `compute_amortization_summary`); endpoints stay thin.

### Context window
The token budget for a single conversation turn. Capped per model (200K for Claude 4.x base, 1M for the 1m tier; varies by OpenAI model). The Context hub's primary subject.

### Ingest
The process of parsing a runtime's session log files and writing rows into Mission Control's tables. Per-adapter (`adapter.ingest()`); runs every 10s via the lifespan loop (override with the `MC_SYNC_INTERVAL` env); can be triggered immediately via `POST /api/sync` or per-runtime via `POST /api/sync?runtime=claude_code&force=true`. → [ingest-pipeline.md](../architecture/ingest-pipeline.md).

### Ingesting (state)
The transient flag set on a runtime while its `adapter.ingest()` is mid-call. Surfaced as `ingesting: true` on `/api/runtimes`. UI surfaces render a pulsating chart-1 overlay (Discovery card border, switcher dot, sub-line label) until it clears. → `runtime-lifecycle.md#ingesting-state`.

### Harness
The system around the model: tools, permissions, sub-agents, persistence, hooks, plugins, the agent loop. Pillar 2 of the dashboard. The `/harness` hub. → [harness-engineering.md](../features/harness-engineering.md).

### ErrorBadge pattern
Every "· N err" badge across the dashboard is a real drill — never decorative. Shared `<ErrorBadge>` component: session-scoped opens `<SessionErrorsSheet>` (optionally narrowed via `toolName`); tool-scoped (no sessionId) navigates to `/tool-detail/{name}`; renders nothing when `errors === 0`. Per CLAUDE.md rule 29 — UI feedback is rule-level. → [drill-pages.md](../features/drill-pages.md).

### Engineer 360°
The ceremonial-report hub at `/engineer-360`. Reads your past *user prompts only* (no tool calls / responses) over a chosen window, runs them through a map-reduce LLM pipeline (synopsis + story + patterns + forward), and renders the result as a paged magazine diary. Opt-in, on-demand, archived to `~/dna/360-history/`. → [engineer-360.md](../features/engineer-360.md).

### Hidden signals
Engineer 360° report section. Patterns the engineer expresses without naming them — "I noticed you do X" feedback the synthesis derives from the prompt corpus. Optional; rendered only when populated. Sits between Gaps and Innovation seeds in the diary; emerges from the patterns reduce stage. → [engineer-360.md](../features/engineer-360.md).

### Hub
A top-level navigation surface in the sidebar. Five hubs: Today, Live, Context, Harness, Library. Each hub has its own URL (`/today`, `/live`, etc.) and may host tabs.

### Lifecycle status
The user-controlled state of a registered runtime: `not_detected`, `discovered`, `inactive`, `active`. Distinct from `present` (purely on-disk detection). Stored in `runtime_lifecycle` table. → [runtime-lifecycle.md](../features/runtime-lifecycle.md).

### Local-time bucketing
Daily aggregations use SQLite's `DATE(ts, 'localtime')` so a 22:00 PDT session lands on the local date. UTC bucketing breaks evening sessions (CLAUDE.md rule 23).

### Manifest
The full snapshot served at `GET /api/runtime/manifest?id=<runtime>`. Carries `vocab` (every brand/file/command label that varies per runtime), `substrate` (paths), `action_paths` (per-action write paths), `capabilities`, `models`, `primitives`. The single seam between adapter and rest of system. Components read every label / path / gate off this. → [runtime-adapter.md](../architecture/runtime-adapter.md).

### OTLP
OpenTelemetry Protocol. The original design carried a fast-path ingest at `POST /v1/logs` and `POST /v1/metrics` for live tool events; the architecture docs and SystemPage still reference it. The handlers and the `setup_otel.py` helper are not currently registered in `scripts/server.py` — Live and Today derive from the JSONL sync loop instead. → [otel-ingest.md](../architecture/otel-ingest.md) for the original contract.

### Map-reduce pipeline
The Engineer 360° generation strategy: an N-way parallel "map" (one synopsis per session, with system-prompt caching for ~10× savings on calls 2..N) feeds three "reduce" stages — story (editor's letter + chapters), patterns (atlas + connections + strengths + gaps + seeds + quotes), forward (agenda + closing). Each stage writes its progress + partial output to disk so a failure mid-stage doesn't lose the cheaper work that already finished. → [engineer-360.md](../features/engineer-360.md).

### Optional SDK
A provider Python SDK (`anthropic`, `openai`, …) that the Engineer 360° hub depends on but other hubs don't. Deliberately excluded from `scripts/requirements.txt` so users who don't run Engineer 360 reports don't carry the provider SDK; once Codex support ships, the same separation will keep the Anthropic SDK out of Codex-only installs and vice versa. The hub renders a SetupRequiredCard with a one-click **Install now** button when it detects a missing SDK; the server invalidates the importlib cache on success so no restart is needed. → [engineer-360.md](../features/engineer-360.md).

### Startup ideas
Engineer 360° report section. Ventures the engineer could BUILD as a new product, distinct from Innovation seeds (extensions of current work). Each card carries a pitch, the pain, the wedge (why THIS founder), first users, and evidence. Optional; rendered only when populated. Emerges from the forward reduce stage. → [engineer-360.md](../features/engineer-360.md).

### Pillar
One of two top-level lenses on every session. Pillar 1 = context management (the Today / Live / Context hubs). Pillar 2 = harness engineering (the Harness hub).

### Primitive
Two senses:
1. **Visualisation primitive** — `<Sparkline>`, `<Donut>`, `<HourMatrix>`, etc. (`ui/src/components/charts/`). → [visualizations.md](../architecture/visualizations.md).
2. **Charter primitive** — a behavioural guidance unit declared in `runtimes/{adapter}.py:_primitives_for_runtime()`. Drives the Charter cell content.

### Replay
Time-travel scrub of a session's JSONL: every turn, every tool call, every context-fill sample. `parse_replay()` is concept-shaped (each adapter's parser differs; output is a universal `{user / assistant / thinking / tool_use / tool_result / system}` taxonomy). → `drill-pages.md#replay`.

### Runtime
A specific AI coding CLI. Today: Claude Code (Anthropic). Planned: Codex (OpenAI), Gemini CLI (Google). Each has its own session log layout, its own CLI binary, its own substrate (config home), its own pricing. Mission Control's adapter package is built so any registered runtime renders side-by-side without code changes outside the adapter file.

### Runtime workspace
The active runtime in the sidebar workspace switcher. Pivots every screen below onto that runtime's data. Switching workspaces clears React Query's cache and refetches.

### Stat box
The "kicker · big number · sub" pill component (`<StatBox>`). KPI tiles, drill summaries, footer rollups all use this. Never re-implemented inline. → [stat-box-format.md](../architecture/stat-box-format.md).

### Substrate
A runtime's on-disk home directory: `~/.claude/` for Claude Code; `~/.codex/` will be the Codex substrate once support ships. Carries session logs, settings.json, skills, agents, commands, memory. Closing-loop actions write here. The manifest's `substrate.allowed_write_roots` enumerates where Mission Control is allowed to write.

### Sub-grid
A CSS Grid feature where a child grid inherits its parent's row tracks. Used to align peer cards' four edges (kicker, body, helper, footer) regardless of intrinsic content height. → [card-rhythm.md](../architecture/card-rhythm.md).

### Sync state
A row in the `sync_state` table keyed by file path that tracks the last `(mtime, size)` of an ingested session log. Files whose `(mtime, size)` haven't changed are skipped on the next ingest pass. Force-rescan clears this cursor for the runtime.

### Tab
A sub-navigation within a hub. URL-encoded as `?tab=…`. Each tab declares optional `requires: RuntimeCapability[]`. → `lib/routes.ts:tabsByHub`.

### Vocab
The per-runtime brand/vendor strings exposed by the manifest. UI components read every label off `manifest.vocab` (e.g. `vocab.runtime_brand`, `vocab.dispatcher_cli`, `vocab.memory_file`) — never hardcoded. The grep gate enforces this.
