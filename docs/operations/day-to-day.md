---
purpose: day-to-day operations — backup, restart, logs, ratecache reset, e-stop
canonical_for: ops
loads_with: 60-setup.md (install) · 62-permissions-and-security.md (security)
---

# Operations

Day-to-day commands for running Mission Control.

## Server

`./install.sh` registers `com.missioncontrol.server` (RunAtLoad + KeepAlive)
so the FastAPI app is always running. Manage it with `mc service`:

```bash
# Status (loaded? PID? /api/health responding?)
mc service status

# Cycle the running process (after `git pull`)
mc service restart

# Tail logs
mc service logs -f

# Unload (no auto-start at next login)
mc service stop

# Re-load
mc service start
```

If you skipped launchd at install (`./install.sh --no-launchd`) or you're
on a non-macOS box, run it manually:

```bash
mc serve                         # foreground; Ctrl-C to stop
mc serve --reload                # auto-restart on Python changes (backend dev)
nohup mc serve --no-build > /tmp/mission-control-server.log 2>&1 &
```

## Database

```bash
# Backup (online-safe, doesn't block readers)
sqlite3 ~/.mission-control/mission-control.db ".backup ~/Backups/mc-$(date +%F).db"

# Restore
cp ~/Backups/mc-2026-05-04.db ~/.mission-control/mission-control.db

# Wipe (clean reinstall — keeps substrates, just resets MC's view)
mc service stop
rm ~/.mission-control/mission-control.db
mc service start                 # init_schema() rebuilds; next ingest pass repopulates
```

## Per-runtime data wipe

Use the UI: `/onboarding` → Remove. The DELETE endpoint is single-transaction across `sessions`, `tool_calls`, `session_token_deltas`, `actions_log`, `sync_state`, and `runtime_lifecycle`.

CLI equivalent:

```bash
curl -X DELETE 'http://127.0.0.1:8765/api/runtimes/codex/data'
```

The session log files on disk are NOT touched — re-adding the runtime later rebuilds from JSONL. → `13-runtime-lifecycle.md`.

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


Interactive `claude` sessions in **other terminals** survive — the PID-marker mechanism means only dispatched children are reachable. → `62-permissions-and-security.md`.

## Common debugging

| Symptom | Likely cause | Fix |
|---|---|---|
| Dashboard shows zeros | No active runtime | `/onboarding` → Add → Activate |
| Codex sessions show 0 cost | Codex token-delta bug (cross-midnight) | Pending fix in `14-ingest.md#known-bugs` — workaround: ignore today's Codex cost until session ends |
| 422 on every API call | Frontend forgot `?runtime=` | `withRuntime()` injection broke; check `lib/api.ts` |
| Dispatcher not running | launchd plist points at wrong python | Re-run `./install.sh` to rewrite |
| Replay page slow / blank | Session has > 3000 events; `max_events` cap hit | Reduce events or raise the URL `?max_events=` |
| Onboarding shows old runtimes after Remove | Frontend cache stale | Hard refresh (⌘⇧R) — invalidates `useRuntimes` |

## Performance

- DB grows ~1-2 MB per session-day; 1 year heavy = ~500 MB. No automatic retention; manually trim. → `11-database-schema.md#retention`.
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
