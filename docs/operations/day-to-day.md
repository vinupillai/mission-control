---
purpose: day-to-day operations — backup, restart, logs, ratecache reset, e-stop
canonical_for: ops
loads_with: 60-setup.md (install) · 62-permissions-and-security.md (security)
---

# Operations

Day-to-day commands for running Mission Control.

## Server

```bash
# Start (preferred — auto-builds UI if needed)
mc serve

# Start in the background, redirect logs
nohup mc serve --no-build > /tmp/mission-control-server.log 2>&1 &

# Health check (or use mc doctor — same info, more checks)
mc status

# Stop
lsof -nP -iTCP:8765 -sTCP:LISTEN | awk 'NR==2 {print $2}' | xargs -r kill

# Restart
lsof -nP -iTCP:8765 -sTCP:LISTEN | awk 'NR==2 {print $2}' | xargs -r kill
sleep 1
nohup mc serve --no-build > /tmp/mission-control-server.log 2>&1 &

# Logs
tail -f /tmp/mission-control-server.log

# Equivalent without the CLI (e.g. for systemd / launchd)
python3 scripts/server.py     # honours MC_PORT, no auto-build
```

## Dispatcher

```bash
# Status
launchctl list | grep com.missioncontrol

# Stop
launchctl bootout gui/$UID com.missioncontrol.dispatcher

# Re-bootstrap (after edits to the plist or python version)
launchctl bootout gui/$UID com.missioncontrol.dispatcher
launchctl bootstrap gui/$UID ~/Library/LaunchAgents/com.missioncontrol.dispatcher.plist

# Logs
log show --predicate 'process == "python3" AND subsystem == "com.missioncontrol.dispatcher"' --info --last 1h
```

## Database

```bash
# Backup (online-safe, doesn't block readers)
sqlite3 ~/.mission-control/mission-control.db ".backup ~/Backups/mc-$(date +%F).db"

# Restore
cp ~/Backups/mc-2026-05-04.db ~/.mission-control/mission-control.db

# Wipe (clean reinstall — keeps substrates, just resets MC's view)
launchctl bootout gui/$UID com.missioncontrol.dispatcher
rm ~/.mission-control/mission-control.db
# Restart server.py — init_schema() rebuilds; next ingest pass repopulates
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

## Emergency stop

When dispatcher children are misbehaving (a stream-mode child stuck in a HITL loop, a classic-mode child consuming too many tokens), `/e-stop` in the UI is the fastest path.

CLI:

```bash
# List active dispatched children
ls ~/.mission-control/.tmp/queue/pids/

# Stop all
for pid in ~/.mission-control/.tmp/queue/pids/*; do
  kill "$(basename $pid)" 2>/dev/null
  rm "$pid"
done
```

Interactive `claude` sessions in **other terminals** survive — the PID-marker mechanism means only dispatched children are reachable. → `62-permissions-and-security.md`.

## Common debugging

| Symptom | Likely cause | Fix |
|---|---|---|
| Dashboard shows zeros | No active runtime | `/onboarding` → Add → Activate |
| Codex sessions show 0 cost | Codex token-delta bug (cross-midnight) | Pending fix in `14-ingest.md#known-bugs` — workaround: ignore today's Codex cost until session ends |
| 422 on every API call | Frontend forgot `?runtime=` | `withRuntime()` injection broke; check `lib/api.ts` |
| Dispatcher not running | launchd plist points at wrong python | Re-run `./install.sh` to rewrite |
| Telegram silent | Bot token / chat id wrong, or `parse_mode` slipped in | Check `~/.zshrc`; verify bot token; confirm no `parse_mode` in code |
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
