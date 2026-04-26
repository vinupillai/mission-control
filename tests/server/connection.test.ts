import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/server/db/connection.ts';

test('openDatabase creates a WAL-mode SQLite handle at the given path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-conn-'));
  try {
    const db = openDatabase(join(dir, 'test.sqlite'));
    const journalMode = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    assert.equal(journalMode.journal_mode, 'wal');
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('openDatabase auto-creates parent directory if missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-conn-'));
  try {
    const path = join(dir, 'nested', 'deeper', 'test.sqlite');
    const db = openDatabase(path);
    db.close();
    // No throw → success
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
