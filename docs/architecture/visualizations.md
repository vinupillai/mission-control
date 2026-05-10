---
purpose: chart-primitive grammar — every viz, the question it answers, when to use it
canonical_for: visualisation choice
loads_with: stat-box-format.md (KPI tiles) · card-rhythm.md (peer alignment)
---

# Visualisation grammar

![Chart primitives at a glance — Sparkline / Donut / HourMatrix / Streamgraph / RankList / Heatmap / TimelineStrip / RoleCompositionBar](../_screenshots/chart-grammar/sparkline.png)

CLAUDE.md rule 20c: **the chart is the design**. Pick the primitive that answers the question fastest.

CLAUDE.md rule 20d: **no homogeneous surfaces**. When two cards on a single surface use the same chart type, the user can't navigate by glance — everything blurs. Mix paradigms.

| Primitive | Question it answers fastest | Component | Used by |
|---|---|---|---|
| **`<StatBox>`** | "Current value, trend signal" | `widgets/StatBox.tsx` | KPI tiles, summary pills, footer rollups |
| **`<Sparkline>`** | "Up, down, or flat over N points?" | `charts/Sparkline.tsx` | KPI sub-trends, project rows, technique adoption |
| **`<Donut>`** | "Composition (3–7 slices)?" | `charts/Donut.tsx` | Where-tokens-went, model mix, role distribution |
| **`<RankList>` / `<HorizontalBar>`** | "Who's at the top?" | `charts/RankList.tsx` | Tools by count, projects by spend |
| **`<HourMatrix>` (heatmap)** | "When does X happen (weekday × hour)?" | `charts/HourMatrix.tsx` | Hour-of-day pulse, error-density, behaviour heatmap |
| **`<Streamgraph>`** | "Composition flow over time (3+ series)" | `charts/CompositionStream.tsx` | Token composition over time |
| **`<SessionLeakTape>`** | "Per-row composition + leak threshold tone" | `widgets/ContextHealth/SessionLeakTape.tsx` | Sessions: stacked composition bar tinted calm/warn/loud (replaced the older `<SessionBubblePlot>` because bubbles wasted half the panel as empty space) |
| **`<Waterfall>` / segmented bar** | "How does total decompose into named contributions?" | `charts/Waterfall.tsx` | Cost decomposition, leak hero |
| **`<RoleCompositionBar>`** | "How is the context window currently filled, by role?" | `charts/RoleCompositionBar.tsx` | Replay page — per-turn role mix |
| **`<TimelineStrip>`** | "What happened in N buckets across the last hour?" | `charts/TimelineStrip.tsx` | Activity strip, session timeline |
| **Single number** | "Current status / hero figure" | `<StatBox>` directly | Today's hero KPI, leak hero |
| **Gauge** | "Progress against a target" | `widgets/PlateauGauge.tsx`, `widgets/CumulativeMonthCard.tsx` | Cumulative-month, context fill |

Per-primitive examples:

![&lt;Sparkline&gt; — line + last-point dot, fill area at 12% opacity](../_screenshots/chart-grammar/sparkline.png)

![&lt;Donut&gt; — composition (3–7 slices) with on-rim legend](../_screenshots/chart-grammar/donut.png)

![&lt;HourMatrix&gt; — weekday × hour heatmap, brightest cell = peak](../_screenshots/chart-grammar/hour-matrix.png)

![&lt;Streamgraph&gt; — composition flow over time across 3+ series](../_screenshots/chart-grammar/streamgraph.png)

![&lt;RankList&gt; — ranked horizontal bars](../_screenshots/chart-grammar/ranked-bar.png)

![&lt;CalendarHeatmap&gt; — 14-day daily-density heatmap](../_screenshots/chart-grammar/heatmap.png)

![&lt;TimelineStrip&gt; — N-bucket activity strip](../_screenshots/chart-grammar/timeline-strip.png)

![&lt;RoleCompositionBar&gt; — stacked role mix at a single instant](../_screenshots/chart-grammar/role-composition-bar.png)

