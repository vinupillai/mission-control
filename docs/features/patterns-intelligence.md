---
purpose: forensic intelligence pipeline — extract candidates, cluster, score, present
canonical_for: patterns intelligence
loads_with: library.md (Patterns tab) · closing-loop-actions.md (apply CTAs)
---

# Patterns intelligence pipeline

The Library Patterns tab's data source. Lives in `scripts/intelligence.py`. Reads from the dashboard's tables, runs forensic extraction, returns ranked **case files** with apply CTAs.

## Pipeline

```
sessions / tool_calls (DB)
       │
       ▼
1. Pattern candidates extraction
       │
       ▼
2. Cluster by signature
       │
       ▼
3. Score against impact / frequency / stability criteria
       │
       ▼
4. Render as case files with narrative + evidence + CTA
       │
       ▼
5. Cache (5 min TTL)
       │
       ▼
GET /api/patterns/intelligence
```

## 1. Extraction

`_extract_pattern_candidates(conn, runtime)` walks the last 30 days of tool calls and emits candidates from several detectors:

- **Retry loops** — sequences where the same tool name fired ≥3× consecutively in a session, separated by `tool_result.is_error=true`. Encodes the prompt that led there.
- **Cache misses** — stable prefixes that weren't a `cache_control` breakpoint candidate.
- **Latency cliffs** — tool calls that exceeded p99 of their tool's distribution by ≥3×.
- **Skill emergence** — n-grams of tool calls that stabilised over the last 14 days into a recognisable shape (e.g. `Read → Edit → Bash test → Read` for a TDD pattern).
- **Permission gaps** — sandboxed denials (when a hook blocked execution).

Each candidate carries: signature, evidence rows, first-seen, last-seen, frequency.

## 2. Clustering

Candidates with the same signature are clustered. The cluster carries the union of evidence and a single case-file representation.

## 3. Scoring

Each cluster is scored on a composite that combines:

- **Frequency** — how often did this pattern fire?
- **Recency** — is it firing more lately, or has it gone quiet?
- **Stability** — has it held its shape across the window?
- **Cost** — what's the expected USD savings if the user installs the recommended primitive?

## 4. Rendering

![Case row — single pattern card with headline, evidence, audit pulse, Apply CTA](../_screenshots/patterns/case-row.png)

For each cluster passing a minimum score:

- **Headline narrative** — a sentence.  Example: "You retried `Bash` 11 times in this session before succeeding — typical for the TDD-test-then-fix flow."
- **Evidence rows** — top 5 tool calls / sessions / metrics that ground the narrative.
- **Audit pulse** — frequency over time (drives the `<AuditPulse>` viz).

  ![&lt;AuditPulse&gt; — frequency-over-time strip with last-fired marker](../_screenshots/patterns/audit-pulse.png)

- **Apply CTA** — kind + payload + meta for the `<ActionConfirmSheet>`.

![SkillEmergenceView — per-section detail drill](../_screenshots/patterns/skill-emergence-view.png)

## 5. Cache

Server-side: 5-minute TTL keyed by `(runtime, range)`. The cache lives in `intelligence.py:_CACHE`.

Manual invalidation: `POST /api/patterns/intelligence/refresh` clears the entire cache. Used by the Apply flow so the audit pulse reflects post-apply state immediately.

## Range scoping

`patternsIntelligence(range)` accepts `'7d'` / `'30d'` / `'90d'`. Range affects extraction window. Cache key includes range so switching ranges doesn't invalidate.

## How the UI consumes

`LibraryPatternsBriefing` (lazy-loaded `widgets/PatternsBriefing/index.tsx`) reads the intelligence response and lays out:

- Top — narrative banner + audit pulse.
- Middle — case-file list (one per cluster), each expandable.
- Inline — `<ActionConfirmSheet>` triggered by a row's "Apply" button.

`useRuntimeQuery` cadence is 2 minutes (placeholder-data preserved across range switches so range-toggle doesn't blank the UI).

## Adding a new detector

1. Implement the detector in `intelligence.py:_extract_pattern_candidates`. Returns `list[dict[str, Any]]` matching the candidate shape.
2. Register it in the candidate-emit loop.
3. (Optional) Add a corresponding apply-template that the candidate's CTA can target. Action templates live per-runtime in `runtimes/{adapter}.py:_primitives_for_runtime`.

The closing-loop entrance for new detectors: emit a candidate that scores → user clicks Apply → sealed primitive lands.
