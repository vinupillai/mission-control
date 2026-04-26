// src/server/runtimes/claude-code/adapter.ts
import type { NormalizedEvent } from '../../types.ts';
import type { OtlpLogRecordTriple, OtlpMetricPoint } from '../../otlp/parser.ts';

const RUNTIME = 'claude-code';
const OTLP_NAMESPACE = 'claude_code';

function nsToIso(timeUnixNano: string): string {
  // OTLP nanosecond timestamps are uint64; convert to milliseconds for Date
  const ms = Number(BigInt(timeUnixNano) / 1_000_000n);
  return new Date(ms).toISOString();
}

function routeOtlpLog(triple: OtlpLogRecordTriple): NormalizedEvent[] {
  const eventName = triple.recordAttrs['event.name'];
  if (typeof eventName !== 'string' || !eventName.startsWith(`${OTLP_NAMESPACE}.`)) return [];

  const sessionId = triple.recordAttrs['session.id'];
  if (typeof sessionId !== 'string') return [];

  const ts = nsToIso(triple.timeUnixNano);
  const model = typeof triple.recordAttrs['model'] === 'string' ? (triple.recordAttrs['model'] as string) : undefined;

  const base = {
    sessionId,
    runtime: RUNTIME,
    ts,
    raw: { ...triple.resourceAttrs, ...triple.recordAttrs, _scope: triple.scope },
  } as const;

  switch (eventName) {
    case 'claude_code.user_prompt': {
      const ev: NormalizedEvent = { ...base, kind: 'user_msg' };
      if (model !== undefined) ev.model = model;
      return [ev];
    }
    case 'claude_code.assistant_message':
    case 'claude_code.api_response': {
      const ev: NormalizedEvent = { ...base, kind: 'assistant_msg' };
      if (model !== undefined) ev.model = model;
      const text = typeof triple.recordAttrs['response_text'] === 'string'
        ? (triple.recordAttrs['response_text'] as string) : undefined;
      if (text !== undefined) ev.text = text;
      return [ev];
    }
    case 'claude_code.tool_call': {
      const toolName = typeof triple.recordAttrs['tool_name'] === 'string'
        ? (triple.recordAttrs['tool_name'] as string) : 'unknown';
      const ev: NormalizedEvent = { ...base, kind: 'tool_call', toolName };
      if (model !== undefined) ev.model = model;
      const params = triple.recordAttrs['tool_parameters'];
      if (params !== undefined) ev.toolArgs = params;
      return [ev];
    }
    case 'claude_code.tool_result': {
      const ev: NormalizedEvent = { ...base, kind: 'tool_result' };
      const result = triple.recordAttrs['result'];
      if (result !== undefined) ev.toolResult = result;
      return [ev];
    }
    default:
      return [];
  }
}

function routeOtlpMetric(point: OtlpMetricPoint): NormalizedEvent[] {
  if (!point.metricName.startsWith(`${OTLP_NAMESPACE}.`)) return [];

  const sessionId = point.pointAttrs['session.id'];
  if (typeof sessionId !== 'string') return [];

  const ts = nsToIso(point.timeUnixNano);
  const model = typeof point.pointAttrs['model'] === 'string' ? (point.pointAttrs['model'] as string) : undefined;

  const base = {
    sessionId,
    runtime: RUNTIME,
    ts,
    raw: { ...point.resourceAttrs, ...point.pointAttrs, _metric: point.metricName },
  } as const;

  if (point.metricName === 'claude_code.token.usage') {
    const tokenType = point.pointAttrs['type'];
    if (tokenType !== 'input' && tokenType !== 'output' && tokenType !== 'cached' && tokenType !== 'reasoning') return [];
    const tokens: NonNullable<NormalizedEvent['tokens']> = {};
    if (tokenType === 'input') tokens.input = point.value;
    else if (tokenType === 'output') tokens.output = point.value;
    else if (tokenType === 'cached') tokens.cached = point.value;
    else if (tokenType === 'reasoning') tokens.reasoning = point.value;
    const ev: NormalizedEvent = { ...base, kind: 'token_usage', tokens };
    if (model !== undefined) ev.model = model;
    return [ev];
  }

  // Productivity counters: claude_code.commit.count / claude_code.pull_request.count / claude_code.lines_of_code.count
  // These are deltas (not monotonic) — we treat them as informational events without a kind specialisation in Phase 1.1.
  // Phase 1.2+ may add specialised kinds.
  return [];
}

export const claudeCodeAdapter = {
  id: RUNTIME,
  otlpNamespace: OTLP_NAMESPACE,
  routeOtlpLog,
  routeOtlpMetric,
};
