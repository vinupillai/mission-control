# Mission Control

A local-only dashboard that observes AI coding runtimes — **Claude Code**, **Codex**, and any future adapter — running on your machine. Two-process system, single SQLite file, no cloud, no auth, no network egress.

> **First time?** `./install.sh && mc serve`. Open `http://127.0.0.1:8765/`. The first-run flow walks you through adding a runtime. → [docs/getting-started/](docs/getting-started/) for details.

---

## Documentation

| Section                                                | What it covers                                                                                                |
| :----------------------------------------------------- | :------------------------------------------------------------------------------------------------------------ |
| [Documentation home →](docs/)                          | The story; links to every section                                                                             |
| [Getting started →](docs/getting-started/)             | Install, first run, OTLP wiring                                                                               |
| [Features →](docs/features/)                           | Every hub, every screen, every widget — what it shows and how to read it                                      |
| [Architecture →](docs/architecture/)                   | System shape, runtime adapter, database, ingest pipeline, visualisation grammar                               |
| [Reference →](docs/reference/)                         | API endpoint catalogue, glossary                                                                              |
| [Operations →](docs/operations/)                       | Day-to-day commands, the [`mc` CLI](docs/operations/cli.md), security posture                                 |
| [Engineering →](docs/engineering/)                     | Coding rules, Playwright test harness                                                                         |

Every screen, every feature, every endpoint is reachable in **at most 2 clicks** — root README → section → doc.

---

## CLI cheat sheet

`./install.sh` symlinks `mc` into `~/.local/bin/` and registers a launchd
plist so the server is already running. Common commands:

```bash
mc service status       # is the launchd-managed server up + responding?
mc service logs -f      # tail /tmp/mission-control-server.{log,err}
mc service restart      # cycle the running server (after `git pull`)
mc doctor               # 7 health checks; exits non-zero on red
mc status               # server + sync + runtimes overview
mc summary --range 7d   # KPIs for the active runtime
mc -r codex sessions    # observe a different runtime
mc --json doctor | jq   # everything supports --json for scripting
```

Full reference: [docs/operations/cli.md](docs/operations/cli.md).

---

## What it does (one screen)

```
                    ┌─── Today      daily landing — "what changed, what to act on"
                    │
                    ├─── Live       right-now — in-flight session pulse + attention
                    │
   workspace ──────┼─── Context    Pillar 1 — context-window health, decay, cache
   switcher        │
                    ├─── Harness    Pillar 2 — engineering scaffolding (7 components)
                    │
                    └─── Library    sealed knowledge + patterns + history

   Plus: Engineer 360° (opt-in monthly diary-style reports), closing-loop actions
   (write skills/hooks/agents/memory/CLAUDE.md from the dashboard), and the
   Discovery surface for adding/removing runtimes.
```

Workspace switcher pivots every screen onto the active runtime. Codex's tool-cost numbers don't pool with Claude's. Each runtime is a single adapter file under `scripts/runtimes/`.

---

## Quick start

```bash
git clone <repo> mission-control
cd mission-control
./install.sh
mc serve

# In another terminal
open http://127.0.0.1:8765/
```

`./install.sh` is idempotent — Python deps, npm build, `mc` symlink, optional launchd plist. `mc serve` starts uvicorn and serves the dashboard at the same port; auto-builds `ui/dist/` on first run.

First-run flow + dev mode (separate Vite HMR): → [docs/getting-started/quickstart.md](docs/getting-started/quickstart.md).

---

## Stack

- **Backend:** Python 3.10+, FastAPI, SQLite WAL, raw SQL only.
- **Frontend:** Vite + React 18 + TS + Tailwind + TanStack Router + React Query + Framer Motion + lucide-react.
- **Storage:** Single `~/.mission-control/mission-control.db`.
- **Bind:** `127.0.0.1:8765` (FastAPI serves both API + built UI; Vite dev on `:5173` only when hacking the UI).

Detailed prerequisites + version pins: → [docs/getting-started/setup.md](docs/getting-started/setup.md).

---

## Multi-runtime by design

Mission Control supports any number of registered runtimes side-by-side. Adding a new one is **one new file** under `scripts/runtimes/` plus a single line in `registry.py`. The architectural invariants that make this safe:

1. `useRuntimeQuery` is the only data hook — per-runtime React Query cache lanes.
2. All HTTP goes through `api.*` — `withRuntime()` injects the active runtime id into every request.
3. Components never inspect runtime ids — they read labels and capabilities off the manifest.
4. Every endpoint requires a mandatory `runtime` query parameter.
5. Concept-shaped algorithms (cache amortization, replay parsing) live in the adapter, not the endpoint.
6. Every chart primitive handles empty / sparse / null gracefully.

Verified by a Playwright parity harness with three specs — every surface × every runtime, every drill-in page, and workspace persistence after reload.

→ [docs/architecture/multi-runtime-seam.md](docs/architecture/multi-runtime-seam.md).

---

## License

Personal project, no license declared. Don't redistribute.
