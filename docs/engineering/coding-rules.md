---
purpose: numbered rules from CLAUDE.md, with per-rule examples
canonical_for: PR authoring
loads_with: visualizations.md (chart rules) · stat-box-format.md (number formatting)
---

# Coding rules

The full rulebook lives in [`CLAUDE.md`](../../CLAUDE.md) at the repo root. This doc indexes the numbered rules and shows examples.

## Architecture (1–5)

1. **Single responsibility per module / function.** If you can't describe it in one sentence, split it.
2. **Pure where possible, side-effects at the edges.** Hooks for behavior, components for visuals, `lib/*` for pure functions, server endpoints for I/O.
3. **Reuse via small helpers, not deep hierarchies.** Extract on the second occurrence (rule-of-three is too late for this codebase).
4. **No premature abstraction.** Three similar lines beats one wrong abstraction.
5. **YAGNI ruthlessly.** Don't add config knobs, fallback branches, or compatibility shims for cases that don't exist.

## Code shape (6–10)

6. **Fewest lines that read clearly.** Density is fine; clever golf is not.
7. **Names earn their length.** Tight scopes get short names; public APIs get descriptive ones.
8. **Comments explain WHY.** The code shows WHAT.
9. **No dead code, no unused exports, no commented-out blocks.** Delete it; git remembers.
10. **Strict types end-to-end.** TypeScript `strict: true`, no `any`, no `// @ts-ignore` without a one-line reason. Python type hints on every function signature.

## Performance (11–14)

11. **Performance is measured, not assumed.** Profile before optimizing.
12. **Don't hog CPU when the user can't see it.** Polling pauses on tab blur. Backend syncs are incremental — only re-parse files whose mtime changed.
13. **One query per endpoint when feasible.** Bucket aggregation in SQL over post-hoc Python loops.
14. **Memoize the hot path, not every component.** `React.memo` with custom comparator on widgets that re-render at sub-second cadence (timeline bars).

## Frontend specifics (15–20e)

15. **shadcn primitives are the visual atoms.** Compose them.
15a. **Every chart carries a legend.** Use `<ChartLegend>`. Any colour that encodes meaning must appear in the legend. → [visualizations.md](../architecture/visualizations.md).
15b. **Stat boxes go through `<StatBox>`.** Any "kicker · big number · sub" pill. → [stat-box-format.md](../architecture/stat-box-format.md).
16. **Tokens, not hex.** Every colour flows through `--primary`, `--chart-{1..5}`, `--destructive`, `--sidebar-*`. Light + dark must both render correctly.
17. **`cn()` for class merging, `cva()` for variant systems.** No string concatenation of class names.
18. **Preferences via `usePreference()`.** Anything the user picks (filter, sort, range) persists through `lib/preferences.ts`.
19. **Polling cadence per surface.** Hot 5–15 s, cold 30–60 s. Never poll faster than the data changes.
20. **Mono + tabular numerics on every number.** `.num` class.
20a. **Number formatting through `lib/format.ts`.** `formatCost($ 305.09)`, `formatTokens(115.22 M)`, `formatPercent(97.4%)`, `formatRelativeTime(5.00 s ago)`, `formatCount(1,234)`. Never inline `toFixed`. → [stat-box-format.md](../architecture/stat-box-format.md).
20b. **No duplicate data on a single screen.** A metric appears in *one* canonical place per surface.
20c. **Visualisation choice is the design.** Pick the chart that answers the question fastest. → [visualizations.md](../architecture/visualizations.md).
20d. **No homogeneous surfaces.** Mix paradigms.
20e. **Horizontally-arranged peer cards must align all four edges.** Subgrid + `mt-auto` footers. → [card-rhythm.md](../architecture/card-rhythm.md).

## Backend specifics (21–25)

21. **Raw SQL only — no ORM.** The schema is small, the queries are owned.
22. **Idempotent migrations.** `CREATE TABLE IF NOT EXISTS`, `_migrate_add_column`. The file runs end-to-end on any version without breaking older deploys.
23. **Local-time bucketing.** `DATE(ts, 'localtime')` for daily; bucket-index math for arbitrary widths. UTC bucketing breaks evening sessions.
24. **Cap and tolerate.** Tool durations capped at 10 min (orphans). OTLP ingest per-row try/except (never poison the batch). Always return 200 from ingest endpoints.
25. **Helpers > duplicated code.** When two endpoints compute the same window math, extract to a `_helper`. Three lines is fine; ten lines repeated is a smell.

## Process (26–29)

26. **Verify before claiming done.** `tsc --noEmit` clean, `vite build` clean, smoke-test via curl, confirm numbers reconcile against the raw DB. No "looks like it works."
27. **Cite line and file when discussing code.** `RouteStub.tsx:142` not "the route stub somewhere".
28. **One concern per commit.** Don't bundle a perf fix with a feature with a refactor.
29. **UI/UX feedback is rule-level — fix the pattern, not the instance.** When the user flags a defect on one surface, scan every surface for the same pattern and fix all of them in the same change. Pattern feedback names a class of defect.

## Multi-runtime invariants (the 6 architectural rules)

→ [multi-runtime-seam.md](../architecture/multi-runtime-seam.md) for the full list. In short:

1. `useRuntimeQuery` is the only data hook.
2. All HTTP through `api.*`.
3. Components never inspect runtime ids.
4. Every endpoint takes mandatory `runtime`.
5. Concept-shaped algorithms live in the adapter.
6. Every chart primitive handles empty / sparse / null.

## When a rule blocks the task

Surface the tension before working around it. The rules are calibrated for compounding quality; an exception now becomes the next person's "we already did it once" license.

## Testing the rules

The Playwright parity harness enforces the multi-runtime invariants. The grep gate catches vendor leaks. Manual review covers the prose rules (1–14, 26–29). → [testing.md](testing.md).
