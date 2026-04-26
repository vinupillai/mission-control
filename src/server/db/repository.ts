// src/server/db/repository.ts
import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import type { NormalizedEvent, Session, ToolCall, ToolCallStatus } from '../types.ts';

function hashEvent(ev: NormalizedEvent): string {
  return createHash('sha256').update(JSON.stringify(ev.raw)).digest('hex').slice(0, 16);
}

export function upsertSessionFromEvent(db: DatabaseSync, ev: NormalizedEvent, cwd: string): void {
  db.prepare(
    `INSERT INTO sessions
       (session_id, runtime, cwd, model, started_at, last_event_at, status)
     VALUES (?, ?, ?, ?, ?, ?, 'running')
     ON CONFLICT(session_id) DO UPDATE SET
       last_event_at = excluded.last_event_at,
       model = COALESCE(excluded.model, sessions.model),
       status = CASE
         WHEN excluded.status IN ('completed','errored') THEN excluded.status
         ELSE sessions.status END`
  ).run(ev.sessionId, ev.runtime, cwd, ev.model ?? null, ev.ts, ev.ts);

  if (ev.kind === 'session_end') {
    db.prepare(
      `UPDATE sessions SET status = 'completed', ended_at = ? WHERE session_id = ?`
    ).run(ev.ts, ev.sessionId);
  } else if (ev.kind === 'error') {
    db.prepare(
      `UPDATE sessions SET status = 'errored' WHERE session_id = ? AND status = 'running'`
    ).run(ev.sessionId);
  }
}

