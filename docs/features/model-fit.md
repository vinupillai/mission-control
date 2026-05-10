---
purpose: per-session model-tier recommendation + retro-savings rollup on the Today hub
canonical_for: model-fit card / classifier / retro savings
loads_with: today-hub.md (where the card lives) · architecture/event-stream.md (how the card updates)
---

# Model fit

A heuristic recommender that asks one question per session: *was the
model you used actually the cheapest one that could have handled it?*
Each session in the range gets classified by observable signals, then
re-priced at the recommended tier's latest model — same tokens, same
cache hit rate, just a different rate card. The card surfaces the
delta as an upper-bound savings figure plus the top opportunities to
drill into.

Lives on the **Today hub**, between Live cockpit and the timeline strip.

![ModelFitCard — full card at default 30d range](../_screenshots/model-fit/card-default.png)

## Anatomy

```
┌──────────────────────────────────────────────────────────────────┐
│ Model fit · last 30d                          [7d 30d All]  [⚙] │
│ Heuristic recommendation per session based on output tokens,     │
│ distinct tools, and errors. Pricing-only — no quality / retry…   │
├──────────────────────────────────────────────────────────────────┤
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐              │
│  │ COULD SAVE  │  │ SESSIONS    │  │ WHERE       │              │
│  │             │  │ ANALYSED    │  │ SESSIONS    │              │
│  │ $ 12.40     │  │             │  │ LAND        │              │
│  │ 8.4% of $X  │  │ 39          │  │ ▭ haiku 22  │              │
│  │             │  │ 6 candidates│  │ ▭ sonnet 14 │              │
│  └─────────────┘  └─────────────┘  └─────────────┘              │
├──────────────────────────────────────────────────────────────────┤
│ Top opportunities                                                │
│ ─────────────────────────────────────────────────────────────── │
│ acc-build · opus → sonnet · –$3.20 · output below P30, 2 tools  │
│ argus     · opus → haiku  · –$2.85 · short, no errors, no tools │
│ ...                                                              │
├──────────────────────────────────────────────────────────────────┤
│ Heuristic. Pricing-only — no latency/quality simulation; cache   │
│ held constant. Upper-bound estimate, not a switching commitment. │
└──────────────────────────────────────────────────────────────────┘
```

## The classifier

For each session in the window, classify by observable signals. The
recommendation is the cheapest tier that *comfortably* handles the
session profile:

| Signal | Source | Why it matters |
|---|---|---|
| `output_tokens` | session row | Larger outputs need more reasoning capacity |
| `distinct_tools` | `COUNT(DISTINCT tool_name)` | More-tool sessions imply broader orchestration |
| `error_count` | session row | Errors → retries → tier was likely under-served |
| `thinking_count` | session row | Anthropic extended-thinking blocks (≥50 → opus signal) |
| `cache_hit_rate` | `cache_read / (input + cache_read + cache_create)` | High hit rate → repetitive work, can downgrade |
| `tool_mix` | `_tool_mix({tool_name: count})` | `explore` (Read/Glob/Grep), `code` (Edit/Write), `mixed` |

