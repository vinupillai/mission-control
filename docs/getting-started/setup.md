---
purpose: comprehensive install + dependencies + first-run + macOS quirks
canonical_for: setup
loads_with: 01-quickstart.md (5-minute path) · 61-operations.md (day-to-day) · 62-permissions-and-security.md (security review)
---

# Setup

Comprehensive walk-through. The 5-minute path is at `01-quickstart.md`; this is the deeper reference.

## System requirements

- **macOS 11 (Big Sur) or later** — the dispatcher uses launchd; the parity harness uses installed Chrome (`channel: 'chrome'` in `playwright.config.ts`) because the bundled chromium-headless-shell needs macOS 12+.
- **Python ≥ 3.10** — the codebase uses `dict[str, Any]` PEP 585 generics and `X | Y` PEP 604 union syntax. macOS-shipped 3.9 will fail at import time.
- **Node ≥ 22** — required by Vite 4.5 and the Node `--experimental-strip-types` flag.

## Why Vite 4.5 + Node 22 (not Vite 5+)

Pinned for macOS 11 compatibility. Vite 5+ pulls in esbuild ≥ 0.21 whose darwin-x64 binary requires macOS 12. Vite 4.5 ships esbuild 0.18 which runs on Big Sur. Revisit when the dev box moves to macOS 12+.

`tsx` 4.x is similarly avoided; replaced with Node 22's native `--experimental-strip-types` flag (works in Node ≥ 22.6).

## Install steps

```bash
git clone <repo> mission-control
cd mission-control
./install.sh
```

`install.sh`:
1. Creates `~/.mission-control/` (data dir).
2. Installs Python deps via `pip install -r requirements.txt`.
3. Registers the launchd plists at `~/Library/LaunchAgents/com.missioncontrol.{dispatcher,notifier}.plist`.
4. Starts the agents.

Opt-out of launchd: `./install.sh --no-launchd`. The dashboard works without the dispatcher; you just lose scheduled tasks.

## Python interpreter pinning (launchd plist)

The plist must point to a real Python ≥ 3.10. Templates in `install.sh` substitute `{{PYTHON}}` with `which python3.12` (or your homebrew path). **Do NOT hardcode `/usr/bin/python3`** — that's macOS-shipped 3.9 and breaks at import.

If you've upgraded Python, re-run `./install.sh` to rewrite the plists with the new path.

## Frontend install

```bash
cd ui
npm install
```

Installs ~ 800 MB of node_modules (TanStack, Framer Motion, lucide-react, Recharts, Playwright). The Playwright install step downloads its chromium-headless-shell — fine on macOS 12+; on Big Sur, set `channel: 'chrome'` (already in `playwright.config.ts`) to use installed Chrome instead.

## Run

### Development mode

```bash
# Terminal 1 — backend
python3 scripts/server.py

# Terminal 2 — Vite dev server
cd ui && npm run dev
```

Opens `http://127.0.0.1:5173/`. Vite proxies `/api/*` to `127.0.0.1:8765`.

### Production mode

```bash
cd ui && npm run build       # writes ui/dist/
git add ui/dist && git commit -m "chore: rebuild dist"
python3 scripts/server.py    # serves ui/dist/ as static files
```

Open `http://127.0.0.1:8765/`.

## OTLP (optional but recommended for Claude Code)

```bash
python3 scripts/setup_otel.py
```

Backs up `~/.claude/settings.json` to `.bak.<ts>` first; merges the OTLP exporter config. After this, Claude Code emits live tool events to `/v1/logs` and `/v1/metrics`. → `51-otel-ingest.md`.

## Engineer 360° SDK (optional)

The Engineer 360 hub talks to the provider directly — not through the runtime CLI — so it can use prompt caching + tool-use schema enforcement. That means it needs the **provider's Python SDK** for whichever runtime you'll generate reports against:

| Runtime      | SDK         | Install                               |
| :----------- | :---------- | :------------------------------------ |
| Claude Code  | `anthropic` | `pip install 'anthropic>=0.40'`       |
| Codex        | `openai`    | (Codex Engineer 360 is on the roadmap) |

These are deliberately **NOT** in `scripts/requirements.txt` — Codex-only users shouldn't have to carry the Anthropic SDK, and vice versa. Mission Control's other hubs (Today / Live / Context / Harness / Library) work without them.

**You don't have to install the SDK manually.** Open `/engineer-360`; if the SDK is missing the hub renders a SetupRequiredCard with an **Install now** button that runs the `pip install` for you, captures the log, and re-checks dependencies. → `engineer-360.md`.

The hub also needs an `ANTHROPIC_API_KEY` (or the runtime equivalent) to actually call the provider. Add it to `mission-control/.env`:

```bash
echo "ANTHROPIC_API_KEY=sk-..." >> .env
chmod 600 .env
```

`mission-control/.env` is read on every Engineer 360 run via `mc_secrets.py`. The `chmod 600` is enforced — the server warns to stderr if the file is world-readable.

## Telegram (optional)

```bash
export TELEGRAM_BOT_TOKEN=...
export TELEGRAM_CHAT_ID=...
```

Persist across reboots via `~/.zshrc` or your shell init. The dashboard reads them at startup. → `42-telegram.md`.

## First-run flow

If `health.sessions_indexed === 0` and you haven't dismissed onboarding before, the app redirects to `/onboarding`. → `13-runtime-lifecycle.md` for the full lifecycle UX.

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

~/.codex/                           # Codex substrate
├── sessions/YYYY/MM/DD/            # Rollout JSONLs
├── config.toml                     # Codex's settings
├── prompts/                        # Codex skill equivalent
└── AGENTS.md                       # Codex's CLAUDE.md equivalent

~/Library/LaunchAgents/             # launchd plists
├── com.missioncontrol.dispatcher.plist
└── com.missioncontrol.notifier.plist
```

## Environment variables

| Var | Purpose | Required? |
|---|---|---|
| `MC_DATA_DIR` | Override `~/.mission-control/` | No |
| `CLAUDE_HOME` | Override `~/.claude/` | No |
| `CODEX_HOME` | Override `~/.codex/` | No |
| `ANTHROPIC_API_KEY` | Patterns intelligence summariser | No (heuristics work without it) |
| `TELEGRAM_BOT_TOKEN` | Telegram bridge | No |
| `TELEGRAM_CHAT_ID` | Telegram bridge | No |

Empty values are treated as unset (the dashboard uses `or` rather than `.get(default)` so empty `.env` lines don't shadow defaults).

## Operations & permissions

→ `61-operations.md` and `62-permissions-and-security.md`.
