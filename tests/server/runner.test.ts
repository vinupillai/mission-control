import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/server/db/connection.ts';
import { runMigrations } from '../../src/server/db/schema.ts';
import * as repo from '../../src/server/db/repository.ts';
import { syncClaudeOnce } from '../../src/server/sync/runner.ts';

const FIXTURE_LINES = [
  '{"type":"system","sessionId":"01940000-0000-7000-8000-000000000001","cwd":"/Users/vinu/code/demo","model":"claude-sonnet-4-6","timestamp":"2026-04-26T10:00:00.000Z"}',
  '{"type":"user","sessionId":"01940000-0000-7000-8000-000000000001","timestamp":"2026-04-26T10:00:01.000Z","message":{"role":"user","content":[{"type":"text","text":"hi"}]}}',
  '{"type":"assistant","sessionId":"01940000-0000-7000-8000-000000000001","timestamp":"2026-04-26T10:00:02.000Z","message":{"role":"assistant","content":[{"type":"text","text":"hello"}],"usage":{"input_tokens":12,"output_tokens":3}}}',
];

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'mc-run-'));
  const claudeRoot = join(root, 'claude');
  const projectDir = join(claudeRoot, 'projects', '-Users-vinu-code-demo');
  mkdirSync(projectDir, { recursive: true });
  const sessionPath = join(projectDir, '01940000-0000-7000-8000-000000000001.jsonl');
  const db = openDatabase(join(root, 'db.sqlite'));
  runMigrations(db);
  return { root, claudeRoot, sessionPath, db, cleanup: () => { db.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('syncClaudeOnce parses a fresh JSONL and inserts session + events', async () => {
  const { claudeRoot, sessionPath, db, cleanup } = setup();
  try {
    writeFileSync(sessionPath, FIXTURE_LINES.join('\n') + '\n');
    const result = await syncClaudeOnce(db, claudeRoot);
    assert.equal(result.eventsInserted, 3);

    const sessions = repo.listSessions(db);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0]!.totalInputTokens, 12);
    assert.equal(sessions[0]!.totalOutputTokens, 3);

    const events = repo.eventsBySession(db, '01940000-0000-7000-8000-000000000001');
    assert.equal(events.length, 3);
  } finally {
    cleanup();
  }
});

test('syncClaudeOnce advances watermark and skips already-seen content on second run', async () => {
  const { claudeRoot, sessionPath, db, cleanup } = setup();
  try {
    writeFileSync(sessionPath, FIXTURE_LINES.join('\n') + '\n');
    await syncClaudeOnce(db, claudeRoot);
    const second = await syncClaudeOnce(db, claudeRoot);
    assert.equal(second.eventsInserted, 0);
  } finally {
    cleanup();
  }
});

test('syncClaudeOnce picks up lines appended after the watermark', async () => {
  const { claudeRoot, sessionPath, db, cleanup } = setup();
  try {
    writeFileSync(sessionPath, FIXTURE_LINES[0] + '\n');
    const first = await syncClaudeOnce(db, claudeRoot);
    assert.equal(first.eventsInserted, 1);

    appendFileSync(sessionPath, FIXTURE_LINES[1] + '\n' + FIXTURE_LINES[2] + '\n');
    const second = await syncClaudeOnce(db, claudeRoot);
    assert.equal(second.eventsInserted, 2);

    const events = repo.eventsBySession(db, '01940000-0000-7000-8000-000000000001');
    assert.equal(events.length, 3);
  } finally {
    cleanup();
  }
});

test('syncClaudeOnce derives tool_calls from tool_use/tool_result events', async () => {
  const { claudeRoot, sessionPath, db, cleanup } = setup();
  try {
    const sid = '01940000-0000-7000-8000-000000000099';
    const lines = [
      `{"type":"system","sessionId":"${sid}","cwd":"/Users/vinu/code/demo","model":"claude-sonnet-4-6","timestamp":"2026-04-26T10:00:00.000Z"}`,
      `{"type":"assistant","sessionId":"${sid}","timestamp":"2026-04-26T10:00:01.000Z","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_01","name":"Read","input":{"path":"/x"}}],"usage":{"input_tokens":10,"output_tokens":5}}}`,
      `{"type":"user","sessionId":"${sid}","timestamp":"2026-04-26T10:00:02.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_01","content":"file contents"}]}}`,
    ].join('\n') + '\n';
    writeFileSync(sessionPath.replace('000000000001', '000000000099'), lines);

    await syncClaudeOnce(db, claudeRoot);
    const calls = repo.toolCallsBySession(db, sid);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.toolName, 'Read');
    assert.equal(calls[0]!.status, 'completed');
    assert.notEqual(calls[0]!.completedAt, null);
  } finally {
    cleanup();
  }
});
