---
purpose: comprehensive install + dependencies + first-run + macOS quirks
canonical_for: setup
loads_with: quickstart.md (5-minute path) · day-to-day.md (day-to-day) · security.md (security review)
---

# Setup

Comprehensive walk-through. The 5-minute path is at `quickstart.md`; this is the deeper reference.

## System requirements

- **macOS 11 (Big Sur) or later** — the auto-start plist uses launchd; the parity harness uses installed Chrome (`channel: 'chrome'` in `playwright.config.ts`) because the bundled chromium-headless-shell needs macOS 12+.
- **Python ≥ 3.10** — the codebase uses `dict[str, Any]` PEP 585 generics and `X | Y` PEP 604 union syntax. macOS-shipped 3.9 will fail at import time.
- **Node ≥ 22** — required by Vite 4.5 and the Node `--experimental-strip-types` flag.

## Why Vite 4.5 + Node 22 (not Vite 5+)

Pinned for macOS 11 compatibility. Vite 5+ pulls in esbuild ≥ 0.21 whose darwin-x64 binary requires macOS 12. Vite 4.5 ships esbuild 0.18 which runs on Big Sur. Revisit when the dev box moves to macOS 12+.

`tsx` 4.x is similarly avoided; replaced with Node 22's native `--experimental-strip-types` flag (works in Node ≥ 22.6).

## Install steps

