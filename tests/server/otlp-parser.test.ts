// tests/server/otlp-parser.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseOtlpLogs, parseOtlpMetrics, attrsToMap } from '../../src/server/otlp/parser.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const logsFixture = JSON.parse(readFileSync(join(__dirname, '../fixtures/otlp/claude-logs-batch.json'), 'utf8'));
const metricsFixture = JSON.parse(readFileSync(join(__dirname, '../fixtures/otlp/claude-metrics-batch.json'), 'utf8'));

test('parseOtlpLogs yields one triple per logRecord with resource + scope context', () => {
  const records = [...parseOtlpLogs(logsFixture)];
  assert.equal(records.length, 3);
  for (const r of records) {
    assert.equal(r.resourceAttrs['service.name'], 'claude-code');
    assert.equal(r.scope, 'com.anthropic.claude_code');
    assert.ok(typeof r.timeUnixNano === 'string');
    assert.ok(r.recordAttrs['event.name'] !== undefined);
  }
  assert.equal(records[0]!.recordAttrs['event.name'], 'claude_code.user_prompt');
  assert.equal(records[2]!.recordAttrs['event.name'], 'weird.unknown_event');
});

test('parseOtlpMetrics yields one triple per data point', () => {
  const points = [...parseOtlpMetrics(metricsFixture)];
  assert.equal(points.length, 2);
  assert.equal(points[0]!.metricName, 'claude_code.token.usage');
  assert.equal(points[0]!.value, 120);
  assert.equal(points[0]!.pointAttrs['type'], 'input');
  assert.equal(points[1]!.value, 40);
  assert.equal(points[1]!.pointAttrs['type'], 'output');
});

test('parseOtlpLogs tolerates empty resourceLogs / scopeLogs', () => {
  assert.deepEqual([...parseOtlpLogs({})], []);
  assert.deepEqual([...parseOtlpLogs({ resourceLogs: [] })], []);
  assert.deepEqual([...parseOtlpLogs({ resourceLogs: [{ resource: {}, scopeLogs: [] }] })], []);
});

test('attrsToMap flattens OTLP attribute arrays into plain key/value', () => {
  const attrs = [
    { key: 'a', value: { stringValue: 'foo' } },
    { key: 'b', value: { intValue: '42' } },
    { key: 'c', value: { doubleValue: 3.14 } },
    { key: 'd', value: { boolValue: true } },
    { key: 'e', value: { arrayValue: { values: [{ stringValue: 'x' }, { stringValue: 'y' }] } } },
  ];
  const m = attrsToMap(attrs);
  assert.equal(m['a'], 'foo');
  assert.equal(m['b'], 42);
  assert.equal(m['c'], 3.14);
  assert.equal(m['d'], true);
  assert.deepEqual(m['e'], ['x', 'y']);
});
