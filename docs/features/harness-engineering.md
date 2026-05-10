---
purpose: every panel on /harness — Pillar 2, the engineering compounding lens
canonical_for: Harness hub
loads_with: visualizations.md · closing-loop-actions.md (apply CTAs)
---

# Harness hub (`/harness`)

![Harness hub — Overview tab](../_screenshots/harness/overview/01.png)
![Harness hub — Overview tab](../_screenshots/harness/overview/02.png)

Pillar 2 — harness engineering. The pillar's question: "How is the system *around* the model evolving, and which surfaces deserve more investment?"

## Tabs

Seven tabs, in display order. The Sub-agents tab is capability-gated (`subagents_anthropic_style`) — runtimes that don't carry that flag (Codex, when its support ships, models the equivalent concept as "goals") will see the tab hidden.

| Tab | Component | Reads |
|---|---|---|
| Overview | (cross-cut) | `/api/harness/charter`, `/api/actions/log` |
| Charter | (cross-cut) | `/api/harness/charter`, `/api/harness/charter/cell/...` |
| Loop | Agent-loop iteration | `/api/sessions`, `/api/tools/by-count`, `/api/harness/charter` |
| Tools | Tool execution surface | `/api/tools/by-count`, `/api/tools/{name}` |
| MCP | MCP server fleet | `/api/harness/mcp` |
| Skills | Skill autonomy ladder | `/api/harness/skills`, `/api/harness/skill-recommendations` |
| Sub-agents | Lineage tree (Anthropic-style) | `/api/harness/subagents` |

Permissions, Context (the harness flavour), Extensibility, and Graph were retired today — Permissions backed onto fabricated grant rows; the Context tab duplicated the `/context` hub; Extensibility was folded back into standalone Skills + MCP tabs with idle-server / idle-skill insights; the Graph tab and `/api/harness/graph` were deleted with no replacement.

## Layout rhythm (every tab, same anatomy)

1. **Header** — title + plain-English blurb + an integrated stat strip on the same row.
2. **`<InsightStrip>`** — adaptive width (1 card → full row, 2 → 50/50, 3 → 33/33/33). Telemetry-grounded narrative cards.
3. **Tier / category cards** — the bulk visualisation specific to the tab (lineage tree, MCP latency violins, skill ladder, etc.).
4. **Recommendations** last — primitives the Charter doctrine maps to this surface, with one-click Apply.

A range toggle (7d / 30d / All) lives on every tab except Charter. State is persisted via `usePreference('range.harness')`.

## `Overview` tab

![Harness · Overview — vitals row, anomaly board, narrative chart, investment backlog](../_screenshots/harness/overview/01.png)
![Harness · Overview — vitals row, anomaly board, narrative chart, investment backlog](../_screenshots/harness/overview/02.png)

`HarnessOverviewTab`. The default landing tab and the daily-return surface. Section order:

1. Vitals row — 5-cell traffic-light strip (sessions, tokens, cost, error rate, cache hit, p95 latency).
2. Anomaly board — ranked list with inline Apply CTA.
3. Harness narrative — area + line chart with install markers.
4. Cost & token economy — number + sparkline / donut / ranked list.
5. Investment backlog — top-3 priority hero cards.

Every section ends in a Takeaway line. One-click installs route through `<ActionConfirmSheet>` (same flow as `<HeroStrip>`).

## `Charter` tab

![Harness · Charter — doctrine matrix with primitive cards grouped by component](../_screenshots/harness/charter/01.png)
![Harness · Charter — doctrine matrix with primitive cards grouped by component](../_screenshots/harness/charter/02.png)

`HarnessCharterTab`. The doctrine matrix — 7 charter components × 2 lenses (control / extension). Header carries an integrated stat strip (Coverage / Top recommendations / Active signal / Recommendations).

- Doctrine chips per cell — sealed primitives applicable to this cell.
- Click a cell → `<CellSheet>` drill. Plain-English friendly labels via `Component meta` / `Control-type meta` / `Extension-tier meta` lookup tables in `ui/src/components/widgets/charter/CellSheet.tsx` and `HeroStrip.tsx`. DNA jargon (Axiom N · X / Component N · X / Improvement #N) is stripped from user-facing copy.


Endpoints: `/api/harness/charter` for the matrix; `/api/harness/charter/cell?component=…&lens=…` for a specific cell drill.

Range-agnostic by design.

## `Loop` tab

![Harness · Loop — iteration buckets, premature-wrap rate, long-loop sessions](../_screenshots/harness/loop/01.png)

Agent-loop iteration health. `HarnessLoopTab`. Iteration buckets (0 / 1–5 / 6–15 / 16–40 / 41–100 / 100+) classify sessions by tool-call count; the tab surfaces premature-wrap rate and long-loop sessions. The two long-loop insights were collapsed into one richer card with telemetry-grounded "why" pulled from `byTool`.

## `Tools` tab

![Harness · Tools — ranked tools with latency ribbons + error rates](../_screenshots/harness/tools/01.png)
![Harness · Tools — ranked tools with latency ribbons + error rates](../_screenshots/harness/tools/02.png)
![Harness · Tools — ranked tools with latency ribbons + error rates](../_screenshots/harness/tools/03.png)

Tool execution surface. `HarnessToolsTab`. Reads `/api/tools/by-count`, ranks tools by use, shows p50 / p95 / p99 latency ribbons, error rates, MCP-tool breakdown.

Apply paths from a tool row: write a wrapper skill, or install a usage hook.

## `MCP` tab

![Harness · MCP — per-server latency violins, percentiles, idle-server insights](../_screenshots/harness/mcp/01.png)

`HarnessMcpTab`. Latency violins per server, percentiles, and idle-server insights (servers connected but receiving no calls in the active range).

## `Skills` tab

![Harness · Skills — autonomy ladder, promotion candidates, idle-skill insights](../_screenshots/harness/skills/01.png)
![Harness · Skills — autonomy ladder, promotion candidates, idle-skill insights](../_screenshots/harness/skills/02.png)
![Harness · Skills — autonomy ladder, promotion candidates, idle-skill insights](../_screenshots/harness/skills/03.png)

`HarnessSkillsTab`. Skill autonomy ladder — promotion candidates surfaced from session telemetry, plus idle-skill insights (installed but un-invoked over the active range).

## `Sub-agents` tab

![Harness · Sub-agents — project × agent-type pairs, dispatch counts, durations](../_screenshots/harness/subagents/01.png)
![Harness · Sub-agents — project × agent-type pairs, dispatch counts, durations](../_screenshots/harness/subagents/02.png)

`HarnessSubagentsTab`. Reads `/api/harness/subagents`.

- Project × agent-type pairs ranked by dispatch count.
- Per-pair counts, error counts, duration distributions.

Capability gate: `requires: ['subagents_anthropic_style']`. When the active runtime doesn't support lineage, the tab now renders an "Approximate counts" banner instead of redirecting to Charter.

## How to read the hub

The Charter tab tells you the doctrine (which components matter, which lens is under-invested). The per-component tabs surface the live data. The Overview is the daily-return single-screen — vitals + cost + investment backlog.

## Capability gating

| Tab | Requires |
|---|---|
| Overview | (universal) |
| Charter | (universal) |
| Loop | (universal) |
| Tools | (universal) |
| MCP | (universal) |
| Skills | (universal) |
| Sub-agents | `subagents_anthropic_style` |

## Polling

Each tab is its own React component with its own `useRuntimeQuery`. Cadences are 30–60 s for warm tabs (Tools, Sub-agents, MCP, Skills), 5 min for cold tabs (Charter, Overview's narrative).
