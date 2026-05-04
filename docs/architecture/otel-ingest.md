---
purpose: OTLP fast path — /v1/logs, /v1/metrics, setup_otel.py
canonical_for: telemetry ingest
loads_with: 14-ingest.md (the slow JSONL path) · 60-setup.md (setup_otel.py invocation)
---

# OTLP ingest

Claude Code can emit OpenTelemetry logs and metrics via HTTP. Mission Control accepts them at `/v1/logs` and `/v1/metrics` for the live tool-event fast path — no need to wait for session end.

Codex doesn't emit OTLP today; its data flows through the 120-s JSONL ingest pass.

## Wiring

`scripts/setup_otel.py` is **additive** — backs up `~/.claude/settings.json` to `.bak.<ts>` first, then merges the OTLP exporter config. Never overwrites user values.

```bash
python3 scripts/setup_otel.py
```

After this, restart Claude Code (in any new shell session) and OTEL events flow within 30 s.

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

## When OTLP isn't configured

The dashboard works without OTLP. The Now Pulse becomes "almost live" instead of truly live — it relies on the 120-s JSONL ingest pass to refresh. Tool details for MCP show the parsed `mcp__<server>__<tool>` name without the rich attribute payload.

For maximum live fidelity, run `setup_otel.py` once. Mission Control consumes its own OTLP push; nothing leaves the loopback bind.
