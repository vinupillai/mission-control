---
purpose: install Mission Control and open the dashboard for the first time
canonical_for: first-run setup
loads_with: setup.md (deeper install) · ../features/runtime-lifecycle.md (the Discovery flow once installed)
---

# Quickstart

Five-minute path from clone to populated dashboard.

## Prerequisites

- macOS (Linux works for the FastAPI backend; the launchd auto-start plist needs porting to systemd or equivalent).
- **Python ≥ 3.10**. Verify: `python3 --version`. macOS-shipped 3.9 won't work — use brew or pyenv.
- **Node ≥ 22**. Pinned for macOS 11 compatibility — see [setup.md](setup.md) for the reasoning.
- A supported runtime CLI installed: Claude Code (`npm i -g @anthropic-ai/claude-code`). Codex support is planned.

## Install

![&#x60;./install.sh&#x60; output — prerequisite check, plist install, server-up confirmation](../_screenshots/quickstart/install-output.png)


```bash
git clone <repo-url> mission-control
cd mission-control
./install.sh
```

`./install.sh` is idempotent — re-running upgrades deps and rebuilds the UI; never destroys `.env`, the database, or a symlink that points elsewhere. It does, in order:

1. Verifies prerequisites (Python ≥ 3.10, Node ≥ 22 unless `--skip-ui`).
2. Creates `~/.mission-control/` for the SQLite store (honours `MC_DATA_DIR`).
3. Scaffolds `.env` (chmod 600) — only when no `.env` exists yet.
4. Installs Python deps (`pip install --user -r scripts/requirements.txt`, or into the active venv if one is detected).
5. Builds the frontend (`cd ui && npm install && npm run build`).
6. Symlinks `bin/mc` into `~/.local/bin/mc` so the CLI is on your PATH.
7. Registers `com.missioncontrol.server.plist` (`RunAtLoad=true`, `KeepAlive=true`) and loads it via `launchctl` so the FastAPI server is already running. Skipped with `--no-launchd`.

Useful flags: `--no-launchd`, `--bin-dir DIR`, `--skip-ui`, `--skip-deps`.

If `~/.local/bin` isn't on your `$PATH`, the installer prints the line you need to add to your shell rc.

## Run

```bash
open http://127.0.0.1:8765/
```

That's it. `./install.sh` registered a launchd plist (`com.missioncontrol.server`) that boots the FastAPI server at login and auto-restarts it on crash — there's nothing else to start.

Manage it with `mc service`:

```bash
mc service status      # is the launchd-managed server running?
mc service restart     # cycle the running process (kickstart -k)
mc service stop        # unload the plist (no auto-start at next login)
mc service start       # re-load (re-enables auto-start)
mc service logs -f     # follow /tmp/mission-control-server.{log,err}
```

If you skipped launchd at install time (`./install.sh --no-launchd`) or you're on a non-macOS machine, run the server in a terminal yourself:

```bash
mc serve               # builds ui/dist on first run; Ctrl-C to stop
mc serve --reload      # auto-restart on Python file changes (backend dev)
```

## First-run flow

![&#x60;/onboarding&#x60; — first detected runtime ready to Add + Activate](../_screenshots/quickstart/onboarding-first-run.png)

If no runtimes have ever been ingested, the app redirects to `/onboarding` (the Discovery page). You'll see one card per registered runtime:

- **Detected** — Claude Code at `~/.claude/projects/`. Click **Add** → card flips to *paused*. Click **Resume** → ingest fires immediately. The card pulses `chart-1` while ingesting (3–8 s for typical workspaces), then settles to `chart-2` (tracking).
- **Not installed** — dashed-border card with an `npm i -g …` install hint. Run the command, then click "Refresh detection".

After at least one runtime is active, navigate to `/today`. The KPI strip populates within one ingest cycle.

![&#x60;/today&#x60; — populated landing view after the first ingest pass](../_screenshots/quickstart/today-populated.png)

Full lifecycle semantics + every UX flow: [Runtime lifecycle](../features/runtime-lifecycle.md).

## Verify

The CLI is the fastest verification path:

```bash
mc doctor       # 7 health checks; exits 1 on red
mc status       # server up? sync timestamp? runtimes?
mc summary      # today's KPIs from the dashboard, in your terminal
```

Or, equivalently, talk to the API directly:

```bash
curl -s http://127.0.0.1:8765/api/health | python3 -m json.tool
curl -s 'http://127.0.0.1:8765/api/runtimes' | python3 -m json.tool
```

The first should return `{"ok": true, ...}`; the second lists every registered runtime with `lifecycle_status`, `present`, `version`, `capabilities`.

## Development mode (only if you're hacking on the UI)

If you're editing TSX and want hot-module reload:

```bash
# Terminal 1 — backend
mc serve

# Terminal 2 — Vite dev server with HMR
cd ui && npm run dev
```

Open `http://127.0.0.1:5173/`. Vite proxies `/api/*` to the backend on `127.0.0.1:8765`. You don't need this for normal use — `mc serve` already serves the production-built dashboard.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `Address already in use` on 8765 | Old server still running | `lsof -nP -iTCP:8765 -sTCP:LISTEN` then kill the PID; or `mc serve --port 8766` |
| Today shows zeros | No active runtimes | `/onboarding` → Add a runtime (or `mc doctor` to confirm) |
| 422 from `/api/summary` | Missing `?runtime=` | Every data endpoint requires it. The CLI sends it automatically. |
| Fresh DB but Today still empty | Background sync not yet completed | `mc sync` to trigger immediately, or wait one sync tick (10 s default) |
| `mc: command not found` | `~/.local/bin` not on PATH | Re-run `./install.sh` (it warns); or add `export PATH="$HOME/.local/bin:$PATH"` to your shell rc |
| `mc serve` builds the UI on every start | `ui/dist` is missing | First run only. After the build commits, subsequent boots skip the build. |

Deeper ops + macOS-specific gotchas: [setup.md](setup.md) and [../operations/README.md](../operations/README.md).
