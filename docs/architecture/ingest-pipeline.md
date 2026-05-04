---
purpose: how runtime session logs become rows in the Mission Control DB
canonical_for: ingest pipeline, JSONL parsers, sync_state cursor, OTLP fast path
loads_with: 11-database-schema.md (target tables) · 12-runtime-adapter.md (per-runtime parsers)
---

# Ingest pipeline

Three paths get data into the DB:

1. **120-s lifespan loop** — periodic incremental pass over every active runtime.
2. **Manual trigger** — `POST /api/sync` (incremental) or `POST /api/sync?runtime=X&force=true` (force re-parse).
3. **OTLP push** — Claude Code's telemetry stream to `/v1/logs` and `/v1/metrics`.

## Path 1 — the lifespan loop

Declared in `server.py:lifespan`. Calls `_sync_once(only=None, force=False)` every 120 s.

`_sync_once` walks every adapter where `lifecycle_status='active'`. For each:

```python
INGESTING_RUNTIMES.add(adapter.id)
try:
    counts = adapter.ingest(conn, force=force)
finally:
    INGESTING_RUNTIMES.discard(adapter.id)
```

Errors per-runtime are caught and surfaced in `LAST_SYNC.error`; one runtime's parse failure doesn't stall the rest.

`per_runtime` results merge — a per-runtime rescan never wipes another runtime's `last_sync` counts.

Startup eager-pass: `_sync_once(only=None, force=False)` runs once at server startup so the first request returns real data.

## Path 2 — manual trigger

`POST /api/sync` runs an incremental pass. Optional params:
- `force=true` — adapters with a `sync_state` cursor clear theirs first.
- `runtime=<id>` — restrict to one adapter.

Combine for "rescan one runtime end-to-end" (the per-card Rescan button on Discovery).

## Path 3 — OTLP

Configured by `scripts/setup_otel.py` (additive merge into `~/.claude/settings.json`). Claude Code emits:

- **Logs** → `POST /v1/logs` — tool-use events with full attributes, `tool_parameters` JSON for MCP tool identity.
- **Metrics** → `POST /v1/metrics` — counter increments for `claude_code.{commit, pull_request, lines_of_code}.count` etc.

Per the build spec contract:
- **Always return 200.** Claude Code does not retry on 200, so a malformed batch must drop poisoned rows but not fail the request.
- **Per-row try/except inside the batch** so one bad row doesn't poison the rest.
- **Inactive runtimes get their rows dropped** (counted to stderr) — see `13-runtime-lifecycle.md`.

## Per-adapter ingest

Each adapter owns its parse path. The contract is `ingest(conn, force=False) → dict[str, Any]`. Implementation pattern:

1. **Walk** the substrate (e.g. `~/.claude/projects/<hash>/<sid>.jsonl` or `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`).
2. **Skip-if-unchanged** — stat each file; compare against `sync_state.(file_mtime, file_size)`. Files that haven't changed are skipped entirely.
3. **Parse** changed files into an in-memory aggregate (`SessionAggregate` for Claude, `RolloutAggregate` for Codex).
4. **Write** rows: `INSERT … ON CONFLICT DO UPDATE` for the session row; `DELETE+INSERT` for tool_calls and session_token_deltas keyed by `session_id`.
5. **Update `sync_state`** with the new `(mtime, size)`.

`force=True` bypasses skip-if-unchanged and re-parses every file end-to-end. The adapter clears its own `sync_state` rows first (path-prefix filter on `substrate.home`), scoped so one runtime's force-rescan never touches another's cursor.

## Claude Code parser (`scripts/sync_sessions.py`)

Walks `~/.claude/projects/<hash>/<sid>.jsonl`. Each line is a typed record:

```json
{"type": "user" | "assistant" | "system" | "tool_result", "timestamp": "…", "message": {…}}
```

Per-turn handling:
- `user` — increment `user_turns`, scan content for embedded tool results.
- `assistant` — extract `model`, `usage` block (input/output/cache_read_input/cache_creation_input tokens), tool_use blocks.
- `tool_result` — pair with the originating tool_use_id; capture duration; flag errors.
- `system` — synthetic / hook messages; usage is zero so they don't count.

