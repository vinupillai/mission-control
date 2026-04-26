// src/server/otlp/router.ts
//
// OTLP namespace router. Walks parsed log triples / metric points, dispatches
// each row to the adapter whose namespace matches, and aggregates the resulting
// NormalizedEvents. Per-row try/except: a single poisoned row drops itself to
// the deadletter list rather than poisoning the whole batch.
//
// The router is pure — it returns a list of deadletter records but does not
// persist them. The OTLP HTTP handler (Task 1.1.6) is responsible for I/O.
//
// Phase 1.1 ships with a single adapter (claude-code). Phase 2 will register
// additional adapters (codex, gemini) here. The Record<string, typeof
// claudeCodeAdapter> type literal will need to widen to a shared interface
// when the second adapter lands — captured for Phase 2.
import type { NormalizedEvent } from '../types.ts';
import { parseOtlpLogs, parseOtlpMetrics } from './parser.ts';
import type { OtlpLogRecordTriple, OtlpMetricPoint } from './parser.ts';
import { claudeCodeAdapter } from '../runtimes/claude-code/adapter.ts';

type DeadletterRecord = {
  source: 'otlp_logs' | 'otlp_metrics';
  runtime_namespace: string | null;
  reason: string;
  payload: unknown;
};

export type RouteResult = {
  events: NormalizedEvent[];
  deadletters: DeadletterRecord[];
};

const ADAPTERS_BY_NAMESPACE: Record<string, typeof claudeCodeAdapter> = {
  [claudeCodeAdapter.otlpNamespace]: claudeCodeAdapter,
};

function namespaceFromEventName(eventName: unknown): string | null {
  if (typeof eventName !== 'string') return null;
  const idx = eventName.indexOf('.');
  return idx > 0 ? eventName.slice(0, idx) : null;
}

function namespaceFromMetricName(metricName: string): string | null {
  const idx = metricName.indexOf('.');
  return idx > 0 ? metricName.slice(0, idx) : null;
}

export function routeOtlpLogsBatch(payload: unknown): RouteResult {
  const events: NormalizedEvent[] = [];
  const deadletters: DeadletterRecord[] = [];

  for (const triple of parseOtlpLogs(payload)) {
    try {
      // Validate timestamp early so per-row failures land in deadletter, not
      // deeper inside adapter code. BigInt() throws SyntaxError on invalid
      // input — re-throw with a friendlier reason string.
      try {
        BigInt(triple.timeUnixNano);
      } catch {
        throw new Error('invalid timestamp');
      }

      const ns = namespaceFromEventName(triple.recordAttrs['event.name']);
      if (!ns) {
        deadletters.push({
          source: 'otlp_logs',
          runtime_namespace: null,
          reason: 'missing_event_name',
          payload: triple,
        });
        continue;
      }

      const adapter = ADAPTERS_BY_NAMESPACE[ns];
      if (!adapter) {
        // No adapter recognises this namespace — semantically this is an
        // unknown event from our perspective. Deadletter for inspection.
        deadletters.push({
          source: 'otlp_logs',
          runtime_namespace: ns,
          reason: 'unknown_event_name',
          payload: triple,
        });
        continue;
      }

      const evs = adapter.routeOtlpLog(triple);
      if (evs.length === 0) {
        deadletters.push({
          source: 'otlp_logs',
          runtime_namespace: ns,
          reason: 'unknown_event_name',
          payload: triple,
        });
        continue;
      }
      events.push(...evs);
    } catch (err) {
      deadletters.push({
        source: 'otlp_logs',
        runtime_namespace: namespaceFromEventName((triple as OtlpLogRecordTriple).recordAttrs?.['event.name']),
        reason: (err as Error).message ?? 'parse_error',
        payload: triple,
      });
    }
  }

  return { events, deadletters };
}

export function routeOtlpMetricsBatch(payload: unknown): RouteResult {
  const events: NormalizedEvent[] = [];
  const deadletters: DeadletterRecord[] = [];

  for (const point of parseOtlpMetrics(payload)) {
    try {
      try {
        BigInt(point.timeUnixNano);
      } catch {
        throw new Error('invalid timestamp');
      }

      const ns = namespaceFromMetricName(point.metricName);
      if (!ns) {
        deadletters.push({
          source: 'otlp_metrics',
          runtime_namespace: null,
          reason: 'missing_metric_namespace',
          payload: point,
        });
        continue;
      }

      const adapter = ADAPTERS_BY_NAMESPACE[ns];
      if (!adapter) {
        deadletters.push({
          source: 'otlp_metrics',
          runtime_namespace: ns,
          reason: 'unknown_metric_name',
          payload: point,
        });
        continue;
      }

      const evs = adapter.routeOtlpMetric(point);
      if (evs.length === 0) {
        deadletters.push({
          source: 'otlp_metrics',
          runtime_namespace: ns,
          reason: 'unknown_metric_name',
          payload: point,
        });
        continue;
      }
      events.push(...evs);
    } catch (err) {
      deadletters.push({
        source: 'otlp_metrics',
        runtime_namespace: namespaceFromMetricName((point as OtlpMetricPoint).metricName ?? ''),
        reason: (err as Error).message ?? 'parse_error',
        payload: point,
      });
    }
  }

  return { events, deadletters };
}
