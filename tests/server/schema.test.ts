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

test('runMigrations creates the five Phase 0 core tables', () => {
  const { db, cleanup } = tempDb();
  try {
    runMigrations(db);
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).all() as { name: string }[];
    const names = tables.map((t) => t.name);
    for (const core of ['db_meta', 'events', 'sessions', 'sync_watermarks', 'tool_calls']) {
      assert.ok(names.includes(core), `missing core table ${core}; got ${names.join(',')}`);
    }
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
    assert.equal(meta.value, String(2));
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

test('runMigrations creates Phase 1.1 tables', () => {
  const { db, cleanup } = tempDb();
  try {
    runMigrations(db);
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).all() as { name: string }[];
    const names = tables.map((t) => t.name);
    assert.ok(names.includes('events_deadletter'), `missing events_deadletter; got ${names.join(',')}`);
    assert.ok(names.includes('cost_ledger_daily'), `missing cost_ledger_daily; got ${names.join(',')}`);
    assert.ok(names.includes('model_pricing'), `missing model_pricing; got ${names.join(',')}`);
  } finally {
    cleanup();
  }
});

test('runMigrations seeds model_pricing with Claude rows', () => {
  const { db, cleanup } = tempDb();
  try {
    runMigrations(db);
    const rows = db.prepare(
      `SELECT model_id, input_usd_per_mtok, output_usd_per_mtok FROM model_pricing
       WHERE provider = 'anthropic' ORDER BY model_id`
    ).all() as { model_id: string; input_usd_per_mtok: number; output_usd_per_mtok: number }[];
    const ids = rows.map((r) => r.model_id);
    assert.ok(ids.includes('claude-sonnet-4-6'), `missing claude-sonnet-4-6 pricing; got ${ids.join(',')}`);
    const sonnet = rows.find((r) => r.model_id === 'claude-sonnet-4-6')!;
    assert.equal(typeof sonnet.input_usd_per_mtok, 'number');
    assert.ok(sonnet.input_usd_per_mtok > 0);
    assert.ok(sonnet.output_usd_per_mtok > 0);
  } finally {
    cleanup();
  }
});

test('runMigrations bumps schema_version to 2', () => {
  const { db, cleanup } = tempDb();
  try {
    runMigrations(db);
    const meta = db.prepare('SELECT value FROM db_meta WHERE key = ?').get('schema_version') as { value: string };
    assert.equal(meta.value, '2');
  } finally {
    cleanup();
  }
});
