// tests/server/jsonl.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseClaudeJsonlLines } from '../../src/server/sync/jsonl.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixture = readFileSync(
  join(__dirname, '../fixtures/claude/single-session.jsonl'),
  'utf8'
);

test('parseClaudeJsonlLines yields one normalised event per JSONL line', () => {
  const events = [...parseClaudeJsonlLines(fixture)];
  assert.equal(events.length, 5);
  assert.equal(events[0]!.kind, 'session_start');
  assert.equal(events[0]!.sessionId, '01940000-0000-7000-8000-000000000001');
  assert.equal(events[0]!.runtime, 'claude-code');
});

test('user messages parse as user_msg with text', () => {
  const events = [...parseClaudeJsonlLines(fixture)];
  const userMsgs = events.filter((e) => e.kind === 'user_msg');
  assert.equal(userMsgs.length, 1);
  assert.equal(userMsgs[0]!.text, 'list files');
});

test('assistant messages with tool_use emit assistant_msg + tool_call', () => {
  const events = [...parseClaudeJsonlLines(fixture)];
  const kinds = events.map((e) => e.kind);
  assert.deepEqual(kinds, ['session_start', 'user_msg', 'tool_call', 'tool_result', 'assistant_msg']);
  const tc = events.find((e) => e.kind === 'tool_call')!;
  assert.equal(tc.toolName, 'Bash');
  assert.deepEqual(tc.toolArgs, { command: 'ls -la' });
});

test('assistant usage block aggregates into the assistant_msg event tokens', () => {
  const events = [...parseClaudeJsonlLines(fixture)];
  const last = events[events.length - 1]!;
  assert.equal(last.kind, 'assistant_msg');
  assert.equal(last.tokens?.input, 200);
  assert.equal(last.tokens?.output, 12);
});

test('parseClaudeJsonlLines tolerates blank lines and malformed JSON', () => {
  const input = '\n{"type":"system","sessionId":"s1","timestamp":"2026-04-26T10:00:00Z"}\nNOT JSON\n{"type":"user","sessionId":"s1","timestamp":"2026-04-26T10:00:01Z","message":{"role":"user","content":[{"type":"text","text":"hi"}]}}';
  const events = [...parseClaudeJsonlLines(input)];
  assert.equal(events.length, 2);
});
