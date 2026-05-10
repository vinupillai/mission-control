---
purpose: the user-controlled state machine that gates ingest and workspace visibility
canonical_for: lifecycle (Discover, Add, Activate, Pause, Remove, Rescan, Ingesting)
loads_with: runtime-adapter.md (the disk-detection layer beneath this) · system-surfaces.md (Discovery UX)
---

# Runtime lifecycle

![&#x60;/onboarding&#x60; — first-run flow with detected runtimes](../_screenshots/lifecycle/onboarding-page.png)

A four-state user-controlled state machine layered on top of disk detection. The lifecycle is what determines whether Mission Control collects data for a runtime, not whether the runtime is installed.

## The state machine

```
                          ┌──────────────┐
                          │ not_detected │   adapter exists, but detect()=False
                          └──────┬───────┘
                                 │  user installs the CLI on disk
                                 ▼
                          ┌──────────────┐
       ┌─────────────────▶│  discovered  │   detected on disk, no opt-in
       │                  └──────┬───────┘
       │                         │  Add
       │                         ▼
       │                  ┌──────────────┐
       │   ┌──────────────│   inactive   │◀──────────────┐
       │   │              └──────┬───────┘               │
       │   │                     │  Activate             │ Deactivate
       │   │  Remove              ▼                      │
       │   │              ┌──────────────┐               │
       │   │              │    active    │───────────────┘
       │   │              └──────┬───────┘
       │   │                     │  Remove
       │   ▼                     ▼
       └── (data wiped, returns to `discovered` if still on disk; else `not_detected`)
```

`Rescan` is an idempotent verb on `active` only — doesn't change state, forces `force=true` ingest for that runtime alone.

## The states

| State | Detected on disk? | Lifecycle row in DB? | Ingest runs? | Visible in switcher? |
|---|---|---|---|---|
| `not_detected` | no | no | no | no (only on Discovery as install-hint card) |
| `discovered` | yes | no | no | no |
| `inactive` | yes | yes (status=inactive) | no | yes (paused state) |
| `active` | yes | yes (status=active) | yes | yes (tracking state) |

Absence of a row in `runtime_lifecycle` = `discovered` or `not_detected`, depending on `detect()`.

## Migration courtesy (one-time)

On first run after the lifecycle layer landed, the migration auto-activates any runtime that already has session rows in the DB. Mechanism: scan `sessions.runtime` distinct values; `INSERT OR IGNORE` into `runtime_lifecycle` with `status='active'` and `added_at = MIN(started_at)`.

So existing users (who were collecting data before the lifecycle layer existed) don't face a blank dashboard. Net-new runtimes (registered but no sessions yet) stay `discovered` — that's the gate this feature introduces.

## The verbs

![Discovery card — &#x60;discovered&#x60; state with the Add button](../_screenshots/lifecycle/discovery-card-detected.png)

![Discovery card — &#x60;inactive&#x60; state with Resume](../_screenshots/lifecycle/discovery-card-paused.png)

### Add (`POST /api/runtimes/{id}/lifecycle?action=add`)

Transitions `discovered → inactive`. Records `added_at`. Idempotent: returns 409 if the runtime is already added.

### Activate (`POST /api/runtimes/{id}/lifecycle?action=activate`)

Transitions `inactive → active`. Clears `deactivated_at`. Also accepted on `discovered` as a one-shot Add+Activate convenience (used by the post-Onboarding "Continue" flow).

**Side effect:** fires an immediate scoped ingest pass in a background thread (`asyncio.create_task(asyncio.to_thread(_sync_once, [id], False))`). The endpoint returns synchronously; the ingest completes 3–8 s later and is reflected on the next `/api/runtimes` poll.

### Deactivate (`POST /api/runtimes/{id}/lifecycle?action=deactivate`)

Transitions `active → inactive`. Records `deactivated_at`. The 120-s ingest loop now skips this runtime; OTLP ingest endpoints drop rows for non-active runtimes (still 200, count drops to stderr per the build spec).

The runtime stays in the workspace switcher (its archive is still browsable), but the dot turns amber and the sub-line reads "paused".

### Remove (`DELETE /api/runtimes/{id}/data`)

Permanently wipes the runtime's data. Single transaction across:

```sql
DELETE FROM session_token_deltas WHERE session_id IN (SELECT session_id FROM sessions WHERE runtime = ?);
DELETE FROM tool_calls           WHERE session_id IN (SELECT session_id FROM sessions WHERE runtime = ?);
DELETE FROM sessions             WHERE runtime = ?;
DELETE FROM actions_log          WHERE runtime = ?;
DELETE FROM sync_state           WHERE file_path LIKE <substrate_home>%;
DELETE FROM runtime_lifecycle    WHERE id = ?;
```

Returns counts: `{sessions_deleted, tool_calls_deleted, session_token_deltas_deleted, actions_log_deleted}`.

The session log files on disk are **not** touched — re-adding the runtime later rebuilds from JSONL. That's the resilience property: Remove is reversible from disk (modulo data the user has actively pruned from the substrate).

UX gate: a type-to-confirm sheet (`<RemoveRuntimeSheet>` in `OnboardingPage.tsx`). The user types the runtime label exactly to enable the destructive button.

![&lt;RemoveRuntimeSheet&gt; — type-to-confirm gate before destructive wipe](../_screenshots/lifecycle/remove-confirm-sheet.png)

### Rescan (`POST /api/sync?runtime=<id>&force=true`)

Force re-parse this runtime's session logs end-to-end. Clears that runtime's `sync_state` cursor first. Other runtimes' cursors untouched.

Surfaces as a per-card Rescan button on the Discovery page; behind the scenes also drives the `runtime.ingesting=true` flag so every UI surface shows the pulsating overlay.

## Ingesting state

![Ingesting overlay — pulsating chart-1 dot + spinning Loader2 while ingest is mid-run](../_screenshots/lifecycle/ingesting-overlay.png)

A transient flag set on a runtime while its `adapter.ingest()` is mid-call. Module-level set in `server.py:INGESTING_RUNTIMES`. Wrapped around each ingest call:

```python
INGESTING_RUNTIMES.add(adapter.id)
try:
    counts = adapter.ingest(conn, force=force)
finally:
    INGESTING_RUNTIMES.discard(adapter.id)
    conn.close()
```

Surfaced as `ingesting: bool` on each `/api/runtimes` item. UI surfaces:

| Surface | Steady state | Ingesting overlay |
|---|---|---|
| Discovery card border | `chart-2` | `chart-1` with `animate-pulse` on dot |
| Discovery card badge | `TRACKING` (chart-2) | `INGESTING` (chart-1) + spinning Loader2 |
| Discovery helper paragraph | "Mission Control is ingesting this runtime every 10 s." | "Ingest in progress · session files are being parsed and written. The runtime will return to *tracking* as soon as the pass finishes." |
| Workspace switcher dot | green / amber | chart-1 with `animate-pulse` |
| Workspace switcher label | runtime name + version | runtime name + spinning Loader2 |
| Workspace switcher sub-line | `v2.1.111` | `ingesting…` (chart-1 colour) |

Polling cadence for this flag is 5 s — fast enough to catch the typical 3–8-s flip.

## UX flows

The full set of user journeys lives at `system-surfaces.md`. The condensed version:

1. **First launch with existing data on disk** — auto-redirect to `/onboarding`. Detected runtimes show as discovered with a substrate preview ("55 session files found in `~/.claude/projects/`, ~316 MB"). User clicks Add → Activate → ingest fires → Continue to Today.

2. **No runtime detected** — Discovery shows two install-hint cards. User runs `npm i -g @anthropic-ai/claude-code`, refreshes, card flips to discovered.

3. **Adding a new runtime later** — sidebar shows a chart-2 dot on the Discovery nav item when count of `discovered+present` runtimes > 0. User opens Discovery, adds + activates.

4. **Pause** — user hits Pause on the Discovery card. Confirm sheet warns: "Mission Control will stop ingesting new sessions until you Resume. Existing data is preserved."

5. **Remove** — type-to-confirm sheet ("Type **Claude Code** to confirm" — the runtime's `vocab.runtime_brand`). After remove, card returns to `discovered` (still on disk) and switcher pivots away if the removed runtime was active.

6. **All inactive** — Today shows an empty-state banner: "No active runtimes. Mission Control isn't collecting data right now. Resume one from Discovery."

## Endpoints

All lifecycle endpoints are runtime-agnostic with respect to the `withRuntime()` injection — the runtime id is in the URL path, not the query string.

| Method | Path | Purpose |
|---|---|---|
| `GET /api/runtimes/{id}/preview` | Pre-ingest substrate stat sweep |
| `POST /api/runtimes/{id}/lifecycle?action=add\|activate\|deactivate` | State transitions |
| `DELETE /api/runtimes/{id}/data` | Wipe + transition back to `discovered` |
| `POST /api/sync?runtime={id}&force=true` | Rescan |

## Edge cases

- **Concurrent transitions.** Lifecycle writes wrap in `BEGIN IMMEDIATE` so two browser tabs hammering the endpoint can't race.
- **Activate on a not-detected runtime.** Allowed. Lifecycle is a user-state machine, not a disk-state machine. Ingest produces zero counts that pass.
- **Add then Remove with no Activate.** Allowed. No data was ingested; Remove just deletes the lifecycle row.
- **Switcher pivot on Remove.** When the user removes the currently-active workspace, the switcher's `useEffect` detects `activeId` no longer in `items`, picks the next-best (most recently active among remaining), and navigates to `/today`.
- **Capability gating still applies.** If a future runtime (e.g. Codex once support ships) is inactive, switching to it still respects its capability set — tabs that require capabilities that runtime doesn't have stay hidden.
- **OTLP from inactive runtimes.** Endpoints still return 200 (per the build spec — Claude Code does not retry on 200), but per-row writes are dropped (counted to stderr).
- **`/api/health.sessions_indexed`.** Global count across all runtimes. The first-run gate (`sessions_indexed === 0`) is not runtime-scoped — that's intentional, so a new install with one active runtime correctly sees `sessions_indexed > 0` and skips Onboarding.
