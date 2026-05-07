---
purpose: every panel on /context — Pillar 1, context-management
canonical_for: Context hub
loads_with: 30-visualizations.md · 12-runtime-adapter.md (concept-shaped cache math)
---

# Context hub (`/context`)

Pillar 1 — context management. Four tabs: **Health**, **Decay**, **Cache**, **Learned**.

The pillar's question: "How is the model's working memory being used, and where is it leaking?"

## `Health` tab

`ContextHealthTab`. Reads `/api/context/health`.

### Panels

- **`<LeakHero>`** — single-number hero. The leak figure is the actual_cost minus the would_have_cost-if-all-cache-hit, expressed in dollars. "You spent $X on fresh-input tokens this week that could have been cache reads."

- **`<CompositionStream>`** — streamgraph (3+ series across time). Each band = a token category (input / cache_read / cache_create / output). Width of each band = share of that category over the window.
  - Read: when the input band swells, your prompt cache isn't hitting; when cache_read dominates, you're in well-cached territory.

- **`<SessionLeakTape>`** — per-session composition tape. One row per session in the window; each row is a horizontal stacked bar showing the four token categories at the session's actual proportions, tinted by a leak threshold (calm → warn → loud).
  - Read: a row that goes loud = a session worth drilling. Wide cache-create stripe + thin cache-read stripe = an investment that didn't pay back (probably worth a different prompt structure). Predominantly input-coloured = no cache hits at all.
  - Replaced the older `<SessionBubblePlot>` after a screen-by-screen lens audit — bubbles wasted half the panel as empty space, and threshold tones make the actionable rows obvious without an outlier hunt.

- **`<AmortizationCard>`** — only renders when the runtime's cache concept supports it (Anthropic prompt cache). Shows:
  - Invested: USD spent on cache_create writes
  - Returned: USD saved by cache reads (read_tokens × (input_rate − read_rate))
  - Payback: returned / invested. >1 = winning.
  - Reads-per-create: the leverage multiplier.

  Codex doesn't expose separate cache_create cost, so `compute_amortization_summary()` returns `None` and the card hides.

### How to read

**The leak number is the action signal.** If it's $0, you're cache-optimal. If it's $$, drill into Composition stream to see when the leak happened, then SessionLeakTape to spot the offending session by its loud row.

## `Decay` tab

`ContextDegradationTab`. Reads `/api/context/decay`, `/api/context/degradation`, `/api/personal-envelope`, `/api/cockpit-baseline`.

### Panels

- **System-side decay curve** — accuracy at each fill-percentile bucket. As context fills past 60–70%, accuracy drops (more wandering, more retries). The curve shows YOUR personal data, not a vendor benchmark.

- **Personal envelope** — your 30-day P10 / P50 / P90 efficiency curve, drawn as a band. Used as the y-axis for any per-session efficiency line.

- **Tool-cocktail coefficients** — table. Each row is a pair of tools that frequently co-occur (e.g. `Bash` × `Read`); the coefficient is the correlation between that pair's presence and degradation. High coefficient = "when you use these together, accuracy slumps".

### How to read

The decay curve tells you **at what fill % to compact**. The cocktail table tells you **which tool combinations to avoid**. Both are personal — not a vendor recommendation.

## `Cache` tab

`ContextCacheTab`. Reads `/api/cache/insights`.

### Panels

- **Hit rate KPI** — current hit rate vs your 30-day median. Streak counter: "X consecutive days at ≥95%."

- **By-model breakdown** — donut + table. Some models cache better than others; the breakdown reveals which models are eating fresh-input cost.

- **Breakpoint advisor** — when to add a `cache_control` breakpoint. Identifies long stable prefixes that aren't yet a breakpoint candidate.

- **Per-day evolution** — line chart (hit rate × cost saved) over 30d.

### How to read

Hit rate ≥95% with significant cache_read tokens = you're caching well. Hit rate <85% = check your prompt prefix stability and your breakpoint placement.

## `Learned` tab

`ContextLearnedTab`. Reads `/api/context/patterns`.

Auto-extracted candidate patterns from your session history. Each candidate has:
- N-gram of tool calls
- Sparkline of how often it fired in the last 30 days
- A scored "promotion candidacy" — is this stable enough to seal as a technique?
- Apply CTA — write a hook / skill / memory that reinforces this pattern

The closing-loop entrance for context-management techniques.

## Capability gating

All four tabs require `sessions`. Tabs hide on runtimes that don't expose session data (none today).

## Polling

| Tab | Endpoint | Cadence |
|---|---|---|
| Health | `/api/context/health` | 60 s |
| Decay | `/api/context/decay` `/api/context/degradation` `/api/personal-envelope` `/api/cockpit-baseline` | 5 min |
| Cache | `/api/cache/insights` | 60 s |
| Learned | `/api/context/patterns` | 5 min |

Slow-changing surfaces (Decay, Learned) cache for minutes; the user actively investigates these rather than watching them refresh.
