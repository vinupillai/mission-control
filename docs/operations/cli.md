# `mc` — Mission Control CLI

A stdlib-only Python CLI that wraps the FastAPI server on
`127.0.0.1:8765`. Use it for scripting, cron, terminal-only workflows,
and as the "is anything broken?" first stop.

## Install

The CLI is shipped as `scripts/cli.py` with a Bash wrapper at `bin/mc`.
Symlink the wrapper onto your `PATH`:

```bash
ln -s "$(pwd)/bin/mc" ~/.local/bin/mc
mc --help
```

No pip install, no venv. Requires Python ≥ 3.10 (already a project
prerequisite). If your `python3` isn't on PATH, set
`MC_PYTHON=/path/to/python3` and the wrapper will use it.

## Environment

| Var            | Default                                  | Effect                                              |
| :------------- | :--------------------------------------- | :-------------------------------------------------- |
| `MC_SERVER`    | `http://127.0.0.1:8765`                  | Server URL. Override with `--server`.               |
| `MC_RUNTIME`   | `claude_code`                            | Active runtime. Override with `-r` / `--runtime`.   |
| `MC_DATA_DIR`  | `~/.mission-control`                     | Where the DB lives (used by `doctor`).              |
| `MC_PYTHON`    | `python3`                                | Interpreter the `bin/mc` wrapper invokes.           |
| `NO_COLOR`     | (unset)                                  | Set to any value to disable ANSI colour.            |

Global flags: `--json` (machine-readable) and `--no-color` work on every
command.

## Commands

```
mc serve [--port N] [--reload] [--no-build]
                                   start the FastAPI server (auto-builds ui/dist)
mc status                          server + DB + sync + runtimes overview
mc doctor                          diagnostic checks (exit 1 on red)
mc runtimes                        list registered runtimes + capabilities
mc sync [--force] [--scope-runtime] trigger an ingest pass
mc summary [--range R]             KPIs for the active runtime
mc sessions [--limit N] [--range R] [--project P] [--model M]
                                   recent sessions
mc rates [--refresh [--force]]     rate-card status / manual refresh
mc tasks list [--status S] [--limit N]
                                   recent ops_tasks rows
mc tasks show <id>                 single task detail (falls back to DB)
mc tasks new --prompt P [--mode stream|classic] [--cwd C] [--model M]
                                   enqueue a task for the dispatcher
```

`mc serve` builds the UI on first run if `ui/dist/index.html` is missing,
then execs `python3 -m uvicorn server:app --app-dir scripts ...`. Use
`--no-build` to skip the auto-build (fast restart when dist is current).
`--reload` enables uvicorn's file-watcher for backend hacking.

Range values: `today` (default for `summary`), `7d`, `30d`, `all`.
`sessions` defaults to `30d`. Mode for `tasks new` defaults to `stream`
(interactive — supports DECISION/INBOX markers).

## Examples

```bash
mc status                          # is the server up? when did it last sync?
mc doctor                          # exits non-zero if anything is red — wire into cron / pre-commit
mc summary --range 7d
mc sessions --range today --limit 5
mc tasks list --status pending
mc tasks new --prompt "Update the changelog for the v0.4 release"
mc sync --force --scope-runtime    # force-rescan only the active runtime
mc -r codex status                 # observe a different runtime without leaving the shell
mc --json summary | jq .total_tokens
```

## Exit codes

| Code | Meaning                                                                  |
| :--: | :----------------------------------------------------------------------- |
|  0   | Success.                                                                 |
|  1   | `mc doctor` found at least one failed check, or `mc tasks show` missed.  |
|  2   | API error — server unreachable, 4xx / 5xx response, or malformed reply.  |
| 130  | Interrupted (Ctrl-C).                                                    |

## Doctor checks

`mc doctor` runs six checks and prints each as ✓/✗:

1. Server reachable (`/api/health` 200).
2. DB file present at `MC_DATA_DIR/mission-control.db`.
3. `MC_DATA_DIR` is writable.
4. `sessions` table is readable (DB not corrupted).
5. Last sync ≤ 5 minutes (anything older is "stale" and exits 1).
6. At least one runtime is detected.
7. Rate cache loaded (warning if upstream errored — counts as failure).

Wire it into a cron or pre-commit if you want the dashboard's silence to
break loudly:

```bash
*/15 * * * * /Users/you/projects/mission-control/bin/mc doctor || \
  osascript -e 'display notification "mission-control: doctor failed" with title "MC"'
```
