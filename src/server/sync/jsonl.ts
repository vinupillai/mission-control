// src/server/sync/jsonl.ts
import type { NormalizedEvent } from '../types.ts';

type ClaudeRaw = {
  type: 'system' | 'user' | 'assistant' | 'summary' | string;
  sessionId: string;
  timestamp: string;
  cwd?: string;
  model?: string;
  message?: {
    role?: string;
    content?: Array<
      | { type: 'text'; text: string }
      | { type: 'tool_use'; id: string; name: string; input: unknown }
      | { type: 'tool_result'; tool_use_id: string; content: unknown }
    >;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
    };
  };
};

export function* parseClaudeJsonlLines(text: string): Generator<NormalizedEvent> {
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;

    let parsed: ClaudeRaw;
    try {
      parsed = JSON.parse(line) as ClaudeRaw;
    } catch {
      continue;
    }
    if (!parsed.sessionId || !parsed.timestamp) continue;

    yield* mapClaudeRawToEvents(parsed);
  }
}

function* mapClaudeRawToEvents(raw: ClaudeRaw): Generator<NormalizedEvent> {
  const base = {
    sessionId: raw.sessionId,
    runtime: 'claude-code',
    ts: new Date(raw.timestamp).toISOString(),
    raw,
  } as const;

  if (raw.type === 'system') {
    yield {
      ...base,
      kind: 'session_start',
      ...(raw.model !== undefined ? { model: raw.model } : {}),
    };
    return;
  }

  if (raw.type === 'user' && raw.message?.content) {
    for (const part of raw.message.content) {
      if (part.type === 'text') {
        yield { ...base, kind: 'user_msg', text: part.text };
      } else if (part.type === 'tool_result') {
        yield {
          ...base,
          kind: 'tool_result',
          toolResult: part.content,
        };
      }
    }
    return;
  }

  if (raw.type === 'assistant' && raw.message?.content) {
    let text = '';
    let hadToolUse = false;
    for (const part of raw.message.content) {
      if (part.type === 'text') text += part.text;
      if (part.type === 'tool_use') {
        hadToolUse = true;
        const { server, tool } = parseMcpName(part.name);
        yield {
          ...base,
          kind: 'tool_call',
          toolName: part.name,
          toolArgs: part.input,
          ...(server ? {} : {}),
          raw: { ...raw, _tool: { mcpServer: server, mcpTool: tool, id: part.id } },
        };
      }
    }
    if (text && !hadToolUse) {
      const usage = raw.message.usage ?? {};
      const tokens: NormalizedEvent['tokens'] = {};
      if (usage.input_tokens !== undefined) tokens!.input = usage.input_tokens;
      if (usage.output_tokens !== undefined) tokens!.output = usage.output_tokens;
      if (usage.cache_read_input_tokens !== undefined) tokens!.cached = usage.cache_read_input_tokens;
      yield {
        ...base,
        kind: 'assistant_msg',
        text,
        ...(raw.model !== undefined ? { model: raw.model } : {}),
        ...(Object.keys(tokens!).length > 0 ? { tokens } : {}),
      };
    }
  }
}

function parseMcpName(name: string): { server: string | null; tool: string | null } {
  const match = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(name);
  if (!match) return { server: null, tool: null };
  return { server: match[1] ?? null, tool: match[2] ?? null };
}
