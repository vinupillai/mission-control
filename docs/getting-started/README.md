# Getting started

The path from clone to a populated dashboard. Works the same on macOS, Linux, and Windows.

| Doc                              | When to read                                                                                                  |
| :------------------------------- | :------------------------------------------------------------------------------------------------------------ |
| [Quick start](quickstart.md)     | Five-minute install + first run                                                                               |
| [Setup](setup.md)                | Comprehensive: prerequisites, `install.py` flags, Engineer 360 SDK, env vars, file layout                     |
| [Auto-start →](../operations/auto-start.md) | Optional per-OS login auto-start (macOS launchd / Linux systemd / Windows Task Scheduler) |
| [CLI (`mc`) →](../operations/cli.md) | Every command, every flag, env vars, exit codes, examples                                                  |

## The flow

1. Clone the repo, run `python3 install.py` (or `python install.py` on Windows). Python deps install, UI builds, data directory created, `mc` launcher dropped onto PATH, rate-card cache warmed.
2. Run `mc serve` to start the FastAPI server at `http://127.0.0.1:8765/`.
3. First-run redirect lands you on `/onboarding` (the Discovery surface). Add at least one runtime → Activate → wait 3–8 s for the initial ingest.
4. Continue to `/today`. The dashboard is populated.

Verify from your terminal at any point: `mc doctor` (health checks, exits non-zero on red), `mc status` (server + sync + runtimes overview), or `curl http://127.0.0.1:8765/api/health`.

## Prerequisites

- **macOS / Linux / Windows.** All three work out of the box via `python install.py`.
- **Python ≥ 3.10** (macOS-shipped 3.9 won't work — use brew, pyenv, or python.org).
- **Node ≥ 22**.
- A supported runtime CLI installed: Claude Code (`@anthropic-ai/claude-code`). Codex support is planned.

Detailed walk-through with per-OS troubleshooting: [setup.md](setup.md).

## After install

Most likely next read: [Features → Runtime lifecycle](../features/runtime-lifecycle.md) — Discover / Add / Activate / Pause / Remove / Rescan, the state machine that controls which runtimes Mission Control tracks.

Then: [Features → Today hub](../features/today-hub.md) — the daily landing page.

If you want the dashboard to start automatically at login (instead of running `mc serve` manually each session), see [Auto-start](../operations/auto-start.md) — it's opt-in per OS.
