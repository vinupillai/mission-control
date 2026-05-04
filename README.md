# Mission Control

A local-only dashboard that observes AI coding runtimes (Claude Code, Codex, future adapters) running on your machine. Two-process system, single SQLite file, no cloud.

> **First time?** Read this file (orientation), then `docs/01-quickstart.md` (install + first run). Everything deeper is loaded on demand from the index below.

---

## Documentation index

Every doc is **canonical for one concern** — load only what your task requires.

### Orientation
| Doc | What's in it | When to load |
|---|---|---|
| [`README.md`](README.md) | Decision tree below; map of every doc | Always |
| [`docs/00-glossary.md`](docs/00-glossary.md) | Every domain term — runtime, adapter, charter, hub, capability, action, primitive, harness | Whenever a term reads unfamiliar |
| [`docs/01-quickstart.md`](docs/01-quickstart.md) | Install + first run + open the dashboard | First-time setup |

### Architecture (system shape)
| Doc | What's in it | When to load |
|---|---|---|
| [`docs/10-architecture.md`](docs/10-architecture.md) | Two-process model, data flow, lifespan loops, file layout | Understanding how data gets from disk to the screen |
| [`docs/11-database-schema.md`](docs/11-database-schema.md) | Every SQLite table, column, index, migration, retention rule | Querying the DB directly or adding a new table |
| [`docs/12-runtime-adapter.md`](docs/12-runtime-adapter.md) | Adapter contract, manifest, capability set, registry | Adding a new runtime (Gemini CLI, etc.) |
| [`docs/13-runtime-lifecycle.md`](docs/13-runtime-lifecycle.md) | Discover → Add → Activate → Pause → Remove → Rescan + ingesting state | Working on the lifecycle UI/API; understanding what user controls vs detection |
| [`docs/14-ingest.md`](docs/14-ingest.md) | JSONL parsers (Claude / Codex), `sync_state` cursor, OTLP fast path | Debugging missing data, adding a new ingest source |
| [`docs/15-multi-runtime-seam.md`](docs/15-multi-runtime-seam.md) | The 6 invariants, grep gate, Playwright harness, capability gating | Touching anything that crosses the runtime boundary |

### Screens (the IA)
| Doc | What's in it | When to load |
|---|---|---|
| [`docs/20-screens-today.md`](docs/20-screens-today.md) | `/today` hub — KPI strip, prescription, hour-of-day, where-tokens-went, cumulative gauge, recent sessions | Editing Today panels or interpreting them |
| [`docs/21-screens-live.md`](docs/21-screens-live.md) | `/live` hub — Now / Signals / Decisions tabs | Live-mode features; HITL response surface |
| [`docs/22-screens-context.md`](docs/22-screens-context.md) | `/context` hub — Health / Decay / Cache / Learned | Pillar 1 (context management) work |
| [`docs/23-screens-harness.md`](docs/23-screens-harness.md) | `/harness` hub — 11 tabs across the 7 charter components | Pillar 2 (harness engineering) work |
| [`docs/24-screens-library.md`](docs/24-screens-library.md) | `/library` hub — Catalogue / Patterns / Behavior / Learnings / Field notes / History / Cohorts | Knowledge-record features |
| [`docs/25-screens-system.md`](docs/25-screens-system.md) | Discovery, Actions, Settings, Account, Onboarding | System-level affordances |
| [`docs/26-screens-drills.md`](docs/26-screens-drills.md) | Session / Replay / Tool / Cost / Project / Decision detail pages | Drill-in work |

### Visualisation grammar
| Doc | What's in it | When to load |
|---|---|---|
| [`docs/30-visualizations.md`](docs/30-visualizations.md) | Chart-primitive grammar — sparkline, donut, heatmap, streamgraph, bubble plot, role-bar, hour-matrix, replay strip — and which question each answers | Choosing a chart, adding a new primitive |
| [`docs/31-stat-box-format.md`](docs/31-stat-box-format.md) | `<StatBox>` slots, tones, formatters in `lib/format.ts` (currency / duration / tokens / percent / counts) | Any KPI or pill rendering |
| [`docs/32-card-rhythm.md`](docs/32-card-rhythm.md) | Subgrid alignment for peer cards (rule 20e) — kicker / body / footer / mt-auto | Building horizontal card grids |

### Behaviour layer
| Doc | What's in it | When to load |
|---|---|---|
| [`docs/40-closing-loop.md`](docs/40-closing-loop.md) | Action kinds, `<ActionConfirmSheet>`, audit log, uninstall semantics | Working on apply / uninstall flows |
| [`docs/41-dispatcher.md`](docs/41-dispatcher.md) | launchd heartbeat, task queue, classic vs stream mode, DECISION/INBOX markers | Task dispatcher work |
| [`docs/42-telegram.md`](docs/42-telegram.md) | Outbound notifier + inbound message bridge + dash-router callback | Telegram integration work |
| [`docs/43-patterns-intelligence.md`](docs/43-patterns-intelligence.md) | Forensic intelligence pipeline: extract → cluster → score → present | Patterns hub work |

