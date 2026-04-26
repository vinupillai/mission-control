// src/server/http/otlp-handler.ts
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { routeOtlpLogsBatch, routeOtlpMetricsBatch } from '../otlp/router.ts';
import * as repo from '../db/repository.ts';
import { writeDeadletter } from '../db/deadletter.ts';

const MAX_BODY_BYTES = 16 * 1024 * 1024; // 16MB cap per OTLP batch

async function readBody(req: IncomingMessage): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        resolve({ ok: false, reason: 'body_too_large' });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve({ ok: true, text: Buffer.concat(chunks).toString('utf8') }));
    req.on('error', (err) => resolve({ ok: false, reason: `body_read_error:${err.message}` }));
  });
}

function respondJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

type BatchKind = 'logs' | 'metrics';

export async function handleOtlp(
  db: DatabaseSync,
  kind: BatchKind,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const contentType = (req.headers['content-type'] ?? '').toLowerCase();
  if (!contentType.includes('application/json')) {
    writeDeadletter(db, {
      source: kind === 'logs' ? 'otlp_logs' : 'otlp_metrics',
      runtime_namespace: null,
      reason: 'unsupported_content_type',
      payload: { content_type: contentType },
    });
    respondJson(res, 200, { accepted: 0, deadlettered: 1, rejected_reason: 'unsupported_content_type; expected application/json' });
    return;
  }

  const body = await readBody(req);
  if (!body.ok) {
    writeDeadletter(db, {
      source: kind === 'logs' ? 'otlp_logs' : 'otlp_metrics',
      runtime_namespace: null,
      reason: body.reason,
      payload: null,
    });
    respondJson(res, 200, { accepted: 0, deadlettered: 1, rejected_reason: body.reason });
    return;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body.text);
  } catch (err) {
    writeDeadletter(db, {
      source: kind === 'logs' ? 'otlp_logs' : 'otlp_metrics',
      runtime_namespace: null,
      reason: 'json_parse_error',
      payload: { snippet: body.text.slice(0, 1000) },
    });
    respondJson(res, 200, { accepted: 0, deadlettered: 1, rejected_reason: 'json_parse_error' });
    return;
  }

  const result = kind === 'logs' ? routeOtlpLogsBatch(payload) : routeOtlpMetricsBatch(payload);

  // Persist events
  const cwdByRuntime = ''; // OTLP path: cwd not authoritative; jsonl_sync owns that. Empty string is fine for now.
  for (const ev of result.events) {
    try {
      repo.upsertSessionFromEvent(db, ev, cwdByRuntime);
      repo.insertEvent(db, ev);
    } catch (err) {
      result.deadletters.push({
        source: kind === 'logs' ? 'otlp_logs' : 'otlp_metrics',
        runtime_namespace: ev.runtime,
        reason: `persist_error:${(err as Error).message}`,
        payload: ev,
      });
    }
  }

  // Persist deadletters
  for (const dl of result.deadletters) {
    writeDeadletter(db, dl);
  }

  respondJson(res, 200, {
    accepted: result.events.length,
    deadlettered: result.deadletters.length,
  });
}
