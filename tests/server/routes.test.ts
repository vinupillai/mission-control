// tests/server/routes.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/server/db/connection.ts';
import { runMigrations } from '../../src/server/db/schema.ts';
import * as repo from '../../src/server/db/repository.ts';
import { buildApiRouter } from '../../src/server/http/routes.ts';

function setupDb() {
  const dir = mkdtempSync(join(tmpdir(), 'mc-routes-'));
  const db = openDatabase(join(dir, 't.sqlite'));
  runMigrations(db);
  repo.upsertSessionFromEvent(
    db,
    { kind: 'session_start', ts: '2026-04-26T10:00:00Z', sessionId: 's1', runtime: 'claude-code', model: 'sonnet', raw: {} },
    '/Users/vinu/code/demo'
  );
  repo.insertEvent(db, {
    kind: 'user_msg', ts: '2026-04-26T10:00:01Z', sessionId: 's1', runtime: 'claude-code', text: 'hi', raw: {},
  });
  repo.upsertToolCall(db, {
    sessionId: 's1', runtime: 'claude-code', toolName: 'Bash',
    toolArgsJson: '{}', toolResultSummary: null,
    startedAt: '2026-04-26T10:00:02Z', completedAt: null, durationMs: null,
    status: 'orphaned', mcpServer: null, mcpTool: null, errorText: null,
  });
  return { db, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('GET /api/sessions returns the session list', () => {
  const { db, cleanup } = setupDb();
  try {
    const router = buildApiRouter(db);
    const m = router.match('GET', '/api/sessions');
    assert.ok(m);
    const body = m!.handler(m!.params) as { sessions: any[] };
    assert.equal(body.sessions.length, 1);
    assert.equal(body.sessions[0].sessionId, 's1');
  } finally {
    cleanup();
  }
});

test('GET /api/sessions/:id returns one session with events and tool calls', () => {
  const { db, cleanup } = setupDb();
  try {
    const router = buildApiRouter(db);
    const m = router.match('GET', '/api/sessions/s1');
    assert.ok(m);
    const body = m!.handler(m!.params) as { session: any; events: any[]; toolCalls: any[] };
    assert.equal(body.session.sessionId, 's1');
    assert.equal(body.events.length, 1);
    assert.equal(body.toolCalls.length, 1);
  } finally {
    cleanup();
  }
});

test('GET /api/sessions/:id returns 404 marker for unknown id', () => {
  const { db, cleanup } = setupDb();
  try {
    const router = buildApiRouter(db);
    const m = router.match('GET', '/api/sessions/missing');
    const body = m!.handler(m!.params) as { error?: string };
    assert.equal(body.error, 'not_found');
  } finally {
    cleanup();
  }
});

test('GET /api/doctor returns deadletter count and last-refresh info', () => {
  const { db, cleanup } = setupDb();
  try {
    // Insert a deadletter row
    db.prepare(
      `INSERT INTO events_deadletter (source, runtime_namespace, reason, payload_json)
       VALUES ('otlp_logs', 'unknown', 'no_matching_adapter', '{}')`
    ).run();

    const router = buildApiRouter(db);
    const m = router.match('GET', '/api/doctor');
    assert.ok(m);
    const body = m!.handler(m!.params) as { deadletterCount: number; deadletterRecent: any[]; costLedgerLastRefresh: string | null };
    assert.equal(body.deadletterCount, 1);
    assert.equal(body.deadletterRecent.length, 1);
    assert.equal(body.deadletterRecent[0].reason, 'no_matching_adapter');
  } finally {
    cleanup();
  }
});
