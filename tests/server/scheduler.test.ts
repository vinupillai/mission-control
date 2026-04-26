import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { startSyncLoop } from '../../src/server/sync/scheduler.ts';

test('startSyncLoop runs the worker once immediately and on interval', async () => {
  let calls = 0;
  const stop = startSyncLoop(async () => { calls += 1; }, 100);
  await wait(10);
  assert.equal(calls, 1, 'expected immediate first run');
  await wait(150);
  assert.ok(calls >= 2, `expected at least 2 calls, got ${calls}`);
  stop();
});

test('startSyncLoop is single-flight — does not overlap', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const stop = startSyncLoop(async () => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await wait(80);
    inFlight -= 1;
  }, 20);
  await wait(300);
  stop();
  await wait(100);
  assert.equal(maxInFlight, 1, 'sync runs must not overlap');
});

test('startSyncLoop swallows worker errors and continues', async () => {
  let calls = 0;
  const stop = startSyncLoop(async () => { calls += 1; throw new Error('boom'); }, 50);
  await wait(180);
  stop();
  assert.ok(calls >= 2, 'subsequent calls should still happen after errors');
});
