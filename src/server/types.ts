// src/server/types.ts

export type EventKind =
  | 'user_msg'
  | 'assistant_msg'
  | 'tool_call'
  | 'tool_result'
  | 'session_start'
  | 'session_end'
  | 'token_usage'
  | 'error';

export type TokenCounts = {
  input?: number;
  output?: number;
  cached?: number;
  reasoning?: number;
};

export type NormalizedEvent = {
  kind: EventKind;
  ts: string; // ISO 8601
  sessionId: string;
  runtime: string; // always 'claude-code' in Phase 0
  model?: string;
  text?: string;
  toolName?: string;
  toolArgs?: unknown;
  toolResult?: unknown;
  tokens?: TokenCounts;
  raw: unknown;
};

export type SessionStatus = 'running' | 'completed' | 'errored' | 'orphaned';

export type Session = {
  sessionId: string;
  runtime: string;
  cwd: string;
  model: string | null;
  startedAt: string;
  endedAt: string | null;
  lastEventAt: string;
  status: SessionStatus;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCachedTokens: number;
  totalReasoningTokens: number;
};

export type ToolCallStatus = 'completed' | 'errored' | 'orphaned';

export type ToolCall = {
  id: number;
  sessionId: string;
  runtime: string;
  toolName: string;
  toolArgsJson: string | null;
  toolResultSummary: string | null;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  status: ToolCallStatus;
  mcpServer: string | null;
  mcpTool: string | null;
  errorText: string | null;
};

export type SessionRef = {
  runtime: string;
  sessionId: string;
  path: string;
  cwd: string;
  mtimeMs: number;
};
