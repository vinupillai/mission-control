---
purpose: comprehensive install + dependencies + first-run + per-OS quirks
canonical_for: setup
loads_with: quickstart.md (5-minute path) · day-to-day.md (day-to-day) · security.md (security review) · ../operations/auto-start.md (login auto-start, per-OS)
---

# Setup

Comprehensive walk-through. The 5-minute path is at `quickstart.md`; this is the deeper reference. Mission Control works on macOS, Linux, and Windows — `install.py` is the single cross-platform entry point.

## System requirements

- **Python ≥ 3.10** — the codebase uses `dict[str, Any]` PEP 585 generics and `X | Y` PEP 604 union syntax. macOS-shipped 3.9 will fail at import time; use brew, pyenv, or python.org.
- **Node ≥ 22** — required by Vite 4.5 and Node's native `--experimental-strip-types` flag.
- **Git** to clone the repo.

OS-specific notes:

- **macOS 11+** — fully supported. The parity harness uses installed Chrome (`channel: 'chrome'` in `playwright.config.ts`) because the bundled chromium-headless-shell needs macOS 12+ (the test harness is dev-only, not required to run the dashboard).
- **Linux** — fully supported.
- **Windows 10/11** — fully supported via the same `install.py` flow. Use `python` instead of `python3` if that's how your Python is on PATH.

## Why Vite 4.5 + Node 22 (not Vite 5+)

Pinned for macOS 11 compatibility. Vite 5+ pulls in esbuild ≥ 0.21 whose darwin-x64 binary requires macOS 12. Vite 4.5 ships esbuild 0.18 which runs on Big Sur. Revisit when the dev box moves to macOS 12+.

`tsx` 4.x is similarly avoided; replaced with Node 22's native `--experimental-strip-types` flag (works in Node ≥ 22.6).

## Install steps

```bash
git clone <repo> mission-control
cd mission-control
python3 install.py        # macOS / Linux
# or:
python install.py         # Windows / wherever `python` is the python3 alias
```

Then:

```bash
mc serve
```

And open `http://127.0.0.1:8765/`. That's the whole setup. `mc serve` runs in the foreground — close the terminal to stop the dashboard.

`install.py` does the following, in order, idempotently:

