---
purpose: every panel on /library — knowledge record across sealed techniques, learnings, behaviour
canonical_for: Library hub
loads_with: 30-visualizations.md · 40-closing-loop.md · 43-patterns-intelligence.md
---

# Library hub (`/library`)

Knowledge record — what you've learned + what's been sealed + what's a candidate. Seven tabs: **Catalogue**, **Patterns**, **Behavior**, **Learnings**, **Field notes**, **History**, **Cohorts**.

## `Catalogue` tab

`LibraryCatalogueTab`. Reads `/api/library/catalogue`.

Sealed techniques (12 currently). Each row:
- Technique name + tagline
- Sparkline of adoption (last 30 days)
- POP-gate trajectory — rising = candidate; flat-high = sealed; falling = drifting toward retirement
- Source — which detector / pattern produced it
- "Open" → `/detail/{technique}` drill page

Sealed = manually promoted from candidate after enough evidence. POP-gate (Probability of Promotion) is a percentile threshold the candidate must hold for N consecutive days.

## `Patterns` tab

`LibraryPatternsBriefing` (lazy-loaded). The forensic intelligence surface. Reads `/api/patterns/intelligence` (5-min server-side cache).

Each pattern is a **case file**:
- Headline — narrative summary ("you retried `Bash` 11 times in this session before succeeding")
- Evidence — specific tool calls / sessions / metrics that support the pattern
- Audit pulse (`<AuditPulse>`) — frequency over time + last-fired
- Apply CTA — open the `<ActionConfirmSheet>` to install the corresponding primitive

Patterns are extracted by `intelligence.py:extract_patterns`. The 5-min cache ensures patterns don't churn with every poll; manually invalidated by `POST /api/patterns/intelligence/refresh` after an apply.

## `Behavior` tab

`LibraryAggregatesTab` (lazy). User-side rhythm analytics.

Panels:
- **When you work** — hour-of-day heatmap × weekday matrix (`<HourMatrix>`).
- **Typical session shape** — tool composition donut + duration distribution histogram.
- **Recovery patterns** — what you do after an error tool call (most common follow-ups).
- **Plateau install hooks** — moments in your typical day when adoption of new techniques tends to stick (used to schedule nudges).

The lens: not "the model's behaviour" but "your behaviour using the model".

## `Learnings` tab

`LibraryLearningsTab`. Reads `/api/library/learnings`.

12 patterns triaged across three states:
- **Knowledge** — observed but not yet a recommendation.
- **Proposed** — surfaced as a candidate (apply CTA available).
- **Promoted** — sealed into the catalogue.

Each row carries triage actions: dismiss / propose / promote.

## `Field notes` tab

`LibraryNotesTab` (lazy). Reads `/api/library/notes`.

Editorial pains diary — short prose entries the dashboard auto-writes when a notable event happens (e.g. "you crossed $50/day on cost for the first time"). Entries are markdown; click → `/notes/{id}` permalink.

47 entries over 30 days is typical. The full archive is at `/notes-archive`.

## `History` tab

`HistoryTab`. 30-day audit log + drift journal.

- **Audit log** — every closing-loop action applied or reverted, every lifecycle transition, every rate-card refresh, every manual sync.
- **Drift journal** — sourced from `~/dna/drift.jsonl`. Entries auto-emit when a harness-engineering technique is registered, refined, or flagged as candidate.

## `Cohorts` tab

`HarnessCohortsTab`. Reads `/api/harness/cohorts/preview`.

Session segmentation. Define two cohort filters (e.g. "model = opus-4-7" vs "model = sonnet-4-6") and the tab shows a diverging A/B comparison: per-metric lift, p-value, sample size, qualitative summary.

Capability gate: `requires: ['sessions']`.

## How to read the hub

| Question | Tab |
|---|---|
| "What techniques have I sealed?" | Catalogue |
| "What new pattern fired this week?" | Patterns |
| "When am I most productive?" | Behavior |
| "What's promoted vs proposed?" | Learnings |
| "What did the system notice yesterday?" | Field notes |
| "Who edited what last week?" | History |
| "Does model A outperform model B for me?" | Cohorts |

## Capability gating

`Patterns`, `Behavior`, `Cohorts` require `sessions`. The rest are universal.

## Polling

| Tab | Cadence |
|---|---|
| Catalogue | 60 s |
| Patterns | 2 min (placeholder-data preserved across range switches) |
| Behavior | 5 min |
| Learnings | 60 s |
| Field notes | 5 min |
| History | 30 s |
| Cohorts | 60 s |
