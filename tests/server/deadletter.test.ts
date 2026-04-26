// tests/server/deadletter.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/server/db/connection.ts';
import { runMigrations } from '../../src/server/db/schema.ts';
import { writeDeadletter } from '../../src/server/db/deadletter.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'mc-dl-'));
  const db = openDatabase(join(dir, 't.sqlite'));
  runMigrations(db);
  return { db, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('writeDeadletter inserts a row preserving raw payload', () => {
  const { db, cleanup } = setup();
  try {
    writeDeadletter(db, {
      source: 'otlp_logs',
      runtime_namespace: 'unknown.weird',
      reason: 'no_matching_adapter',
      payload: { foo: 'bar', nested: { x: 1 } },
    });
    const rows = db.prepare('SELECT * FROM events_deadletter ORDER BY id').all() as Array<{
      source: string; runtime_namespace: string | null; reason: string; payload_json: string;
    }>;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.source, 'otlp_logs');
    assert.equal(rows[0]!.runtime_namespace, 'unknown.weird');
    assert.equal(rows[0]!.reason, 'no_matching_adapter');
    const payload = JSON.parse(rows[0]!.payload_json);
    assert.deepEqual(payload, { foo: 'bar', nested: { x: 1 } });
  } finally {
    cleanup();
  }
});

test('writeDeadletter handles non-JSON-serialisable payload by stringifying with fallback', () => {
  const { db, cleanup } = setup();
  try {
    const cyclic: any = { a: 1 };
    cyclic.self = cyclic;
    writeDeadletter(db, {
      source: 'otlp_logs',
      runtime_namespace: null,
      reason: 'cyclic_payload',
      payload: cyclic,
    });
    const row = db.prepare('SELECT payload_json FROM events_deadletter').get() as { payload_json: string };
    assert.match(row.payload_json, /\[non-serialisable:/);
  } finally {
    cleanup();
  }
});
