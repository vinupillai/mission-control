# Getting started

The path from clone to a populated dashboard.

| Doc                              | When to read                                                                                                  |
| :------------------------------- | :------------------------------------------------------------------------------------------------------------ |
| [Quick start](quickstart.md)     | Five-minute install + first run                                                                               |
| [Setup](setup.md)                | Comprehensive: prerequisites, launchd dispatcher, Telegram bridge, Engineer 360 SDK, env vars, file layout    |

## The flow

1. Clone the repo, run `./install.sh`. Python deps install, launchd jobs register, `~/.mission-control/` directory created.
2. Start the backend (`python3 scripts/server.py`) and the UI dev server (`cd ui && npm run dev`).
3. Open `http://127.0.0.1:5173/`.
4. First-run redirect lands you on `/onboarding` (the Discovery surface). Add at least one runtime → Activate → wait 3–8 s for the initial ingest.
5. Continue to `/today`. The dashboard is populated.

## Prerequisites

- macOS (Linux supported for the FastAPI backend; the launchd dispatcher needs porting).
- Python ≥ 3.10.
- Node ≥ 22.
- At least one runtime CLI installed: Claude Code (`@anthropic-ai/claude-code`) or Codex (`@openai/codex`).

Detailed walk-through with troubleshooting: [setup.md](setup.md).

## After install

Most likely next read: [Features → Runtime lifecycle](../features/runtime-lifecycle.md) — Discover / Add / Activate / Pause / Remove / Rescan, the state machine that controls which runtimes Mission Control tracks.

Then: [Features → Today hub](../features/today-hub.md) — the daily landing page.