The classifier is in `_classify_session` (`scripts/server.py`). It
descends the cheapest-first tier ladder (haiku → sonnet → opus); a
session is "promoted" up the ladder when any threshold is exceeded.
Reasons for the promotion are returned as a small list of strings
that the UI surfaces inline on the opportunity row ("output below
P30, 2 tools").

## Calibration modes

![Calibration toggle — static / percentile mode chip](../_screenshots/model-fit/calibration-toggle.png)


Two ways to derive the tier thresholds:

**Percentile (default).** Thresholds derive from *this user's own*
session distribution. P30 of `output_tokens` becomes the haiku ceiling;
P70 becomes the sonnet ceiling. Adapts to whoever's looking at the
card — what counts as "large output" for one user is "tiny" for
another.

**Static.** Fixed cutoffs anchored to a typical Claude Code profile
(haiku ≤ 100K output / 5 distinct tools / 0 errors; sonnet ≤ 2M output
/ 12 distinct tools / 10 errors; anything above → opus).

The toggle lives in the card header. The third state (`static (sample
too small)`) appears as a passive label when percentile is selected
but the window has < 5 sessions — the card auto-falls back to static
thresholds because percentile of a 3-sample distribution is noise.

## Range selector

![Range chips — 7d / 30d / All](../_screenshots/model-fit/range-selector.png)


`7d / 30d / All` tabs. Default: **30d**. The 7d default was too tight
for typical users — it returned ≤10 sessions, which forced the
percentile classifier into the static fallback. 30d delivers ~5×
more data and lets percentile mode actually run.

The hook key includes range, so each selection has its own React
Query cache lane. The SSE publisher pushes only the default
`(7d, percentile)` shape — alternate selections fall back to the 60 s
safety-net poll.

## Retro savings methodology

![Retro-savings rollup — historical re-pricing at the recommended tier](../_screenshots/model-fit/retro-savings.png)


Every recommendation gets re-priced to compute "if you'd used the
recommended tier instead, what would this session have cost?":

```
rec_cost = rates_cache.cost(
    provider, latest_model_in_tier, on_date,
    input_tokens, output_tokens, cache_read_tokens, cache_create_tokens,
)
savings = max(0, actual_cost - rec_cost)  # only when current_tier ≠ rec_tier
```

`RateHistoryCache` makes this historical-rate-aware: a session from
April prices at April's rate, not today's. Same path the ingest
pipeline used to compute the original `cost_usd`, so the simulated
cost reconciles with what actually went on the bill.

**Held constant on purpose:**
- Token mix (input/output split, cache split) — recommended tier might
  have produced fewer or more tokens; we assume the same.
- Cache hit rate — switching tiers can shift cache reuse.
- Number of turns — a smaller model might need more retries.

The card's footer disclaimer makes this visible: "*Pricing-only — no
latency/quality simulation; cache hit rate held constant. A real switch
could shift cache reuse and may need more turns. Use as an upper-bound
savings estimate, not a switching commitment.*"

## Stat strip

| Tile | Computation | Notes |
|---|---|---|
| **Could save** | Σ savings across recommendations | Tone-coded green when > 0 |
| **Sessions analysed** | Count of sessions with non-null model | Filters out zero-token / synthetic merge sessions |
| **Where sessions land** | `by_recommended_tier: {haiku, sonnet, opus}` | Stacked-bar mini-viz |

## Top opportunities

Sorted by savings descending. Each row:
- `current_model → recommended_model` transition
- savings figure
- one-line reason (the dominant blocking signal — "output below P30",
  "12 errors", "tool mix: code-only", etc.)
- click-through to `/session/<id>`

First 5 visible by default; "show all N" expands the rest.

## Empty / sparse states

- **No sessions in range** — card shows "(no spend in window)" sub-text
  on the Could Save tile; opportunities list is hidden.
- **No opportunities (already optimal)** — Could Save reads "$ 0.00" and
  the opportunities list collapses to "Already on the cheapest tier
  that handles your profile."
- **Sample too small for percentile** — calibration label flips to
  `static (sample too small)`; the toggle stays interactive so the user
  can still switch deliberately.
- **Zero-token sessions** (CLI launched but no model invoked) — silently
  excluded; their count appears in the doctor probe but not in the card.

## Polling cadence

- **Live** (default 7d/percentile): SSE-pushed via `model-fit` event,
  60 s safety-net poll.
- **Other shapes** (e.g. 30d, all, static): 60 s poll, no SSE.

## Endpoints

- `GET /api/model-fit?range={today|7d|30d|all}&calibration={percentile|static}&runtime={id}`
  Returns: `{range, items[], tier_models, summary, thresholds, calibration, disclaimer}`.
