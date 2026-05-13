# `mc` — Mission Control CLI

A stdlib-only Python CLI that runs and observes the FastAPI server. Use it
for first-run setup (`mc serve`), scripting / cron / pre-commit (`mc doctor`,
`--json` output), terminal-only workflows when you don't want to leave your
shell, and as the first stop when something seems off.

The CLI ships as `scripts/cli.py` with a Bash wrapper at `bin/mc` (POSIX) and a Batch wrapper at `bin/mc.bat` (Windows). **You don't usually install it manually** — `python install.py` drops the right launcher onto your PATH automatically. The next sections only matter if you want to relocate it after the fact.

## Install

`python install.py` does this for you. To do it manually:

```bash
# macOS / Linux
ln -s "$(pwd)/bin/mc" ~/.local/bin/mc

# Windows (PowerShell)
copy bin\mc.bat $env:USERPROFILE\AppData\Local\Programs\mission-control\mc.bat
```

Then:

```bash
mc --help
```

No pip install, no venv. The wrapper invokes `python3 scripts/cli.py` (or `python scripts/cli.py` on Windows) under the hood. Requires Python ≥ 3.10 (already a project prerequisite). If `python3` isn't on `PATH`, set `MC_PYTHON=/path/to/python3` and the wrapper will use it instead.

## Environment

| Var               | Default                                  | Effect                                              |
| :---------------- | :--------------------------------------- | :-------------------------------------------------- |
| `MC_SERVER`       | `http://127.0.0.1:8765`                  | Server URL. Override with `--server`.               |
| `MC_RUNTIME`      | `claude_code`                            | Active runtime id. Override with `-r` / `--runtime`. |
| `MC_PORT`         | `8765`                                   | Default port for `mc serve` (also used by `python3 scripts/server.py`). |
| `MC_DATA_DIR`     | `~/.mission-control`                     | Where the SQLite db lives (used by `mc doctor`).    |
| `MC_HTTP_TIMEOUT` | `10`                                     | Per-request timeout for the CLI's HTTP client.      |
| `MC_PYTHON`       | `python3`                                | Interpreter the `bin/mc` wrapper invokes.           |
| `NO_COLOR`        | (unset)                                  | Set to any value to disable ANSI colour.            |

Global flags work on every command:

| Flag           | Effect                                                                     |
| :------------- | :------------------------------------------------------------------------- |
| `--server URL` | Override `MC_SERVER`.                                                      |
| `-r ID`        | Override `MC_RUNTIME` (e.g. `mc -r claude_code status`; future runtimes such as `codex` slot in the same way).                          |
| `--json`       | Emit machine-readable JSON to stdout instead of human-readable tables.     |
| `--no-color`   | Disable ANSI colour even when stdout is a TTY (also: `NO_COLOR=1`).         |
| `-h` / `--help` | Print the inline help. Works at every level: `mc --help`, `mc service --help`. |

## Commands at a glance