![&lt;ChartLegend&gt; — series / threshold / target / now legend kinds](../_screenshots/chart-grammar/legend-pattern.png)

## Default-to-X is lazy

- **Default-to-sparkline** — anything trending becomes a sparkline. But "is X trending" isn't always the question. If the question is "how does X decompose right now", a donut serves. If it's "what's the highest", a ranked-bar.
- **Default-to-donut** — homogeneous surfaces of donuts blur. Mix.
- **Default-to-line-chart** — line is the right chart for time-series, but for under-7-points use a sparkline; for composition over time use a streamgraph.

## Empty / sparse / null

Every chart primitive must handle:

- **Empty data** (`[]`) — render an "no data yet" placeholder, not a broken layout.
- **Single point** (`[N]`) — sparklines render a single dot rather than a flat line.
- **All zeros** — donuts render as a muted ring; ranked-bars as a grayscale list with a "0" suffix.
- **Null cells** — heatmaps show a hatched / empty cell rather than `0`.

This is a **contract**, not a nice-to-have. A new primitive must implement all four.

## Colour grammar

| Token | Use |
|---|---|
| `chart-1` | Anomalies / warnings / "ingesting" pulse |
| `chart-2` | Healthy / tracking / on-target |
| `chart-3..5` | Categorical (multi-series) |
| `destructive` | Errors / dangerous actions |
| `amber-500` | Paused / inactive lifecycle |
| `muted-foreground` | Inactive series, baseline references |

**Every meaning-bearing colour must appear in the chart's legend.** No inline encoded meaning without a key — use `<ChartLegend>` (`charts/ChartLegend.tsx`) which has typed legend kinds. Adding a new colour to encode meaning = adding a new `LegendKind`.

## Numeric formatting

CLAUDE.md rule 20a — through `lib/format.ts`:

| Helper | Output |
|---|---|
| `formatCost` | `$ 305.09` (symbol + space + 2 decimals) |
| `formatRelativeTime` | `5.00 s ago`, `12.00 min`, `2.43 h ago` |
| `formatTokens` | `3.79 B`, `115.22 M`, `42.5 k` |
| `formatPercent` | `97.4%` |
| `formatPercentRaw` | `132%` (no decimal for ratios over 1) |
| `formatCount` | `1,234` (locale grouping) |
| `formatCountUnit` | `4 sessions` (count + singular/plural unit) |

**Never inline `toFixed`** in component code. Format functions are project-wide.

## Tabular numerics

Every numeric display uses the `.num` class or `data-numeric` attribute. This applies `font-feature-settings: "tnum"` so digits align by column rather than by letter — critical for tables and KPI tiles.

## Card alignment

Peer cards in horizontal grids share row tracks via subgrid. Every card's kicker, body, helper paragraph, and footer land on the same y-line across the row. → `card-rhythm.md`.

## Chart selection examples

| Surface | Question | Primitive |
|---|---|---|
| KPI tile | "What's the current value?" | `<StatBox>` + `<Sparkline>` |
| Today's intent | "Which projects are touched?" | Project pills (chips) |
| Where-tokens-went | "Composition of today's tokens?" | `<Donut>` (4 categories) |
| Hour-of-day | "When am I working today vs baseline?" | Hour-bucket bars × baseline overlay |
| Cumulative month | "Where am I against budget?" | Gauge |
| Cache amortization | "Is cache_create paying back?" | Single number (payback ratio) + segmented bar |
| Cache decay | "How does hit rate evolve?" | Line chart over 30d |
| Personal envelope | "Today's session vs my 30-day P10/P50/P90" | Band + line overlay |
| Session timeline | "What happened minute-by-minute?" | `<TimelineStrip>` (60 cells) |
| Replay page | "Per-turn composition" | `<RoleCompositionBar>` per turn |
| Library Outcomes row | "Did the install earn its slot? (14d pre/post)" | StatBox row + verdict badge |
| Activity hour matrix | "Weekday × hour pattern?" | `<HourMatrix>` (heatmap) |
| Subagents | "Project × agent-type dispatch ranking?" | RankList + duration distributions |