![&#x60;mc service status&#x60; — launchd-managed server up, responding on 8765](../_screenshots/setup/launchd-status.png)


```bash
git clone <repo> mission-control
cd mission-control
./install.sh
open http://127.0.0.1:8765/
```

That's the whole setup. `install.sh` registers a launchd plist (`com.missioncontrol.server`) that boots the FastAPI backend on `127.0.0.1:8765` and auto-restarts it on crash — open the URL and you're in.

`install.sh` does the following, in order, idempotently:

1. Verifies prerequisites (Python ≥ 3.10, Node ≥ 22 unless `--skip-ui`).
2. Creates `~/.mission-control/` (data dir; honours `MC_DATA_DIR`).
3. Scaffolds `.env` (chmod 600) — only when no `.env` exists yet.
4. Installs Python deps (`pip install --user -r scripts/requirements.txt`, or into the active venv if one is detected; auto-falls-back to `--break-system-packages --user` on PEP-668 systems like brew Python ≥ 3.12).
5. Builds the frontend (`cd ui && npm install && npm run build`).
6. Symlinks `bin/mc` into `~/.local/bin/mc` so the CLI is on your PATH.
7. Registers a launchd plist (skipped with `--no-launchd`):
   - **`com.missioncontrol.server`** — the FastAPI app on `127.0.0.1:8765`. `RunAtLoad=true`, `KeepAlive=true`. Manage with `mc service {status|start|stop|restart|logs}`.

Re-running `./install.sh` is safe: it never destroys `.env`, the database, or a symlink that points elsewhere — it just upgrades deps and rebuilds the UI.

### `install.sh` flags

| Flag           | Effect                                                           |
| :------------- | :--------------------------------------------------------------- |
| `--no-launchd` | Skip the launchd plist (dashboard won't auto-start at login; run `mc serve` in a terminal instead). |
| `--bin-dir DIR` | Install the `mc` symlink somewhere other than `~/.local/bin`.   |
| `--skip-ui`    | Don't build the frontend (api-only setup).                       |
| `--skip-deps`  | Don't run pip / npm install (dirs + symlink + .env only).        |
| `-h` / `--help` | Print the inline help.                                          |

## Python interpreter pinning (launchd plist)

The `com.missioncontrol.server` plist points at the `python3` resolved by `command -v` at install time. **Don't hardcode `/usr/bin/python3`** — that's macOS-shipped 3.9 and breaks on PEP 585 / 604 syntax used in the codebase. If you upgrade Python, re-run `./install.sh` to rewrite the plist with the new path.

## Frontend install

`install.sh` runs `npm install && npm run build` for you. If you want to do it manually:

```bash
cd ui && npm install
```

Installs ~ 800 MB of node_modules (TanStack, Framer Motion, lucide-react, Recharts, Playwright). The Playwright install step downloads its chromium-headless-shell — fine on macOS 12+; on Big Sur, set `channel: 'chrome'` (already in `playwright.config.ts`) to use installed Chrome instead.

## Run

### Production mode (default — single port)

```bash
mc serve
```

`mc serve` will rebuild `ui/dist/` if it's missing, then run uvicorn against `scripts/server.py`. The server mounts `ui/dist/` at `/`, with `/assets/*` served via `StaticFiles` and a SPA fallback that serves `index.html` for any non-`/api/*` non-`/v1/*` path. Open `http://127.0.0.1:8765/`.

Useful flags:

```bash
mc serve --port 9000        # use a non-default port
mc serve --reload           # restart on Python changes (dev work on the backend)
mc serve --no-build         # skip the auto-build (fast restart when ui/dist is current)
mc serve --log-level debug  # uvicorn log verbosity
```

### Development mode (two ports — only if you're hacking on the UI)

```bash
# Terminal 1 — backend
mc serve

# Terminal 2 — Vite dev server with HMR
cd ui && npm run dev
```

Opens `http://127.0.0.1:5173/` with hot-module reload. Vite proxies `/api/*` to `127.0.0.1:8765`.

### Bypass the CLI

The CLI just wraps `python3 -m uvicorn server:app --app-dir scripts ...`. If you need to start the server without `mc serve` for any reason, the underlying call is:

```bash
python3 scripts/server.py
```

This honours `MC_PORT` (default 8765) and runs without `--reload`.

## Engineer 360° SDK (optional)

![SetupRequiredCard — Install now button + capture log inline](../_screenshots/setup/sdk-install-flow.png)


The Engineer 360 hub talks to the provider directly — not through the runtime CLI — so it can use prompt caching + tool-use schema enforcement. That means it needs the **provider's Python SDK** for whichever runtime you'll generate reports against:

| Runtime      | SDK         | Install                               |
| :----------- | :---------- | :------------------------------------ |
| Claude Code  | `anthropic` | `pip install 'anthropic>=0.40'`       |
| Codex *(planned)* | `openai`    | Engineer 360 for Codex is on the roadmap |

The SDK is deliberately **NOT** in `scripts/requirements.txt` — users who don't run Engineer 360 reports shouldn't have to carry the provider SDK. Mission Control's other hubs (Today / Live / Context / Harness / Library) work without it.

**You don't have to install the SDK manually.** Open `/engineer-360`; if the SDK is missing the hub renders a SetupRequiredCard with an **Install now** button that runs the `pip install` for you, captures the log, and re-checks dependencies. → `engineer-360.md`.

The hub also needs an `ANTHROPIC_API_KEY` (or the runtime equivalent) to actually call the provider. Add it to `mission-control/.env`:

```bash
echo "ANTHROPIC_API_KEY=sk-..." >> .env
chmod 600 .env
```

`mission-control/.env` is read on every Engineer 360 run via `mc_secrets.py`. The `chmod 600` is enforced — the server warns to stderr if the file is world-readable.

## First-run flow

![Discovery page with all detected runtimes listed](../_screenshots/setup/discovery-detected.png)


If `health.sessions_indexed === 0` and you haven't dismissed onboarding before, the app redirects to `/onboarding`. → `runtime-lifecycle.md` for the full lifecycle UX.

## File system layout

```
mission-control/                    # the repo
├── scripts/                        # Python backend
├── ui/                             # React frontend
└── docs/                           # documentation

~/.mission-control/                 # data dir
├── mission-control.db              # SQLite WAL
└── rates-cache.json                # Per-vendor model rates

~/.claude/                          # Claude Code substrate
├── projects/                       # Session JSONLs
├── settings.json                   # Backed up before edits
├── skills/  agents/  commands/     # Where applies write
└── CLAUDE.md                       # Global memory

# Codex substrate (~/.codex/) will land here when Codex support ships.

~/Library/LaunchAgents/             # launchd plists
└── com.missioncontrol.server.plist
```

## Environment variables

| Var | Purpose | Required? |
|---|---|---|
| `MC_DATA_DIR` | Override `~/.mission-control/` | No |
| `CLAUDE_HOME` | Override `~/.claude/` | No |
| `CODEX_HOME` *(planned)* | Override `~/.codex/` once Codex support ships | No |
| `ANTHROPIC_API_KEY` | Patterns intelligence summariser | No (heuristics work without it) |

Empty values are treated as unset (the dashboard uses `or` rather than `.get(default)` so empty `.env` lines don't shadow defaults).

## Operations & permissions

→ `day-to-day.md` and `security.md`.
