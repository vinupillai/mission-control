// src/server/main.ts
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { openDatabase } from './db/connection.ts';
import { refreshCostLedger } from './db/cost-ledger.ts';
import { runMigrations } from './db/schema.ts';
import { startServer } from './http/server.ts';
import { syncClaudeOnce } from './sync/runner.ts';
import { startSyncLoop } from './sync/scheduler.ts';

const PORT = Number(process.env.MC_PORT ?? 8765);
const HOST = process.env.MC_HOST ?? '127.0.0.1';
const SYNC_INTERVAL_MS = Number(process.env.MC_SYNC_INTERVAL_MS ?? 120_000);
const COST_LEDGER_INTERVAL_MS = Number(process.env.MC_COST_LEDGER_INTERVAL_MS ?? 600_000); // 10 min
const DB_PATH = process.env.MC_DB_PATH ?? join(homedir(), '.mission-control', 'db.sqlite');
const CLAUDE_ROOT = process.env.MC_CLAUDE_ROOT ?? join(homedir(), '.claude');

function resolveUiDir(): string {
  if (process.env.MC_UI_DIR) return resolve(process.env.MC_UI_DIR);
  // dist/server/main.js → dist/ui/
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '..', 'ui');
}

async function bootstrap(): Promise<void> {
  const db = openDatabase(DB_PATH);
  runMigrations(db);

  const uiDir = resolveUiDir();
  const handle = await startServer({ db, uiDir, port: PORT, host: HOST });
  console.log(`[mission-control] listening on http://${HOST}:${handle.port}`);
  console.log(`[mission-control] db: ${DB_PATH}`);
  console.log(`[mission-control] ui: ${uiDir}`);

  const stopLoop = startSyncLoop(async () => {
    const result = await syncClaudeOnce(db, CLAUDE_ROOT);
    if (result.eventsInserted > 0) {
      console.log(`[sync] inserted ${result.eventsInserted} events from ${result.filesScanned} files`);
    }
  }, SYNC_INTERVAL_MS);

  const stopCostLedger = startSyncLoop(async () => {
    const result = refreshCostLedger(db);
    if (result.rowsUpserted > 0) {
      console.log(`[cost-ledger] refreshed ${result.rowsUpserted} rows`);
    }
  }, COST_LEDGER_INTERVAL_MS);

  const shutdown = async (): Promise<void> => {
    stopLoop();
    stopCostLedger();
    await handle.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => { void shutdown(); });
  process.on('SIGTERM', () => { void shutdown(); });
}

void bootstrap().catch((err) => {
  console.error('[mission-control] bootstrap failed:', err);
  process.exit(1);
});
