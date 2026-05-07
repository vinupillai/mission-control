---
purpose: drill-in pages — Session, Replay, Tool, Cost, Project, Decision, Compose, Scan
canonical_for: detail surfaces
loads_with: 30-visualizations.md · 12-runtime-adapter.md (parse_replay) · 41-dispatcher.md (Compose)
---

# Drill-in pages

Reached by clicking a row in a hub panel. Each drill uses the project's "return-context" pattern — the back button lands on the originating panel, not the hub default.

## `/session/{id}` — Session detail

`SessionDetailPage`. Reads `/api/sessions/{id}` (runtime-scoped — returns 404 when the active workspace doesn't own this session id).

### Panels

- **Header** — project, model, started, duration, tokens, cost, tools, errors. Each as `<StatBox>`.
- **Per-tool breakdown** — ranked-bar of tool calls with error counts.
- **Daily rollup** — for sessions spanning multiple days, the per-date contribution.
- **Recent errors** — list with truncated stderr (drill into `<SessionErrorsSheet>` for the full set).
- **Replay link** — "Open in Replay →" goes to `/replay/{id}`.

Errors expand into the `<SessionErrorsSheet>` — sheet primitive that lists every errored tool call with full error text (truncated to 4 KB at sync time).

## `/replay/{id}` — Time-travel replay

`ReplayPage`. Reads `/api/sessions/{id}/replay`.

The heaviest surface in the app — sessions with thousands of turns render thousands of `<RoleCompositionBar>` segments.

### Panels

The page was redesigned around **composition** rather than playback — most users land here from a recent-error row on Tool / Session detail, with the cursor pre-positioned on the failing tool result so the EventDetail shows the error text immediately.

- **Header** — session metadata + event count + back-with-context. Deep links from drills carry `?event=tool_use_id` so a refresh keeps the cursor.
- **`<ContextCompositionBar>`** — stacked fill across the whole timeline, one column per turn. Bands stack User / Assistant / Thinking / Tool Use / Tool Result / System; the column's height is the input-token count at that turn.
- **Phase strip** — banded ribbon underneath the fill. Bands mark "exploration" / "execution" / "consolidation" phases inferred from the role mix; useful for spotting a session that never escaped exploration.
- **Cost overlay** — toggleable line over the fill chart. Cumulative cost so you can see where the spend went without leaving the page.
- **Diagnostics panel** — `buildInsights()` runs over the events and surfaces markers: peak fill, retry loops, large tool results, cache breakpoint candidates. Clicking a marker scrubs there.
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
