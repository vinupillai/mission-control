// src/server/http/routes.ts
import type { DatabaseSync } from 'node:sqlite';
import * as repo from '../db/repository.ts';
import { createRouter, type Router } from './router.ts';

export type ApiResponse =
  | { sessions: ReturnType<typeof repo.listSessions> }
  | { session: NonNullable<ReturnType<typeof repo.getSession>>; events: ReturnType<typeof repo.eventsBySession>; toolCalls: ReturnType<typeof repo.toolCallsBySession> }
  | { deadletterCount: number; deadletterRecent: Array<{ id: number; received_at: string; source: string; runtime_namespace: string | null; reason: string }>; costLedgerLastRefresh: string | null }
  | { error: string };

export function buildApiRouter(db: DatabaseSync): Router<ApiResponse> {
  const r = createRouter<ApiResponse>();

  r.get('/api/sessions', () => ({
    sessions: repo.listSessions(db),
  }));

  r.get('/api/sessions/:id', (params) => {
    const session = repo.getSession(db, params.id ?? '');
    if (!session) return { error: 'not_found' };
    return {
      session,
      events: repo.eventsBySession(db, session.sessionId),
      toolCalls: repo.toolCallsBySession(db, session.sessionId),
    };
  });

  r.get('/api/doctor', () => {
    const dlCount = db.prepare('SELECT COUNT(*) as c FROM events_deadletter').get() as { c: number };
    const dlRecent = db.prepare(
      `SELECT id, received_at, source, runtime_namespace, reason
       FROM events_deadletter ORDER BY id DESC LIMIT 10`
    ).all() as Array<{ id: number; received_at: string; source: string; runtime_namespace: string | null; reason: string }>;
    const lastRefresh = db.prepare(
      `SELECT MAX(refreshed_at) as t FROM cost_ledger_daily`
    ).get() as { t: string | null };
    return {
      deadletterCount: dlCount.c,
      deadletterRecent: dlRecent,
      costLedgerLastRefresh: lastRefresh.t,
    };
  });

  return r;
}
