---
purpose: security posture — bind, write allowlist, path traversal, PID-marker stop
canonical_for: security review
loads_with: 41-dispatcher.md (PID markers) · 40-closing-loop.md (substrate writes)
---

# Permissions & security

Mission Control is local-only. The security model is "trust the user; defend against accidents and against shell escape from spawned children".

## Bind and exposure

| Surface | Bind | Auth |
|---|---|---|
| FastAPI server | `127.0.0.1:8765` | none |
| Vite dev server | `127.0.0.1:5173` | none |
| Telegram outbound | external (telegram.org HTTPS) | bot token |

OTLP ingest (`/v1/logs`, `/v1/metrics`) is documented in the architecture but the handlers are not currently registered — see `docs/architecture/otel-ingest.md` for the original contract.

**Loopback-only by design.** No external listener. CORS allows `127.0.0.1:5173` and `127.0.0.1:4173` only.

If you SSH-tunnel the port to another machine, you've just exposed an unauthenticated API to that machine. Don't do that.

## Substrate-write allowlist

`_validate_action_path()` in `server.py` is the central guard for every closing-loop write. The path must:

1. Be inside one of `manifest.substrate.allowed_write_roots` for the active runtime, **or** inside the user's repo cwd (for `<repo>/CLAUDE.md` / `<repo>/AGENTS.md`).
2. Not contain `..`.
3. Not be a symlink that escapes the allowed root.

A direct `POST /api/actions/create-skill` with `target_path = '/etc/passwd'` returns 400.

## Path traversal — live messages

`POST /api/live-messages/{session_id}` writes to `.tmp/mission-control-queue/{sid}.jsonl`. The `session_id` must validate as a UUID before the file open — anything else returns 400. Without this, a crafted `session_id = '../../../etc/passwd'` could write outside the queue dir.

## PID-marker emergency stop

macOS 12+ blocks `ps eww` env-var disclosure at user privilege. So Mission Control can't introspect a process's env to find its `ATOMICOPS_DISPATCHED=1` marker.

Mechanism: dispatcher writes `.tmp/mission-control-queue/pids/{pid}` on spawn, deletes on exit. The stop endpoint:

1. Lists `.tmp/mission-control-queue/pids/*`.
2. For each pid, verifies via `ps -p {pid} -o command=` that argv contains `claude` and `-p` (defends against PID recycling — if the OS reused the pid for a different process, the argv check fails and the kill is skipped).
3. Sends `SIGTERM`.

Result: only dispatched children are reachable. Interactive `claude` sessions in other terminals are invisible to the stop endpoint and survive.

## Concurrent-write protection

| Surface | Mechanism |
|---|---|
| Dispatcher claim race | `UPDATE ops_tasks SET status='running' WHERE id=? AND status='pending'` with rowcount check |
| Schedule materialization race | `BEGIN IMMEDIATE` transaction so concurrent heartbeats can't double-materialize |
| Lifecycle transitions | `BEGIN IMMEDIATE` so two browser tabs hitting `/lifecycle` can't race |
| settings.json merge | Read → modify → atomic temp+rename; backup file `.bak.<ts>` before write |

## Telegram contents

Plain text only. **Drop `parse_mode` entirely.** DB-sourced content (errors, prompts, code snippets) contains unescaped backticks / asterisks / underscores. Any of these in HTML or Markdown mode silently fails parsing on Telegram's side and creates infinite retry loops. → `42-telegram.md`.

## OTLP contract (reserved)

When the OTLP fast path is wired, per-row try/except inside the batch is mandatory — Claude Code does NOT retry on 200, so dropping a malformed row must not poison the batch. **Always return 200**. Count drops to stderr. Currently the handlers are not registered.

## What's NOT defended

- **Local file-system snooping.** A malicious actor with shell access to the user's account can read `~/.mission-control/mission-control.db` directly. The dashboard doesn't add encryption beyond what the OS provides.
- **Substrate write by other agents.** If another agent on the user's machine writes to `~/.claude/skills/`, Mission Control will pick it up on the next sync.
- **Telegram bot credentials.** They live in env vars; not encrypted at rest.

These are accepted risks for a local-only tool.

## Reset to clean state

```bash
# Stop everything
launchctl bootout gui/$UID com.missioncontrol.dispatcher
launchctl bootout gui/$UID com.missioncontrol.notifier
lsof -nP -iTCP:8765 -sTCP:LISTEN | awk 'NR==2 {print $2}' | xargs -r kill

# Wipe data
rm -rf ~/.mission-control/
rm -rf ~/Library/LaunchAgents/com.missioncontrol.*

# Substrate is preserved — Claude Code / Codex are untouched
```

## Audit considerations

Every closing-loop write produces an `actions_log` row with the unified diff. Reversal flips the row to `reverted` (append-only — never deleted). So the full history of substrate mutations is queryable:

```sql
SELECT created_at, kind, target_path, status FROM actions_log ORDER BY created_at DESC LIMIT 100;
```