| Command                       | What it does                                                                |
| :---------------------------- | :-------------------------------------------------------------------------- |
| **Server lifecycle**          |                                                                             |
| `mc serve`                    | Start the server in the foreground (the default way to run it).             |
| `mc service status`           | (macOS only, when login auto-start is configured) Is the launchd-managed server loaded + responding? On Linux / Windows, prints a pointer to the auto-start doc. |
| `mc service restart`          | (macOS only) Cycle the running launchd-managed server.                       |
| `mc service logs [-f]`        | (macOS only) Tail `/tmp/mission-control-server.{log,err}`.                  |
| `mc status`                   | Server up? When was the last sync? Which runtimes are present?              |
| `mc doctor`                   | Seven diagnostic checks. Exits non-zero on red — wire into cron.            |
| `mc sync`                     | Trigger an ingest pass (incremental by default, `--force` for re-parse).    |
| **Runtimes**                  |                                                                             |
| `mc runtimes`                 | List registered runtimes with detection state, version, capabilities.       |
| **Daily numbers**             |                                                                             |
| `mc summary`                  | KPI strip — sessions, tokens, cost, tool calls, errors, cache hit rate.     |
| `mc activity`                 | Per-day heatmap rows: sessions / tokens / cost.                             |
| `mc tokens`                   | Daily token rollup — input / output / cache_r / cost.                       |
| `mc tools`                    | Tool ranking — calls, share, sessions touched, avg latency, errors.        |
| `mc cache`                    | Cache hit-rate insights — savings, streak, annualised projection.            |
| `mc context`                  | Context-window leak summary — fresh share, leak per hour, annualised leak.  |
| **Sessions**                  |                                                                             |
| `mc sessions`                 | Recent sessions (filterable by `--project`, `--model`, `--range`).           |
| `mc session <id>`             | Single-session detail (project / model / branch / token breakdown / tools). |
| `mc replay <id>`              | Event stream + peak/last context fill + last N events.                      |
| **Substrate writes**          |                                                                             |
| `mc actions`                  | Recent skill / hook / agent / command / memory / CLAUDE.md actions.          |
| **Rates**                     |                                                                             |
| `mc rates`                    | Cache age, source, upstream URL.                                            |
| `mc rates --refresh`          | Trigger a refresh (`--force` bypasses freshness check).                     |

## Command reference

### `mc serve`

**This is the default way to run the dashboard.** Starts the FastAPI server in the foreground; Ctrl+C to stop. Works the same on macOS, Linux, and Windows.

Auto-builds `ui/dist/` on first run if missing, then execs `python3 -m uvicorn server:app --app-dir scripts ...`. Replaces the calling process so Ctrl-C terminates uvicorn cleanly.

For persistent auto-start at login, see [`auto-start.md`](auto-start.md) — it's opt-in per OS (macOS launchd, Linux systemd user unit, Windows Task Scheduler).

### `mc service` (macOS only, opt-in)

Wraps `launchctl` for users who set up the launchd auto-start path described in [`auto-start.md`](auto-start.md). On Linux and Windows, this subcommand prints a one-line pointer to that doc and recommends `mc serve` — it does not pretend to manage services on platforms whose service managers it doesn't speak.

```
mc service status        # is the launchd-managed server loaded + responding?
mc service start         # load the plist (re-enables auto-start)
mc service stop          # unload (no auto-start at next login)
mc service restart       # cycle the running process (kickstart -k)
mc service logs [-n N] [-f]   # tail /tmp/mission-control-server.{log,err}
```

`status` reports informational status when the plist is absent (auto-start isn't configured — that's fine, just run `mc serve`). It exits non-zero when the plist is present but unloaded or unhealthy — useful for scripting on machines that have opted into auto-start.

`restart` polls `/api/health` for up to 60 s before returning so the caller doesn't race the eager startup sync (which can take 30+ s on populated DBs).

```
mc serve [--host HOST] [--port N] [--reload] [--no-build] [--log-level LEVEL]
```

| Flag           | Default      | Effect                                                          |
| :------------- | :----------- | :-------------------------------------------------------------- |
| `--host HOST`  | `127.0.0.1`  | Host to bind. Local-only by default.                            |
| `--port N`     | `MC_PORT` or 8765 | Port to bind.                                              |
| `--reload`     | off          | Watch `scripts/` and restart on change. Dev-mode for backend hacking. |
| `--no-build`   | off          | Skip the auto-build step (fast restart when `ui/dist` is current). |
| `--log-level`  | `info`       | uvicorn log verbosity: `debug` / `info` / `warning` / `error`.   |

### `mc status`

Two API calls (`/api/health` + `/api/runtimes`) rendered as a single
overview: server up state, uptime, sessions / tools / usage-days
indexed, last-sync timestamp + per-runtime counts, DB path, and a table
of every registered runtime.

