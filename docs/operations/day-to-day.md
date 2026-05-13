---
purpose: day-to-day operations — backup, restart, logs, ratecache reset, e-stop
canonical_for: ops
loads_with: setup.md (install) · security.md (security)
---

# Operations

Day-to-day commands for running Mission Control.

## Server

By default Mission Control runs in the foreground via `mc serve`:

```bash
mc serve                         # foreground; Ctrl-C to stop
mc serve --reload                # auto-restart on Python changes (backend dev)
mc serve --port 8766             # alternate port (default 8765)
mc serve --no-build              # skip the auto-rebuild of ui/dist
```

To run in the background without a tty:

```bash
# macOS / Linux
nohup mc serve --no-build > /tmp/mission-control-server.log 2>&1 &

# Windows (PowerShell)
Start-Process -WindowStyle Hidden mc -ArgumentList 'serve','--no-build' -RedirectStandardOutput $env:TEMP\mission-control-server.log
```

For **persistent auto-start at login**, see [`auto-start.md`](auto-start.md) — opt-in per OS:

| OS | Service manager | Manage with |
| :--- | :--- | :--- |
| macOS | launchd | `mc service status / restart / stop / start / logs` |
| Linux | systemd user unit | `systemctl --user status/restart/stop/start mission-control` |
| Windows | Task Scheduler | `Get-/Start-/Stop-ScheduledTask -TaskName "MissionControl"` |

`mc service` wraps `launchctl` on macOS for users who set up the launchd plist via the auto-start doc. On Linux / Windows it prints a one-line pointer to that doc rather than pretending to manage a non-existent service.

## Database

```bash
# Backup (online-safe, doesn't block readers)
sqlite3 ~/.mission-control/mission-control.db ".backup ~/Backups/mc-$(date +%F).db"

# Restore
cp ~/Backups/mc-2026-05-04.db ~/.mission-control/mission-control.db

# Wipe (clean reinstall — keeps substrates, just resets MC's view)
# Stop the server first (Ctrl+C if foreground, or `mc service stop` if you set up
# launchd auto-start on macOS, or `systemctl --user stop mission-control` on Linux,
# or `Stop-ScheduledTask -TaskName "MissionControl"` on Windows).
rm ~/.mission-control/mission-control.db
# Restart: `mc serve` (foreground), or the equivalent service-manager start command.
# init_schema() rebuilds on next boot; next ingest pass repopulates.
```

## Per-runtime data wipe


Use the UI: `/onboarding` → Remove. The DELETE endpoint is single-transaction across `sessions`, `tool_calls`, `session_token_deltas`, `actions_log`, `sync_state`, and `runtime_lifecycle`.

CLI equivalent:

```bash
curl -X DELETE 'http://127.0.0.1:8765/api/runtimes/claude_code/data'
```

The session log files on disk are NOT touched — re-adding the runtime later rebuilds from JSONL. → [runtime-lifecycle.md](../features/runtime-lifecycle.md).

## Rates cache

```bash
# View current state
mc rates

# Reset cache + force refetch from upstream
rm ~/.mission-control/rates-cache.json
mc rates --refresh --force
```

Auto-refreshes every 24 h. The cache lives in `~/.mission-control/rates-cache.json` so a server restart doesn't re-fetch.

## Force-rescan


Use the UI: `/onboarding` → per-runtime Rescan, or "Rescan all runtimes" button.

CLI:

```bash
# Rescan all
mc sync --force

# Rescan one
mc -r claude_code sync --force --scope-runtime
```

Force-rescan clears that runtime's `sync_state` rows, then re-parses every session log file end-to-end. Takes 3–8 s for typical workspaces (50 sessions, ~300 MB JSONL).


Interactive `claude` sessions in **other terminals** survive — the PID-marker mechanism means only dispatched children are reachable. → [security.md](security.md).

## Common debugging

| Symptom | Likely cause | Fix |
|---|---|---|
| Dashboard shows zeros | No active runtime | `/onboarding` → Add → Activate |
| 422 on every API call | Frontend forgot `?runtime=` | `withRuntime()` injection broke; check `lib/api.ts` |
| Dispatcher not running on macOS auto-start | launchd plist points at wrong python | Re-do the auto-start setup in [`auto-start.md`](auto-start.md) with the current `$(command -v python3)` |
| Replay page slow / blank | Session has > 3000 events; `max_events` cap hit | Reduce events or raise the URL `?max_events=` |
| Onboarding shows old runtimes after Remove | Frontend cache stale | Hard refresh (⌘⇧R) — invalidates `useRuntimes` |

## Performance

- DB grows ~1-2 MB per session-day; 1 year heavy = ~500 MB. No automatic retention; manually trim. → `database.md#retention`.
- `/api/patterns/intelligence` is server-side cached for 5 min — don't poll faster.
- `/api/sessions/{id}/replay` is the heaviest endpoint; cap at `max_events=3000` for the UI.
- `useRuntimes` polls every 5 s — cheap (a few stat calls) but fast enough to catch the `ingesting` flag flip.

## Health check

The minimum sanity sequence:

```bash
curl -s -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:8765/api/health'
# expect 200
curl -s 'http://127.0.0.1:8765/api/runtimes' | jq '.items | length'
# expect ≥ 1
curl -s 'http://127.0.0.1:8765/api/summary?runtime=claude_code&range=today' | jq '.sessions, .cost_usd'
# expect numbers
```
