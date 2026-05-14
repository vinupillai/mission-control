<div align="center">

# Mission Control

**The local Claude Code dashboard for token spend, prompt cache, and context-window observability.**

[![Python](https://img.shields.io/badge/Python-3.10+-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-async-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?logo=sqlite&logoColor=white)](https://www.sqlite.org/)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Endpoints](https://img.shields.io/badge/API_Endpoints-86-blue)](docs/reference/api.md)
[![Routes](https://img.shields.io/badge/UI_Routes-24-purple)](docs/features/)
[![Runtime](https://img.shields.io/badge/Runtime-Claude_Code-orange)](docs/architecture/runtime-adapter.md)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue)](LICENSE)

![Mission Control — local Claude Code dashboard for token spend, prompt cache, context-window health](docs/_screenshots/og-image.png) 

*The local-first Claude Code dashboard — track token spend, prompt cache amortization, context-window health, MCP tool usage, and harness diagnostics on your laptop.*
*One SQLite file. Zero egress. Zero telemetry.*

</div>

<div align="center">

![Mission Control — Today hub, chunk 1: hero, KPI tiles, suggested actions](docs/_screenshots/hero/01.png)
![Mission Control — Today hub, chunk 2: KPI strip + Activity heatmap + 60-day trajectory](docs/_screenshots/hero/02.png)

</div>

---

## The Problem

Every commercial AI observability vendor asks for the same thing: send us your prompts, your completions, your token counts, your costs — every request, in real time. They give you dashboards.

For a hobbyist, that's fine. For a developer paying $50–$500/month in LLM bills who wants to *understand* the bill, it's a black box behind someone else's auth. For a regulated team, it's a third-party processor problem the compliance review will catch eventually.

Mission Control is the architectural inverse: a single-process FastAPI runtime, a single SQLite file on your filesystem, a UI bundle served from the same port. It reads the JSONL session logs your AI runtime already writes. It produces the dashboard you wish your AI runtime had.

## What is Mission Control?

**Mission Control is a local-first observability dashboard for Claude Code.** It tracks token spend per session, prompt-cache hit rates and amortization, context-window saturation, MCP tool usage, model-fit recommendations, and harness-engineering diagnostics — without sending your prompts, completions, or session metadata to any vendor cloud.

It reads `~/.claude/projects/<hash>/<sid>.jsonl` (the session logs Claude Code already writes to your filesystem) every 10 seconds, aggregates into a single SQLite database at `~/.mission-control/mission-control.db`, renders five hubs of analysis in a React UI served from the same local port, and writes back into your Claude Code substrate (skills, hooks, sub-agents, slash commands, CLAUDE.md) when you want it to.

- **Local-first by construction** — single process on `127.0.0.1:8765`, single SQLite file, no telemetry, no external dependencies, no network egress, no auth
- **Architecturally extensible** — built around a `RuntimeAdapter` pattern with a manifest-driven UI seam; new runtime adapters are a single file in `scripts/runtimes/` plus one line in `registry.py`
- **Closing-loop actions** — write Claude Code skills, hooks, sub-agents, slash commands, and `CLAUDE.md` from inside the dashboard, with an audit log of every change

## Quick Start

Works the same on macOS, Linux, and Windows. Prerequisites: **Python ≥ 3.10** and **Node ≥ 22**.

```bash
git clone <repo> mission-control
cd mission-control
python3 install.py
```

```
  ✓ python 3.13.4  (/usr/local/bin/python3)
  ✓ node v22.10.0  (/usr/local/bin/node)
  ✓ data dir       ~/.mission-control
  ✓ .env scaffolded from .env.example
  ✓ installed (user-site)
  ✓ ui/dist built  7.0 MB
  ✓ symlinked      ~/.local/bin/mc → bin/mc
  ✓ fetched current pricing from LiteLLM (refreshes every 24h)
```

Then start the dashboard:

```bash
mc serve
```

And open `http://127.0.0.1:8765/` in your browser.

That's it. The dashboard runs while `mc serve` is running; close the terminal and it stops. For login auto-start (macOS launchd / Linux systemd / Windows Task Scheduler), see [auto-start.md](docs/operations/auto-start.md) — it's opt-in, not part of the default install. For UI dev mode with HMR, see [Quickstart](docs/getting-started/quickstart.md).

## Where Do I Start?

| I want to... | Go to |
|---|---|
| Get running in 5 minutes | [Quickstart](docs/getting-started/quickstart.md) |
| Understand what every screen shows | [Features](docs/features/) |
| Look up a specific CLI command | [`mc` CLI reference](docs/operations/cli.md) |
| Look up an API endpoint | [API reference](docs/reference/api.md) |
| Understand the runtime adapter pattern | [Runtime adapter](docs/architecture/runtime-adapter.md) |
| Wire OTEL ingest from Claude Code | [OTLP ingest](docs/architecture/otel-ingest.md) |
| Understand the runtime-adapter extensibility seam | [Multi-runtime seam](docs/architecture/multi-runtime-seam.md) |
| Write skills / hooks / agents from the UI | [Closing-loop actions](docs/features/closing-loop-actions.md) |
| See per-session model recommendations | [Model fit](docs/features/model-fit.md) |
| Run a what-if cost simulation | [Rates](docs/features/rates.md) |
| Generate a monthly behavioural report | [Engineer 360°](docs/features/engineer-360.md) |
| Read the SQL schema | [Database](docs/architecture/database.md) |
| Understand the SSE push pipeline | [Event stream](docs/architecture/event-stream.md) |
| Run the parity test harness | [Engineering · testing](docs/engineering/testing.md) |
| Back up / wipe the database | [Day-to-day operations](docs/operations/day-to-day.md) |

## Key Features

| Feature | Description |
|---------|-------------|
| **5 hubs** | Today (daily landing) · Live (right-now) · Context (Pillar 1 — context-window health) · Harness (Pillar 2 — engineering scaffolding) · Library (patterns + history + receipts) |
| **24 routes, 50 widgets** | Hub tabs, drill-pages (session, replay, tool, project, cost), system surfaces, ceremonial reports |
| **85 API endpoints** | One FastAPI app, raw SQL only, mandatory `?runtime=` query parameter on every data endpoint |
| **Runtime adapter** | Reads Claude Code session logs from `~/.claude/projects`. `RuntimeAdapter` base class + `runtimes/registry.py`; the seam makes additional adapters a one-file change |
| **Manifest-driven UI** | `RuntimeManifest` carries `vocab`, `substrate`, `action_paths`, `capabilities` — components never inspect runtime ids |
| **JSONL ingest** | 10s polling loop, mtime-aware incremental parse, per-row try/except (no batch poisoning) |
| **OTLP/HTTP ingest** | `POST /v1/logs` and `POST /v1/metrics` accept Claude Code's OTEL stream; always returns 200 |
| **SSE push pipeline** | 22 event types stream from server to UI; React Query cache patches via `setQueryData` |
| **Replay scrubber** | Per-session event timeline with composition stack, cost line, burn ribbon, "you are here" arrow + edge pill |
| **Model fit** | Per-session tier classifier (rule cascade or trained) + retro-savings rollup at day-of rates + calibration toggle |
| **What-if simulator** | Pick a model, pick a date range, see cost delta against history — counterfactuals in seconds |
| **Patterns intelligence** | Forensic detector pipeline — extract candidates, cluster, score, present in Library |
| **Closing-loop actions** | Apply / Audit / Uninstall — write skills, hooks, sub-agents, commands, memory files into your runtime substrate |
| **Engineer 360°** | Opt-in monthly report — paged diary view, map-reduce LLM pipeline, one-click SDK install |
| **Rate cards** | LiteLLM + vendor + manual override; per-runtime scope, change log, vendor URL backed |
| **`mc` CLI** | 17 subcommands, stdlib-only, `--json` everywhere, scripts against the same FastAPI server |
| **Cross-platform install** | `python install.py` works on macOS, Linux, and Windows; auto-start is opt-in per OS — see [auto-start.md](docs/operations/auto-start.md) |
| **Parity harness** | 4 Playwright specs walk every surface × every runtime; catches vendor leaks, capability gates, persistence bugs |
| **Charts as design** | One paradigm per question — number, sparkline, donut, ranked bar, heatmap, streamgraph, bubble, waterfall, timeline |
| **Number discipline** | `lib/format.ts` auto-tiers currency above $10K, 2-dp duration, locale grouping; never inline `toFixed` |

## Construction Waves

Mission Control was built in deliberate construction phases. Each wave shipped working code — no stubs, no "coming soon."

| Wave | Theme | What it Delivered |
|------|-------|-------------------|
| **0** | Foundation | Repo bootstrap, four-table SQLite schema (sessions, events, tool_calls, daily_token_rollup), append-only events trigger, WAL-mode connection opener |
| **1** | Sync pipeline | Claude Code JSONL discoverer + parser, watermarked sync runner, single-flight 120s scheduler (later tightened to 10s) |
| **2** | API + UI shell | Pattern-matching HTTP router, `/api/sessions` + detail endpoints, dark-themed React shell, sessions table + token chart |
| **3** | OTLP ingest | Schema v2 (deadletter, cost_ledger_daily, model_pricing), JSON OTLP parser, namespace router with per-row failure isolation, always-200 fault tolerance |
| **4** | Runtime adapter | `RuntimeAdapter` base class, registry, manifest seam, Claude Code adapter promoted from inline parsing |
| **5** | Multi-runtime seam | Capability flags, vocab-driven labels, mandatory `runtime=` query parameter on every endpoint, parity Playwright harness — architecture ready for additional runtime adapters |
| **6** | Harness hub | Component-aligned IA — Charter / Loop / Tools / MCP / Skills / Sub-agents / Persistence / Context tabs, leverage-scoring YAML loader |
| **7** | Replay redesign | Composition stack, stacked context-fill chart, phase strip, cost overlay, diagnostics, scrubber, last-seen arrow + offscreen pill |
| **8** | Rates + simulator | `/rates` page with LiteLLM + vendor + manual sources, manual override scope filter, what-if cost simulator on Today |
| **9** | Model fit | Per-session tier classifier (rule cascade, trained option), retro-savings rollup at day-of rates, calibration toggle, signal expansion |
| **10** | Closing-loop | Apply / Audit / Uninstall sheet, substrate-write allowlist, write paths from `manifest.action_paths`, audit log surfacing receipts |
| **11** | Engineer 360° | Opt-in monthly behavioural reports, paged diary view, map-reduce LLM synthesis pipeline, one-click SDK install |
| **12** | SSE push | 22 event types streamed live; React Query cache-patcher via `setQueryData`; LiveChip gains No Activity idle state; replaces poll-only cadence |
| **13** | Polish + install | cross-platform `install.py` (macOS / Linux / Windows), `mc` CLI (17 subcommands, stdlib-only), `mc doctor` health checks, formatCost auto-tier, sidebar live pulse, auto-start opt-in per OS |

Every wave has its own commits (132 `feat:` commits across 240 total) and its own docs section. The dashboard is hand-crafted, not LLM-generated — see [coding rules](docs/engineering/coding-rules.md).

## Architecture

```
                        ~/.claude/projects/<hash>/<sid>.jsonl   ←── runtime writes
                                       │
                                       ▼
                         ┌─────────────────────────────┐
                         │  Runtime adapters           │   one file per runtime
                         │  scripts/runtimes/*.py      │   self-register in registry.py
                         └──────────────┬──────────────┘
                                        │  parse → ingest
                                        ▼
        ┌────────────────────────────────────────────────────────────┐
        │  FastAPI · 127.0.0.1:8765 · scripts/server.py              │
        │                                                            │
        │  • JSONL sync loop (10s)                                   │
        │  • OTLP ingest /v1/logs /v1/metrics  (always 200)         │
        │  • 85 /api/* endpoints — raw SQL on SQLite WAL            │
        │  • SSE /api/events stream — 22 event types                │
        │  • Static mount of ui/dist/ with SPA fallback             │
        └─────────────┬───────────────────────────────┬──────────────┘
                      │                               │
                      ▼                               ▼
        ┌─────────────────────────┐    ┌──────────────────────────────┐
        │  ~/.mission-control/    │    │  React 18 + TanStack Router  │
        │  mission-control.db     │    │  React Query + Tailwind      │
        │  (single SQLite file)   │    │  Framer Motion + lucide-react│
        └─────────────────────────┘    │                              │
                                       │  5 hubs · 24 routes · 50 wgts│
                                       │  useRuntimeQuery (per-rt)    │
                                       │  api.* (auto runtime= injct) │
                                       └──────────────────────────────┘
```

The seam is the **runtime manifest**. Each adapter returns a `RuntimeManifest` describing vocab (every brand label), substrate (paths and write roots), action paths (per `action_kind`: skill / hook / agent / command / memory), and capabilities (granular concept flags). Components branch on capabilities and read text from vocab — they never inspect runtime ids. Adding a new runtime is a single adapter file plus one line in the registry.

→ [Architecture overview](docs/architecture/overview.md) · [Runtime adapter](docs/architecture/runtime-adapter.md) · [Multi-runtime seam](docs/architecture/multi-runtime-seam.md)

## A Live Session in 8 Steps

```bash
python install.py                         # idempotent — pip + npm + launcher + rates cache
mc serve                                  # start the dashboard at http://127.0.0.1:8765/
mc doctor                                 # health checks (run in another terminal)
mc summary --range 7d                     # KPIs for the active runtime
mc sessions --limit 10                    # recent sessions, latest first
mc replay <session-id> | jq .events       # replay events as structured JSON
mc rates --json | jq .sources             # see where rate cards come from
# open http://127.0.0.1:8765/replay/<id>  # the rich UI for the same session
```

Eight commands. From cold install to hand-off into the dashboard. No setup wizard, no auth, no telemetry. The Python and JS run entirely on `127.0.0.1` and read only files your AI runtime has already written.

## Stack

- **Backend**: Python 3.10+, FastAPI, uvicorn, SQLite WAL, raw SQL only — no ORM. ~19,700 LOC across 22 files.
- **Frontend**: Vite + React 18 + TS strict + Tailwind + TanStack Router (file-based) + React Query (per-runtime cache lanes) + Framer Motion + lucide-react. ~49,500 LOC across 192 files.
- **Storage**: Single `~/.mission-control/mission-control.db`. Idempotent migrations via `_migrate_add_column`.
- **Bind**: `127.0.0.1:8765`. FastAPI mounts `ui/dist/` with SPA fallback; `/api/*` and `/v1/*` are carved out and 404 cleanly.
- **Process**: foreground `mc serve` by default; auto-start opt-in per OS via [auto-start.md](docs/operations/auto-start.md).
- **Tests**: 4 Playwright specs (parity, drill-ins, persistence, recovery walk) — every surface × every runtime.

→ [Setup + version pins](docs/getting-started/setup.md)

## Architecturally Extensible

Mission Control is built around a runtime-adapter seam so additional runtimes can be added safely. The architectural invariants that make this work:

1. `useRuntimeQuery` is the **only** data hook — direct `useQuery` imports forbidden in components; per-runtime React Query cache lanes are automatic.
2. All HTTP goes through `api.*` — `withRuntime()` injects the active runtime id into every request.
3. Components never inspect runtime ids — they read labels off `manifest.vocab` and gate features on `manifest.capabilities`.
4. Every endpoint requires a mandatory `runtime: str = Query(...)` parameter — missing → 422.
5. Concept-shaped algorithms (cache amortization, replay parsing) live in the adapter's methods, not the endpoint.
6. Every chart primitive handles empty / sparse / null gracefully — `Sparkline` for `[]` / `[N]` / all-zero, `Donut` for `total === 0`, etc.

A grep gate catches vendor-name leakage outside the adapter files (any hardcoded `Claude` / `Anthropic` / `~/.claude` / `CLAUDE.md` / `/compact` outside `scripts/runtimes/*` and `manifest.py`). The Playwright parity harness walks every surface × every registered runtime on every change.

→ [Multi-runtime seam](docs/architecture/multi-runtime-seam.md)

## Documentation

Mission Control ships with 30+ documentation files organised into six sections. Every screen, every feature, every endpoint is reachable in **at most 2 clicks** — root README → section → doc.

| Section | What it covers |
| :--- | :--- |
| [Documentation home →](docs/) | The story; links to every section |
| [Getting started →](docs/getting-started/) | Install, first run, OTLP wiring |
| [Features →](docs/features/) | Every hub, every screen, every widget — what it shows and how to read it |
| [Architecture →](docs/architecture/) | System shape, runtime adapter, database, ingest pipeline, visualisation grammar |
| [Reference →](docs/reference/) | API endpoint catalogue (85), glossary |
| [Operations →](docs/operations/) | Day-to-day commands, the [`mc` CLI](docs/operations/cli.md), security posture |
| [Engineering →](docs/engineering/) | Coding rules, Playwright test harness |

If you can't find something in 2 clicks, that's a doc bug — please flag it.

## Built For

- **Claude Code power users** spending $50–$500/month on AI coding who want to *understand* the bill — per session, per model, per tool, per project — rather than just see the monthly total
- **Engineers in regulated industries** (banking, insurance, healthcare, defence) who can't ship telemetry to a vendor cloud and need a local-first observability path
- **Platform teams** evaluating AI tooling against compliance frameworks (GDPR Article 28, MAS TRM, BAFIN BAIT, EU AI Act)
- **Researchers and authors** who want a reference implementation of "AI cost discipline at production scale" they can install in a sandbox, audit, fork, and write about
- **Anyone** who finds it healthy that the dashboard observing their AI agent runs on the same machine as the agent

## Frequently Asked Questions

**How do I track Claude Code token spend locally?**
Install Mission Control with `python install.py`, then run `mc serve`. It reads the JSONL session logs Claude Code already writes to `~/.claude/projects/<hash>/<sid>.jsonl` and aggregates token spend per session, model, project, tool, and day. The dashboard runs entirely on `127.0.0.1:8765` — no data leaves your laptop.

**Can I see my Claude Code prompt cache hit rate?**
Yes — the Context hub surfaces per-session cache amortization with the Anthropic-style `cache_create_input_tokens` and `cache_read_input_tokens` split, computes savings against a no-cache counterfactual at day-of rates, and shows cache-write-vs-read trends across sessions. The Live hub shows real-time hit rates as sessions run.

**How do I see which Claude Code sessions are most expensive?**
The Today hub ranks sessions by cost (and lets you filter by project, model, or date range). Click any session to drill into a per-event replay with cost overlay, composition stack, and tool-by-tool breakdown — so you can see exactly where the tokens went and whether a model swap would have saved money.

**Is Mission Control an alternative to ccusage?**
ccusage is a CLI for daily token totals; Mission Control is a full local dashboard with five hubs of analysis, per-session replay, model-fit recommendations, what-if cost simulation, MCP tool drill-pages, prompt-cache amortization curves, and closing-loop actions that let you write skills/hooks/sub-agents/`CLAUDE.md` back into Claude Code from inside the UI. Both are local-first; the scope is much broader.

**Does Mission Control send my prompts or completions to any vendor?**
No. The architecture is local-only by construction — single FastAPI process bound to `127.0.0.1`, single SQLite file at `~/.mission-control/mission-control.db`, no telemetry, no external dependencies, no auth. Network egress is limited to a once-per-24h rate-card refresh from the LiteLLM project (which you can disable). Suitable for air-gapped use after the rate-card cache is warmed.

**What is prompt-cache amortization and why does it matter?**
Anthropic's prompt cache lets you pay a one-time `cache_create` cost to write tokens into cache, then a much cheaper `cache_read` cost on subsequent reads. *Amortization* is the per-session question: did the cache writes pay for themselves through later reads, or did you just pay extra? Mission Control computes the amortization ratio per session, surfaces sessions where the cache failed to amortize, and rolls up monthly savings vs. a no-cache counterfactual.

**Does Mission Control work with AI coding tools other than Claude Code?**
The current public release is focused on Claude Code. The architecture is built around a runtime-adapter seam, so additional runtimes can be added safely (a single adapter file plus one line in the registry).

## Coding DNA

Every change in this repo earns its presence. The dashboard is artisan, not generated:

- **Single responsibility per module / function**, pure where possible, side-effects at the edges
- **Raw SQL only** — schema is small, queries are owned, the query plan is visible
- **Tokens, not hex** — every colour flows through `--primary`, `--chart-{1..5}`, `--destructive`; light + dark must both render correctly
- **`cn()` for class merging, `cva()` for variants** — no string concatenation
- **Memo the hot path** — `React.memo` with custom comparator on widgets that re-render at sub-second cadence (timeline bars)
- **No premature abstraction** — three similar lines beats one wrong abstraction
- **YAGNI** — no config knobs, fallback branches, or compatibility shims for cases that don't exist
- **Number formatting via `lib/format.ts`** — currency auto-tiers above $10K, 2-dp durations, locale grouping
- **One canonical `<StatBox>`** — every "kicker · big number · sub" pill goes through the same component
- **Charts: one paradigm per question** — sparkline for trend, donut for composition, ranked bar for ranking, heatmap for 2D distribution. Default-to-sparkline is lazy; default-to-donut is lazier.
- **Subgrid for peer cards** — horizontally-arranged peers must align all four edges via CSS subgrid
- **No dead code, no unused exports, no commented-out blocks** — git remembers
- **UI/UX feedback is rule-level** — when the user flags a defect on one surface, scan every surface for the same pattern and fix all of them

→ [Full coding rules](docs/engineering/coding-rules.md)

## In the press

The thinking and numbers behind Mission Control, written up for two audiences:

- **Substack** — [*The Token Trap: Why AI Costs Compound Despite Falling Prices*](https://vinupillai.substack.com/p/the-token-trap-why-ai-costs-compound)  
  *Why per-token prices are falling but enterprise AI bills keep climbing — and what the seven structural cost mechanisms look like once you read the session logs already on your laptop.*

- **Medium** — [*I Audited 88,329 AI Calls. Here's What's Wrong With Your Bill*](https://medium.com/@vinu.pillai/token-tax-we-unknowingly-pay-bb24a972c748)  
  *A forensic accounting of where the money in agentic AI actually goes — seven cost mechanisms surfaced from a Sunday-afternoon scan of one developer's `~/.claude/projects/`.*

## Acknowledgments

Mission Control stands on the shoulders of [FastAPI](https://fastapi.tiangolo.com/), [SQLite](https://www.sqlite.org/), [React](https://react.dev/), [Vite](https://vitejs.dev/), [Tailwind CSS](https://tailwindcss.com/), [TanStack Router](https://tanstack.com/router) + [Query](https://tanstack.com/query), [Framer Motion](https://www.framer.com/motion/), [lucide-react](https://lucide.dev/), [shadcn/ui](https://ui.shadcn.com/), [Playwright](https://playwright.dev/), and the [LiteLLM](https://github.com/BerriAI/litellm) rate-card project. The local-first thesis is grounded in [Ink & Switch's 2019 essay](https://www.inkandswitch.com/local-first/).

## Contributing

Contributions are welcome — bug reports, feature ideas, design questions, doc fixes, and code improvements. Mission Control is curated, single-maintainer software with an artisan-quality bar; please open an issue to discuss before submitting non-trivial PRs.

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the full guide: developer setup, local checks, commit sign-off (DCO), and the quality bar that governs reviews. By participating, you agree to abide by the [Contributor Covenant](CODE_OF_CONDUCT.md). Security issues should be reported privately per [`SECURITY.md`](SECURITY.md).

## License

Mission Control is licensed under the [Apache License, Version 2.0](LICENSE). You are free to use, modify, and distribute the software under those terms. Contributions are licensed under Apache 2.0 by submission per §5 of the license ("Submission of Contributions"); no separate CLA is required.

---

<div align="center">

**The local Claude Code dashboard — track token spend, prompt cache amortization, and context-window health on your laptop.**

[Quickstart](docs/getting-started/quickstart.md) · [Documentation](docs/) · [CLI](docs/operations/cli.md) · [API](docs/reference/api.md) · [Architecture](docs/architecture/) · [Engineering](docs/engineering/)

</div>
