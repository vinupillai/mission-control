// tests/server/server.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/server/db/connection.ts';
import { runMigrations } from '../../src/server/db/schema.ts';
import { startServer } from '../../src/server/http/server.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'mc-srv-'));
  const dbFile = join(dir, 't.sqlite');
  const uiDir = join(dir, 'ui');
  mkdirSync(uiDir, { recursive: true });
  writeFileSync(join(uiDir, 'index.html'), '<!doctype html><title>Mission Control</title>');
  writeFileSync(join(uiDir, 'style.css'), 'body { background: black; }');
  const db = openDatabase(dbFile);
  runMigrations(db);
  return { dir, db, uiDir, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('startServer responds 200 to /api/sessions with JSON body', async () => {
  const { db, uiDir, cleanup } = setup();
  const handle = await startServer({ db, uiDir, port: 0 });
  try {
    const res = await fetch(`http://127.0.0.1:${handle.port}/api/sessions`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
    const body = await res.json() as { sessions: unknown[] };
    assert.deepEqual(body.sessions, []);
  } finally {
    await handle.close();
    cleanup();
  }
});

test('startServer serves index.html for unknown paths (SPA fallback)', async () => {
  const { db, uiDir, cleanup } = setup();
  const handle = await startServer({ db, uiDir, port: 0 });
  try {
    const res = await fetch(`http://127.0.0.1:${handle.port}/`);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.match(body, /Mission Control/);
  } finally {
    await handle.close();
    cleanup();
  }
});

test('startServer serves static asset by exact path', async () => {
  const { db, uiDir, cleanup } = setup();
  const handle = await startServer({ db, uiDir, port: 0 });
  try {
    const res = await fetch(`http://127.0.0.1:${handle.port}/style.css`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/css/);
  } finally {
    await handle.close();
    cleanup();
  }
});

test('startServer returns 404 JSON for unknown /api routes', async () => {
  const { db, uiDir, cleanup } = setup();
  const handle = await startServer({ db, uiDir, port: 0 });
  try {
    const res = await fetch(`http://127.0.0.1:${handle.port}/api/nope`);
    assert.equal(res.status, 404);
    const body = await res.json() as { error: string };
    assert.equal(body.error, 'not_found');
  } finally {
    await handle.close();
    cleanup();
  }
});
