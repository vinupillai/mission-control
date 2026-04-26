// tests/server/cost-ledger.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/server/db/connection.ts';
import { runMigrations } from '../../src/server/db/schema.ts';
import * as repo from '../../src/server/db/repository.ts';
import { refreshCostLedger } from '../../src/server/db/cost-ledger.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'mc-ledger-'));
  const db = openDatabase(join(dir, 't.sqlite'));
  runMigrations(db);
  return { db, cleanup: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('refreshCostLedger aggregates events into daily buckets per runtime/model', () => {
  const { db, cleanup } = setup();
  try {
    repo.upsertSessionFromEvent(
      db,
      { kind: 'session_start', ts: '2026-04-26T10:00:00Z', sessionId: 's1', runtime: 'claude-code', model: 'claude-sonnet-4-6', raw: {} },
      '/Users/vinu/code/demo'
    );
    repo.insertEvent(db, {
      kind: 'token_usage', ts: '2026-04-26T10:00:01Z', sessionId: 's1', runtime: 'claude-code',
      model: 'claude-sonnet-4-6', tokens: { input: 1_000_000, output: 200_000, cached: 100_000 }, raw: {},
    });

    const result = refreshCostLedger(db);
    assert.equal(result.rowsUpserted, 1);

    const ledger = db.prepare(
      `SELECT bucket_date_local, runtime, model, input_tokens, output_tokens, cached_tokens, cost_usd
       FROM cost_ledger_daily`
    ).all() as Array<{
      bucket_date_local: string; runtime: string; model: string;
      input_tokens: number; output_tokens: number; cached_tokens: number; cost_usd: number;
    }>;
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0]!.input_tokens, 1_000_000);
    assert.equal(ledger[0]!.output_tokens, 200_000);
    // Sonnet pricing: 3/M input, 15/M output, 0.30/M cached
    // Expected: 1.0 * 3 + 0.2 * 15 + 0.1 * 0.30 = 3 + 3 + 0.03 = 6.03
    assert.ok(Math.abs(ledger[0]!.cost_usd - 6.03) < 0.001, `expected ~6.03 got ${ledger[0]!.cost_usd}`);
  } finally {
    cleanup();
  }
});

test('refreshCostLedger is idempotent (running twice produces same result)', () => {
  const { db, cleanup } = setup();
  try {
    repo.upsertSessionFromEvent(
      db,
      { kind: 'session_start', ts: '2026-04-26T10:00:00Z', sessionId: 's1', runtime: 'claude-code', model: 'claude-sonnet-4-6', raw: {} },
      '/tmp'
    );
    repo.insertEvent(db, {
      kind: 'token_usage', ts: '2026-04-26T10:00:01Z', sessionId: 's1', runtime: 'claude-code',
      model: 'claude-sonnet-4-6', tokens: { input: 1000 }, raw: {},
    });

    refreshCostLedger(db);
    const before = db.prepare('SELECT input_tokens, cost_usd FROM cost_ledger_daily').get() as { input_tokens: number; cost_usd: number };

    refreshCostLedger(db);
    const after = db.prepare('SELECT input_tokens, cost_usd FROM cost_ledger_daily').get() as { input_tokens: number; cost_usd: number };

    assert.equal(after.input_tokens, before.input_tokens);
    assert.equal(after.cost_usd, before.cost_usd);
  } finally {
    cleanup();
  }
});

test('refreshCostLedger uses local-time day buckets (not UTC)', () => {
  const { db, cleanup } = setup();
  try {
    repo.upsertSessionFromEvent(
      db,
      { kind: 'session_start', ts: '2026-04-26T01:00:00Z', sessionId: 's1', runtime: 'claude-code', model: 'claude-sonnet-4-6', raw: {} },
      '/tmp'
    );
    repo.insertEvent(db, {
      kind: 'token_usage', ts: '2026-04-26T01:00:00Z', sessionId: 's1', runtime: 'claude-code',
      model: 'claude-sonnet-4-6', tokens: { input: 100 }, raw: {},
    });

    refreshCostLedger(db);
    const expectedDate = db.prepare("SELECT DATE('2026-04-26T01:00:00Z', 'localtime') AS d").get() as { d: string };
    const row = db.prepare('SELECT bucket_date_local FROM cost_ledger_daily').get() as { bucket_date_local: string };
    assert.equal(row.bucket_date_local, expectedDate.d);
  } finally {
    cleanup();
  }
});

test('refreshCostLedger handles unknown model with zero cost (no crash)', () => {
  const { db, cleanup } = setup();
  try {
    repo.upsertSessionFromEvent(
      db,
      { kind: 'session_start', ts: '2026-04-26T10:00:00Z', sessionId: 's1', runtime: 'claude-code', model: 'mystery-model', raw: {} },
      '/tmp'
    );
    repo.insertEvent(db, {
      kind: 'token_usage', ts: '2026-04-26T10:00:01Z', sessionId: 's1', runtime: 'claude-code',
      model: 'mystery-model', tokens: { input: 1000 }, raw: {},
    });

    refreshCostLedger(db);
    const row = db.prepare('SELECT cost_usd, model FROM cost_ledger_daily').get() as { cost_usd: number; model: string };
    assert.equal(row.cost_usd, 0);
    assert.equal(row.model, 'mystery-model');
  } finally {
    cleanup();
  }
});
