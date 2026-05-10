# Mission Control documentation

![The five hubs at a glance — Today / Live / Context / Harness / Library](_screenshots/hero/five-hubs-collage.png)

Welcome. This is the documentation home — every screen, every feature, every architectural decision lives in one of the six sections below. Read top-to-bottom for a story; jump straight to a section when you know what you're after.

| Section                                | What it covers                                                                                | Read this when                                                                              |
| :------------------------------------- | :-------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------ |
| [Getting started →](getting-started/)  | Install, first run, opening the dashboard, OTLP wiring                                         | New install, new contributor onboarding, fresh machine                                      |
| [Features →](features/)                | Every hub, every screen, every widget — what it shows and how to read it                      | "What does this screen mean?" / "Where do I find X?"                                        |
| [Architecture →](architecture/)        | System shape, runtime adapter pattern, database, ingest pipeline, visualisation grammar       | Touching internals; adding a new runtime, table, endpoint, or chart primitive               |
| [Reference →](reference/)              | API endpoint catalogue + glossary                                                             | Building a new endpoint or looking up a term                                                |
| [Operations →](operations/)            | Day-to-day commands; the [`mc` CLI](operations/cli.md); security posture                       | Backups, restarts, debugging, security review, scripting / cron                             |
| [Engineering →](engineering/)          | Coding rules + Playwright test harness                                                        | Authoring a PR                                                                              |

---

## The story (read top-to-bottom)

1. **What it is** — Mission Control observes AI coding runtimes — Claude Code today, Codex and Gemini CLI planned — running on your machine. Every session, every tool call, every cost flows into a local SQLite store. Five hubs render the data; closing-loop actions write back to your runtime substrate.

2. **How you use it** — workspace switcher in the sidebar pivots every screen onto the active runtime. Five hubs: **Today** (daily landing), **Live** (right-now), **Context** (how the model's working memory is being used), **Harness** (the engineering scaffolding around the model), **Library** (patterns, history, and closing-loop receipts). Plus **Engineer 360°** — opt-in ceremonial reports that read your past prompts back to you as a paged diary. Drill pages for every session, replay, tool, and project. → [Features](features/).

3. **How it's built** — single-process FastAPI app loaded by launchd. Reads runtime session logs every 10 s, writes to SQLite. Each runtime has one adapter file. The manifest seam means components never inspect runtime ids — they read labels and capabilities off the manifest. → [Architecture](architecture/).

4. **How you operate it** — local-only on `127.0.0.1`. No cloud, no auth. Backup is a `sqlite3 .backup` away. Wipe is a `rm` away. → [Operations](operations/).

5. **How you contribute** — every PR runs through Playwright's parity harness against every registered runtime. Coding rules are explicit (number formatting, card alignment, no-ORM, mandatory `runtime` parameter). → [Engineering](engineering/).

## 2-click navigation rule

Every feature, every screen, every API endpoint is reachable in **at most 2 clicks**:

```
Root README → [Section] → [Doc]
```

If you can't find something in 2 clicks, that's a doc bug — please flag it.
