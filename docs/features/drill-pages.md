---
purpose: drill-in pages — Session, Replay, Tool, Cost, Project, Decision, Compose, Scan
canonical_for: detail surfaces
loads_with: 30-visualizations.md · 12-runtime-adapter.md (parse_replay) · 41-dispatcher.md (Compose)
---

# Drill-in pages

Reached by clicking a row in a hub panel. Each drill uses the project's "return-context" pattern — the back button lands on the originating panel, not the hub default.

## `/session/{id}` — Session detail

`SessionDetailPage`. Reads `/api/sessions/{id}` plus `/api/sessions/{id}/composition` (runtime-scoped — both return 404 when the active workspace doesn't own this session id).

### Anatomy (top-to-bottom, user-lens ordered)

The page is ordered by what arrival paths actually need answered, in order. Errors-or-prescription first; deepest drills last.

| Row | Panel | Question it answers |
| :-- | :---- | :------------------ |
| 1 | Header + KPI tiles (tokens / cost / cache / tool calls) | "What is this session?" |
| 2 | **Context composition** (`<SessionCompositionCard>`) | **"What kind of session was this?"** — the highlight: stacked role-event bar (User / Assistant / Thinking / Tool Use / Tool Result / System) ordered by first appearance. Promoted above the errors block per UX feedback because composition tells you whether errors matter in context. Reads from the lightweight `/api/sessions/{id}/composition` endpoint (~250 bytes regardless of session size). |
| 3 | RecentErrors (only when error_count > 0) | "Did anything break?" |
| 4 | RankRow | "Is this session unusual?" — single thin row, project + global rank by tokens + cost |
| 5 | **Tools used + Cost composition** (subgrid pair) | **The primary investigation block.** Subgrid-aligned (rule 20e) so kicker / description / body (1fr) / footer pin to shared tracks regardless of how many tools fired. |
| 6 | SessionTimeline | "What shape did the session have over time?" — bucketed activity strip |
| 7 | DailyBreakdown | "Day-by-day audit?" — often degenerate for single-day sessions |
| 8 | Identifiers | Debug metadata (session_id, cwd, git_branch, file paths) |

### Cost composition — the donut + sparkline + footer

Replaces the older single-donut view. Three layers, vertically stacked inside the card:

1. **Cost decomposition donut** — total = actual cost, sliced by output / cache create / input / cache read.
2. **Cache-savings donut** — three-slice view of the *counterfactual*: actual paid + cache savings (the "minus") + cache create premium (the "plus") = no-cache total. Legend reads top-to-bottom as the equation it represents (No-cache total → − savings → + premium → = Actual paid). Replaced an earlier 4-row waterfall whose math was hard to read.
3. **Burn-rate sparkline** — cost-per-active-day with avg + peak callouts.

Footer is a 4-cell `<StatBox>` grid: cache saved · $/Mtok output · per assistant turn · per tool call.

### Daily breakdown — drillable

Each row is a 4-column StatBox grid (tool calls / tokens / cost / cache hit). When `errors > 0` the calls cell is replaced by a destructive-toned button ("Errors · N · drill →") that opens `<SessionErrorsSheet>` filtered to that day. No more dead-end `· 5 err` text.

### `<ErrorBadge>` pattern (rule 29)

Every "· N err" badge across the app is now a real drill. Per CLAUDE.md rule 29 (UI feedback is rule-level), the pattern was applied wherever a plain-text err count surfaced — Tools used (per tool, narrows the SessionErrorsSheet to that tool), HourDrillSheet sessions list, BucketDrillSheet's SessionCard, ProjectPage tools list, daily breakdown rows.

The shared `<ErrorBadge errors={n} sessionId={id} toolName={t}>` component:
- session-scoped → opens `<SessionErrorsSheet>` (with optional toolFilter)
- tool-scoped (no sessionId) → navigates to `/tool-detail/{name}`
- renders nothing when `errors === 0`

## `/replay/{id}` — Time-travel replay

`ReplayPage`. Reads `/api/sessions/{id}/replay`.

The heaviest surface in the app — sessions with thousands of turns render thousands of `<RoleCompositionBar>` segments.

### Panels

The page is now strictly about **time-travel** — most users land here from a recent-error row on Tool / Session detail, with the cursor pre-positioned on the failing tool result so the EventDetail shows the error text immediately. The static "context composition" view (where the tokens went by role across the whole session) lives on `/session/{id}` — it's a character profile, not a time-travel concern.

- **Header** — session metadata + event count + max-events picker + back-with-context. Deep links from drills carry `?event=tool_use_id` so a refresh keeps the cursor.
- **Max-events picker** — segmented control with `3k / 5k / 10k / 20k` next to "Show:". Default is 3k for performance (a 20k-event replay is ~30 MB JSON). Picker changes re-key the React Query and refetch the larger payload; `placeholderData: (prev) => prev` keeps the previous data mounted so the page doesn't flash its skeleton on swap. An inline Loader2 spinner marks the in-flight state.
- **Fill + timeline card** — input tokens at each assistant turn, with the event-kind timeline strip aligned to the same x-axis. Phase strip below shows "exploration" / "execution" / "consolidation" bands inferred from role mix.
- **Cost overlay** — toggleable line over the fill chart. Cumulative cost so you can see where the spend went without leaving the page.
- **Diagnostics panel** — `buildInsights()` surfaces markers: peak fill, retry loops, large tool results, cache breakpoint candidates. Clicking a marker scrubs there.
- **EventDetail** — for the scrubbed turn, shows full role + content + token count + error text (when present). The first thing on screen for error-link landings.
- **Playback controls** — play / step / speed selector (1× / 2× / 4× / 8× / per-second).

`parse_replay()` is concept-shaped — Claude's per-line typed records and Codex's session_meta / turn_context / event_msg / response_item rollouts both produce the universal `{events, context_fill, truncated}` taxonomy. → `12-runtime-adapter.md`.

## `/tool-detail/{tool}` — Per-tool drill

`ToolDetailPage`. Reads `/api/tools/{tool_name}` (runtime-scoped).

### Panels

- **Lifetime totals** — `<StatBox>` row: calls, sessions, errors, error-rate, p50 / p95 / p99 latency, first-seen, last-seen.
- **14-day daily trend** — sparkline of calls + errors per day.
- **Top projects** — ranked-bar of which projects use this tool most.
- **Recent errors** — with full error text.

How to read: the `p99 - p50` gap is the **stability number**. A wide gap means a long-tail of slow invocations — investigate.

## `/cost-detail` — Tokenizer-aware cost

`CostDetailPage`. Reads cost-related endpoints (no path-param session id).

### Panels

- **Today's spend hero** — single-number cost with delta vs yesterday.
- **Per-model waterfall** — segmented bar showing how each model contributed to today's cost.
- **Stop-token efficiency** — output tokens per assistant turn, distribution. Lower = more efficient.
- **Tokenizer breakdown** — per category (input / cache_read / cache_create / output / input × stop), token counts × rates → cost.
- **Yesterday-vs-today comparison** — diverging bar.

This is the drill the Today briefing routes to.

## `/projects/{slug}` — Project detail

`ProjectPage`. Reads `/api/projects/{slug}` (runtime-scoped — Codex `lumen` and Claude `lumen` are separate work streams).

### Panels

- **Lifetime KPIs** — sessions, tokens, cost, tool calls, errors, cache hit, models used.
- **Range stats** — bounded by `?range=…`.
- **Daily trend** — line chart of tokens + cost.
- **Recent sessions** — list (last 30).
- **Tool mix** — top 10 tools used in this project.

## `/decision/{id}` — HITL decision detail

`DecisionDetailPage`. Reads `/api/decisions/{id}`.

A pending decision from a stream-mode dispatcher child. Shows:
- The question prompt with the assistant's "why now" context.
- Live waiting timer.
- Reply box.

When the user replies, posts to the decision's resolve endpoint, which writes to the dispatcher child's stdin. The child resumes; the row flips to `answered`.

→ `41-dispatcher.md` for the dispatcher side.

## `/detail/{technique}` — Technique detail

`TechniqueDetailPage`. The drill for a sealed catalogue entry.

### Panels

- **Identity** — name, description, source detector, sealed date.
- **Adoption sparkline** — uses-per-day over 60d.
- **POP-gate trajectory** — line chart with the threshold marked.
- **Apply CTAs** — install variants (skill, hook, agent, etc.) of this technique.
- **Provenance** — the patterns / sessions that led to sealing.

## `/compose` — Task composer

`ComposePage`. Capability gate: `requires: ['task_dispatcher']`.

Compose a new dispatcher task:
- Prompt
- Mode: `classic` (one-shot) or `stream` (interactive)
- Schedule: now / cron / specific time
- Reasoning effort, model, project context

Submits to `POST /api/tasks`. The launchd dispatcher claims it on the next 120-s heartbeat.

## `/scan` — Intelligence scan

The 4-category gem queue surfaced from the patterns intelligence pipeline. Skim → triage → apply.

## `/seal/{id}` — Promotion ceremony

The promotion flow for a candidate technique. Confirm sheet that flips a candidate to sealed, with provenance.

## `/e-stop` — Emergency stop

Wax-coloured danger-zone confirmation. Kills only dispatched children — interactive `claude` sessions in other terminals survive (PID-marker file mechanism, since macOS 12+ blocks env-disclosure at user privilege).

→ `62-permissions-and-security.md` for the PID-marker design.

## `/notes-archive` and `/notes/{id}`

Field-notes archive (TOC) and individual note permalink. Read-only markdown rendered with the dashboard's prose styles.

## `/author`

Technique-authoring surface with an embedded SQL editor — for power users to write custom techniques against the live DB.
