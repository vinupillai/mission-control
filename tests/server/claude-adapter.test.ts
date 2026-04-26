// tests/server/claude-adapter.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { claudeCodeAdapter } from '../../src/server/runtimes/claude-code/adapter.ts';
import { parseOtlpLogs, parseOtlpMetrics } from '../../src/server/otlp/parser.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const logsFixture = JSON.parse(readFileSync(join(__dirname, '../fixtures/otlp/claude-logs-batch.json'), 'utf8'));
const metricsFixture = JSON.parse(readFileSync(join(__dirname, '../fixtures/otlp/claude-metrics-batch.json'), 'utf8'));

test('claudeCodeAdapter.id is "claude-code" with namespace "claude_code"', () => {
  assert.equal(claudeCodeAdapter.id, 'claude-code');
  assert.equal(claudeCodeAdapter.otlpNamespace, 'claude_code');
});

test('routeOtlp maps known claude_code.user_prompt log to user_msg event', () => {
  const triples = [...parseOtlpLogs(logsFixture)];
  const userPrompt = triples[0]!;
  const evs = claudeCodeAdapter.routeOtlpLog(userPrompt);
  assert.equal(evs.length, 1);
  assert.equal(evs[0]!.kind, 'user_msg');
  assert.equal(evs[0]!.runtime, 'claude-code');
  assert.equal(evs[0]!.sessionId, '01940000-0000-7000-8000-000000000abc');
  assert.equal(evs[0]!.model, 'claude-sonnet-4-6');
});

test('routeOtlp maps known claude_code.tool_call log to tool_call event', () => {
  const triples = [...parseOtlpLogs(logsFixture)];
  const toolCall = triples[1]!;
  const evs = claudeCodeAdapter.routeOtlpLog(toolCall);
  assert.equal(evs.length, 1);
  assert.equal(evs[0]!.kind, 'tool_call');
  assert.equal(evs[0]!.toolName, 'Bash');
});

test('routeOtlp returns empty array for unknown event names (caller will deadletter)', () => {
  const triples = [...parseOtlpLogs(logsFixture)];
  const unknown = triples[2]!;
  const evs = claudeCodeAdapter.routeOtlpLog(unknown);
  assert.equal(evs.length, 0);
});

test('routeOtlpMetric maps claude_code.token.usage data points to token_usage events', () => {
  const points = [...parseOtlpMetrics(metricsFixture)];
  const allEvents = points.flatMap((p) => claudeCodeAdapter.routeOtlpMetric(p));
  assert.equal(allEvents.length, 2);
  for (const ev of allEvents) {
    assert.equal(ev.kind, 'token_usage');
    assert.equal(ev.runtime, 'claude-code');
    assert.equal(ev.sessionId, '01940000-0000-7000-8000-000000000abc');
    assert.equal(ev.model, 'claude-sonnet-4-6');
  }
  const inputEv = allEvents.find((e) => e.tokens?.input !== undefined);
  const outputEv = allEvents.find((e) => e.tokens?.output !== undefined);
  assert.equal(inputEv!.tokens!.input, 120);
  assert.equal(outputEv!.tokens!.output, 40);
});