### `mc doctor`

Seven diagnostic checks, printed as ✓ / ✗:

1. **server reachable** — `/api/health` returns `ok: true`.
2. **db file present** — `~/.mission-control/mission-control.db` exists.
3. **data dir writable** — `~/.mission-control/` is writable.
4. **sessions table readable** — direct SQLite read works (DB not corrupted).
5. **sync recent (≤ 5 min)** — last successful ingest within five minutes.
6. **runtimes detected** — at least one runtime adapter reports `present: true`.
7. **rates cache loaded** — rate-card source is not in error state.

Exit code: `0` when all green, `1` if any failed. Wire it into cron:

```bash
*/15 * * * * /Users/you/projects/mission-control/bin/mc doctor || \
  osascript -e 'display notification "mission-control: doctor failed" with title "MC"'
```

### `mc runtimes`

`/api/runtimes` rendered as a table. Columns: detection (✓/✗), id,
label, lifecycle state (`active` / `paused` / `discovered` / etc.),
version, last-activity age, sorted capability list (truncated to fit).

### `mc sync`

POST `/api/sync`. By default runs an incremental ingest across every
registered runtime — same path the lifespan loop fires every 10 s
(override with the `MC_SYNC_INTERVAL` env on the server).

```
mc sync [--force] [--scope-runtime]
```

| Flag                | Effect                                                                       |
| :------------------ | :--------------------------------------------------------------------------- |
| `--force`           | Full re-parse — adapters with an incremental cursor clear it before walking. |
| `--scope-runtime`   | Restrict the pass to the active runtime (`-r ID`). Without it, all runtimes. |

### `mc summary`

KPI strip for the active runtime. Tokens (with input/output/cache_r/cache_c
breakdown), cache hit rate (percent), cost, sessions, tool calls, errors.

```
mc summary [--range today|7d|30d|all]   # default: today
```

### `mc activity`

Daily heatmap — sessions / tokens / cost, one row per day. The current
day is marked with a `*`.

```
mc activity [--range 7d|30d] [--limit N]   # defaults: 30d, 14
```

### `mc tokens`

Per-day token rollup with input / output / cache_read tokens and cost.

```
mc tokens [--range today|7d|30d] [--limit N]   # defaults: 7d, 14
```

### `mc tools`

Tool ranking by call count. Shows share (% of total calls), sessions
touched, average duration, and errors per tool.

```
mc tools [--range today|7d|30d|all] [--limit N]   # defaults: today, 10
```

### `mc cache`

Cache-insights summary — overall hit rate vs target, today's hit rate,
billable tokens, efficiency multiplier, actual / would-have / savings
cost, streak length, annualised savings projection.

```
mc cache [--range today|7d|30d|all]   # default: 7d
```

### `mc context`

Context-window leak summary — billable tokens, cache reads / creates,
fresh share %, actual / ideal cost, leak (in dollars), leak per hour,
annualised leak. Tone-coded: green if leak < $1, yellow < $10, red ≥ $10.

```
mc context [--range today|7d|30d|all]   # default: today
```

### `mc sessions`

Recent sessions for the active runtime. Filterable.

```
mc sessions [--limit N] [--range today|7d|30d|all] [--project P] [--model M]
            (defaults: limit=20, range=30d)
```

Top line shows the window summary: `N sessions in window · tokens=… ·
cost=… · projects=…`. Then a table: session id (8-char), age,
project (with `~` for home), model, total tokens, cost, tool count,
errors.

### `mc session <session_id>`

Single-session detail. Pulls `/api/sessions/{id}` so you get the full
record: project / model / cwd / git branch, started/ended timestamps,
duration, token breakdown (in / out / cache_r / cache_c), cost, tool
count, errors, assistant/user turn counts. Followed by a table of the
session's top 8 tools with calls + errors.

### `mc replay <session_id>`

