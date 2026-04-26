// tests/server/repository.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/server/db/connection.ts';
import { runMigrations } from '../../src/server/db/schema.ts';
import * as repo from '../../src/server/db/repository.ts';
import type { NormalizedEvent } from '../../src/server/types.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'mc-repo-'));
  const db = openDatabase(join(dir, 't.sqlite'));
  runMigrations(db);
  return { db, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('upsertSessionFromEvent creates a session row on first event', () => {
  const { db, cleanup } = setup();
  try {
    const ev: NormalizedEvent = {
      kind: 'session_start', ts: '2026-04-26T10:00:00Z', sessionId: 's1',
      runtime: 'claude-code', model: 'claude-sonnet-4-6',
      raw: { cwd: '/Users/vinu/code' },
    };
    repo.upsertSessionFromEvent(db, ev, '/Users/vinu/code');
    const list = repo.listSessions(db);
    assert.equal(list.length, 1);
    assert.equal(list[0]!.sessionId, 's1');
    assert.equal(list[0]!.cwd, '/Users/vinu/code');
    assert.equal(list[0]!.model, 'claude-sonnet-4-6');
    assert.equal(list[0]!.status, 'running');
  } finally {
    cleanup();
  }
});

test('insertEvent dedupes on (sessionId, ts, kind, content_hash)', () => {
  const { db, cleanup } = setup();
  try {
    repo.upsertSessionFromEvent(
      db,
      { kind: 'session_start', ts: '2026-04-26T10:00:00Z', sessionId: 's1', runtime: 'claude-code', raw: {} },
      '/tmp'
    );
    const ev: NormalizedEvent = {
      kind: 'user_msg', ts: '2026-04-26T10:00:01Z', sessionId: 's1',
      runtime: 'claude-code', text: 'hello', raw: { text: 'hello' },
    };
    const a = repo.insertEvent(db, ev);
    const b = repo.insertEvent(db, ev);
    assert.equal(a, true);
    assert.equal(b, false); // duplicate dropped
    const events = repo.eventsBySession(db, 's1');
    assert.equal(events.length, 1);
  } finally {
    cleanup();
  }
});

test('insertEvent updates session totals when tokens are present', () => {
  const { db, cleanup } = setup();
  try {
    repo.upsertSessionFromEvent(
      db,
      { kind: 'session_start', ts: '2026-04-26T10:00:00Z', sessionId: 's1', runtime: 'claude-code', raw: {} },
      '/tmp'
    );
    repo.insertEvent(db, {
      kind: 'token_usage', ts: '2026-04-26T10:00:01Z', sessionId: 's1', runtime: 'claude-code',
      tokens: { input: 100, output: 50, cached: 20, reasoning: 0 }, raw: {},
    });
    repo.insertEvent(db, {
      kind: 'token_usage', ts: '2026-04-26T10:00:02Z', sessionId: 's1', runtime: 'claude-code',
      tokens: { input: 30, output: 10 }, raw: {},
    });
    const sess = repo.getSession(db, 's1');
    assert.equal(sess!.totalInputTokens, 130);
    assert.equal(sess!.totalOutputTokens, 60);
    assert.equal(sess!.totalCachedTokens, 20);
  } finally {
    cleanup();
  }
});

test('upsertToolCall round-trips and dedupes', () => {
  const { db, cleanup } = setup();
  try {
    repo.upsertSessionFromEvent(
      db,
      { kind: 'session_start', ts: '2026-04-26T10:00:00Z', sessionId: 's1', runtime: 'claude-code', raw: {} },
      '/tmp'
    );
    repo.upsertToolCall(db, {
      sessionId: 's1', runtime: 'claude-code', toolName: 'Read',
      toolArgsJson: '{"path":"/x"}', toolResultSummary: 'read 3 lines',
      startedAt: '2026-04-26T10:00:01Z', completedAt: '2026-04-26T10:00:02Z',
      durationMs: 1000, status: 'completed', mcpServer: null, mcpTool: null, errorText: null,
    });
    repo.upsertToolCall(db, {
      sessionId: 's1', runtime: 'claude-code', toolName: 'Read',
      toolArgsJson: '{"path":"/x"}', toolResultSummary: 'read 3 lines',
      startedAt: '2026-04-26T10:00:01Z', completedAt: '2026-04-26T10:00:02Z',
      durationMs: 1000, status: 'completed', mcpServer: null, mcpTool: null, errorText: null,
    });
    const calls = repo.toolCallsBySession(db, 's1');
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.toolName, 'Read');
  } finally {
    cleanup();
  }
});

test('watermark get returns 0 by default and advances on set', () => {
  const { db, cleanup } = setup();
  try {
    const initial = repo.getWatermark(db, 'claude-code', '/tmp/x.jsonl');
    assert.equal(initial.byteOffset, 0);
    repo.setWatermark(db, 'claude-code', '/tmp/x.jsonl', { byteOffset: 1024, contentHash: 'abc' });
    const after = repo.getWatermark(db, 'claude-code', '/tmp/x.jsonl');
    assert.equal(after.byteOffset, 1024);
    assert.equal(after.contentHash, 'abc');
  } finally {
    cleanup();
  }
});