### API + integration
| Doc | What's in it | When to load |
|---|---|---|
| [`docs/50-api-reference.md`](docs/50-api-reference.md) | Every endpoint, namespace, mandatory `runtime` parameter, request / response shapes | Building a new endpoint, integrating externally |
| [`docs/51-otel-ingest.md`](docs/51-otel-ingest.md) | `/v1/logs` and `/v1/metrics` shape, `setup_otel.py`, fault-tolerance contract | OTLP wiring or debugging telemetry |

### Operations
| Doc | What's in it | When to load |
|---|---|---|
| [`docs/60-setup.md`](docs/60-setup.md) | Install + dependencies + first-run flow + macOS quirks | Setting up a new machine |
| [`docs/61-operations.md`](docs/61-operations.md) | Backup / wipe / restart / log location / rate-cache reset / e-stop | Day-to-day ops |
| [`docs/62-permissions-and-security.md`](docs/62-permissions-and-security.md) | 127.0.0.1 bind, no auth, substrate-write allowlist, path traversal defenses, PID-marker stop | Security review |

### Engineering protocol
| Doc | What's in it | When to load |
|---|---|---|
| [`docs/90-coding-rules.md`](docs/90-coding-rules.md) | The numbered rules from CLAUDE.md, with examples | Authoring a PR |
| [`docs/91-playwright-harness.md`](docs/91-playwright-harness.md) | Three Playwright specs, what they assert, how to extend | Adding a new screen / runtime |

---

## Decision tree — which docs to load

| Task | Docs to load (in order) |
|---|---|
| First-time setup | `01-quickstart` → `60-setup` |
| "What does this number mean?" | `00-glossary` → relevant `2x-screens-*` |
| Build a new screen | `00-glossary` → `30-visualizations` → `31-stat-box-format` → `32-card-rhythm` → `15-multi-runtime-seam` |
| Add a new endpoint | `50-api-reference` → `15-multi-runtime-seam` → `11-database-schema` |
| Add a new runtime | `12-runtime-adapter` → `13-runtime-lifecycle` → `14-ingest` → `15-multi-runtime-seam` |
| Build a closing-loop action | `40-closing-loop` → `12-runtime-adapter` (substrate write paths) → `62-permissions-and-security` |
| Touch the dispatcher | `41-dispatcher` → `41-dispatcher` (yes, twice — it's deep) → `61-operations` |
| Debug a missing-data bug | `14-ingest` → `11-database-schema` → `61-operations` |
| Onboard another LLM to this codebase | `00-glossary` → `10-architecture` → `15-multi-runtime-seam` → `90-coding-rules` |

---

## File layout

```
mission-control/
├── README.md                  # this file (always-loaded index)
├── CLAUDE.md                  # project rules; loaded by Claude Code
├── docs/
│   ├── 00-glossary.md
│   ├── 01-quickstart.md
│   ├── 1x-architecture/...
│   ├── 2x-screens/...
│   ├── 3x-visualizations/...
│   ├── 4x-behaviour/...
│   ├── 5x-api/...
│   ├── 6x-ops/...
│   ├── 9x-engineering/...
│   └── build-your-own-dashboard-prompt.md   # original 829-line spec
├── scripts/
│   ├── server.py              # FastAPI on 127.0.0.1:8765
│   ├── db.py                  # SQLite schema + migrations
│   ├── sync_sessions.py       # Claude Code JSONL ingest (legacy path; runtime-tagged)
│   ├── runtimes/              # adapter package
│   │   ├── base.py            # RuntimeAdapter contract
│   │   ├── manifest.py        # the single seam
│   │   ├── registry.py        # process-wide registry
│   │   ├── claude_code.py     # adapter
│   │   ├── codex.py           # adapter
│   │   └── rates.py           # cost calculation
│   ├── intelligence.py        # patterns intelligence pipeline
│   ├── charter.py             # harness charter compute
│   ├── pricing.py             # legacy pricing (delegates to runtimes/rates)
│   └── setup_otel.py          # additive merge into Claude Code's settings.json
├── ui/
│   ├── src/
│   │   ├── routes/            # TanStack Router file-based routes
│   │   ├── lib/
│   │   │   ├── api.ts         # typed fetch client; withRuntime() injection
│   │   │   ├── routes.ts      # hub catalog + tabs + capabilities
│   │   │   ├── runtime.ts     # active runtime context + manifest hook
│   │   │   ├── format.ts      # number formatters (CLAUDE.md rule 20a)
│   │   │   └── preferences.ts # localStorage prefs schema + migrate()
│   │   ├── hooks/
│   │   │   ├── useRuntimeQuery.ts  # the only data hook (rule 1)
│   │   │   └── useApi.ts           # per-endpoint hooks
│   │   ├── components/
│   │   │   ├── shell/         # AppSidebar, RuntimeSwitcher, AppShell, MissionControlMark
│   │   │   ├── widgets/       # all panels (KpiTile, StatBox, OnboardingPage, etc.)
│   │   │   ├── charts/        # chart primitives (Sparkline, Donut, etc.)
│   │   │   └── ui/            # shadcn primitives (Button, Card, Sheet, etc.)
│   │   └── components/widgets/charter/  # Harness charter sub-components
│   └── tests/
│       ├── runtime-parity.spec.ts
│       ├── runtime-drill-ins.spec.ts
│       └── runtime-persistence.spec.ts
└── ~/.mission-control/
    ├── mission-control.db     # SQLite (WAL mode)
    └── rates-cache.json
```

---

## License

Personal project, no license declared.
