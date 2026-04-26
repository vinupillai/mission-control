// src/server/http/routes.ts
import type { DatabaseSync } from 'node:sqlite';
import * as repo from '../db/repository.ts';
import { createRouter, type Router } from './router.ts';

export type ApiResponse =
  | { sessions: ReturnType<typeof repo.listSessions> }
  | { session: NonNullable<ReturnType<typeof repo.getSession>>; events: ReturnType<typeof repo.eventsBySession>; toolCalls: ReturnType<typeof repo.toolCallsBySession> }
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

  return r;
}
