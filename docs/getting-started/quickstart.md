---
purpose: install Mission Control and open the dashboard for the first time
canonical_for: first-run setup
loads_with: setup.md (deeper install) · ../features/runtime-lifecycle.md (the Discovery flow once installed)
---

# Quickstart

Five-minute path from clone to populated dashboard. Works the same on macOS, Linux, and Windows.

## Prerequisites

- **Python ≥ 3.10**. Verify: `python3 --version` (macOS / Linux) or `python --version` (Windows). macOS-shipped 3.9 won't work — use brew, pyenv, or python.org.
- **Node ≥ 22**. Verify: `node --version`.
- **Git** to clone the repo.
- A supported runtime CLI: Claude Code (`npm i -g @anthropic-ai/claude-code`). Codex support is planned.

## Install

```bash
git clone <repo-url> mission-control
cd mission-control
python3 install.py        # macOS / Linux
# or:
python install.py         # Windows / wherever `python` is the python3 alias
```

`install.py` is the single cross-platform entry point. It's idempotent — re-running upgrades deps and rebuilds the UI; never destroys `.env`, the database, or an existing launcher pointing elsewhere. In order, it:

1. Verifies prerequisites (Python ≥ 3.10, Node ≥ 22 unless `--skip-ui`).
2. Creates the data directory (`~/.mission-control/` on Unix, `%USERPROFILE%\.mission-control\` on Windows — honours `MC_DATA_DIR`).
3. Scaffolds `.env` from `.env.example` (chmod 600 on POSIX).
4. Installs Python deps (`pip install -r scripts/requirements.txt`, with `--user` outside a venv and a PEP 668 retry if needed).
5. Builds the frontend (`cd ui && npm install && npm run build`).
6. Drops a launcher onto your PATH:
   - **macOS / Linux:** symlinks `bin/mc` → `~/.local/bin/mc`.
   - **Windows:** writes `mc.bat` to `%USERPROFILE%\AppData\Local\Programs\mission-control\`.
7. Warms the rate-card cache so the first dashboard view shows real prices, not $0.

Useful flags: `--skip-ui`, `--skip-deps`, `--bin-dir DIR`.

If the launcher directory isn't on your `$PATH`, the installer prints the exact line to add.

## Run

```bash
mc serve
```

Then open `http://127.0.0.1:8765/` in your browser:

| Platform | One-liner |
|---|---|
| macOS | `open http://127.0.0.1:8765/` |
| Linux | `xdg-open http://127.0.0.1:8765/` |
| Windows | `start http://127.0.0.1:8765/` |

`mc serve` runs in the foreground. Press **Ctrl+C** to stop it. Close the terminal, dashboard stops.

If you want the dashboard to start automatically at login, see [auto-start.md](../operations/auto-start.md) for per-OS instructions (macOS launchd, Linux systemd user unit, Windows Task Scheduler). It's opt-in and reversible.

## First-run flow

If no runtimes have been ingested, the app redirects to `/onboarding` (the Discovery page). You'll see one card per registered runtime:

- **Detected** — Claude Code at `~/.claude/projects/`. Click **Add** → card flips to *paused*. Click **Resume** → ingest fires immediately. The card pulses `chart-1` while ingesting (3–8 s for typical workspaces), then settles to `chart-2` (tracking).
- **Not installed** — dashed-border card with an `npm i -g …` install hint. Run the command, then click "Refresh detection".

After at least one runtime is active, navigate to `/today`. The KPI strip populates within one ingest cycle.

Full lifecycle semantics + every UX flow: [Runtime lifecycle](../features/runtime-lifecycle.md).

## Verify

The CLI is the fastest verification path:

```bash
mc doctor       # health checks; exits 1 on red
mc status       # server up? sync timestamp? runtimes?
mc summary      # today's KPIs from the dashboard, in your terminal
```

Or talk to the API directly:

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
| `Address already in use` on 8765 | Old server still running | macOS / Linux: `lsof -nP -iTCP:8765 -sTCP:LISTEN` then kill the PID. Windows: `netstat -ano \| findstr :8765` then `taskkill /PID <pid> /F`. Or just: `mc serve --port 8766` |
| Today shows zeros | No active runtimes | `/onboarding` → Add a runtime (or `mc doctor` to confirm) |
| 422 from `/api/summary` | Missing `?runtime=` | Every data endpoint requires it. The CLI sends it automatically. |
| Fresh DB but Today still empty | Background sync not yet completed | `mc sync` to trigger immediately, or wait one sync tick (10 s default) |
| `mc: command not found` (Unix) / not recognized (Windows) | Launcher directory not on PATH | Re-run `install.py` (it prints the export line); or add `~/.local/bin` (Unix) or `%USERPROFILE%\AppData\Local\Programs\mission-control` (Windows) to PATH manually |
| `mc serve` builds the UI on every start | `ui/dist` is missing | First run only. After build, subsequent boots skip it |
| Cost displays show $0 across the dashboard | Rate cache empty (network was down at install) | `mc rates --refresh --force`; the server retries automatically on 5m/15m/1h/6h backoff |

Deeper ops + per-OS gotchas: [setup.md](setup.md) and [../operations/README.md](../operations/README.md).
