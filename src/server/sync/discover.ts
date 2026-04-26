// src/server/sync/discover.ts
import { opendir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { SessionRef } from '../types.ts';

/**
 * Walk `<claudeRoot>/projects/<encoded-cwd>/<sid>.jsonl` and yield refs.
 *
 * Encoded-cwd format: leading "-" for "/", "-" between path components.
 * Example dir name `-Users-vinu-code-demo` decodes to `/Users/vinu/code/demo`.
 */
export async function* discoverClaudeSessions(claudeRoot: string): AsyncGenerator<SessionRef> {
  const projectsDir = join(claudeRoot, 'projects');
  let topDir;
  try {
    topDir = await opendir(projectsDir);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return;
    throw err;
  }

  for await (const entry of topDir) {
    if (!entry.isDirectory()) continue;
    const cwd = decodeCwd(entry.name);
    const projectDir = join(projectsDir, entry.name);
    const projectIter = await opendir(projectDir);
    for await (const file of projectIter) {
      if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
      const path = join(projectDir, file.name);
      const stats = await stat(path);
      yield {
        runtime: 'claude-code',
        sessionId: file.name.replace(/\.jsonl$/, ''),
        path,
        cwd,
        mtimeMs: stats.mtimeMs,
      };
    }
  }
}

function decodeCwd(encoded: string): string {
  // `-Users-vinu-code-demo` → `/Users/vinu/code/demo`
  return '/' + encoded.replace(/^-/, '').split('-').join('/');
}