1. Verifies prerequisites (Python ≥ 3.10, Node ≥ 22 unless `--skip-ui`).
2. Creates the data directory (`~/.mission-control/` on Unix, `%USERPROFILE%\.mission-control\` on Windows; honours `MC_DATA_DIR`).
3. Scaffolds `.env` from `.env.example` (chmod 600 on POSIX).
4. Installs Python deps (`pip install -r scripts/requirements.txt`, with `--user` outside a venv and a PEP 668 retry with `--break-system-packages` if needed).
5. Builds the frontend (`cd ui && npm install && npm run build`).
6. Installs a `mc` launcher onto your PATH:
   - **macOS / Linux:** symlinks `bin/mc` → `~/.local/bin/mc`.
   - **Windows:** writes `mc.bat` to `%USERPROFILE%\AppData\Local\Programs\mission-control\`.
7. Warms the rate-card cache so the first dashboard view shows real prices, not $0.

Re-running `install.py` is safe: it never destroys `.env`, the database, or an existing launcher that points elsewhere — it just upgrades deps and rebuilds the UI.

### `install.py` flags

| Flag | Effect |
| :--- | :--- |
| `--bin-dir DIR` | Install the `mc` launcher somewhere other than the default location. |
| `--skip-ui` | Don't build the frontend (api-only setup). |
| `--skip-deps` | Don't run pip / npm install (dirs + launcher + .env only). |
| `-h` / `--help` | Print the inline help. |

## Auto-start at login (optional, per-OS)

`install.py` deliberately does **not** set up auto-start. The dashboard runs when you run `mc serve` — close the terminal and it stops. This is the same default on every OS.

If you want persistent auto-start at login, see [auto-start.md](../operations/auto-start.md). It documents per-OS setup:

- **macOS** — launchd plist (`~/Library/LaunchAgents/`)
- **Linux** — systemd user unit (`~/.config/systemd/user/`)
- **Windows** — Task Scheduler at-logon trigger, or a proper Windows Service via NSSM

`mc service` (currently macOS-only) wraps `launchctl` for the launchd path; on Linux and Windows, it prints a pointer to the auto-start doc rather than pretending to manage a non-existent service.

## Frontend install

`install.py` runs `npm install && npm run build` for you. If you want to do it manually:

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


The Engineer 360 hub talks to the provider directly — not through the runtime CLI — so it can use prompt caching + tool-use schema enforcement. That means it needs the **provider's Python SDK** for whichever runtime you'll generate reports against:

| Runtime      | SDK         | Install                               |
| :----------- | :---------- | :------------------------------------ |
| Claude Code  | `anthropic` | `pip install 'anthropic>=0.40'`       |
| Codex *(planned)* | `openai`    | Engineer 360 for Codex is on the roadmap |

The SDK is deliberately **NOT** in `scripts/requirements.txt` — users who don't run Engineer 360 reports shouldn't have to carry the provider SDK. Mission Control's other hubs (Today / Live / Context / Harness / Library) work without it.

**You don't have to install the SDK manually.** Open `/engineer-360`; if the SDK is missing the hub renders a SetupRequiredCard with an **Install now** button that runs the `pip install` for you, captures the log, and re-checks dependencies. → [engineer-360.md](../features/engineer-360.md).

The hub also needs an `ANTHROPIC_API_KEY` (or the runtime equivalent) to actually call the provider. Add it to `mission-control/.env`:

```bash
echo "ANTHROPIC_API_KEY=sk-..." >> .env
chmod 600 .env
```

`mission-control/.env` is read on every Engineer 360 run via `mc_secrets.py`. The `chmod 600` is enforced — the server warns to stderr if the file is world-readable.

## First-run flow


If `health.sessions_indexed === 0` and you haven't dismissed onboarding before, the app redirects to `/onboarding`. → [runtime-lifecycle.md](../features/runtime-lifecycle.md) for the full lifecycle UX.

## File system layout

```
mission-control/                    # the repo (every OS)
├── scripts/                        # Python backend
├── ui/                             # React frontend
└── docs/                           # documentation

~/.mission-control/                 # data dir (Unix); %USERPROFILE%\.mission-control on Windows
├── mission-control.db              # SQLite WAL
└── rates.cache.json                # Per-vendor model rates

~/.claude/                          # Claude Code substrate (Unix); %USERPROFILE%\.claude on Windows
├── projects/                       # Session JSONLs
├── settings.json                   # Backed up before edits
├── skills/  agents/  commands/     # Where closing-loop actions write
└── CLAUDE.md                       # Global memory

# Codex substrate (~/.codex/) will land here when Codex support ships.

# Auto-start artifacts (only if opted in via docs/operations/auto-start.md):
#   macOS:   ~/Library/LaunchAgents/com.missioncontrol.server.plist
#   Linux:   ~/.config/systemd/user/mission-control.service
#   Windows: a Task Scheduler entry named "MissionControl"
```

## Environment variables

| Var | Purpose | Required? |
|---|---|---|
| `MC_DATA_DIR` | Override `~/.mission-control/` | No |
| `CLAUDE_HOME` | Override `~/.claude/` | No |
| `CODEX_HOME` *(planned)* | Override `~/.codex/` once Codex support ships | No |
| `ANTHROPIC_API_KEY` | Patterns intelligence summariser | No (heuristics work without it) |

Empty values are treated as unset (the dashboard uses `or` rather than `.get(default)` so empty `.env` lines don't shadow defaults).

## Next steps

Setup is complete. From here:

- **Day-to-day operations** — `mc` commands, log locations, restart procedures, upgrade flow. See [day-to-day.md](../operations/day-to-day.md).
- **Security review** — secret handling, file-system permissions, network surface, audit log. See [security.md](../operations/security.md).
