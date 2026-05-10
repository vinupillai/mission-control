---
purpose: every SQLite table, column, index, and migration in one place
canonical_for: database schema
loads_with: 14-ingest.md (who writes each table) · 50-api-reference.md (who reads each table)
---

# Database schema

Single SQLite file at `~/.mission-control/mission-control.db`. WAL mode. Raw SQL only (no ORM). Idempotent migrations via `_migrate_add_column()` so a single run brings any version of the DB up to current schema.

Schema lives in `scripts/db.py:init_schema()`. Called by every connection-creating endpoint and at startup.

## Tables

### `sessions`
The header row for every observed AI coding session.

| Column | Type | Purpose |
|---|---|---|
| `session_id` | TEXT PK | Stable id from the runtime (Claude Code: JSONL filename; Codex *(planned)* will use `session_meta.payload.id`) |
| `project` | TEXT | Basename of cwd — primary grouping key for the dashboard |
| `cwd` | TEXT | Absolute working directory at session start |
| `git_branch` | TEXT | Branch at session start (Claude Code only — runtimes that don't surface this are NULL) |
| `model` | TEXT | Model name. Latest observed model wins for multi-model sessions |
| `started_at` | TEXT (ISO 8601) | First record timestamp |
| `ended_at` | TEXT (ISO 8601) | Last record timestamp |
| `input_tokens` | INTEGER | Cumulative fresh-input tokens |
| `output_tokens` | INTEGER | Cumulative output tokens |
| `cache_read_tokens` | INTEGER | Cumulative cache reads (Anthropic; once Codex support ships, OpenAI's `cached_input_tokens` maps here) |
| `cache_create_tokens` | INTEGER | Cumulative cache creates (Anthropic only) |
| `total_tokens` | INTEGER | i + o + r + c |
| `cost_usd` | REAL | Cost via `runtimes/rates.py:compute_cost()` |
| `tool_count` | INTEGER | Tool calls in this session |
| `error_count` | INTEGER | Tool calls with `error IS NOT NULL` |
| `duration_ms` | INTEGER | `ended_at - started_at` |
| `assistant_turns` | INTEGER | Claude only |
| `user_turns` | INTEGER | Claude only |
| `file_path` | TEXT | Absolute path to the source JSONL — drives Replay |
| `file_mtime` | REAL | Stat-time check for incremental sync |
| `synced_at` | TEXT | ISO timestamp of the last write |
| `runtime` | TEXT NOT NULL DEFAULT 'claude_code' | The active runtime id (`claude_code` today; `codex` and `gemini_cli` planned) |
| `runtime_version` | TEXT | Semver captured at write time |

**Indices:**
- `idx_sessions_runtime` (runtime)

### `tool_calls`
Every individual tool invocation. Inherits `runtime` via `session_id` FK; no own `runtime` column to avoid duplication.

| Column | Type | Purpose |
|---|---|---|
| `tool_use_id` | TEXT PK | Stable id from the runtime's transcript |
| `session_id` | TEXT NOT NULL | FK to `sessions` |
| `tool_name` | TEXT NOT NULL | E.g. `Bash`, `Read`, `Edit`, or `mcp__<server>__<tool>` |
| `ts` | TEXT NOT NULL | Tool-call start timestamp |
| `duration_ms` | INTEGER | Capped at 10 min — anything longer is an orphan from a crashed session |
| `error` | TEXT | Flag (`'tool_result.is_error'` for Claude Code; per-runtime values for future adapters — e.g. Codex will write `'non_zero_exit'` once support ships) |
| `error_text` | TEXT | First ~4 KB of error output. Added via `_migrate_add_column` |

**Indices:**
- `idx_tool_calls_name_ts` (tool_name, ts) — drives "this tool over time"
- `idx_tool_calls_session` (session_id)
- `idx_tool_calls_ts` (ts) — drives the activity timeline

**Cross-runtime queries:** every endpoint that touches `tool_calls` must `JOIN sessions s ON s.session_id = tc.session_id` and filter by `s.runtime = ?`. Never query `tool_calls` standalone for runtime-scoped data.

### `session_token_deltas`
Per-session × date × model token usage. Reseeds `token_usage` on every sync without rewriting unchanged rows.

| Column | Type | Purpose |
|---|---|---|
| `session_id` | TEXT NOT NULL | FK to `sessions` |
| `date` | TEXT NOT NULL | Local-date YYYY-MM-DD of the assistant turn |
| `model` | TEXT NOT NULL | Per-turn model (handles model-switching mid-session) |
| `input_tokens` | INTEGER | Delta for this (session, date, model) |
| `output_tokens` | INTEGER | |
| `cache_read_tokens` | INTEGER | |
| `cache_create_tokens` | INTEGER | |
| `cost_usd` | REAL | |

**Primary key:** (session_id, date, model)

Claude Code attributes turn-by-turn via `_local_date(ts)`. The Codex adapter (planned wave) is expected to use the same per-event timestamp bucketing — the in-progress draft has an open known-bug around cross-midnight totals; see `docs/14-ingest.md#known-bugs`.

### `token_usage`
Daily rollup. Reseeded as `SUM(...)` over `session_token_deltas` after every ingest pass.

| Column | Type | Purpose |
|---|---|---|
| `date` | TEXT NOT NULL | Local YYYY-MM-DD |
| `model` | TEXT NOT NULL | |
| `source` | TEXT NOT NULL DEFAULT 'ide' | `'ide'` or `'otel'` (when OTLP-only data exists) |
| `input_tokens` | INTEGER | |
| `output_tokens` | INTEGER | |
| `cache_read_tokens` | INTEGER | |
| `cache_create_tokens` | INTEGER | |
| `cost_usd` | REAL | |
| `sessions` | INTEGER | |

**Primary key:** (date, model, source)

### `sync_state`
Per-file mtime+size cursor. Files whose `(mtime, size)` matches skip the parse on the next sync.

| Column | Type | Purpose |
|---|---|---|
| `file_path` | TEXT PK | Absolute path |
| `file_mtime` | REAL | |
| `file_size` | INTEGER | |
| `last_offset` | INTEGER | Reserved for tail-resume; not currently used |
| `last_synced` | TEXT | ISO timestamp |

**Force-rescan:** the per-runtime force flag clears rows where `file_path LIKE <substrate_home>%`, scoped so one runtime's rescan never touches another's cursor.

**Remove:** the `DELETE /api/runtimes/{id}/data` endpoint clears these rows for the wiped runtime.

### `actions_log`
Append-only audit log of every closing-loop action. Never deletes rows; reversal is a state transition.

| Column | Type | Purpose |
|---|---|---|
| `id` | INTEGER PK AUTOINCREMENT | |
| `kind` | TEXT NOT NULL | `create-skill`, `add-hook`, `create-agent`, `create-command`, `enrich-memory`, `append-claude-md` |
| `target_path` | TEXT NOT NULL | Absolute path the apply wrote to |
| `status` | TEXT NOT NULL | `preview` / `applied` / `failed` / `reverted` |
| `diff_text` | TEXT | Unified diff |
| `payload_json` | TEXT | Full action payload (for replay) |
| `pattern_id` | TEXT | Optional source — links back to the detector that suggested this |
| `created_at` | TEXT NOT NULL | ISO timestamp |
| `applied_at` | TEXT | Set when status flips to `applied` |
| `error` | TEXT | Captured exception text if `failed` |
| `uninstalled_at` | TEXT | Set when status flips to `reverted` |
| `runtime` | TEXT NOT NULL DEFAULT 'claude_code' | The runtime whose substrate this action wrote to |
| `runtime_version` | TEXT | |

**Indices:**
- `idx_actions_log_created` (created_at DESC)
- `idx_actions_log_kind` (kind)
- `idx_actions_log_runtime` (runtime)

`runtime` is on `actions_log` (not inherited via session) because some applies have no source session — they came from a Charter primitive recommendation that's substrate-tier.

### `runtime_lifecycle`
The user-controlled lifecycle state machine layered on top of disk detection.

| Column | Type | Purpose |
|---|---|---|
| `id` | TEXT PK | Runtime id |
| `status` | TEXT NOT NULL CHECK (status IN ('active', 'inactive')) | |
| `added_at` | TEXT NOT NULL | When the user first Added this runtime |
| `deactivated_at` | TEXT | Last Pause timestamp; cleared on Activate |

**Absence of a row** = `discovered` (if `detect()=True`) or `not_detected` (if `detect()=False`).

**Migration:** on first run after the lifecycle layer landed, any runtime with existing `sessions` rows is auto-activated with `added_at = MIN(started_at)`. So existing users don't face a blank dashboard. Idempotent via `INSERT OR IGNORE`.

→ `13-runtime-lifecycle.md` for the full state machine.

### `rate_history`
Append-only per-date model rate cards. Source of truth for every cost computation; `RateHistoryCache.cost(provider, model, on_date, …)` queries this table at lookup time so a session from April prices at April's rate.

| Column | Type | Purpose |
|---|---|---|
| `id` | INTEGER PK | |
| `provider` | TEXT NOT NULL | `anthropic`, `openai`, … |
| `model` | TEXT NOT NULL | Canonical model id |
| `effective_from` | TEXT NOT NULL (ISO date) | First date this rate applies |
| `source` | TEXT NOT NULL | `litellm`, `manual`, `seed` |
| `input_per_m` | REAL | USD per million input tokens |
| `output_per_m` | REAL | USD per million output tokens |
| `cache_read_per_m` | REAL | Anthropic split |
| `cache_write_per_m` | REAL | Anthropic split |
| `context_window` | INTEGER | Max context tokens |

Manual override flow: writer inserts a new row with `source='manual'`. Lookup picks the row whose `effective_from <= on_date` ordered by `effective_from DESC`, so manuals supersede LiteLLM for any date >= their `effective_from`. Refresh from upstream never overwrites a manual row.

→ [features/rates.md](../features/rates.md) for the override UX and what-if simulator.

## Migrations

`_migrate_add_column(conn, table, col, col_type)` is the only migration primitive. Idempotent: skips silently if the column already exists.

Current migrations (called from `init_schema()`):
- `actions_log.uninstalled_at TEXT`
- `tool_calls.error_text TEXT`
- `sessions.runtime` + `sessions.runtime_version`
- `actions_log.runtime` + `actions_log.runtime_version`
- `idx_sessions_runtime`, `idx_actions_log_runtime`

To add a new column: append a `_migrate_add_column()` call. To add a new table: `CREATE TABLE IF NOT EXISTS`.

To run migrations against an existing DB: just import + connect once. `init_schema()` is idempotent — safe to call on every connection.

## Retention

No automatic retention. The DB grows ~1-2 MB per active session-day; a year of heavy use is ~500 MB. Manual cleanup:

```sql
-- Wipe sessions older than 90 days (cascades to deltas + tool_calls)
DELETE FROM session_token_deltas WHERE session_id IN (SELECT session_id FROM sessions WHERE started_at < datetime('now', '-90 day'));
DELETE FROM tool_calls WHERE session_id IN (SELECT session_id FROM sessions WHERE started_at < datetime('now', '-90 day'));
DELETE FROM sessions WHERE started_at < datetime('now', '-90 day');
```

Run inside `BEGIN IMMEDIATE` if the sync loop might be writing concurrently.

## Backup

```bash
sqlite3 ~/.mission-control/mission-control.db ".backup ~/Backups/mc-$(date +%F).db"
```

The `.backup` command is online-safe; users can keep using the dashboard during the backup.

## Wipe (clean reinstall)

```bash
mc service stop
rm ~/.mission-control/mission-control.db
mc service start          # init_schema() rebuilds; next ingest pass repopulates from JSONL
```