export function insertEvent(db: DatabaseSync, ev: NormalizedEvent): boolean {
  const hash = hashEvent(ev);
  const result = db.prepare(
    `INSERT OR IGNORE INTO events
       (session_id, runtime, kind, ts, model, text,
        tokens_input, tokens_output, tokens_cached, tokens_reasoning,
        content_hash, raw_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    ev.sessionId, ev.runtime, ev.kind, ev.ts, ev.model ?? null, ev.text ?? null,
    ev.tokens?.input ?? null, ev.tokens?.output ?? null,
    ev.tokens?.cached ?? null, ev.tokens?.reasoning ?? null,
    hash, JSON.stringify(ev.raw)
  );
  if (result.changes === 0) return false;

  db.prepare(`UPDATE sessions SET last_event_at = ? WHERE session_id = ? AND last_event_at < ?`).run(
    ev.ts, ev.sessionId, ev.ts
  );

  if (ev.tokens) {
    db.prepare(
      `UPDATE sessions SET
         total_input_tokens = total_input_tokens + ?,
         total_output_tokens = total_output_tokens + ?,
         total_cached_tokens = total_cached_tokens + ?,
         total_reasoning_tokens = total_reasoning_tokens + ?
       WHERE session_id = ?`
    ).run(
      ev.tokens.input ?? 0, ev.tokens.output ?? 0,
      ev.tokens.cached ?? 0, ev.tokens.reasoning ?? 0,
      ev.sessionId
    );
  }
  return true;
}

type ToolCallInsert = {
  sessionId: string; runtime: string; toolName: string;
  toolArgsJson: string | null; toolResultSummary: string | null;
  startedAt: string; completedAt: string | null; durationMs: number | null;
  status: ToolCallStatus; mcpServer: string | null; mcpTool: string | null; errorText: string | null;
};

export function upsertToolCall(db: DatabaseSync, tc: ToolCallInsert): void {
  db.prepare(
    `INSERT INTO tool_calls
       (session_id, runtime, tool_name, tool_args_json, tool_result_summary,
        started_at, completed_at, duration_ms, status,
        mcp_server, mcp_tool, error_text)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id, tool_name, started_at) DO UPDATE SET
       completed_at = COALESCE(excluded.completed_at, tool_calls.completed_at),
       duration_ms = COALESCE(excluded.duration_ms, tool_calls.duration_ms),
       status = excluded.status,
       tool_result_summary = COALESCE(excluded.tool_result_summary, tool_calls.tool_result_summary),
       error_text = COALESCE(excluded.error_text, tool_calls.error_text)`
  ).run(
    tc.sessionId, tc.runtime, tc.toolName, tc.toolArgsJson, tc.toolResultSummary,
    tc.startedAt, tc.completedAt, tc.durationMs, tc.status,
    tc.mcpServer, tc.mcpTool, tc.errorText
  );
}

type SessionRow = {
  session_id: string; runtime: string; cwd: string; model: string | null;
  started_at: string; ended_at: string | null; last_event_at: string; status: Session['status'];
  total_input_tokens: number; total_output_tokens: number;
  total_cached_tokens: number; total_reasoning_tokens: number;
};

function rowToSession(r: SessionRow): Session {
  return {
    sessionId: r.session_id, runtime: r.runtime, cwd: r.cwd, model: r.model,
    startedAt: r.started_at, endedAt: r.ended_at, lastEventAt: r.last_event_at, status: r.status,
    totalInputTokens: r.total_input_tokens, totalOutputTokens: r.total_output_tokens,
    totalCachedTokens: r.total_cached_tokens, totalReasoningTokens: r.total_reasoning_tokens,
  };
}

export function listSessions(db: DatabaseSync, limit = 200): Session[] {
  const rows = db.prepare(
    `SELECT * FROM sessions ORDER BY started_at DESC LIMIT ?`
  ).all(limit) as SessionRow[];
  return rows.map(rowToSession);
}

export function getSession(db: DatabaseSync, sessionId: string): Session | null {
  const row = db.prepare(`SELECT * FROM sessions WHERE session_id = ?`).get(sessionId) as SessionRow | undefined;
  return row ? rowToSession(row) : null;
}

export function eventsBySession(db: DatabaseSync, sessionId: string): NormalizedEvent[] {
  const rows = db.prepare(
    `SELECT session_id, runtime, kind, ts, model, text,
            tokens_input, tokens_output, tokens_cached, tokens_reasoning, raw_json
     FROM events WHERE session_id = ? ORDER BY ts, id`
  ).all(sessionId) as Array<{
    session_id: string; runtime: string; kind: NormalizedEvent['kind']; ts: string;
    model: string | null; text: string | null;
    tokens_input: number | null; tokens_output: number | null;
    tokens_cached: number | null; tokens_reasoning: number | null; raw_json: string;
  }>;
  return rows.map((r) => {
    const ev: NormalizedEvent = {
      sessionId: r.session_id,
      runtime: r.runtime,
      kind: r.kind,
      ts: r.ts,
      raw: JSON.parse(r.raw_json),
    };
    if (r.model !== null) ev.model = r.model;
    if (r.text !== null) ev.text = r.text;
    const anyToken = r.tokens_input ?? r.tokens_output ?? r.tokens_cached ?? r.tokens_reasoning;
    if (anyToken != null) {
      const tokens: NonNullable<NormalizedEvent['tokens']> = {};
      if (r.tokens_input !== null) tokens.input = r.tokens_input;
      if (r.tokens_output !== null) tokens.output = r.tokens_output;
      if (r.tokens_cached !== null) tokens.cached = r.tokens_cached;
      if (r.tokens_reasoning !== null) tokens.reasoning = r.tokens_reasoning;
      ev.tokens = tokens;
    }
    return ev;
  });
}

export function toolCallsBySession(db: DatabaseSync, sessionId: string): ToolCall[] {
  return db.prepare(
    `SELECT id, session_id, runtime, tool_name, tool_args_json, tool_result_summary,
            started_at, completed_at, duration_ms, status,
            mcp_server, mcp_tool, error_text
     FROM tool_calls WHERE session_id = ? ORDER BY started_at`
  ).all(sessionId).map((r: any) => ({
    id: r.id, sessionId: r.session_id, runtime: r.runtime, toolName: r.tool_name,
    toolArgsJson: r.tool_args_json, toolResultSummary: r.tool_result_summary,
    startedAt: r.started_at, completedAt: r.completed_at, durationMs: r.duration_ms,
    status: r.status, mcpServer: r.mcp_server, mcpTool: r.mcp_tool, errorText: r.error_text,
  }));
}

export function getWatermark(
  db: DatabaseSync, runtime: string, path: string
): { byteOffset: number; contentHash: string | null } {
  const row = db.prepare(
    `SELECT byte_offset, content_hash FROM sync_watermarks WHERE runtime = ? AND path = ?`
  ).get(runtime, path) as { byte_offset: number; content_hash: string | null } | undefined;
  return row ? { byteOffset: row.byte_offset, contentHash: row.content_hash } : { byteOffset: 0, contentHash: null };
}

export function setWatermark(
  db: DatabaseSync, runtime: string, path: string,
  values: { byteOffset: number; contentHash: string | null }
): void {
  db.prepare(
    `INSERT INTO sync_watermarks (runtime, path, byte_offset, content_hash, last_synced_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(runtime, path) DO UPDATE SET
       byte_offset = excluded.byte_offset,
       content_hash = excluded.content_hash,
       last_synced_at = excluded.last_synced_at`
  ).run(runtime, path, values.byteOffset, values.contentHash);
}
