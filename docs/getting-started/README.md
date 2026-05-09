# Getting started

The path from clone to a populated dashboard.

| Doc                              | When to read                                                                                                  |
| :------------------------------- | :------------------------------------------------------------------------------------------------------------ |
| [Quick start](quickstart.md)     | Five-minute install + first run                                                                               |
| [Setup](setup.md)                | Comprehensive: prerequisites, install.sh flags, launchd plist, Engineer 360 SDK, env vars, file layout                       |
| [CLI (`mc`) →](../operations/cli.md) | Every command, every flag, env vars, exit codes, examples                                                  |

## The flow

1. Clone the repo, run `./install.sh`. Python deps install, UI builds, `~/.mission-control/` directory created, `mc` symlinked into `~/.local/bin/`, launchd plist registered + loaded so the FastAPI server is already running.
2. Open `http://127.0.0.1:8765/`.
3. First-run redirect lands you on `/onboarding` (the Discovery surface). Add at least one runtime → Activate → wait 3–8 s for the initial ingest.
4. Continue to `/today`. The dashboard is populated.

Verify from your terminal at any point: `mc service status` (is the launchd-managed server responding?), `mc doctor` (seven health checks, exits non-zero on red), or `mc status` (server + sync + runtimes overview).

## Prerequisites

- macOS (Linux supported for the FastAPI backend; the launchd plist auto-start needs porting to systemd or equivalent — `mc serve` works fine in the meantime).
- Python ≥ 3.10.
- Node ≥ 22.
- At least one runtime CLI installed: Claude Code (`@anthropic-ai/claude-code`) or Codex (`@openai/codex`).

Detailed walk-through with troubleshooting: [setup.md](setup.md).

## After install

Most likely next read: [Features → Runtime lifecycle](../features/runtime-lifecycle.md) — Discover / Add / Activate / Pause / Remove / Rescan, the state machine that controls which runtimes Mission Control tracks.

Then: [Features → Today hub](../features/today-hub.md) — the daily landing page.
