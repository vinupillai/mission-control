// src/server/sync/runner.ts
import { open } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import * as repo from '../db/repository.ts';
import { discoverClaudeSessions } from './discover.ts';
import { parseClaudeJsonlLines } from './jsonl.ts';

export type SyncResult = {
  filesScanned: number;
  eventsInserted: number;
};

type PendingToolCall = {
  toolName: string;
  toolArgs: unknown;
  mcpServer: string | null;
  mcpTool: string | null;
  startedAt: string;
};

/** Run one full sync pass over Claude Code sessions. */
export async function syncClaudeOnce(db: DatabaseSync, claudeRoot: string): Promise<SyncResult> {
  let filesScanned = 0;
  let eventsInserted = 0;

  for await (const ref of discoverClaudeSessions(claudeRoot)) {
    filesScanned += 1;
    const wm = repo.getWatermark(db, 'claude-code', ref.path);
    const file = await open(ref.path, 'r');
    try {
      const stats = await file.stat();
      if (stats.size <= wm.byteOffset) continue;

      const buf = Buffer.alloc(stats.size - wm.byteOffset);
      await file.read(buf, 0, buf.length, wm.byteOffset);
      const text = buf.toString('utf8');

      const pendingToolCalls = new Map<string, PendingToolCall>();

      for (const ev of parseClaudeJsonlLines(text)) {
        repo.upsertSessionFromEvent(db, ev, ref.cwd);
        const inserted = repo.insertEvent(db, ev);
        if (inserted) eventsInserted += 1;

        if (ev.kind === 'tool_call') {
          const meta = (ev.raw as { _tool?: { id: string; mcpServer: string | null; mcpTool: string | null } })._tool;
          if (meta?.id) {
            pendingToolCalls.set(meta.id, {
              toolName: ev.toolName ?? 'unknown',
              toolArgs: ev.toolArgs,
              mcpServer: meta.mcpServer,
              mcpTool: meta.mcpTool,
              startedAt: ev.ts,
            });
          }
          repo.upsertToolCall(db, {
            sessionId: ev.sessionId,
            runtime: ev.runtime,
            toolName: ev.toolName ?? 'unknown',
            toolArgsJson: ev.toolArgs ? JSON.stringify(ev.toolArgs) : null,
            toolResultSummary: null,
            startedAt: ev.ts,
            completedAt: null,
            durationMs: null,
            status: 'orphaned',
            mcpServer: meta?.mcpServer ?? null,
            mcpTool: meta?.mcpTool ?? null,
            errorText: null,
          });
        } else if (ev.kind === 'tool_result') {
          const tuid = extractToolUseId(ev.raw);
          const pending = tuid ? pendingToolCalls.get(tuid) : null;
          if (tuid && pending) {
            const summary = summariseToolResult(ev.toolResult);
            const durationMs = new Date(ev.ts).getTime() - new Date(pending.startedAt).getTime();
            repo.upsertToolCall(db, {
              sessionId: ev.sessionId,
              runtime: ev.runtime,
              toolName: pending.toolName,
              toolArgsJson: pending.toolArgs ? JSON.stringify(pending.toolArgs) : null,
              toolResultSummary: summary,
              startedAt: pending.startedAt,
              completedAt: ev.ts,
              durationMs,
              status: 'completed',
              mcpServer: pending.mcpServer,
              mcpTool: pending.mcpTool,
              errorText: null,
            });
            pendingToolCalls.delete(tuid);
          }
        }
      }

      repo.setWatermark(db, 'claude-code', ref.path, {
        byteOffset: stats.size,
        contentHash: null,
      });
    } finally {
      await file.close();
    }
  }

  return { filesScanned, eventsInserted };
}

function extractToolUseId(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as { message?: { content?: Array<{ type?: string; tool_use_id?: string }> } };
  const content = r.message?.content ?? [];
  for (const part of content) {
    if (part.type === 'tool_result' && typeof part.tool_use_id === 'string') return part.tool_use_id;
  }
  return null;
}

function summariseToolResult(result: unknown): string {
  if (typeof result === 'string') return result.slice(0, 200);
  try { return JSON.stringify(result).slice(0, 200); } catch { return ''; }
}
