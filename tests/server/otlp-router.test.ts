// tests/server/otlp-router.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { routeOtlpLogsBatch, routeOtlpMetricsBatch } from '../../src/server/otlp/router.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const logsFixture = JSON.parse(readFileSync(join(__dirname, '../fixtures/otlp/claude-logs-batch.json'), 'utf8'));
const metricsFixture = JSON.parse(readFileSync(join(__dirname, '../fixtures/otlp/claude-metrics-batch.json'), 'utf8'));

test('routeOtlpLogsBatch routes claude_code.* records to events; unknown -> deadletter list', () => {
  const result = routeOtlpLogsBatch(logsFixture);
  // 2 known events (user_prompt, tool_call), 1 unknown -> deadletter
  assert.equal(result.events.length, 2);
  assert.equal(result.deadletters.length, 1);
  assert.equal(result.deadletters[0]!.reason, 'unknown_event_name');
  assert.equal(result.deadletters[0]!.runtime_namespace, 'weird');
});

test('routeOtlpMetricsBatch routes claude_code.token.usage points to token_usage events', () => {
  const result = routeOtlpMetricsBatch(metricsFixture);
  assert.equal(result.events.length, 2);
  assert.equal(result.deadletters.length, 0);
});

test('routeOtlpLogsBatch isolates per-row failures (poisoned row does not block siblings)', () => {
  const poisoned = {
    resourceLogs: [
      {
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'claude-code' } }] },
        scopeLogs: [
          {
            scope: { name: 'com.anthropic.claude_code' },
            logRecords: [
              { timeUnixNano: 'NOT_A_NUMBER', attributes: [{ key: 'event.name', value: { stringValue: 'claude_code.user_prompt' } }, { key: 'session.id', value: { stringValue: 'sess1' } }] },
              { timeUnixNano: '1745667600000000000', attributes: [{ key: 'event.name', value: { stringValue: 'claude_code.user_prompt' } }, { key: 'session.id', value: { stringValue: 'sess2' } }] }
            ]
          }
        ]
      }
    ]
  };
  const result = routeOtlpLogsBatch(poisoned);
  // poisoned timestamp drops to deadletter; sibling still routes
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0]!.sessionId, 'sess2');
  assert.equal(result.deadletters.length, 1);
  assert.match(result.deadletters[0]!.reason, /timestamp/i);
});

test('routeOtlpLogsBatch returns empty result for empty payload', () => {
  const result = routeOtlpLogsBatch({});
  assert.equal(result.events.length, 0);
  assert.equal(result.deadletters.length, 0);
});
