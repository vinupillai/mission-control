---
purpose: launchd-driven task dispatcher — heartbeat, queue, classic vs stream mode
canonical_for: dispatcher pipeline, HITL stream mode, DECISION/INBOX markers
loads_with: 21-screens-live.md (Decisions tab) · 42-telegram.md (inbound bridge)
---

# Task dispatcher

A separate process from `server.py`. launchd-driven (`com.missioncontrol.dispatcher`). Runs every 120 s. Owns the `ops_tasks` queue.

## Why a separate process

Pending tasks must run on schedule even when the dashboard isn't open. Splitting also isolates blast radius: a hung dispatcher child can't take down the read API.

## Heartbeat — the 120-s loop

`scripts/.../mission-control/heartbeat.py`. On each tick:

1. **Materialise schedules** — `BEGIN IMMEDIATE` transaction so concurrent heartbeats can't double-materialize. For each due cron entry, insert a row into `ops_tasks` with `status='pending'`.
2. **Claim a task** — atomic `UPDATE ops_tasks SET status='running' WHERE id=? AND status='pending'`. The rowcount check prevents the daemon and a manual `--once` invocation from racing.
3. **Spawn the child** — `claude -p` (or the runtime's dispatcher CLI from `manifest.vocab.dispatcher_cli`) with the task's prompt + arguments. Two modes:
   - `classic` — one-shot. Captures stdout, writes to `ops_tasks.output`, sets `status='done'` or `'failed'`.
   - `stream` — interactive. Stays running, parses output for HITL markers.
4. **Write PID marker** — `.tmp/mission-control-queue/pids/{pid}` for the emergency-stop mechanism. Deleted on exit.

## Stream mode + HITL

The dispatcher monitors stdout for two markers:

- **`DECISION:`** — followed by a question the model wants the user to answer. Inserts a row into `ops_decisions` with status `pending`. Surfaced in `/live?tab=decisions`. The user replies inline; the response is written to the child's stdin pipe; the child resumes; the row flips to `answered`.

- **`INBOX:`** — followed by a non-blocking notification. Written to `notification_log`; surfaced in the dashboard's notifier and (optionally) Telegram outbound.

The fence-aware parser skips triple-backtick fenced blocks line-by-line (so a code example showing the marker doesn't trigger HITL).

## `ops_decisions` deduplication

UNIQUE partial index `UNIQUE(session_id, prompt) WHERE session_id IS NOT NULL`. Prevents duplicate marker lines from inserting twice. Endpoint uses `INSERT OR IGNORE` and returns `{id, created: bool}`.

## `ops_tasks` schema

| Column | Purpose |
|---|---|
| `id` | PK |
| `prompt` | The seed prompt for `claude -p` |
| `mode` | `classic` or `stream` |
| `model` | Pinned model |
| `cwd` | Working dir for the spawned child |
| `status` | `pending` / `running` / `done` / `failed` |
| `created_at` / `started_at` / `ended_at` | timestamps |
| `output` | Captured stdout (classic) or last N KB (stream) |
| `error` | Captured stderr / exception |
| `pid` | OS pid while running |

## Defaults for UI-created tasks

- **Default mode = `stream`** (Interactive) per the build spec. Labels:
  - "Reply mid-run from the dashboard" (stream)
  - "Fire and forget — no back-and-forth" (classic)
- Path traversal: `session_id` for the live-message endpoint must be a UUID before writing to `.tmp/mission-control-queue/{sid}.jsonl`.

## Rerun gating

Only allowed on `status='failed'` (returns 400 otherwise). Frontend gates on `task.status === 'failed'`, not `done`.

## Emergency stop

`/e-stop` POSTs to a stop endpoint. Server:

1. Reads `.tmp/mission-control-queue/pids/*` for live PIDs.
2. For each, verifies via `ps -p {pid} -o command=` that argv contains `claude` and `-p` (defends against PID recycling).
3. Sends `SIGTERM`.

PID-marker mechanism — not env-var scanning — because macOS 12+ blocks `ps eww` env-var disclosure at user privilege.

Interactive `claude` sessions in **other terminals** survive — only dispatched children get killed.

## launchd interpreter

The plist must NOT hardcode `/usr/bin/python3` — that's macOS-shipped 3.9 and breaks anything using 3.10+ syntax. Point to homebrew or venv Python via the `{{PYTHON}}` substitution baked into the plist template.

## Cron weekday convention

The composer must match the heartbeat parser. Mission Control uses **Python's `dt.weekday()` (Mon=0..Sun=6)**. Mapping that against POSIX cron's Sun=0..Sat=6 is a constant trap — pin both ends.
