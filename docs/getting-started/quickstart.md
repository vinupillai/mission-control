---
purpose: install Mission Control and open the dashboard for the first time
canonical_for: first-run setup
loads_with: 60-setup.md (deeper install) · 13-runtime-lifecycle.md (the Discovery flow once installed)
---

# Quickstart

The five-minute path from clone to dashboard.

## Prerequisites

- macOS (Linux works for the FastAPI backend; the launchd dispatcher needs porting).
- Python ≥ 3.10. Verify: `python3 --version`.
- Node ≥ 22 (pinned for macOS 11 compatibility — see `60-setup.md` for the reasoning).
- At least one runtime CLI installed: Claude Code (`npm i -g @anthropic-ai/claude-code`) or Codex (`npm i -g @openai/codex`).

## Install

```bash
git clone <repo-url> mission-control
cd mission-control
./install.sh
```

`install.sh` does all of:
- Creates `~/.mission-control/` for the SQLite store.
- Installs Python deps via `pip install -r requirements.txt`.
- Registers two launchd jobs (`com.missioncontrol.dispatcher`, `com.missioncontrol.notifier`) — opt-out via `--no-launchd`.

## Run

```bash
# Backend (terminal 1)
python3 scripts/server.py
```

Wait for the line `Application startup complete.` Then:

```bash
# UI dev server (terminal 2)
cd ui && npm install && npm run dev
```

Open `http://127.0.0.1:5173/`. The Vite dev server proxies `/api/*` to the backend on `127.0.0.1:8765`.

## First-run flow

If no runtimes have ever been ingested, the app redirects to `/onboarding` (the Discovery page). You'll see one card per registered runtime:

- **Detected** — Claude Code at `~/.claude/projects/`, Codex at `~/.codex/sessions/`. Click **Add** → card flips to *paused*. Click **Resume** → ingest fires immediately. The card pulses `chart-1` while ingesting (3–8 s for typical workspaces), then settles to `chart-2` (tracking).
- **Not installed** — dashed-border card with a `npm i -g …` install hint. Run the command, then click "Refresh detection".

After at least one runtime is active, navigate to `/today`. The KPI strip populates within one ingest cycle.

Full lifecycle semantics + every UX flow: [`13-runtime-lifecycle.md`](13-runtime-lifecycle.md).

## OTLP (optional but recommended for Claude Code)

```bash
python3 scripts/setup_otel.py
```

Backs up `~/.claude/settings.json` to `.bak.<ts>` first; merges the OTLP exporter config — never overwrites your existing values. After this, Claude Code emits live tool events to `/v1/logs` and `/v1/metrics` and the Live hub's Now Pulse becomes truly live (no need to wait for session end).

Codex doesn't emit OTLP today; its data flows in via the 120-s ingest pass on rollout JSONL.

## Verify

```bash
curl -s http://127.0.0.1:8765/api/health | python3 -m json.tool
curl -s 'http://127.0.0.1:8765/api/runtimes' | python3 -m json.tool
```

The first should return `{"ok": true, ...}`; the second lists every registered runtime with `lifecycle_status`, `present`, `version`, `capabilities`.

## Production build

```bash
cd ui && npm run build       # writes ui/dist/
git add ui/dist && git commit -m "chore: rebuild dist"
```

Once committed, you can run `python3 scripts/server.py` directly without the Vite dev server — the backend serves `ui/dist/` as static files at `http://127.0.0.1:8765/`.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `Address already in use` on 8765 | Old server still running | `lsof -nP -iTCP:8765 -sTCP:LISTEN` then kill the PID |
| Today shows zeros | No active runtimes | `/onboarding` → Add a runtime |
| Codex shows `discovered` even though installed | Codex CLI never run | Run `codex` once to populate `~/.codex/sessions/` |
| 422 from `/api/summary` | Missing `?runtime=` | Every data endpoint requires it (`15-multi-runtime-seam.md`) |
| Fresh DB but Today still empty | Background sync not yet completed | Wait ≤120s, or click `/onboarding` → Rescan all runtimes |

Deeper ops + macOS-specific gotchas: [`60-setup.md`](60-setup.md) and [`61-operations.md`](61-operations.md).
