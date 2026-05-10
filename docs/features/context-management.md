---
purpose: every panel on /context — Pillar 1, context-management
canonical_for: Context hub
loads_with: visualizations.md · runtime-adapter.md (concept-shaped cache math)
---

# Context hub (`/context`)

<video src="../_screenshots/context/scroll.webm" autoplay muted loop playsinline width="1440">
  <img src="../_screenshots/context/health-tab.png" alt="Context hub — Health tab scroll-through" />
</video>

Pillar 1 — context management. Three tabs: **Health**, **Degradation**, **Cache**.

The pillar's question: "How is the model's working memory being used, and where is it leaking?"

The `Learned` tab and its `/api/context/patterns` endpoint were retired — auto-extracted candidate patterns now live on the Library hub's `Patterns` tab as forensic case files (richer evidence + Audit pulse + one-click Apply). The Library surface is the canonical place to triage context-management techniques.

## `Health` tab

![Context · Health tab — leak hero, composition stream, session leak tape, amortization card](../_screenshots/context/health-tab.png)

`ContextHealthTab`. Reads `/api/context/health`.

### Panels

![&lt;LeakHero&gt; — single-number leak hero with the actual-vs-counterfactual gap](../_screenshots/context/leak-hero.png)

![&lt;CompositionStream&gt; — streamgraph of token-category share over time](../_screenshots/context/composition-stream.png)

![&lt;SessionLeakTape&gt; — per-session composition rows tinted calm/warn/loud](../_screenshots/context/session-leak-tape.png)

![&lt;AmortizationCard&gt; — cache invested vs returned, payback ratio](../_screenshots/context/amortization-card.png)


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

  Runtimes whose cache concept doesn't expose a separate cache_create cost (e.g. Codex once support ships — OpenAI's prompt cache surfaces a single `cached_input_tokens` figure) will return `None` from `compute_amortization_summary()` and the card hides.

### How to read

**The leak number is the action signal.** If it's $0, you're cache-optimal. If it's $$, drill into Composition stream to see when the leak happened, then SessionLeakTape to spot the offending session by its loud row.

## `Degradation` tab

![Context · Degradation tab — system-side decay + tool-cocktail coefficients](../_screenshots/context/degradation-tab.png)

`ContextDegradationTab`. Reads `/api/context/decay`, `/api/context/degradation`, `/api/personal-envelope`, `/api/cockpit-baseline`.

### Panels

![Decay curve — accuracy at each fill-percentile bucket, drawn from your personal data](../_screenshots/context/decay-curve.png)

![Tool-cocktail coefficients — pairs of tools whose co-occurrence correlates with degradation](../_screenshots/context/cocktail-coefficients.png)


- **System-side decay curve** — accuracy at each fill-percentile bucket. As context fills past 60–70%, accuracy drops (more wandering, more retries). The curve shows YOUR personal data, not a vendor benchmark.

- **Personal envelope** — your 30-day P10 / P50 / P90 efficiency curve, drawn as a band. Used as the y-axis for any per-session efficiency line.

- **Tool-cocktail coefficients** — table. Each row is a pair of tools that frequently co-occur (e.g. `Bash` × `Read`); the coefficient is the correlation between that pair's presence and degradation. High coefficient = "when you use these together, accuracy slumps".

### How to read

The decay curve tells you **at what fill % to compact**. The cocktail table tells you **which tool combinations to avoid**. Both are personal — not a vendor recommendation.

## `Cache` tab

![Context · Cache tab — hit rate KPI, by-model breakdown, breakpoint advisor](../_screenshots/context/cache-tab.png)

`ContextCacheTab`. Reads `/api/cache/insights`.

### Panels

![Breakpoint advisor — when to add a `cache_control` breakpoint](../_screenshots/context/breakpoint-advisor.png)


- **Hit rate KPI** — current hit rate vs your 30-day median. Streak counter: "X consecutive days at ≥95%."

- **By-model breakdown** — donut + table. Some models cache better than others; the breakdown reveals which models are eating fresh-input cost.

- **Breakpoint advisor** — when to add a `cache_control` breakpoint. Identifies long stable prefixes that aren't yet a breakpoint candidate.

- **Per-day evolution** — line chart (hit rate × cost saved) over 30d.

### How to read

Hit rate ≥95% with significant cache_read tokens = you're caching well. Hit rate <85% = check your prompt prefix stability and your breakpoint placement.

## Capability gating

All three tabs are universal — Context surfaces work on any runtime that emits sessions.

## Polling

| Tab | Endpoint | Cadence |
|---|---|---|
| Health | `/api/context/health` | 60 s |
| Degradation | `/api/context/decay` `/api/context/degradation` `/api/personal-envelope` `/api/cockpit-baseline` | 5 min |
| Cache | `/api/cache/insights` | 60 s |

Slow-changing surfaces (Degradation) cache for minutes; the user actively investigates these rather than watching them refresh.
