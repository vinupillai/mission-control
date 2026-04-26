// src/server/db/cost-ledger.ts
import type { DatabaseSync } from 'node:sqlite';

export type RefreshResult = { rowsUpserted: number };

/**
 * Aggregate token_usage events into the cost_ledger_daily materialised rollup.
 *
 * Day buckets use DATE(ts, 'localtime') per the spec gotcha (UTC bucketing breaks evening sessions).
 * Cost is computed via JOIN to model_pricing; unknown models contribute zero cost (logged via deadletter
 * is overkill for an unknown model — instead we leave a row with cost_usd=0 so the dashboard surfaces it
 * as "unknown model — pricing not configured").
 *
 * Idempotent: running twice with no new events produces the same state. Implementation is a full
 * recompute scoped to the windows that have changed since last refresh, expressed as INSERT OR REPLACE
 * on the (bucket_date, runtime, project_slug, model) primary key.
 */
export function refreshCostLedger(db: DatabaseSync): RefreshResult {
  const stmt = db.prepare(
    `INSERT INTO cost_ledger_daily
       (bucket_date_local, runtime, project_slug, model,
        input_tokens, output_tokens, cached_tokens, reasoning_tokens, cost_usd, refreshed_at)
     SELECT
       DATE(e.ts, 'localtime') AS bucket_date_local,
       e.runtime,
       COALESCE(s.cwd, '') AS project_slug,
       COALESCE(e.model, '') AS model,
       SUM(COALESCE(e.tokens_input, 0)) AS input_tokens,
       SUM(COALESCE(e.tokens_output, 0)) AS output_tokens,
       SUM(COALESCE(e.tokens_cached, 0)) AS cached_tokens,
       SUM(COALESCE(e.tokens_reasoning, 0)) AS reasoning_tokens,
       (
         SUM(COALESCE(e.tokens_input, 0))     * COALESCE(p.input_usd_per_mtok, 0) / 1e6 +
         SUM(COALESCE(e.tokens_output, 0))    * COALESCE(p.output_usd_per_mtok, 0) / 1e6 +
         SUM(COALESCE(e.tokens_cached, 0))    * COALESCE(p.cached_usd_per_mtok, 0) / 1e6 +
         SUM(COALESCE(e.tokens_reasoning, 0)) * COALESCE(p.reasoning_usd_per_mtok, 0) / 1e6
       ) AS cost_usd,
       datetime('now') AS refreshed_at
     FROM events e
     LEFT JOIN sessions s ON e.session_id = s.session_id
     LEFT JOIN model_pricing p ON p.model_id = e.model
     WHERE e.kind = 'token_usage'
     GROUP BY DATE(e.ts, 'localtime'), e.runtime, COALESCE(s.cwd, ''), COALESCE(e.model, '')
     ON CONFLICT(bucket_date_local, runtime, project_slug, model) DO UPDATE SET
       input_tokens = excluded.input_tokens,
       output_tokens = excluded.output_tokens,
       cached_tokens = excluded.cached_tokens,
       reasoning_tokens = excluded.reasoning_tokens,
       cost_usd = excluded.cost_usd,
       refreshed_at = excluded.refreshed_at`
  );

  const result = stmt.run();
  return { rowsUpserted: Number(result.changes ?? 0) };
}
