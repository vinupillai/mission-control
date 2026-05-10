---
purpose: OTLP fast path — /v1/logs, /v1/metrics (reserved contract)
canonical_for: telemetry ingest
loads_with: ingest-pipeline.md (the slow JSONL path) · setup.md (install)
---

# OTLP ingest (reserved)

> **Status:** the OTLP fast path is documented as a design surface but is not currently wired. `scripts/server.py` does not register `POST /v1/logs` / `POST /v1/metrics` handlers, and there is no `scripts/setup_otel.py`. Live and Today derive from the 120-s JSONL ingest pass alone. The contract below remains the canonical reference for re-wiring the path.

Claude Code can emit OpenTelemetry logs and metrics via HTTP. The original design accepted them at `/v1/logs` and `/v1/metrics` for the live tool-event fast path — no need to wait for session end. Runtimes that don't emit OTLP (Codex, planned) flow purely through the JSONL ingest pass.

## Wiring (design contract)

A `setup_otel.py` helper would be **additive** — back up `~/.claude/settings.json` to `.bak.<ts>` first, then merge the OTLP exporter config. Never overwrite user values.

## Endpoints

### `POST /v1/logs`

OTLP logs envelope. Carries tool-use events with full attributes. Per-row try/except inside the batch — Claude Code does NOT retry on 200, so a malformed row must drop without poisoning the rest. **Always returns 200.**

Tool-event attributes:

| Attribute | Meaning |
|---|---|
| `tool_name` | `Bash`, `Read`, `Edit`, …, or `mcp_tool` |
| `tool_parameters` | JSON string (only when `OTEL_LOG_TOOL_DETAILS=1`); for MCP carries `mcp_server_name` + `mcp_tool_name` |
| `session_id` | Stable session id |
| `ts` | Tool-call timestamp |
| `duration_ms` | Capped at 10 min |
| `error` | Flag `'tool_result.is_error'` when the tool returned an error |

### `POST /v1/metrics`

OTLP metrics envelope. Counter increments. Productivity counters (`claude_code.commit.count`, `claude_code.pull_request.count`, `claude_code.lines_of_code.count`) are emitted as **deltas**, not running totals. `SUM(value)` is correct.

## Fault-tolerance contract

Per the build spec:

1. **Always return 200.** Even if the entire batch is corrupt. Reason: Claude Code does not retry on 200; any non-200 creates infinite-retry loops.
2. **Per-row try/except inside the batch.** One bad row drops; the rest persist.
3. **Drops counted to stderr.** So a regression that's silently dropping all rows is visible from logs.
4. **Inactive runtimes get rows dropped.** Per `13-runtime-lifecycle.md` — when Claude Code is `inactive`, OTLP rows for it are still 200'd but not persisted.

## MCP tool identity

Two paths converge:

- **OTLP** — `tool_name='mcp_tool'` with `tool_parameters` JSON containing the per-MCP-tool identity (server name + tool name). Only populated when `OTEL_LOG_TOOL_DETAILS=1`.
- **JSONL** — fall back to parsing `mcp__<server>__<tool>` from the JSONL side. Claude Code's tool-use blocks for MCP calls follow this naming convention.

The dashboard's tool-detail page reconciles both — when OTLP is on, MCP tools show the rich identity; when off, they show the parsed name from JSONL.

## Tool-call duration

10-minute cap. Anything longer is treated as an orphan from a crashed session — the live tool-call entry never got its closing `tool_result`. This is enforced at ingest time, not display time, so the cap is permanent in the row.

## Today (no OTLP)

The dashboard works without OTLP — and currently runs that way by default. The Now Pulse is "almost live" rather than truly live: it relies on the 120-s JSONL ingest pass to refresh. Tool details for MCP show the parsed `mcp__<server>__<tool>` name without the rich attribute payload.

When the OTLP path is re-introduced, Mission Control will consume its own push; nothing leaves the loopback bind.
