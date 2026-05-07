# Features

Every user-facing surface, organised by what the user is trying to do. Each doc is self-contained: the screen, the widgets it composes, the analytics behind them, the navigation off it.

## The five hubs

The sidebar has exactly five hub destinations. They form a left-to-right narrative — *what changed today* → *what's happening right now* → *the two pillars of investigation* → *the knowledge record*.

| Doc                                                | Hub        | What's in it                                                                                                  |
| :------------------------------------------------- | :--------- | :------------------------------------------------------------------------------------------------------------ |
| [Today hub](today-hub.md)                          | `/today`   | Daily landing — KPI strip, prescription, hour-of-day, where-tokens-went, cumulative gauge, recent sessions    |
| [Live cockpit](live-cockpit.md)                    | `/live`    | Right-now — single Now page with attention panel + cockpit + per-session pulse                                |
| [Context management](context-management.md)        | `/context` | Pillar 1 — Health / Decay / Cache / Learned                                                                   |
| [Harness engineering](harness-engineering.md)      | `/harness` | Pillar 2 — 11 tabs across 7 charter components                                                                |
| [Library](library.md)                              | `/library` | Catalogue / Patterns / Behavior / Learnings / Field notes / History / Cohorts                                 |

## Ceremonial reports

| Doc                                                  | Hub                | What's in it                                                                                                  |
| :--------------------------------------------------- | :----------------- | :------------------------------------------------------------------------------------------------------------ |
| [Engineer 360°](engineer-360.md)                     | `/engineer-360`    | Magazine-style monthly report — paged diary view, map-reduce LLM pipeline, one-click SDK install              |

## Cross-cutting features

These aren't tied to one hub — they touch the whole dashboard.

| Doc                                                  | What it covers                                                                                                |
| :--------------------------------------------------- | :------------------------------------------------------------------------------------------------------------ |
| [Runtime lifecycle](runtime-lifecycle.md)            | Discover → Add → Activate → Pause → Remove → Rescan, plus the ingesting overlay                               |
| [Closing-loop actions](closing-loop-actions.md)      | Apply / Audit / Uninstall — write skills, hooks, agents, memory, CLAUDE.md from the dashboard                 |
| [Task dispatcher](task-dispatcher.md)                | launchd-driven `claude -p` task queue with classic + stream (HITL) modes                                      |
| [Telegram bridge](telegram-bridge.md)                | Outbound notifier + inbound reply bridge + dash-router callbacks                                              |
| [Patterns intelligence](patterns-intelligence.md)    | Forensic detector pipeline that powers the Library Patterns tab                                               |

## System surfaces

Affordances grouped under "System" in the sidebar.

| Doc                                          | What it covers                                                                                                |
| :------------------------------------------- | :------------------------------------------------------------------------------------------------------------ |
| [System surfaces](system-surfaces.md)        | Discovery, Actions audit, Settings, Account, Onboarding                                                       |
| [Drill pages](drill-pages.md)                | Per-session, replay, tool, cost, project, decision, technique, compose, scan, e-stop                          |

## How to read these

Each feature doc follows the same template:

1. **What it is** — one paragraph orient.
2. **Vertical anatomy** — the panel order top-to-bottom.
3. **Panel-by-panel** — what each shows, how to read it.
4. **Empty / sparse states** — what renders when data is thin.
5. **Polling cadences** — how fast each panel refreshes.
6. **Navigation off** — where each affordance routes.

If a feature doc breaks this template, that's a doc bug — please flag it.
