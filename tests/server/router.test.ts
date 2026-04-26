import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRouter } from '../../src/server/http/router.ts';

test('createRouter matches static paths', () => {
  const r = createRouter();
  r.get('/api/sessions', () => 'list');
  const match = r.match('GET', '/api/sessions');
  assert.ok(match);
  assert.equal(match!.handler({}), 'list');
  assert.deepEqual(match!.params, {});
});

test('createRouter extracts named params', () => {
  const r = createRouter();
  r.get('/api/sessions/:id', (params) => `session ${params.id}`);
  const match = r.match('GET', '/api/sessions/abc-123');
  assert.ok(match);
  assert.deepEqual(match!.params, { id: 'abc-123' });
  assert.equal(match!.handler({ id: 'abc-123' }), 'session abc-123');
});

test('createRouter handles multiple params', () => {
  const r = createRouter();
  r.get('/api/sessions/:id/events', (params) => params);
  const match = r.match('GET', '/api/sessions/abc/events');
  assert.deepEqual(match!.params, { id: 'abc' });
});

test('createRouter returns null on no match', () => {
  const r = createRouter();
  r.get('/api/sessions', () => 'x');
  assert.equal(r.match('GET', '/missing'), null);
  assert.equal(r.match('POST', '/api/sessions'), null);
});
