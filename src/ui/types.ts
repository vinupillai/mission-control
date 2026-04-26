// src/ui/types.ts
// Mirrors src/server/types.ts. Keep in sync — these are the API contract.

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

export type EventKind =
  | 'user_msg' | 'assistant_msg' | 'tool_call' | 'tool_result'
  | 'session_start' | 'session_end' | 'token_usage' | 'error';

export type SessionEvent = {
  sessionId: string;
  runtime: string;
  kind: EventKind;
  ts: string;
  model?: string;
  text?: string;
  tokens?: { input?: number; output?: number; cached?: number; reasoning?: number };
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

export type SessionDetailResponse = {
  session: Session;
  events: SessionEvent[];
  toolCalls: ToolCall[];
};
