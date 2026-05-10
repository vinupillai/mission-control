---
purpose: every panel on /library — patterns, history, closing-loop receipts
canonical_for: Library hub
loads_with: visualizations.md · closing-loop-actions.md · patterns-intelligence.md
---

# Library hub (`/library`)

![Library hub — Patterns tab](../_screenshots/library/patterns/01.png)
![Library hub — Patterns tab](../_screenshots/library/patterns/02.png)

Knowledge record. Three tabs: **Patterns**, **History**, **Outcomes** (URL slug `catalogue` for stability).

The four older tabs — Catalogue (the fictional 12-technique surface), Aggregates, Field notes, Cohorts — were retired today. They were either fabricated (Catalogue's `_TECHNIQUE_SPECS` were invented names with synthetic POP scores), redundant with Today (Aggregates re-exported the calendar / hour-of-day data), or ungrounded in real telemetry (Cohorts and Field notes had no live data path). The Outcomes tab now replaces them with a real per-install pre/post comparison sourced from `actions_log` × `detected_patterns`.

## `Patterns` tab

![Library · Patterns — forensic case files with audit pulse and Apply CTA](../_screenshots/library/patterns/01.png)
![Library · Patterns — forensic case files with audit pulse and Apply CTA](../_screenshots/library/patterns/02.png)

`LibraryPatternsBriefing` (re-exported from `./PatternsBriefing`). The forensic intelligence surface. Reads `/api/patterns/intelligence` (5-min server-side cache).

Single-card layout: range tabs (7d / 30d / all) on the right; group tab strip (Hooks / Skills / Memory / …) inside the card. Each pattern is a **case file**:

- Headline — narrative summary ("you retried `Bash` 11 times in this session before succeeding").
- Evidence — specific tool calls / sessions / metrics that support the pattern.
- Audit pulse (`<AuditPulse>`) — frequency over time + last-fired.
- Apply CTA — opens `<ActionConfirmSheet>` to install the corresponding primitive.

Per-section views live in `widgets/PatternsBriefing/{CacheBustView,StuckLoopView,SkillEmergenceView,InstructionDecayView}.tsx`. Detail surface is `PatternDetailPage` (route `/patterns/$id`). Patterns are extracted by `intelligence.py:extract_patterns`. The 5-min cache is invalidated by `POST /api/patterns/intelligence/refresh` after an apply.


## `History` tab

![Library · History — session browse with project / model / range / sort filters](../_screenshots/library/history/01.png)
![Library · History — session browse with project / model / range / sort filters](../_screenshots/library/history/02.png)
![Library · History — session browse with project / model / range / sort filters](../_screenshots/library/history/03.png)

`HistoryTab`. Searchable session browse — every parsed session for the active runtime, filterable by project, model, range (today / 7d / 30d / all), sort (recent / tokens / cost / tools / errors / longest), and a free-text query. Reads `/api/sessions` and `/api/sessions/facets`.

Each row drills to `/session/$id` for per-session detail (turns, tools, context fill). The bottom Takeaway names a notable session on the current page (worst by errors, fall-back highest cost).

## `Outcomes` tab (URL slug `catalogue`)

![Library · Outcomes — closing-loop receipts with 14-day pre/post comparison](../_screenshots/library/outcomes/01.png)

`LibraryCatalogueTab`. Reads `/api/library/outcomes`.

Closing-loop receipts. Every primitive installed via the Apply flow is paired with the detector signal it was meant to suppress, and the tab shows the 14-day pre/post comparison so you can see whether the install actually earned its slot. Verdicts:

| Verdict | What it means |
|---|---|
| Working | Detector signal dropped after install — fewer fires in the 14d after than the 14d before. |
| Regression | Detector signal climbed after install — worth investigating. |
| Steady | Held flat — install didn't move the needle either way. |
| Not yet measurable | No detector fires in either window. Check back when activity picks up. |
| No detector link | Charter primitive installed manually, no pattern was linked at install time. |

Range toggle (7d / 30d / All) on the header; state persisted via `usePreference('range.library')`.

## How to read the hub

| Question | Tab |
|---|---|
| "What new pattern fired this week?" | Patterns |
| "Find that session from last Tuesday." | History |
| "Did the hook I installed last week actually help?" | Outcomes |

## Capability gating

All three tabs are universal — Library is runtime-agnostic.

## Polling

| Tab | Cadence |
|---|---|
| Patterns | 2 min (placeholder-data preserved across range switches) |
| History | 30 s |
| Outcomes | 60 s |
