---
purpose: every panel on /today, what it shows, how to read it, what to do with it
canonical_for: Today hub
loads_with: visualizations.md (chart primitives) · stat-box-format.md (KPI tiles)
---

# Today hub (`/today`)

<video src="../_screenshots/today/scroll.webm" autoplay muted loop playsinline width="1440">
  <img src="../_screenshots/today/full.png" alt="Today hub — full landing view" />
</video>

The screen you open first thing. Single-takeaway page. Top-to-bottom narrative: "what changed since yesterday → what to act on → here's the data behind it."

## Vertical anatomy

```
SurfaceHeader   ← hub label + blurb
DailyBriefingCard   ← prescription
AttentionBanner   ← anomaly callouts (only when applicable)
TodaysIntent   ← projects you've touched today
KPI tile strip (4 tiles, hero strip with live cost line on the right 30%)
CumulativeMonthCard
LiveSessionCard + CacheNudgeCard   ← in-flight session pulse + cache nudge
ModelFitCard   ← per-session model recommendation + retro savings → see features/model-fit.md
WhereTokensWent + PatternsCard
TimelineStrip
RecentSessionsStrip
```

## Panels

### `SurfaceHeader`

Hub kicker + label + one-line blurb. Same component on every hub — drives the visual rhythm.

### `DailyBriefingCard` (prescription)

![DailyBriefingCard — hero number, day-of-week kicker, inline burn sparkline](../_screenshots/today/hero-strip.png)


The narrative card at the top. Reads `/api/summary?range=today`, `/api/usage/baseline`, `/api/cache/insights`, `/api/sessions/live`, `/api/sessions/by-project`, `/api/tools/by-count`, `/api/usage/cumulative` and emits 1–4 ranked **signals**:

- **Ingest-lag signal** — sessions or tool calls happened today but `today.cost_usd === 0`. The hero shows the cost number + weekday delta + drill, so the briefing only adds value when it says something the hero can't (a $0 hero with active sessions would otherwise read as "quiet day"). The signal labels the gap as "Activity recorded but spend not yet attributed" with the session + tool counts and a CTA to `/cost-detail`.
- **Cache signal** — billable tokens × cache hit rate. Streak callouts at ≥95%; a low-hit warning at <70%.
- **Live-session signal** — when a session is currently active.
- **Cumulative-month signal** — pace vs target.

Spend-as-signal was retired during the screen-by-screen lens audit (CLAUDE.md rule 20b — no duplicate data on a screen). The hero already shows the spend; the briefing surfaces what the hero can't.

Every signal carries a CTA — "Open cost detail", "Open Cache tab", etc. The card never emits more than 4 signals; lower-ranked ones drop.

How to read: **the prescription line is the takeaway**. The card's job is to tell you what to do, not list what happened. If no signal fires, it shows a "today is steady-state" line.

### `AttentionBanner`

Reads `/api/attention`. Shows up when there's a sharp anomaly — "session X has 3 errors in last 5 min", "you're $42 over yesterday's pace", "tool Y has 14 retries in this session". Hidden when nothing matters.

### `TodaysIntent`

Lightweight strip showing the projects with sessions today. Each project pill carries session count + total tokens. Click → `/projects/{slug}`.

### KPI tile strip — 4 tiles via `<KpiTile>` + live cost line

![KPI tile strip — Tokens / Cost / Cache hit / Sessions today, each with a 14-day sparkline](../_screenshots/today/kpi-strip.png)


Each tile is a `<KpiTile>` (which composes `<StatBox>` + `<Sparkline>`).

| Tile | Big number | Sub-label | Sparkline |
|---|---|---|---|
| **Tokens today** | `formatTokens(total_tokens)` | delta vs yesterday `±N%` | last-14-day total tokens |
| **Cost today** | `formatCost(cost_usd)` | delta vs yesterday | last-14-day cost |
| **Tool calls** | `formatCount(tool_calls)` | error rate `%` | last-14-day tool-call count |
| **Cache hit** | `formatPercent(cache_hit_rate)` | "fresh-input share `%`" | last-14-day cache-hit-rate |

Click any tile → `/cost-detail` (the tokenizer-aware drill).

The right 30% of the strip carries a **live cost line** —
`<LiveCostLine>` reading `/api/today/cost-timeline`. Cumulative spend
across the local day, downsampled to ≤120 points, with a "now" head
dot on the rightmost segment when a session is currently active. The
line ticks forward on every SSE `today-cost-timeline` push.

The Cost tile expands on click into a **what-if simulator**: re-prices
today on a different model using `RateHistoryCache.cost(...)`.
"If I'd used Sonnet today instead, today would have cost $X." Same
caveats as Model fit (token mix held constant; cache held constant).
→ [rates.md](rates.md) for the rate-card layer it pulls from.

How to read: **delta colours are tone signals**. Green = trending in the right direction; chart-1 (orange) = drifting up where up is bad (cost), down where down is bad (cache hit).

