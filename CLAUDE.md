# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this directory is

A greenfield build workspace for **Command Centre** — a local-only dashboard that observes Claude Code sessions, runs a task dispatcher, and (optionally) bridges to Telegram. The full specification is `build-your-own-dashboard-prompt.md` (829 lines). At the time of writing nothing has been built yet; treat the spec as the source of truth and read it end-to-end before generating code. The README, ARCHITECTURE.md, and HANDOVER.md files referenced in the spec are deliverables to write, not pre-existing context.

## Target shape (high level)

Two-process system, single laptop, single SQLite file, no cloud:

- **`scripts/server.py`** — FastAPI app on `127.0.0.1:8765`. Serves `/api/*`, the OTLP ingest endpoints (`POST /v1/logs`, `POST /v1/metrics`), and the pre-built `ui/dist/` as static files. Runs three lifespan loops: JSONL sync (120s), notifier (30s), and the in-flight session watcher.
- **`scripts/.../mission-control/heartbeat.py` + `dispatcher.py`** — Separate launchd-driven process. 120s heartbeat claims pending `ops_tasks` rows atomically and spawns `claude -p` children in either `classic` (one-shot) or `stream` (interactive) mode. Stream mode parses `DECISION:` / `INBOX:` markers from assistant output to drive HITL.
- **Data sources** — (1) `~/.claude/projects/<hash>/<sid>.jsonl` parsed by `sync_sessions.py`; (2) OTLP/HTTP JSON pushed by Claude Code itself when telemetry envs are set.
- **Frontend** — Vite + React 18 + TS + Tailwind + TanStack Router (file-based) + React Query (30s polling) + Framer Motion + lucide-react. Three routes: `/` (Command), `/activity`, `/skills`. 33 panels total.
- **Telegram bridge** — Optional. `notifier.py` outbound (30s loop, dedupe via `notification_log` UNIQUE), `telegram_handler.py` polling daemon for inbound, `dash_router.py` for `dash:<action>:<id>` callback buttons.

## Stack constraints (directive — do not deviate)

- Backend: Python ≥ 3.9 (3.10+ preferred), FastAPI, uvicorn, SQLite WAL, **raw SQL only — no ORM**.
- Frontend: the stack above. **No** Postgres, Supabase, Pinecone, external auth, WebSockets-for-observability (SSE is fine where used), Cloudflare tunnels, voice, agent avatars.
- Single `.db` file, idempotent migrations via `_migrate_add_column(conn, table, col, type)`.

## Non-obvious gotchas the spec flags (load these into context)

These are the traps that will burn a session if forgotten — they're scattered across the spec and easy to miss:

- **Local-time day bucketing everywhere.** Use `DATE(timestamp, 'localtime')`. UTC bucketing breaks evening sessions.
- **OTEL ingest must be fault-tolerant.** Per-row try/except inside the batch — Claude Code does NOT retry on 200, so dropping a malformed row must not poison the batch. Always return 200; count drops to stderr.
- **Tool-call duration cap = 10 min.** Anything longer is an orphan from a crashed session.
- **MCP tool identity.** OTEL sends `tool_name='mcp_tool'` with a `tool_parameters` JSON attribute carrying `mcp_server_name` + `mcp_tool_name` (only when `OTEL_LOG_TOOL_DETAILS=1`). When OTEL is off, fall back to parsing `mcp__<server>__<tool>` from the JSONL side.
- **Productivity counters are deltas, not monotonic.** `claude_code.{commit,pull_request,lines_of_code}.count` — `SUM(value)` is correct (verified non-monotonic).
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

Linear / Raycast / Vercel. Dark theme palette is fixed in the spec (§ Visual direction). Paired cards use `grid auto-rows-fr ... [&>*]:h-full` so heights match. Loading skeletons, never spinner-only. CollapsibleSection state persists in localStorage under `cc:section:<id>`. ⌘K opens CommandPalette. Sheets close on Esc.

## Definition of done

The 9 stop conditions in the spec (§ Stop conditions) are the acceptance contract. Most load-bearing: `./install.sh` runs clean, OTEL events appear within 30s of restart, MCP drill-down animates smoothly, queued Interactive task runs end-to-end, emergency stop kills only dispatched children, `cc doctor` exits 0, `npx playwright test` passes.

## Build order

Follow the spec's "Order of operations" — schema first, ingest, API, mission control, dashboard shell, panels, HITL, Telegram, setup, tests. The MCP per-tool drill-down panel is the centerpiece; build it last when rhythm is dialed.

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
20e. **Horizontally-arranged peer cards must align all four edges.** When cards sit side-by-side, define a strict vertical rhythm — kicker (fixed h) → description (`min-h` + `line-clamp-N`) → body (`flex-1 min-h-[N]`, centred) → footer (fixed h, `mt-auto`). Each card gets `flex h-full flex-col`; the parent grid uses `items-stretch`. Tops, body centre-lines, and bottoms must line up regardless of intrinsic content size. Different-shaped vizes (gauge / line chart / bars) live inside the same body box and centre vertically — they don't get to dictate column height. Axis labels, legends, and summary text live in the footer slot, not inline at the bottom of the body, so they share a y-line across columns. This is non-negotiable: a stair-step layout where one column is taller than its peer reads as careless every time.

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

If a rule blocks the task, surface the tension before working around it.
