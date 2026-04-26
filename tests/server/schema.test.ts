import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/server/db/connection.ts';
import { runMigrations } from '../../src/server/db/schema.ts';

function tempDb() {
  const dir = mkdtempSync(join(tmpdir(), 'mc-schema-'));
  const db = openDatabase(join(dir, 'test.sqlite'));
  return { db, dir, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('runMigrations creates all four core tables', () => {
  const { db, cleanup } = tempDb();
  try {
    runMigrations(db);
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).all() as { name: string }[];
    const names = tables.map((t) => t.name);
    assert.deepEqual(names, ['db_meta', 'events', 'sessions', 'sync_watermarks', 'tool_calls']);
  } finally {
    cleanup();
  }
});

test('runMigrations is idempotent', () => {
  const { db, cleanup } = tempDb();
  try {
    runMigrations(db);
    runMigrations(db); // second call must not throw
    const meta = db.prepare('SELECT value FROM db_meta WHERE key = ?').get('schema_version') as { value: string };
    assert.equal(meta.value, '1');
  } finally {
    cleanup();
  }
});

test('runMigrations enforces the events append-only trigger', () => {
  const { db, cleanup } = tempDb();
  try {
    runMigrations(db);
    db.prepare(
      `INSERT INTO sessions (session_id, runtime, cwd, started_at, last_event_at, status)
       VALUES ('s1', 'claude-code', '/tmp', '2026-04-26T10:00:00Z', '2026-04-26T10:00:00Z', 'running')`
    ).run();
    db.prepare(
      `INSERT INTO events (session_id, runtime, kind, ts, content_hash, raw_json)
       VALUES ('s1', 'claude-code', 'user_msg', '2026-04-26T10:00:00Z', 'h1', '{}')`
    ).run();

    assert.throws(
      () => db.exec("UPDATE events SET kind='assistant_msg' WHERE session_id='s1'"),
      /events is append-only/
    );
    assert.throws(
      () => db.exec("DELETE FROM events WHERE session_id='s1'"),
      /events is append-only/
    );
  } finally {
    cleanup();
  }
});