Event-stream view of a session — pulls `/api/sessions/{id}/replay`.
Header: total event count, by-kind breakdown (user / thinking /
tool_use / tool_result / assistant / system), peak and last context
fill (token count + age). Then a table of the last N events.

```
mc replay <session_id> [--tail N]   # default tail: 15
```

### `mc actions`

Substrate-write log — every skill / hook / agent / command / memory /
CLAUDE.md preview or install fired by the dashboard's closing-loop
actions. Filterable.

```
mc actions [--limit N] [--kind skill|hook|agent|command|memory|claude_md]
           (default: limit=20)
```

Columns: id, kind, status (preview / installed / uninstalled / error),
created age, target path (with `~` for home).

### `mc rates`

Rate-card status. Without flags, shows the cache source, age, upstream
URL, and last refresh. With `--refresh`, triggers a refresh.

```
mc rates [--refresh [--force]]
```

`--force` bypasses the freshness check (the lifespan loop's default
behaviour is to skip when cache is fresh).

## Examples


```bash
# First run
python install.py && mc serve

# Daily numbers
mc summary --range 7d
mc activity --range 30d --limit 14
mc cache --range 30d

# Drill into a session
mc sessions --range today --limit 5
mc session 8c1d23ac-9c01-4c0e-b3e4-e2b517ad0846
mc replay 8c1d23ac-9c01-4c0e-b3e4-e2b517ad0846 --tail 30

# Multi-runtime (future runtimes will slot into `-r <id>` once registered)
mc -r claude_code status
mc -r claude_code sessions --range 7d

# Scripting (JSON to jq)
mc --json summary | jq .total_tokens
mc --json sessions --limit 1 | jq '.items[0].project'
mc --json doctor | jq '.checks[] | select(.ok == false)'

# Cron / pre-commit health gate
mc doctor || echo "mission-control unhealthy" | mail -s "MC alert" me@example.com
```

## Exit codes

| Code | Meaning                                                                  |
| :--: | :----------------------------------------------------------------------- |
|  0   | Success.                                                                 |
|  1   | `mc doctor` found at least one failed check; `mc service status` reports red; or `mc session` couldn't find the id. |
|  2   | API error — server unreachable, 4xx / 5xx response, or malformed reply. The CLI prints a hint to start the server when the error is "connection refused". |
| 130  | Interrupted (Ctrl-C).                                                    |

## How the runtime flag works

Every command except `mc serve`, `mc service ...`, `mc doctor`, `mc runtimes`,
and `mc rates` (and `mc sync` without `--scope-runtime`) takes the active
runtime as a query parameter. Three ways to set it, in priority order:

1. `-r ID` flag on the command line.
2. `MC_RUNTIME=ID` env var (e.g. in your `.zshrc`).
3. Default: `claude_code`.

Bad runtime ids don't error — the server returns empty / zero results
because every endpoint joins on `runtime = ?`. To verify which runtimes
your server actually knows about: `mc runtimes`.

## What's deliberately not in the CLI

Mirroring 80+ endpoints into 80+ commands would be premature
abstraction. The CLI is for scripting / cron / "is anything broken" use
cases — the dashboard is the rich interactive surface. Notable gaps you
won't find here:

- **Closing-loop substrate writes** (`POST /api/actions/create-skill`, etc.)
  — these mutate `~/.claude/` (and the future `~/.codex/` once Codex
  support ships); the dashboard guides them with diff previews. `mc
  actions` is read-only, by design.
- **Engineer 360°** report generation, the harness charter cell drill-ins,
  patterns-intelligence refresh — interactive, narrative, dashboard-native.
- **Runtime lifecycle** mutations (`activate` / `pause` / `remove`) — they
  trigger UI confirmation flows and post-action ingests; doing them
  blindly from a script is footgun-prone.

If you need any of these from a script, hit the API directly with
`curl`. The endpoint catalogue: [docs/reference/api.md](../reference/api.md).