Key implementation detail: turn-by-turn deltas are bucketed by **local date** of `ts` (`_local_date(ts)`), so a session crossing midnight correctly attributes to two day-buckets.

## Codex parser (`scripts/runtimes/codex.py:parse_rollout`)

Walks `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`. Different envelope:

```json
{"timestamp": "…", "type": "session_meta" | "turn_context" | "event_msg" | "response_item", "payload": {…}}
```

Record handling:
- `session_meta` — initialises the aggregate (id, cwd, cli_version, started_at).
- `turn_context.payload.model` — tracks current model (changes mid-session are honoured).
- `response_item.payload.type == "function_call"` — pending tool call (call_id, name, ts).
- `response_item.payload.type == "function_call_output"` — closes a pending call; computes duration; scans output for non-zero exit.
- `event_msg.payload.type == "exec_command_end"` — overrides duration with the precise `{secs, nanos}` value; captures `exit_code`/`status` for error flagging.
- `event_msg.payload.type == "token_count"` — `info.total_token_usage` carries cumulative session totals.
- `event_msg.payload.type == "task_complete"` — sets `ended_at`.

Each `token_count` event is cumulative. The current implementation captures only the LAST event's totals and buckets them under the session's start date.

## Known bug — Codex deltas across midnight

For a Codex session that starts yesterday and continues today, all of today's tokens get attributed to yesterday's date because the writer keys deltas by `agg.started_at` rather than per-event timestamp.

Symptom: `today.cost_usd = 0` for Codex when the session crosses midnight, even though `tool_calls` for today exist.

Fix path: capture every `token_count` event in `parse_rollout`, compute per-event deltas (current cumulative − previous cumulative), bucket each delta by `_local_date(event_timestamp)` and the model at that moment. Mirror Claude Code's per-turn pattern.

The Codex rollout actually carries `event_msg.token_count.info.last_token_usage` — the per-event delta — so the fix doesn't need delta computation; it just needs to use `last_token_usage` instead of `total_token_usage` and bucket by the event's `ts`.

## Sync state semantics

`sync_state.(file_mtime, file_size)` is the canonical "I've seen this file" check. Three possible states:

| Existing row vs current stat | Action |
|---|---|
| No row | Parse end-to-end; insert row |
| `mtime` and `size` match | Skip the parse |
| `mtime` or `size` differs | Re-parse end-to-end; UPDATE row |

`last_offset` is reserved for tail-resume (parse-from-last-byte) but isn't used today. Parsing is fast enough to re-walk the whole file when its mtime changes.

## Reseeding `token_usage`

After every ingest pass, `token_usage` is reseeded as:

```sql
INSERT OR REPLACE INTO token_usage (date, model, source, input_tokens, output_tokens, cache_read_tokens, cache_create_tokens, cost_usd, sessions)
SELECT date, model, 'ide',
       SUM(input_tokens), SUM(output_tokens),
       SUM(cache_read_tokens), SUM(cache_create_tokens),
       SUM(cost_usd), COUNT(DISTINCT session_id)
FROM session_token_deltas
GROUP BY date, model
```

O(rows) but rows is small (~hundreds) so this is cheap.

## Tool-call duration cap

10 minutes. Anything longer is treated as an orphan from a crashed session — the live tool-call entry never got its closing `tool_result`. Capping prevents runaway entries from skewing p99 latency.

## MCP tool identity

When OTLP is on: `POST /v1/logs` carries `tool_name='mcp_tool'` with `tool_parameters` JSON containing `mcp_server_name` + `mcp_tool_name` (only when `OTEL_LOG_TOOL_DETAILS=1`).

When OTLP is off: fall back to parsing `mcp__<server>__<tool>` from the JSONL side (Claude Code's tool-use blocks for MCP calls).

## Productivity counters are deltas, not monotonic

`claude_code.{commit, pull_request, lines_of_code}.count` are emitted as **deltas** by Claude Code, not running totals. `SUM(value)` is the correct aggregation (verified non-monotonic).