### 4-card grid (CLAUDE.md rule 20d — paradigms mixed)

![CumulativeMonthCard — 60-day cost trajectory + dashed forecast lines](../_screenshots/today/cumulative-month.png)

![WhereTokensWent — per-project ranked list of today's token spend](../_screenshots/today/where-tokens-went.png)

| Card | Paradigm | Question it answers |
|---|---|---|
| `<CumulativeMonthCard>` | Gauge + ForecastSummary panel | "Where am I against month-to-date budget?" + a single forecast panel showing daily rate vs 30-day average and the next-30-day range. (The two homogeneous forecast tiles that used to live alongside the gauge were folded into this single panel — rule 20d, no two cards using the same paradigm side-by-side.) |
| `<HourOfDayCard>` | Hour-bucket bar chart | "What's my current-hour signal vs weekday baseline?" |
| `<WhereTokensWent>` | Donut | "Composition of today's tokens by category (input / cache_read / cache_create / output)" |
| `<PatternsCard>` | Ranked-bar | "Which detector patterns fired today?" |

Each is its own paradigm — never two donuts side-by-side.

### `<LiveSessionCard>`

Only renders when `/api/sessions/live` reports an in-flight session. Carries:
- Project + cwd + branch + model
- Live tool count (refreshed every 5 s)
- Context-fill bar (current input tokens / max context)
- Cost so far + per-session **live cost line** (right 30%) — same
  `<LiveCostLine>` primitive as the hero strip but scoped to a single
  session's cumulative spend
- "Open in Live →" CTA

How to read: **the fill bar is the cardiac signal**. When it's filling fast or sitting near 100%, that's the moment to compact / clear / hand off.

### `<ModelFitCard>`

![ModelFitCard — per-session tier recommendations + retro-savings rollup](../_screenshots/today/model-fit-card.png)

Per-session model-tier recommendation + retro-savings rollup. Heuristic
classifier on observable signals (output tokens, distinct tools, errors,
thinking, cache hit, tool mix). Range selector (7d / 30d / All) +
calibration toggle (percentile / static). Disclaimer-footer makes the
upper-bound nature of the savings figure visible.

→ [model-fit.md](model-fit.md) for the classifier, calibration modes, and re-pricing methodology.

![What-if simulator — re-price today on a different model in seconds](../_screenshots/today/what-if-simulator.png)

### Recent sessions strip

Last 5 sessions across the active runtime. Each row: project, model, started, tokens, cost, tools. Click → `/session/{id}` drill.

## Empty states

| Condition | Render |
|---|---|
| No active runtime | Single banner "No active runtimes. Mission Control isn't collecting data right now." → `/onboarding` |
| Active runtime but `health.sessions_indexed === 0` | Brief: "First-run mode. Start a session and refresh." |
| Active runtime, has sessions, but today has zero | Briefing emits a single "today is quiet" signal |

## Update cadence

Most cards on Today are SSE-driven — the server pushes a fresh payload
after every JSONL sync pass (every 10 s by default), and React Query's
`setQueryData` lands it in the right cache slot so only the affected
component re-renders. See [architecture/event-stream.md](../architecture/event-stream.md).

Each hook also keeps a 60 s `refetchInterval` as a disconnect fallback —
if the SSE stream drops (server restart, network blip), the hook
silently re-fetches once a minute until the `EventSource` reconnects.

| Hook | SSE event | Fallback poll |
|---|---|---|
| `useSummary('today')` | `summary` (range=today) | 60 s |
| `useUsage('30d')` | `usage-tokens` (range=30d) | 60 s |
| `useLiveSessions()` | `live-sessions` | 60 s |
| `useTodayCostTimeline()` | `today-cost-timeline` | 60 s |
| `useAttention()` | `attention` | 60 s |
| `useCacheInsights('30d')` | `cache-insights` (range=30d) | 60 s |
| `useBaseline()` | (not pushed; slow-moving) | 60 s |
| `useNowPulse({sessionId, model})` | (per-session/per-model not pushed) | 5 s |
| `useLiveSessions()` | 5 s | Live card |

All pause on tab blur (TanStack Query default). `useRuntimes` polls at 5 s separately to drive the workspace switcher dot.

## Navigation off Today

| Affordance | Destination |
|---|---|
| Any KPI tile | `/cost-detail` |
| "Open cost detail" CTA in Briefing | `/cost-detail` |
| "Open Cache tab" CTA | `/context?tab=cache` |
| "View live session" CTA | `/live` |
| Hour-of-day card click | `/activity-hour-detail/<hour>` |
| Where-tokens-went slice | `/cost-detail` filtered by category |
| Recent session row | `/session/{id}` |
| Today's Intent project pill | `/projects/{slug}` |
| Patterns card row | `/library?tab=patterns&id=…` |

Drill destinations push **return-context** so the destination page renders a back button that lands on the right Today panel.
