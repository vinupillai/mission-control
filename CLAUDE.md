# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this directory is

Mission Control — a local-only dashboard that observes AI coding runtimes (Claude Code, Codex, future adapters) running on this machine. Two-process system, single SQLite file, no cloud, no auth, no network egress. Detailed product documentation lives under [`docs/`](docs/) — start with [`README.md`](README.md) for the index.

## Architecture (high level)

Two-process system, single laptop, single SQLite file:

- **`scripts/server.py`** — FastAPI app on `127.0.0.1:8765`. Serves `/api/*`, the OTLP ingest endpoints (`POST /v1/logs`, `POST /v1/metrics`), and the pre-built `ui/dist/` as static files. Runs three lifespan loops: JSONL sync (120s), notifier (30s), and the in-flight session watcher.
- **`scripts/.../mission-control/heartbeat.py` + `dispatcher.py`** — Separate launchd-driven process. 120s heartbeat claims pending `ops_tasks` rows atomically and spawns `claude -p` children in either `classic` (one-shot) or `stream` (interactive) mode. Stream mode parses `DECISION:` / `INBOX:` markers from assistant output to drive HITL.
- **Runtime adapters** — `scripts/runtimes/` package. Each runtime (Claude Code, Codex) is a single file that subclasses `RuntimeAdapter`. Self-registers in `registry.py` at import. The manifest (`manifest.py`) is the only seam between an adapter and the rest of the system.
- **Data sources** — (1) `~/.claude/projects/<hash>/<sid>.jsonl` (Claude Code) and `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (Codex), parsed by their respective adapters; (2) OTLP/HTTP JSON pushed by Claude Code itself when telemetry envs are set.
- **Frontend** — Vite + React 18 + TS + Tailwind + TanStack Router (file-based) + React Query (per-runtime cache lanes via `useRuntimeQuery`) + Framer Motion + lucide-react. Five hubs: `/today`, `/live`, `/context`, `/harness`, `/library`. Plus system surfaces and drill pages.
- **Telegram bridge** — Optional. `notifier.py` outbound (30s loop, dedupe via `notification_log` UNIQUE), `telegram_handler.py` polling daemon for inbound, `dash_router.py` for `dash:<action>:<id>` callback buttons.

## Stack constraints (directive — do not deviate)

- Backend: Python ≥ 3.10, FastAPI, uvicorn, SQLite WAL, **raw SQL only — no ORM**.
- Frontend: the stack above. **No** Postgres, Supabase, Pinecone, external auth, WebSockets-for-observability (SSE is fine where used), Cloudflare tunnels, voice, agent avatars.
- Single `.db` file at `~/.mission-control/mission-control.db`. Idempotent migrations via `_migrate_add_column(conn, table, col, type)`.

## Non-obvious gotchas

Traps that will burn a session if forgotten:

- **Local-time day bucketing everywhere.** Use `DATE(timestamp, 'localtime')`. UTC bucketing breaks evening sessions.
- **OTEL ingest must be fault-tolerant.** Per-row try/except inside the batch — Claude Code does NOT retry on 200, so dropping a malformed row must not poison the batch. Always return 200; count drops to stderr.
- **Tool-call duration cap = 10 min.** Anything longer is an orphan from a crashed session.
- **MCP tool identity.** OTEL sends `tool_name='mcp_tool'` with a `tool_parameters` JSON attribute carrying `mcp_server_name` + `mcp_tool_name` (only when `OTEL_LOG_TOOL_DETAILS=1`). When OTEL is off, fall back to parsing `mcp__<server>__<tool>` from the JSONL side.
- **Productivity counters are deltas, not monotonic.** `claude_code.{commit,pull_request,lines_of_code}.count` — `SUM(value)` is correct.
- **Emergency stop uses PID marker files, not env scanning.** macOS 12+ blocks `ps eww` env disclosure at user privilege, so `ATOMICOPS_DISPATCHED=1` is invisible. Dispatcher writes `.tmp/mission-control-queue/pids/{pid}` on spawn, deletes on exit. Stop endpoint also verifies via `ps -p {pid} -o command=` that argv contains `claude` and `-p` (defends against PID recycling). Interactive `claude` sessions in other terminals must survive.
- **Atomic task claim.** `UPDATE ops_tasks SET status='running' WHERE id=? AND status='pending'` with rowcount check — prevents daemon + manual `--once` racing.
- **Schedule materialization races.** Wrap in `BEGIN IMMEDIATE` to prevent double-materialization across concurrent heartbeats.
- **Telegram: plain text only.** Drop `parse_mode` entirely. DB-sourced content (errors, prompts) contains unescaped backticks that fail markdown parsing silently and create infinite retry loops.
- **`ops_decisions` UNIQUE.** Partial `UNIQUE(session_id, prompt) WHERE session_id IS NOT NULL` to dedupe duplicate marker lines. Use `INSERT OR IGNORE` and return `{id, created: bool}`.
- **DECISION/INBOX parser must be fence-aware.** Skip triple-backtick fenced blocks line-by-line.
- **Rerun gating.** Only allow on `status='failed'` (400 otherwise) — gate on `t.status === 'failed'`, not `done`.
- **Launchd interpreter.** Do NOT hardcode `/usr/bin/python3` — that's 3.9 on macOS and breaks anything using 3.10+ syntax. Point to homebrew or venv Python via `{{PYTHON}}` substitution.
- **`setup_otel.py` is additive.** Back up `settings.json` first (`shutil.copy2` to `.bak.<ts>`), then merge — never overwrite user values.
- **Project name display.** Strip home dir with `cwd.replace(/^\/Users\/[^/]+/, '~')`. Do NOT hardcode a username.
- **Cron weekday convention.** Python `dt.weekday()` (Mon=0..Sun=6). The composer must match the heartbeat parser.
- **Path traversal on live message endpoint.** Validate `session_id` is a UUID before writing to `.tmp/mission-control-queue/{sid}.jsonl`.
- **Default execution mode for UI-created tasks: `stream` (Interactive).** Labels: "Reply mid-run from the dashboard" / "Fire and forget — no back-and-forth".

## Quality bar

Linear / Raycast / Vercel. Dark theme palette. Paired cards use subgrid + `[grid-template-rows:subgrid]` so heights match. Loading skeletons, never spinner-only. CollapsibleSection state persists in localStorage under `cc:section:<id>`. ⌘K opens CommandPalette. Sheets close on Esc.

## Acceptance contract

- `./install.sh` runs clean (idempotent: prereqs → data dir → .env → pip → npm build → mc symlink → optional launchd).
- `mc serve` boots the dashboard at http://127.0.0.1:8765/ (FastAPI mounts `ui/dist/` with SPA fallback for client routes; `/api/*` and `/v1/*` are carved out and 404 cleanly).
- OTEL events appear within 30s of restart.
- MCP drill-down animates smoothly.
- Queued Interactive task runs end-to-end.
- Emergency stop kills only dispatched children.
- `mc doctor` exits 0 (CLI: `bin/mc` → `scripts/cli.py`; install via `ln -s "$(pwd)/bin/mc" ~/.local/bin/mc`).
- `npx playwright test` passes.

## Workspace context

This sibling-project workspace shares the Forge ecosystem conventions documented in `../CLAUDE.md` (TypeScript ESM strict, Node ≥ 20, GitHub repos private + `main` branch, kebab-case slugs). Context discipline rules in the parent CLAUDE.md apply: write-to-disk + return summary card, never hold full agent output in conversation context.

## Coding DNA — non-negotiable

These are the standards every change in this repo must obey. Write code that earns its presence; the dashboard is artisan, not generated.

### Architecture
1. **Single responsibility per module / function.** If you can't describe it in one sentence, split it.
2. **Pure where possible, side-effects at the edges.** Hooks for behavior, components for visuals, `lib/*` for pure functions, server endpoints for I/O.
3. **Reuse via small helpers, not deep hierarchies.** Extract on the second occurrence (rule-of-three is too late for this codebase). New helper goes in the closest `lib/` file.
4. **No premature abstraction.** Three similar lines beats one wrong abstraction. Generalize when concrete needs make the right shape obvious.
5. **YAGNI ruthlessly.** Don't add config knobs, fallback branches, or compatibility shims for cases that don't exist.

### Code shape
6. **Fewest lines that read clearly.** Density is fine; clever golf is not. A function that does one thing in 8 lines beats one that does three things in 4.
7. **Names earn their length.** Tight scopes get short names; public APIs get descriptive ones. No abbreviation theatre.
8. **Comments explain WHY.** The code shows WHAT. Reach for a comment only for hidden constraints, subtle invariants, or workarounds — never for restating identifiers.
9. **No dead code, no unused exports, no commented-out blocks.** Delete it; git remembers.
10. **Strict types end-to-end.** TypeScript `strict: true`, no `any`, no `// @ts-ignore` without a one-line reason. Python type hints on every function signature.

### Performance
11. **Performance is measured, not assumed.** Profile before optimizing; ship the simplest correct version first.
12. **Don't hog CPU when the user can't see it.** Polling pauses on tab blur (TanStack Query default) and when the widget scrolls off-screen (`useInView` + `enabled`). Backend syncs are incremental — only re-parse files whose mtime changed.
13. **One query per endpoint when feasible.** Bucket aggregation in SQL over post-hoc Python loops. Add an index when a `WHERE` clause shows up in two endpoints.
14. **Memoize the hot path, not every component.** `React.memo` with a custom comparator on widgets that re-render at sub-second cadence (timeline bars). Don't memoize layout.

### Frontend specifics
15. **shadcn primitives are the visual atoms.** Compose them — don't reinvent. Custom widgets only when no primitive fits (charts, drill sheets).
15a. **Every chart carries a legend.** Use `<ChartLegend>` from `components/charts/ChartLegend.tsx`. Any color that encodes meaning in a chart must appear in the legend (intensity ramps, error markers, target lines, "now" pulses). New colors require a new `LegendKind` — never inline.
15b. **Stat boxes go through `<StatBox>`.** Any "kicker · big number · sub" pill — KPI summaries, rank rows, drill summaries, forecast cells — must use `components/widgets/StatBox.tsx`. Never re-implement the layout. Containers laying these out use `grid gap-3` (12px between boxes); rows of cards use `gap-6` (24px); page-level row spacing is `space-y-8` (32px). New colour tones extend `StatTone`, never inline.
16. **Tokens, not hex.** Every color flows through `--primary`, `--chart-{1..5}`, `--destructive`, `--sidebar-*`. Light + dark must both render correctly without conditionals.
17. **`cn()` for class merging, `cva()` for variant systems.** No string concatenation of class names.
18. **Preferences via `usePreference()`.** Anything the user picks (filter, sort, range) persists through `lib/preferences.ts`. New surface = new key in the schema; never sprinkle `localStorage` calls.
19. **Polling cadence per surface.** Hot surfaces tighter (5–15s), cold surfaces relaxed (30–60s). Never poll faster than the data changes.
20. **Mono + tabular numerics on every number.** `.num` class or `data-numeric` attribute; never plain text for figures.
20a. **Number formatting (project-wide).** Use `lib/format.ts` always — never inline `toFixed` / template strings:
   - Currency: symbol + space + 2 decimals  →  `$ 305.09`
   - Duration & relative time: 2 decimals + space + unit  →  `12.00 min`, `5.00 s ago`
   - Token multiplier: 2 decimals + space + suffix  →  `3.79 B`, `115.22 M`
   - Percent: 1 decimal + `%`  →  `97.4%`
   - Counts: locale grouping, no decimals  →  `1,234`
20b. **No duplicate data on a single screen.** A metric appears in *one* canonical place per surface. If a downstream card needs the metric to make sense, restate it as inline *context* ("vs today's $ 660") not as a fresh hero. The user must never be able to read the same number from three different cards. Briefings, stat strips, and KPIs that overlap each other are screen fatigue.
20c. **Visualisation choice is the design.** Pick the chart that answers the question fastest. *Single number* for a current status; *sparkline* for a trend; *donut* for composition (3–7 slices); *bar/RankList* for ranking; *heatmap* for a 2D distribution; *streamgraph* for a flowing 3+-series story; *bubble plot* for two-axis correlation; *waterfall / segmented bar* for cost decomposition; *timeline with markers* for discrete events. Default-to-sparkline is lazy; default-to-donut is lazier. The visual paradigm *is* the answer.
20d. **No homogeneous surfaces.** When multiple cards on a single surface use the same chart type, the user can't navigate by glance — everything blurs. Mix paradigms: number / sparkline / heatmap / donut / ranked-bar / bubble / stream / timeline. If two cards genuinely demand the same paradigm, one of them belongs on a different surface.
20e. **Horizontally-arranged peer cards must align all four edges.** Peer cards subscribe to a parent grid's row tracks via CSS subgrid (`md:[grid-template-rows:subgrid] md:row-span-N`). Four anatomy slots: kicker (auto) → description (auto) → body (`1fr`, centred) → footer (auto, pinned bottom). Tops, body centre-lines, and bottoms must line up regardless of intrinsic content size. Different-shaped vizes (gauge / line chart / bars) live inside the same body box and centre vertically — they don't get to dictate column height. Axis labels, legends, and summary text live in the footer slot, not inline at the bottom of the body, so they share a y-line across columns. This is non-negotiable: a stair-step layout where one column is taller than its peer reads as careless every time.

### Backend specifics
21. **Raw SQL only — no ORM.** The schema is small, the queries are owned. ORMs add ceremony and obscure the query plan.
22. **Idempotent migrations.** `CREATE TABLE IF NOT EXISTS`, `_migrate_add_column`. The file can run end-to-end on any version without breaking older deploys.
23. **Local-time bucketing.** `DATE(ts, 'localtime')` for daily; bucket-index math for arbitrary widths. UTC bucketing breaks evening sessions.
24. **Cap and tolerate.** Tool durations capped at 10 min (orphans). OTLP ingest per-row try/except (never poison the batch). Always return 200 from ingest endpoints.
25. **Helpers > duplicated code.** When two endpoints compute the same window math, extract to a `_helper`. Three lines is fine; ten lines repeated is a smell.

### Process
26. **Verify before claiming done.** `tsc --noEmit` clean, `vite build` clean, smoke-test via curl, and confirm numbers reconcile against the raw DB. No "looks like it works."
27. **Cite line and file when discussing code.** `RouteStub.tsx:142` not "the route stub somewhere".
28. **One concern per commit.** Don't bundle a perf fix with a feature with a refactor.
29. **UI/UX feedback is rule-level — fix the pattern, not the instance.** When the user flags a defect on one surface (chart not interactive, one-click action without a preamble, KPI tile without comparator, jargon leaking into UI labels, "healthy" footer noise, etc.), do NOT spot-fix only the named screen. Scan every surface for the same pattern, enumerate occurrences up-front ("found in N places: X, Y, Z"), and fix all of them in the same change. Pattern feedback names a class of defect; treat it that way. Same discipline applies to backend patterns (e.g. one endpoint missing local-time bucketing → audit all endpoints). One concern per commit (rule 28) is preserved — fixing the same pattern across N surfaces is one concern, not N.

If a rule blocks the task, surface the tension before working around it.

---

## Multi-runtime architecture

Mission Control is a multi-runtime dashboard. Every screen renders correctly under any registered runtime (Claude Code, Codex, future Gemini CLI, …). The architecture below makes runtime-specific failures structurally impossible — provided you stay inside the seam.

### The runtime manifest is the only contract

`scripts/runtimes/manifest.py` defines `RuntimeManifest`. Each adapter (`runtimes/claude_code.py`, `runtimes/codex.py`) returns one. The manifest is served at `GET /api/runtime/manifest?id=<runtime>` and consumed in the UI via `useManifest()` (in `lib/runtime.ts`). It carries:

- **`vocab`** — every brand/vendor/file/command label that varies per runtime (`agent_pronoun`, `vendor_name`, `memory_file`, `dispatcher_cli`, `reset_command`, `cache_vendor_label`, `rates_attribution`, …). Components read these strings; they never hardcode `"Claude"` / `"Anthropic"` / `"OpenAI"` / `"Codex"` / `"CLAUDE.md"` / `"AGENTS.md"`.
- **`substrate`** — `home`, `session_log_glob`, `settings_path`, `allowed_write_roots`. Where the runtime keeps its files.
- **`action_paths`** — per `action_kind` (skill / hook / agent / command / memory), the resolved write-path template. `null` means the action doesn't apply to this runtime; UI hides the corresponding install affordance.
- **`capabilities`** — granular concept flags (`subagents_anthropic_style`, `goals_codex_style`, `prompt_cache_anthropic`, `extended_thinking`, `task_dispatcher`, …). Tabs and components gate on these.
- **`models`**, **`primitives`** — runtime's model list (live from rates cache) and filtered/path-resolved YAML primitives.

### The non-negotiable invariants

These are checked by the Playwright harness on every change. Break one and the harness fails.

1. **`useRuntimeQuery` is the only way to fetch data.** Direct imports of `useQuery` / `useQueries` from `@tanstack/react-query` are forbidden in component files. The wrapper in `ui/src/hooks/useRuntimeQuery.ts` automatically appends the active runtime id to every queryKey, so React Query maintains per-runtime cache lanes. Allow-list of three exceptions in `useApi.ts` (`useHealth`, `useRuntimes`, `useRuntimeManifest`) — they're explicitly runtime-agnostic.
2. **All HTTP goes through `api.*`.** No `fetch()` calls outside `ui/src/lib/api.ts`. The `get()` / `post()` / `del()` helpers there inject `?runtime=<active>` via `withRuntime()`. A direct `fetch('/api/foo')` bypasses the network-side filter and pollutes data.
3. **Components never inspect runtime ids.** No `if (runtime === 'claude_code')` outside `runtimes/*.py`. Components branch on `manifest.capabilities` or read text from `manifest.vocab`. Adding a new runtime must not require any leaf-component edit.
4. **Every endpoint requires `runtime: str = Query(...)` and filters its SQL.** Runtime is a mandatory query parameter — missing → 422. Use `_runtime_clause('s')` after a `JOIN sessions s` (or add `WHERE s.runtime = ?`). Endpoints that legitimately span runtimes (`/api/runtimes`, `/api/health`, `/api/sync`, `/v1/logs`, `/v1/metrics`, the lifecycle / actions / decisions endpoints) are listed in `RUNTIME_AGNOSTIC_PREFIXES` in `lib/api.ts`.
5. **Concept-shaped algorithms live in the adapter.** Different runtimes model the same concept differently (Anthropic prompt cache splits `cache_create` + `cache_read` costs; OpenAI's is a single `cached_tokens`). The math goes in `RuntimeAdapter.compute_cache_summary()` / `compute_amortization_summary()` etc. Endpoints become thin orchestrators that call the adapter. Don't write `if cache_concept == 'anthropic'` in an endpoint — add a method to the adapter.
6. **Every chart primitive must handle empty / sparse / null gracefully.** `Sparkline` for `[]` / `[N]` / all-zero. `Donut` for `total === 0`. `HourMatrix` for missing cells. `RoleCompositionBar` filters categories with `tokens === 0`. New primitives: same contract.
7. **Capability gating is the source of truth for visibility.** Tabs declare `requires: RuntimeCapability[]` in `lib/routes.ts`; `TabbedHubShape` filters them. Detail routes (`/compose`, `/replay/$id`, etc.) declare `requires` on the route entry; `CommandPalette` and any sidebar/empty-state buttons must respect it. Critical: the route component itself must also redirect when its capability is absent — sidebar gating alone doesn't protect a deep link.
8. **`preferences.migrate()` covers every key.** When you add a new key to `Preferences`, you MUST also copy it through in `migrate()`. Forgetting this is silent: the workspace switcher's writes go to localStorage but `current` rebuilds from DEFAULTS on every reload, and the UI snaps back. The persistence spec in the Playwright harness catches this on the next switcher-driven reload.

### Adding a new screen

1. **Author the page component** under `ui/src/components/widgets/` or `ui/src/routes/`. Use `useRuntimeQuery` (NOT `useQuery`). Read every label / path / vocabulary string from `useManifest().manifest.vocab` (NOT hardcoded). Read every install path from `manifest.action_paths` (NOT hardcoded).
2. **Register the route** in `ui/src/lib/routes.ts`. If the screen is concept-specific (only meaningful when a capability exists), set `requires: ['<capability_flag>']` on the entry. The harness will verify the gate by URL deep-linking.
3. **If the route component fetches data**, route every endpoint through `api.*` in `lib/api.ts`, and every hook through `useRuntimeQuery`. Endpoints must accept `runtime: str = Query(...)` server-side (mandatory).
4. **Add the screen to the parity harness** — append a row to `SURFACES` in `ui/tests/runtime-parity.spec.ts`:
   ```ts
   { name: 'my-new-screen', path: '/my/path?tab=foo' },
   ```
5. **Run the harness:** `cd ui && npx playwright test`. It walks every surface × every runtime, asserts no error boundary, no console errors, no `undefined` / `NaN` in the DOM, no vendor leaks. Both runtimes must pass before the screen ships.

### Adding a new runtime

1. **Author one new adapter file:** `scripts/runtimes/<runtime>.py`. Subclass `RuntimeAdapter`. Implement `id`, `label`, `detect()`, `capabilities()`, `manifest()`, `compute_cost()`, `rates_for()`, `rate_record()`, `peek_session_state()`, `peek_substrate()`, `parse_replay()`, `ingest()`, and any concept-specific overrides (`compute_cache_summary`, `compute_amortization_summary`).
2. **Register in `runtimes/registry.py`.** One line: `REGISTRY.register(NewRuntimeAdapter())`.
3. **Add the runtime id to `RUNTIMES`** in `ui/tests/runtime-parity.spec.ts`. Also add it to `RuntimeId` in `ui/src/lib/api.ts`.
4. **Add the substrate-write helpers** if the runtime supports primitives — extend `_validate_action_path()` in `server.py` to permit the new substrate root.
5. **Run the parity harness.** All registered runtimes must pass.

If the new runtime models a concept the existing flags don't cover (e.g. Codex's "goals" vs Claude's "subagents"), add a new flag to `EXTENDED_CAPABILITIES` in `runtimes/manifest.py` and to `RuntimeCapability` in `lib/api.ts`. Tabs that gate on the existing flags don't change. New tabs that should appear only on the new runtime declare `requires: ['<new_flag>']`.

### The grep gate (architectural assertion)

```bash
rg -nE '\b(Claude|Anthropic|Codex|OpenAI|~/\.claude|~/\.codex|/compact|CLAUDE\.md|AGENTS\.md)\b' \
   ui/src scripts \
   -g '!runtimes/*.py' -g '!**/manifest.py' \
   -g '!**/SystemPage.tsx' -g '!**/OnboardingPage.tsx' \
   -g '!**/CharterOnboardingCard.tsx' -g '!**/HeroStrip.tsx' -g '!**/TodaysBrief.tsx'
