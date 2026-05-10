# Architecture

How Mission Control is built. Read top-to-bottom for the full system picture; jump to a specific doc when modifying internals.

## System

| Doc                                          | What's in it                                                                                                  |
| :------------------------------------------- | :------------------------------------------------------------------------------------------------------------ |
| [Overview](overview.md)                      | Single-process model, lifespan loops, file layout, polling cadences                                           |
| [Database](database.md)                      | Every SQLite table, column, index, migration                                                                  |
| [Ingest pipeline](ingest-pipeline.md)        | JSONL parser (Claude Code; Codex parser planned), `sync_state` cursor                                         |
| [Event stream](event-stream.md)              | SSE pipeline — broker, endpoint, browser cache patcher; what each surface listens for                          |
| [OTel ingest](otel-ingest.md)                | `/v1/logs`, `/v1/metrics` — reserved design contract; not currently wired                                     |

## Multi-runtime

The dashboard renders correctly under any registered runtime. These docs explain how that's enforced structurally.

| Doc                                                | What's in it                                                                                                  |
| :------------------------------------------------- | :------------------------------------------------------------------------------------------------------------ |
| [Runtime adapter](runtime-adapter.md)              | `RuntimeAdapter` contract; how to add a new runtime                                                           |
| [Multi-runtime seam](multi-runtime-seam.md)        | The 6 invariants, capability gating, grep gate                                                                |

## Visual grammar

| Doc                                          | What's in it                                                                                                  |
| :------------------------------------------- | :------------------------------------------------------------------------------------------------------------ |
| [Visualizations](visualizations.md)          | Chart-primitive grammar — sparkline / donut / heatmap / streamgraph / bubble / role-bar / replay strip        |
| [Stat box & format](stat-box-format.md)      | `<StatBox>` slots; `lib/format.ts` formatters (currency, duration, tokens, percent, counts)                   |
| [Card rhythm](card-rhythm.md)                | Subgrid alignment for peer cards                                                                              |

## Reading order

If you've never touched the codebase: **overview → multi-runtime-seam → runtime-adapter → database → ingest-pipeline**. Then read whichever feature doc you're about to modify, and any visual-grammar docs the modification touches.
