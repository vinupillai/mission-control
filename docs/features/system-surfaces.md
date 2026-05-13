---
purpose: every System surface — Discovery, Actions, Settings, Account, Onboarding
canonical_for: system-tier screens
loads_with: runtime-lifecycle.md · closing-loop-actions.md · setup.md · security.md
---

# System surfaces

Sidebar group: **System**. Four routes plus the first-run-redirect onboarding (which shares the Discovery component).

## `/onboarding` — Discovery

Reachable in three ways:
1. **First-run redirect** — when `health.sessions_indexed === 0 && !localStorage['mc:onboarding:dismissed']`, the app shell sends the user here.
2. **Sidebar nav** — labelled "Discovery". A chart-2 count pill appears when ≥ 1 runtime is `discovered+present`.
3. **Direct URL** — bookmarkable; always renders.

Three sections top-to-bottom:

### Discovery section

One card per registered runtime via `<RuntimeCard>`. Four lifecycle states (visual states):

| State | Card tone | Badge | Footer CTA |
|---|---|---|---|
| `not_detected` | Dashed muted | NOT INSTALLED | install hint with `npm i -g …` |
| `discovered` | Dashed foreground | DETECTED | **Add** (primary) |
| `inactive` | Solid amber | PAUSED | **Resume** + Remove |
| `active` | Solid chart-2 | TRACKING | Rescan + Pause + Remove |
| `ingesting` (overlay) | Solid chart-1 + pulse | INGESTING + spinner | (CTAs disabled) |

Cards align via subgrid (CLAUDE.md rule 20e) — every kicker / capability row / helper / footer lands on the same y-line across peers.

Discovery card peeks the substrate via `/api/runtimes/{id}/preview` while the runtime is `discovered` — surfaces "55 session files found in `~/.claude/projects/`, ~316 MB". Once added, the helper paragraph swaps to the active-state copy.

→ [runtime-lifecycle.md](runtime-lifecycle.md) for the full state machine + UX flows.

### Ingest section

Live counts after the most recent rescan: per-runtime sessions written, lines parsed, errors. While a rescan is in flight, replaces with a `<RescanProgress>` block (per-runtime stepper, simulated progress bar, "Rescanning…" headline).

### Actions section

Two CTAs:
- **Rescan all runtimes** — `POST /api/sync?force=true`
- **Continue to dashboard** — sets `mc:onboarding:dismissed` and routes to `/today`

## `/actions` — closing-loop audit

`ActionsAuditLog`. Reads `/api/actions/log?limit=100`.

Append-only log of every closing-loop action. Each row:
- Kind (skill / hook / agent / command / memory / claude_md)
- Target path
- Status: `preview` / `applied` / `failed` / `reverted`
- Created / applied / uninstalled timestamps
- Pattern source (when emitted by a detector)
- Diff (expandable)

Filters: by kind, by status, by date range.

Click a row → expand diff inline. Click "Uninstall" on an applied row → opens a confirm sheet that posts to `/api/actions/uninstall`.

→ [closing-loop-actions.md](closing-loop-actions.md).

## `/settings` — system settings

*The /settings page — server status KPIs (up/down, uptime, sessions indexed, days of data), Runtimes card linking back to onboarding, last-ingest-pass summary, data-sources paths, danger-zone uninstall recipes.*

![/settings page: server status KPI tiles, Runtimes card, last-ingest-pass summary, data-sources path list, danger-zone recipes](../_screenshots/system/settings/01.png)

`<SystemPage variant="settings">`. Reads `/api/health`. Renders:

- **Server status row** — KPI tiles: Server up/down, Uptime, Sessions indexed, Days of data.
- **Runtimes card** — link to `/onboarding`.
- **Last ingest pass card** — when, duration, files scanned, lines parsed, errors.
- **Data sources card** — paths to substrate, SQLite, OTLP endpoints, bind address.
- **Danger zone** — `launchctl bootout … && rm ~/.mission-control/mission-control.db` recipe (not auto-executable from the UI; the user runs them).

The `Account` variant (`/account`) renders the same shell with a different kicker plus a **Profile** card (run mode, auth, no-cloud reminder).

## `/account` — account & workspace

*The /account page — same shell as Settings with an added Profile card at the top: run mode, auth status, no-cloud reminder.*

![/account page: Profile card with run mode / auth / no-cloud reminder, shared shell with Settings (server status, runtimes, ingest, data sources)](../_screenshots/system/account/01.png)

`<SystemPage variant="account">`. Same panels as Settings plus the Profile card. The split exists for IA reasons — Settings is "system-level config", Account is "your local profile". Both are read-only today (Mission Control is local-only and has no real account).

## How to read

| Question | Surface |
|---|---|
| "Which runtimes is the dashboard tracking?" | `/onboarding` Discovery section |
| "When did the last ingest run?" | `/settings` Last ingest pass |
| "What did I install via the dashboard?" | `/actions` |
| "How do I wipe the DB?" | `/settings` Danger zone |
