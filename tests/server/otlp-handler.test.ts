// tests/server/otlp-handler.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDatabase } from '../../src/server/db/connection.ts';
import { runMigrations } from '../../src/server/db/schema.ts';
import * as repo from '../../src/server/db/repository.ts';
import { startServer } from '../../src/server/http/server.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const logsFixture = readFileSync(join(__dirname, '../fixtures/otlp/claude-logs-batch.json'), 'utf8');
const metricsFixture = readFileSync(join(__dirname, '../fixtures/otlp/claude-metrics-batch.json'), 'utf8');

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'mc-otlp-'));
  const dbFile = join(dir, 't.sqlite');
  const uiDir = join(dir, 'ui');
  mkdirSync(uiDir, { recursive: true });
  writeFileSync(join(uiDir, 'index.html'), '<!doctype html>');
  const db = openDatabase(dbFile);
  runMigrations(db);
  return { db, uiDir, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('POST /v1/logs returns 200 and persists known events; deadletters unknown', async () => {
  const { db, uiDir, cleanup } = setup();
  const handle = await startServer({ db, uiDir, port: 0 });
  try {
    const res = await fetch(`http://127.0.0.1:${handle.port}/v1/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: logsFixture,
    });
    assert.equal(res.status, 200);
    const body = await res.json() as { accepted: number; deadlettered: number };
    assert.equal(body.accepted, 2);
    assert.equal(body.deadlettered, 1);

    const events = repo.eventsBySession(db, '01940000-0000-7000-8000-000000000abc');
    assert.equal(events.length, 2);
    const dl = db.prepare('SELECT COUNT(*) as c FROM events_deadletter').get() as { c: number };
    assert.equal(dl.c, 1);
  } finally {
    await handle.close();
    cleanup();
  }
});

test('POST /v1/metrics returns 200 and updates session token totals', async () => {
  const { db, uiDir, cleanup } = setup();
  const handle = await startServer({ db, uiDir, port: 0 });
  try {
    // First create a session via logs so the metric points have a parent session
    await fetch(`http://127.0.0.1:${handle.port}/v1/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: logsFixture,
    });

    const res = await fetch(`http://127.0.0.1:${handle.port}/v1/metrics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: metricsFixture,
    });
    assert.equal(res.status, 200);

    const session = repo.getSession(db, '01940000-0000-7000-8000-000000000abc');
    assert.ok(session);
    assert.equal(session!.totalInputTokens, 120);
    assert.equal(session!.totalOutputTokens, 40);
  } finally {
    await handle.close();
    cleanup();
  }
});

test('POST /v1/logs returns 200 even on malformed JSON (Claude Code does not retry on 2xx)', async () => {
  const { db, uiDir, cleanup } = setup();
  const handle = await startServer({ db, uiDir, port: 0 });
  try {
    const res = await fetch(`http://127.0.0.1:${handle.port}/v1/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'NOT VALID JSON',
    });
    assert.equal(res.status, 200);
    const body = await res.json() as { accepted: number; deadlettered: number };
    assert.equal(body.accepted, 0);
    assert.equal(body.deadlettered, 1);

    const dl = db.prepare('SELECT reason FROM events_deadletter').get() as { reason: string };
    assert.match(dl.reason, /json|parse/i);
  } finally {
    await handle.close();
    cleanup();
  }
});

test('POST /v1/logs rejects content-type other than application/json', async () => {
  const { db, uiDir, cleanup } = setup();
  const handle = await startServer({ db, uiDir, port: 0 });
  try {
    const res = await fetch(`http://127.0.0.1:${handle.port}/v1/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-protobuf' },
      body: Buffer.from([0xde, 0xad, 0xbe, 0xef]),
    });
    // Still 200 (Claude won't retry), but body says rejected
    assert.equal(res.status, 200);
    const body = await res.json() as { accepted: number; deadlettered: number; rejected_reason?: string };
    assert.equal(body.accepted, 0);
    assert.match(body.rejected_reason ?? '', /content[-_]type/i);
  } finally {
    await handle.close();
    cleanup();
  }
});
