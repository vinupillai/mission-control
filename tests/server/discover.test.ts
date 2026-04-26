// tests/server/discover.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverClaudeSessions } from '../../src/server/sync/discover.ts';

test('discoverClaudeSessions yields one ref per *.jsonl file under projects/', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mc-disc-'));
  try {
    const proj = join(root, 'projects', '-Users-vinu-code-demo');
    mkdirSync(proj, { recursive: true });
    writeFileSync(
      join(proj, 'sess-a.jsonl'),
      '{"type":"system","sessionId":"sess-a","timestamp":"2026-04-26T10:00:00Z"}\n'
    );
    writeFileSync(
      join(proj, 'sess-b.jsonl'),
      '{"type":"system","sessionId":"sess-b","timestamp":"2026-04-26T11:00:00Z"}\n'
    );
    writeFileSync(join(proj, 'README.md'), 'ignored');

    const refs = [];
    for await (const ref of discoverClaudeSessions(root)) refs.push(ref);
    refs.sort((a, b) => a.sessionId.localeCompare(b.sessionId));

    assert.equal(refs.length, 2);
    assert.equal(refs[0]!.sessionId, 'sess-a');
    assert.equal(refs[0]!.runtime, 'claude-code');
    assert.equal(refs[0]!.cwd, '/Users/vinu/code/demo');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('discoverClaudeSessions returns immediately when projects/ is missing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mc-disc-empty-'));
  try {
    const refs = [];
    for await (const ref of discoverClaudeSessions(root)) refs.push(ref);
    assert.equal(refs.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