```

Returns acceptable hits only (fallback `??` defaults inside `useManifest()` consumers, comment references to project rules, multi-runtime informational tables in System/Onboarding). Any new hit outside this allow-list is a regression.

### The Playwright harness

Three spec files under `ui/tests/`. Each closes a specific class of bug. Run all with `cd ui && npm test` (or `npx playwright test`). Uses the user's installed Chrome (`channel: 'chrome'` in `playwright.config.ts`) — the bundled chromium-headless-shell needs macOS 12+; this codebase is macOS-11 compatible.

**1. `runtime-parity.spec.ts` — top-level surface walk.**
Iterates `SURFACES × RUNTIMES`. Each visit screenshots to `test-results/<runtime>/<surface>.png` and asserts:
  - No React error-boundary fallback ("Something went wrong")
  - No console errors (excluding HMR / DevTools / favicon noise)
  - No `undefined` / `NaN` / `[object Object]` in rendered DOM text
  - No cross-runtime vendor leaks (Claude/Anthropic copy on Codex surfaces and vice versa, except System + Onboarding which intentionally name both)
  - localStorage `runtime.active.id` actually flips between runs

Findings aggregated to `test-results/parity-findings.md`.

**2. `runtime-drill-ins.spec.ts` — drill-in pages and adapter-contract API checks.**
Top-level routes don't exercise per-session pages because their paths are runtime-specific. This spec resolves a real session id per runtime at `beforeAll`, then for each runtime asserts:
  - `/api/sessions/{id}` returns non-empty `tools` and `tool_count > 0`
  - `/api/activity/timeline` for that session returns non-zero cells
  - `/api/sessions/{id}/replay` returns non-empty `events` AND `context_fill` AND `counts.tool_use > 0` — the structural check that catches concept-shaped-in-endpoint regressions like a parser hardcoded to one runtime's JSONL shape
  - `/session/<id>` and `/replay/<id>` pages render without error boundaries
  - The role bars on `/replay/<id>` actually carry visible labels (catches "events parsed but didn't reach chart")
  - Adapter manifest contract: every registered runtime publishes a non-empty `vocab.runtime_brand`, `vocab.agent_pronoun`, `substrate.home`, and at least one capability
  - Per-runtime `cache/insights.by_model` doesn't leak gpt-* models into Claude's view or claude-* into Codex's

Findings aggregated to `test-results/drill-in-findings.md`.

**3. `runtime-persistence.spec.ts` — workspace switch survives reload.**
Lands on `/today` with no localStorage seeding (the user-driven path), reads the visible runtime brand from the sidebar, clicks the workspace switcher to pick the OPPOSITE runtime, asserts brand + localStorage flipped, then `page.reload()` and re-asserts. Catches any new key in `Preferences` that lacks a corresponding `migrate()` clause — the failure mode is silent at first paint and only shows on a switcher-driven reload.

### Bug classes the harness catches

- Stale React Query cache after workspace switch (because queryKey forgot to include runtime)
- Endpoint that 422s/500s on one runtime's data shape
- Component that throws on Codex's sparse data (N=1 sessions, 0 patterns, 0 cache_create_tokens)
- Vendor copy that leaks onto the wrong runtime
- Capability-gated tab whose URL deep-link bypasses the gate
- Hooks-rule violations behind early returns (not always visible without re-renders)
- localStorage migration that silently drops a field
