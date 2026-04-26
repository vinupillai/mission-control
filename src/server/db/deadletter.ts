// src/server/db/deadletter.ts
import type { DatabaseSync } from 'node:sqlite';

type DeadletterSource = 'otlp_logs' | 'otlp_metrics' | 'jsonl_sync' | 'stream_parser';

export type DeadletterEntry = {
  source: DeadletterSource;
  runtime_namespace: string | null;
  reason: string;
  payload: unknown;
};

export function writeDeadletter(db: DatabaseSync, entry: DeadletterEntry): void {
  let payloadJson: string;
  try {
    const stringified = JSON.stringify(entry.payload);
    payloadJson = stringified === undefined ? '"[non-serialisable: undefined]"' : stringified;
  } catch (err) {
    payloadJson = JSON.stringify(`[non-serialisable: ${(err as Error).message ?? 'unknown'}]`);
  }

  db.prepare(
    `INSERT INTO events_deadletter (source, runtime_namespace, reason, payload_json)
     VALUES (?, ?, ?, ?)`
  ).run(entry.source, entry.runtime_namespace, entry.reason, payloadJson);
}
