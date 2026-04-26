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
