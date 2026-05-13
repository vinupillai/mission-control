---
purpose: security posture — bind, write allowlist, path traversal, PID-marker stop
canonical_for: security review
loads_with: closing-loop-actions.md (substrate writes)
---

# Permissions & security

Mission Control is local-only. The security model is "trust the user; defend against accidents and against shell escape from spawned children".

## Bind and exposure

| Surface | Bind | Auth |
|---|---|---|
| FastAPI server | `127.0.0.1:8765` | none |
| Vite dev server | `127.0.0.1:5173` | none |

OTLP ingest (`/v1/logs`, `/v1/metrics`) is documented in the architecture but the handlers are not currently registered — see `docs/architecture/otel-ingest.md` for the original contract.

**Loopback-only by design.** No external listener. CORS allows `127.0.0.1:5173` and `127.0.0.1:4173` only.

If you SSH-tunnel the port to another machine, you've just exposed an unauthenticated API to that machine. Don't do that.

## Substrate-write allowlist

`_validate_action_path()` in `server.py` is the central guard for every closing-loop write. The path must:

1. Be inside one of `manifest.substrate.allowed_write_roots` for the active runtime, **or** inside the user's repo cwd (for `<repo>/CLAUDE.md`; future runtimes' equivalents — e.g. `<repo>/AGENTS.md` for Codex — slot in the same way).
2. Not contain `..`.
3. Not be a symlink that escapes the allowed root.

A direct `POST /api/actions/create-skill` with `target_path = '/etc/passwd'` returns 400.

## Concurrent-write protection

| Surface | Mechanism |
|---|---|
| Lifecycle transitions | `BEGIN IMMEDIATE` so two browser tabs hitting `/lifecycle` can't race |
| settings.json merge | Read → modify → atomic temp+rename; backup file `.bak.<ts>` before write |

## OTLP contract (reserved)

When the OTLP fast path is wired, per-row try/except inside the batch is mandatory — Claude Code does NOT retry on 200, so dropping a malformed row must not poison the batch. **Always return 200**. Count drops to stderr. Currently the handlers are not registered.

## What's NOT defended

- **Local file-system snooping.** A malicious actor with shell access to the user's account can read `~/.mission-control/mission-control.db` directly. The dashboard doesn't add encryption beyond what the OS provides.
- **Substrate write by other agents.** If another agent on the user's machine writes to `~/.claude/skills/`, Mission Control will pick it up on the next sync.

These are accepted risks for a local-only tool.

## Reset to clean state

```bash
# 1. Stop the server.
#    Foreground: Ctrl+C
#    macOS launchd auto-start:  launchctl bootout gui/$(id -u)/com.missioncontrol.server
#    Linux systemd auto-start:  systemctl --user stop mission-control
#    Windows Task Scheduler:    Stop-ScheduledTask -TaskName "MissionControl"

# 2. Wipe data
rm -rf ~/.mission-control/                            # macOS / Linux
# Remove-Item -Recurse $env:USERPROFILE\.mission-control   # Windows PowerShell

# 3. (macOS only, if you set up launchd auto-start) remove the plist
rm -f ~/Library/LaunchAgents/com.missioncontrol.server.plist

# Substrate is preserved — Claude Code (and future runtimes) are untouched
```

## Audit considerations

Every closing-loop write produces an `actions_log` row with the unified diff. Reversal flips the row to `reverted` (append-only — never deleted). So the full history of substrate mutations is queryable:

```sql
SELECT created_at, kind, target_path, status FROM actions_log ORDER BY created_at DESC LIMIT 100;
```
