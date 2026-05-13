# Screenshots — capture tracker

PNG stills only. Long surfaces (the five hubs + the hero) are
captured as **viewport-chunk stills**: each surface gets N
non-overlapping 1440×900 PNGs at `<dir>/01.png`, `<dir>/02.png`, ...
where `N = ceil(scrollHeight / 900)`. The reader scrolls through the
numbered files the same way they'd scroll the live surface; every
panel renders natively in markdown without `<video>` or
sanitiser-aware fallbacks. Drill pages, sheets, and individual chart
primitives use a single named PNG per slot.

```markdown
![<alt text>](_screenshots/<doc-slug>/<screen-id>.png)
```

Files land here under sub-folders that match the section they
illustrate. Until a shot is captured, the markdown link 404s and the
alt-text is shown — the doc still reads correctly.

## Capture conventions

- **Default viewport**: 1440×900 (desktop). Mobile shots only when
  contrasting responsive behaviour.
- **Theme**: dark mode (the dashboard's primary surface).
- **Crop**: full surface or full card. Never half-cards or partial
  layouts.
- **Naming**: kebab-case. Stable id per shot — never date-stamped or
  version-stamped.
- **Format**: PNG, lossless. ~1MB per full-page shot is fine.
- **Annotations**: avoid arrows / callouts in the screenshot itself.
  The doc's surrounding prose carries the explanation; the shot is
  evidence.

## Capture order (by tier — high user value first)

### Tier 1 — Hubs (full surfaces + per-card detail)

The five top-level hubs the user lives in. Capture full-surface shots
first, then per-card detail shots.

#### Today (`/today`) — `today/`

- [x] `today/01.png`, `today/02.png`, ... — viewport-chunk stills (1440×900 each; N = ceil(scrollHeight / 900)).
- [ ] `today/hero-strip.png` — DailyBriefingCard with the hero number, day-of-week kicker, and inline burn sparkline.
- [ ] `today/kpi-strip.png` — the four KPI tiles row (Tokens / Cost / Cache hit / Sessions today) with sparklines visible.
- [ ] `today/where-tokens-went.png` — WhereTokensWent panel (per-project ranked list).
- [ ] `today/model-fit-card.png` — ModelFitCard with retro-savings rollup and the calibration toggle visible.
- [ ] `today/cumulative-month.png` — CumulativeMonthCard — 60-day cost trajectory + dashed forecast lines.
- [ ] `today/what-if-simulator.png` — the cost-tile expanded with the what-if simulator chip visible.

#### Live (`/live?tab=now`) — `live/`

- [x] `live/01.png`, `live/02.png`, ... — viewport-chunk stills.
- [ ] `live/now-pulse.png` — NowPulse single card showing 60-s window stats.
- [ ] `live/per-session-cockpit.png` — LiveCockpitChart for one in-flight session.
- [ ] `live/no-activity-state.png` — empty state when nothing's running.

#### Context (`/context`) — `context/`

- [x] `context/01.png`, `context/02.png`, ... — viewport-chunk stills (one chunk-set per tab — Health, Degradation, Cache — captured separately).
- [ ] `context/leak-hero.png` — `<LeakHero>` panel.
- [ ] `context/composition-stream.png` — streamgraph of token-category share over time.
- [ ] `context/session-leak-tape.png` — per-session composition tape with calm/warn/loud tinting.
- [ ] `context/amortization-card.png` — `<AmortizationCard>` showing cache payback ratio.
- [ ] `context/degradation-tab.png` — full Degradation tab (`?tab=degradation`).
- [ ] `context/decay-curve.png` — system-side decay curve (accuracy by fill bucket).
- [ ] `context/cocktail-coefficients.png` — tool-cocktail coefficient table.
- [ ] `context/cache-tab.png` — full Cache tab (`?tab=cache`).
- [ ] `context/breakpoint-advisor.png` — Breakpoint advisor block.

#### Harness (`/harness`) — `harness/`

- [x] `harness/01.png`, `harness/02.png`, ... — viewport-chunk stills (one chunk-set per tab — Overview, Charter, Loop, Tools, MCP, Skills, Sub-agents — captured separately).
- [ ] `harness/charter-tab.png` — full Charter tab (doctrine matrix).
- [ ] `harness/charter-cell-drill.png` — `<CellSheet>` opened from a Charter cell.
- [ ] `harness/loop-tab.png` — Loop tab with iteration buckets.
- [ ] `harness/tools-tab.png` — Tools tab with latency ribbons.
- [ ] `harness/mcp-tab.png` — MCP tab with latency violins.
- [ ] `harness/skills-tab.png` — Skills tab with autonomy ladder.
- [ ] `harness/subagents-tab.png` — Sub-agents tab with project × agent-type pairs.

#### Library (`/library`) — `library/`

- [x] `library/01.png`, `library/02.png`, ... — viewport-chunk stills (one chunk-set per tab — Patterns, History, Outcomes — captured separately).
- [ ] `library/patterns-detail.png` — `/patterns/<id>` detail view.
- [ ] `library/history-tab.png` — History tab session list with filters.
- [ ] `library/outcomes-tab.png` — Outcomes tab — closing-loop receipts.

### Tier 2 — Drill pages + cross-cutting features

#### Drill pages — `drills/`

- [ ] `drills/session-detail.png` — full `/session/<id>`.
- [ ] `drills/session-composition-card.png` — SessionCompositionCard with stacked role bar.
- [ ] `drills/cost-composition-donut.png` — Cost composition card (decomposition donut + cache-savings donut + burn sparkline).
- [ ] `drills/replay-page.png` — full `/replay/<id>`.
- [ ] `drills/replay-event-timeline.png` — event timeline with the "you are here" ↓ marker visible.
- [ ] `drills/replay-offscreen-pill.png` — the "latest →" edge pill when the marker is offscreen.
- [ ] `drills/tool-detail.png` — `/tool-detail/<tool>` with lifetime totals + sparkline + recent errors.
- [ ] `drills/cost-detail.png` — `/cost-detail` page.
- [ ] `drills/project-page.png` — `/project/<slug>` with per-project breakdown.

#### Closing-loop actions — `actions/`

- [ ] `actions/confirm-sheet.png` — full `<ActionConfirmSheet>` with diff preview, blast-radius card, source provenance.
- [ ] `actions/audit-log.png` — `/actions` page showing the rolling audit log.
- [ ] `actions/diff-preview.png` — the unified diff section of the confirm sheet, expanded.

#### Runtime lifecycle — `lifecycle/`

- [ ] `lifecycle/discovery-card-detected.png` — Discovery card in the `discovered` state with the Add button.
- [ ] `lifecycle/discovery-card-paused.png` — Discovery card in the `inactive` state with Resume.
- [ ] `lifecycle/ingesting-overlay.png` — pulsating chart-1 overlay while ingest is mid-run.
- [ ] `lifecycle/remove-confirm-sheet.png` — `<RemoveRuntimeSheet>` with type-to-confirm.
- [ ] `lifecycle/onboarding-page.png` — `/onboarding` first-run flow.

#### Model fit — `model-fit/`

- [ ] `model-fit/card-default.png` — ModelFitCard at default range (30d).
- [ ] `model-fit/calibration-toggle.png` — calibration mode chip (static / percentile).
- [ ] `model-fit/retro-savings.png` — retro-savings rollup row.
- [ ] `model-fit/range-selector.png` — range chips (7d / 30d / all).

#### Rates — `rates/`

- [ ] `rates/page-full.png` — full `/rates` page.
- [ ] `rates/source-table.png` — Current Rates table (per-runtime scope).
- [ ] `rates/manual-override-sheet.png` — manual-override sheet.
- [ ] `rates/change-log.png` — change-log section.
- [ ] `rates/what-if-simulator.png` — what-if simulator on Today (the chip expansion).

#### Patterns intelligence — `patterns/`

- [ ] `patterns/case-row.png` — single Case row in the Patterns tab.
- [ ] `patterns/skill-emergence-view.png` — SkillEmergenceView drill.
- [ ] `patterns/audit-pulse.png` — audit-pulse strip.

#### Engineer 360° — `engineer-360/`

- [ ] `engineer-360/hub-empty.png` — `/engineer-360` hub with no reports yet.
- [ ] `engineer-360/setup-required-card.png` — SetupRequiredCard for the optional SDK.
- [ ] `engineer-360/consent-panel.png` — consent panel after Estimate, before Generate.
- [ ] `engineer-360/diary-cover.png` — Cover page of a generated report.
- [ ] `engineer-360/diary-chapters.png` — Chapters page of a generated report.
- [ ] `engineer-360/diary-spread-mode.png` — book-style two-page spread layout.
- [ ] `engineer-360/in-progress-card.png` — "In progress · N" card while a report is generating.

#### System surfaces — `system/`

- [ ] `system/system-page.png` — `/system` summary page.
- [ ] `system/account.png` — `/account` (user settings).
- [ ] `system/settings.png` — `/settings` (workspace settings).

### Tier 3 — Architecture & visual grammar

#### Chart primitives — `chart-grammar/`

- [ ] `chart-grammar/sparkline.png` — `<Sparkline>` example with last-point dot.
- [ ] `chart-grammar/donut.png` — `<Donut>` example with legend.
- [ ] `chart-grammar/hour-matrix.png` — `<HourMatrix>` weekday × hour heatmap.
- [ ] `chart-grammar/streamgraph.png` — composition streamgraph (3+ series across time).
- [ ] `chart-grammar/ranked-bar.png` — `<RankList>` ranked bar example.
- [ ] `chart-grammar/heatmap.png` — `<CalendarHeatmap>` 14-day shot.
- [ ] `chart-grammar/timeline-strip.png` — `<TimelineStrip>` activity strip.
- [ ] `chart-grammar/role-composition-bar.png` — `<RoleCompositionBar>` stacked bar.
- [ ] `chart-grammar/legend-pattern.png` — `<ChartLegend>` showing all four kinds (series / threshold / target / now).

#### StatBox tones — `chart-grammar/`

- [ ] `chart-grammar/statbox-tones.png` — single shot showing all five `<StatBox>` tones side-by-side (default / primary / positive / destructive / muted).

#### Card rhythm — `chart-grammar/`

- [ ] `chart-grammar/peer-card-alignment.png` — annotated subgrid layout showing the four anatomy slots aligned across peer cards.
- [ ] `chart-grammar/anatomy-slots.png` — single card with the four slots labelled (kicker / description / body / footer).

#### Architecture chrome — `architecture/`

- [ ] `architecture/sidebar-shell.png` — full sidebar in expanded state with workspace switcher visible.
- [ ] `architecture/workspace-switcher.png` — workspace switcher dropdown in open state.
- [ ] `architecture/command-palette.png` — ⌘K command palette open with search results.

### Tier 4 — Getting started & operations

#### Quickstart — `quickstart/`

- [ ] `quickstart/install-output.png` — terminal output of `python install.py` (the prerequisites + UI build + rates warm-fetch lines).
- [ ] `quickstart/onboarding-first-run.png` — `/onboarding` with the first detected runtime.
- [ ] `quickstart/today-populated.png` — `/today` after the first ingest pass.

#### Setup — `setup/`

- [ ] `setup/launchd-status.png` — terminal output of `mc service status`.
- [ ] `setup/discovery-detected.png` — Discovery page with all detected runtimes listed.
- [ ] `setup/sdk-install-flow.png` — SetupRequiredCard with the Install now button + capture log.

#### CLI — `cli/`

- [ ] `cli/mc-status.png` — terminal output of `mc status`.
- [ ] `cli/mc-doctor.png` — terminal output of `mc doctor` showing all 7 health checks.
- [ ] `cli/mc-summary-table.png` — terminal output of `mc summary`.
- [ ] `cli/mc-json-output.png` — terminal output of `mc --json doctor | jq`.

#### Day-to-day operations — `ops/`

- [ ] `ops/data-wipe-confirm.png` — Remove confirm sheet for per-runtime data wipe.
- [ ] `ops/rescan-button.png` — Discovery card's per-runtime Rescan button hover state.
- [ ] `ops/service-logs.png` — terminal output of `mc service logs -f`.

### Tier 5 — Hero shots (README & docs home)

- [x] `hero/dashboard-full.png` — flagship full-page still embedded as the hero image in `README.md`.
- [ ] `hero/today-clean.png` — alternate marketing shot, slightly different crop or composition.
- [ ] `hero/five-hubs-collage.png` — optional 2×3 montage showing each of the five hubs side-by-side. Goes on `docs/README.md`.

## How to use this tracker

- Tick the checkboxes as shots are captured.
- A captured PNG goes at the path in the heading + filename for that
  bullet (e.g. `today/full.png` lands at
  `docs/_screenshots/today/full.png`). The doc's image link picks it
  up automatically the moment the file exists.
- If a shot needs a different name, update the markdown image link in
  the corresponding doc file at the same time.

## Total

Original plan: ~95 shots across 30 docs. With viewport-chunk stills
covering every hub panel in context, total is **~60–65 visuals**.

Captured so far:

- ✅ Hero still (`hero/dashboard-full.png`)
- ✅ Today chunks (`today/01.png`, `today/02.png`, ...)
- ✅ Live chunks (`live/01.png`, ...)
- ✅ Context chunks (`context/01.png`, ...)
- ✅ Harness chunks (`harness/01.png`, ...)
- ✅ Library chunks (`library/01.png`, ...)

Remaining work is mostly Tier 2 stills (drill pages, sheets, dialog
flows where a single frame beats a chunk-set) and Tier 3 chart-grammar
mini-shots. Tier 4 workflow stills (terminal output etc.) and Tier 5
hero are done or not applicable.
