---
purpose: every panel on /harness — Pillar 2, the engineering compounding lens
canonical_for: Harness hub
loads_with: 30-visualizations.md · 40-closing-loop.md (apply CTAs)
---

# Harness hub (`/harness`)

Pillar 2 — harness engineering. The doctrine matrix is **7 charter components × 2 lenses (control / extension)**. Each cell is drillable.

The pillar's question: "How is the system *around* the model evolving, and which surfaces deserve more investment?"

11 tabs total — one per component plus three cross-cuts (Overview, Charter, Graph, Experiments).

## Panels common to most tabs

- **`<HarnessNarrativeBanner>`** — top-of-tab one-liner contextualised to the active range and runtime: "30-day skills adoption is up 18%; 4 new candidates promoted last week."
- **Per-tab vitals row** (`<VitalsRow>`) — 4–6 KPI tiles via `<StatBox>`.
- **Per-tab anomaly board** (`<AnomalyBoard>`) — recent unusual events relevant to this component.

## `Overview` tab

`HarnessOverviewTab`. The dashboard's narrative cover. Renders:

- Vitals row (sessions, tokens, cost, error rate, cache hit, p95 latency)
- Anomaly board
- `<TodaysBrief>` — narrative-summary card
- Cost decomposition waterfall
- `<ReliabilityScorecard>` — reliability score across the 7 components

## `Charter` tab

`HarnessCharterTab`. The 7 × 2 matrix. Each cell exposes:

- Doctrine chips — sealed primitives applicable to this cell
- 30d pain trend — how often this component had issues
- Investments — closing-loop actions taken in this area
- Deployed — current substrate state for this component

Click a cell → `<CellSheet>` drill. Click a primitive → `/detail/{technique}`.

`/api/harness/charter` returns the matrix; `/api/harness/charter/cell?component=…&lens=…&axis_val=…` drills into a specific cell.

## `Loop` tab

Component 1 — agent loop. Iteration health. `HarnessLoopTab`. Reads loop-specific metrics: median turns per task, tool-retry distribution, loop-termination causes.

## `Tools` tab

Component 2 — tool execution surface. `HarnessToolsTab`. Reads `/api/tools/by-count`, ranks tools by use, shows p50/p95/p99 latency ribbons, error rates, MCP-tool breakdown.

Apply paths: from a tool row, you can promote a "use this tool more" pattern, write a wrapper skill, or install a usage hook.

## `Permissions` tab

Component 3. `HarnessPermissionsTab`. Reads `/api/harness/permissions`.

- Permission audit log — every permission grant and use.
- Sandbox boundary map — what the runtime is allowed to touch (filesystem roots, network, processes).
- Drift detector — surfaces when actual access patterns drift from the declared boundary.

Capability gate: `requires: ['permissions']`.

## `Context` tab

Component 4. `HarnessContextTab`. Bridges to the Context hub but viewed through the harness lens — token budget configuration, anxiety policy (when to compact vs reset), reset-vs-compaction effectiveness.

## `Extensibility` tab

Component 5. `HarnessExtensibilityTab`. Hooks / skills / plugins / MCP graduated by cost-tier. Each tier:

- Cost — install effort vs reuse value
- Surface — what you write vs the platform writes for you
- Examples — current substrate population

The goal: surface which extension tier is under-utilised so you can move work up the hierarchy.

## `Persistence` tab

Component 6. `HarnessPersistenceTab`. JSONL audit completeness, session-resume health, memory-anchor coverage.

## `Sub-agents` tab

Component 7. `HarnessSubagentsTab`. Reads `/api/harness/subagents`.

- Lineage tree — parent → spawned-children with per-node token + cost budgets.
- Per-node violin distribution — duration distribution per sub-agent type.
- Cost amortization — sub-agent ROI (does this sub-agent save more than it costs to run?).

Capability gate: `requires: ['subagents_anthropic_style']`. Hidden on Codex (which models the same concept differently — "goals").

## `Graph` tab

Cross-cut. `HarnessGraphTab`. Reads `/api/harness/graph`.

Continuous-physics entity graph: nodes are skills / hooks / tools / projects / sub-agents; edges are usage relationships weighted by recency. Drift forensics overlays surface "which entity changed recently and broke a downstream relationship".

## `Experiments` tab

Cross-cut. `HarnessExperimentsTab`. Reads `/api/harness/experiments`.

A/B harness presets. Active runs with cohort sizes, p-values, lift estimates. Closing-loop CTAs to convert a winning preset into a sealed primitive.

## How to read the hub

The 7 components are the **investment portfolio**. The Charter tab tells you the doctrine; the per-component tabs surface the data. The Overview's reliability scorecard is the **single number** for "how mature is the harness, end to end".

## Capability gating

| Tab | Requires |
|---|---|
| Overview | (universal) |
| Charter | (universal) |
| Loop | `sessions` |
| Tools | `sessions` |
| Permissions | `permissions` |
| Context | `sessions` |
| Extensibility | (universal) |
| Persistence | `sessions` |
| Sub-agents | `subagents_anthropic_style` |
| Graph | `sessions` |
| Experiments | (universal) |

## Polling

Each tab is its own React component with its own `useRuntimeQuery`. Cadences are 30–60 s for warm tabs (Tools, Permissions, Sub-agents), 5 min for cold tabs (Charter, Graph, Practice).
