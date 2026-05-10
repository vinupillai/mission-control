---
purpose: Engineer 360° hub — what it is, how reports are generated, the diary view, the SDK install flow
canonical_for: Engineer 360 hub
loads_with: visualizations.md (chart primitives) · setup.md (optional SDK install)
---

# Engineer 360° (`/engineer-360`)

A ceremonial monthly report that reads like a magazine, not a dashboard. Pick a window of past sessions; Mission Control runs an LLM-mediated synthesis over your *user prompts only* (no tool calls, no responses) and produces a paged "memories" experience — what you were thinking, the through-lines you didn't draw yourself, your strengths / gaps / innovation seeds, pull quotes, and a closing.

Engineer 360 is **opt-in and on-demand**. No background generation, no polling on idle. You hit Generate, the pipeline runs, the result is archived to your DNA folder, and the numbers + insights persist on the row forever — future views never re-pay the LLM.

## When to read this

- You're new to the hub and want to understand what shows up where.
- You hit the "SDK needed" card and want to know what it's installing and why.
- A report failed and you want to know what the diagnostic is reading from.

## Vertical anatomy

![&#x60;/engineer-360&#x60; — empty hub before any report has been generated](../_screenshots/engineer-360/hub-empty.png)


```
Header        ← hub kicker + blurb
SetupRequiredCard   ← only when the active runtime's optional SDK isn't installed
Pick-a-window card   ← presets + custom range + Estimate button
ConsentPanel        ← appears after Estimate; preset chooser, breakdown, Confirm
PastReports        ← grouped by window, each group's iterations expanded inline
```

When a generation is running in the background, an "In progress · N" card sits at the top of the past-reports area with a Stop button on retry iterations. The hub stays usable; you can pick another window or navigate away — the sidebar lights up when a report finishes.

![In-progress card — "In progress · N" with Stop on retry iterations](../_screenshots/engineer-360/in-progress-card.png)

## The report itself

![Diary cover page — period title + decorative monogram](../_screenshots/engineer-360/diary-cover.png)

![Diary chapters page — narrative arc broken into kicker / title / body](../_screenshots/engineer-360/diary-chapters.png)

![Spread mode — book-style two-page layout](../_screenshots/engineer-360/diary-spread-mode.png)

Three layouts, one data set:

- **Scroll** — magazine-style continuous vertical layout (default for users who prefer dashboards).
- **Single** — diary, one page at a time, with page-turn animation.
- **Spread** — book-style, two pages at once.

Toolbar holds: back link, period label, page strip (single/spread only — portaled in via `#diary-nav-slot`), layout selector, and a **fullscreen toggle**. Fullscreen covers the whole viewport (sidebar included) so the diary gets every pixel; **Esc exits**.

Pages, in order:

| Page                 | What's on it                                                                                                  |
| :------------------- | :------------------------------------------------------------------------------------------------------------ |
| Cover                | Period title + subtitle + decorative monogram                                                                 |
| Editor's letter      | One-paragraph narrative arc — the story of the period                                                          |
| Chapters             | One page per chapter — kicker, title, body. Often 3–5 chapters per report                                     |
| Idea atlas           | Cards labelled by maturity (`spark` / `sketch` / `building` / `shipped`); echo count per idea                 |
| Through-lines        | Connections you didn't explicitly draw — overlap between projects, recurring framings                         |
| Strengths            | What worked well, with provenance                                                                             |
| Gaps                 | What was hand-wavy or unfinished                                                                              |
| **Hidden signals**   | Patterns you express without naming them — "I noticed you do X" feedback the synthesis surfaces from the corpus, with evidence quotes. Optional; rendered only when populated. |
| Innovation seeds     | Adjacent-possible ideas the synthesis surfaced — extensions of current work                                   |
| **Startup ideas**    | Ventures you could BUILD as a new product, distinct from extensions of current work. Each carries a pitch, the pain, the wedge (why THIS founder), first users, and evidence. Optional; rendered only when populated. |
| Future agenda        | Concrete next-month ledger items                                                                              |
| Pull quotes          | Verbatim or near-verbatim phrases from your prompts                                                            |
| Closing              | One-paragraph send-off                                                                                        |

Items per page is **layout-aware**. Spread mode chunks smaller because pages are narrower and descriptions wrap to roughly twice as many lines — atlas is `3 / page` in spread vs `4 / page` in single, and the same shape applies to connections / strengths / gaps / hidden_signals / seeds / startup_ideas / quotes. Long descriptions never get clipped at the bottom; they overflow into the next page of the same kind. Startup ideas chunk smallest (2 / page in single, 1 / page in spread) because each card carries five fields.

## The pipeline

Reports run through a **map-reduce pipeline** so a single bad prompt or a long tail of cheap synopses never poisons the whole run:

```
1. Aggregating  ← deterministic SQL roll-up (free, fast)
2. Assembling   ← filter to user prompts only, redact paths/secrets, build the corpus
3. Synopsizing  ← N parallel calls, one per session (the "map" stage)
4. Story        ← reduce → editor's letter + chapters
5. Patterns     ← reduce → atlas + connections + strengths + gaps + seeds + quotes
6. Forward      ← reduce → future agenda + closing
7. Ready
```

The synopsis stage marks the system prompt with `cache_control: ephemeral`, so calls 2..N pay ~10× less for that prefix — a real saving on 50-session windows. Tool-use schema enforcement replaces the old retry-on-validation-failure loop, so a stage that's about to overflow into prose just calls the schema tool with a smaller payload instead of looping until `error_max_turns`.

Each stage writes its progress + partial output to disk. If stage 5 fails on a flaky API call, stages 1–4 are intact; a retry doesn't re-pay them.

## Models — Premium / Balanced / Economy

Three presets, resolved against the **live rate cache** (never hardcoded):

| Preset    | Synopsis      | Story         | Patterns      | Forward       | Effort        |
| :-------- | :------------ | :------------ | :------------ | :------------ | :------------ |
| Premium   | sonnet        | opus          | opus          | opus          | high          |
| Balanced  | haiku         | sonnet        | sonnet        | sonnet        | medium        |
| Economy   | haiku         | haiku         | haiku         | haiku         | low           |

The estimate panel shows per-preset breakdowns — input / output tokens, model names, total cost — so you can switch presets in the consent panel before clicking Generate. Retry is the same picker again; you can rebuild a Balanced report as Premium without changing the window.

![Consent panel — per-preset breakdown after Estimate, before Confirm](../_screenshots/engineer-360/consent-panel.png)

Cost is bounded by the `--max-budget-usd` seatbelt (default $2). Overruns abort the call rather than continue billing.

## The optional SDK install flow

![SetupRequiredCard — one-click Install now, capture log inline](../_screenshots/engineer-360/setup-required-card.png)

Engineer 360 talks to the provider directly (rather than through the runtime CLI) so it can use prompt caching + tool-use schema enforcement. This means the hub needs the **provider's Python SDK** for the active runtime:

| Active runtime         | SDK         | Install command                            |
| :--------------------- | :---------- | :----------------------------------------- |
| Claude Code            | `anthropic` | `pip install 'anthropic>=0.40'`            |
| Codex *(planned)*      | `openai`    | Codex Engineer 360 is on the roadmap       |

The SDK is **NOT** in `scripts/requirements.txt` by default — users who don't run Engineer 360 reports shouldn't have to carry the provider SDK, and once Codex support ships the same separation will apply (Anthropic SDK won't be required of Codex-only users, and vice versa). Mission Control's other hubs (Today / Live / Context / Harness / Library) all work without these SDKs.

When the SDK is missing, the hub renders a **SetupRequiredCard** with the package name, what it's used for, the exact `pip install` command, and two buttons:

- **Install now** — runs `pip install --break-system-packages <spec>` against the same Python that's hosting the server (falls back to `--user` if the primary install fails). Captures stdout/stderr, invalidates the importlib cache so the next Generate picks up the freshly-installed module without a server restart, and shows the install log inline.
- **Re-check** — for users who installed the SDK in a separate terminal and want the hub to refresh.

The card disappears as soon as the dependency check returns `missing: []`.

If you click Generate (or Retry) before the SDK is installed, the server pre-flight gate refuses with a structured `400 sdk_missing` and **doesn't create a doomed row** in the report history. The UI catches that error code, scrolls to the SetupRequiredCard, and surfaces an inline "Setup needed before retry" banner.

## Iterations + Stop

Each unique window is one **report group**. A retry of a failed report doesn't replace it — it adds a new iteration to the same group. Iterations are listed under the group when expanded; the headline status shows the latest attempt.

A **Stop** button only renders on a generating row that itself follows a prior failure in the same group — i.e., the "trying repeatedly" case. A first-time generation gets no Stop button (you asked for it; let it run). Cancellation works by flipping the row to `failed/cancelled`; `_update_stage` checks that flag at every stage transition and bails out cleanly without overwriting the cancel marker.

## Failed reports

A failed report renders a diagnostic panel instead of the diary:

- **What happened** — one-line summary parsed from the error string (timeout, schema mismatch, auth, budget exceeded, missing SDK, etc.)
- **Likely causes** — bullet list, tied to the error class
- **Try this** — concrete fix recipes (e.g. "narrow the window", "switch to Economy preset", "install the SDK")
- **Estimate strip** — same per-preset breakdown as the consent panel, so a retry tells you what it will cost before you click
- **Retry · $X** + **Pick a new window** buttons

The full raw error is in a collapsible details panel for support cases.

## Data sources

- **Corpus** — user prompts only, parsed from session JSONL via the active runtime's adapter. Tool calls, tool responses, and assistant output are all excluded — Engineer 360 reads what *you* said, never what the model said back.
- **Aggregates** — deterministic SQL over the same window: session count, prompt count, tool-call count, token totals, cost totals, hour matrix, project switching score.
- **Rate card** — `runtimes/rates/loader.py` provides per-(provider, model) input + output + cache-create + cache-read prices. Estimates and post-hoc cost lines pull from here.

## Persistence

Each report row in `engineer_360_reports` carries:

| Column                  | What's in it                                                                                                  |
| :---------------------- | :------------------------------------------------------------------------------------------------------------ |
| `id`, `runtime`         | Identity                                                                                                       |
| `period_label`          | Display name — "April 2026", "Last 30 days", etc.                                                              |
| `period_start`, `period_end` | ISO bounds (used for grouping iterations of the same window)                                                |
| `status`                | `generating` / `ready` / `failed`                                                                              |
| `stage`, `stage_progress_json` | Pipeline stage + per-stage progress (e.g. `synopsizing 23/47`)                                          |
| `model_preset`          | `premium` / `balanced` / `economy`                                                                             |
| `cost_usd`              | Cumulative cost across all stages                                                                              |
| `aggregates_json`       | Deterministic SQL roll-up                                                                                      |
| `rich_report_json`      | The structured payload the diary renders from                                                                  |
| `error`                 | Truncated error message on failed rows                                                                         |
| `viewed_at`             | When you first opened the ready report — clears the sidebar dot                                                |
| `generated_at`          | When the row reached its terminal state                                                                        |

A markdown export is also written to `~/dna/360-history/YYYY-MM-DD.md` — the report is both a database row and a substrate artefact.

## Polling cadences

| Surface                 | Cadence                                                                                                       |
| :---------------------- | :------------------------------------------------------------------------------------------------------------ |
| Hub status              | 10 s while at least one report is `generating`, otherwise 60 s                                                 |
| Report detail (generating) | 8 s — picks up stage transitions for the pipeline pill strip                                                |
| Dependencies            | 30 s stale-time, refetched after install / runtime switch / pre-flight 400                                     |
| Estimate                | On-demand only — no background poll                                                                            |

## Navigation off

- **Back to hub** — top-left chevron, also navigated to on cancel.
- **Sidebar dot** — turns on when a ready report hasn't been viewed; mark-viewed clears it.
- **Pick a new window** (from a failed report) — drops you back at `/engineer-360`.

## Empty / sparse states

- **Hub with zero reports** — past-reports card renders an empty hint: "No reports yet. Pick a window above and generate your first one."
- **Window with zero sessions** — the consent panel refuses with "no sessions in this period — pick a wider window".
- **Estimate exceeds budget** — refuses with "estimate $X exceeds budget $Y. Narrow the window or raise the budget."
- **Unsupported active runtime** (Codex today, until Engineer 360 is wired up for it) — a `RuntimeUnsupportedCard` replaces the SetupRequiredCard with a pointer back to the workspace switcher.
