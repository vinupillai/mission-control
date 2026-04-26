// src/server/otlp/parser.ts

export type OtlpAttrValue = {
  stringValue?: string;
  intValue?: string | number;
  doubleValue?: number;
  boolValue?: boolean;
  arrayValue?: { values: OtlpAttrValue[] };
};

export type OtlpAttribute = { key: string; value: OtlpAttrValue };

export type OtlpLogRecordTriple = {
  resourceAttrs: Record<string, unknown>;
  scope: string;
  timeUnixNano: string;
  severityText: string | undefined;
  body: unknown;
  recordAttrs: Record<string, unknown>;
};

export type OtlpMetricPoint = {
  resourceAttrs: Record<string, unknown>;
  scope: string;
  metricName: string;
  timeUnixNano: string;
  value: number;
  pointAttrs: Record<string, unknown>;
};

export function attrsToMap(attrs: OtlpAttribute[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!attrs) return out;
  for (const a of attrs) {
    out[a.key] = unwrap(a.value);
  }
  return out;
}

function unwrap(v: OtlpAttrValue | undefined): unknown {
  if (!v) return undefined;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.intValue !== undefined) return typeof v.intValue === 'string' ? Number(v.intValue) : v.intValue;
  if (v.doubleValue !== undefined) return v.doubleValue;
  if (v.boolValue !== undefined) return v.boolValue;
  if (v.arrayValue?.values) return v.arrayValue.values.map(unwrap);
  return undefined;
}

export function* parseOtlpLogs(payload: unknown): Generator<OtlpLogRecordTriple> {
  const root = payload as { resourceLogs?: Array<{ resource?: { attributes?: OtlpAttribute[] }; scopeLogs?: Array<{ scope?: { name?: string }; logRecords?: Array<{ timeUnixNano?: string; severityText?: string; body?: unknown; attributes?: OtlpAttribute[] }> }> }> };
  if (!root?.resourceLogs) return;

  for (const rl of root.resourceLogs) {
    const resourceAttrs = attrsToMap(rl.resource?.attributes);
    if (!rl.scopeLogs) continue;
    for (const sl of rl.scopeLogs) {
      const scope = sl.scope?.name ?? '';
      if (!sl.logRecords) continue;
      for (const lr of sl.logRecords) {
        if (!lr.timeUnixNano) continue;
        yield {
          resourceAttrs,
          scope,
          timeUnixNano: lr.timeUnixNano,
          severityText: lr.severityText,
          body: lr.body,
          recordAttrs: attrsToMap(lr.attributes),
        };
      }
    }
  }
}

export function* parseOtlpMetrics(payload: unknown): Generator<OtlpMetricPoint> {
  const root = payload as { resourceMetrics?: Array<{ resource?: { attributes?: OtlpAttribute[] }; scopeMetrics?: Array<{ scope?: { name?: string }; metrics?: Array<{ name?: string; sum?: { dataPoints?: Array<{ timeUnixNano?: string; asInt?: string; asDouble?: number; attributes?: OtlpAttribute[] }> }; gauge?: { dataPoints?: Array<{ timeUnixNano?: string; asInt?: string; asDouble?: number; attributes?: OtlpAttribute[] }> }; histogram?: { dataPoints?: Array<{ timeUnixNano?: string; sum?: number; count?: string; attributes?: OtlpAttribute[] }> } }> }> }> };
  if (!root?.resourceMetrics) return;

  for (const rm of root.resourceMetrics) {
    const resourceAttrs = attrsToMap(rm.resource?.attributes);
    if (!rm.scopeMetrics) continue;
    for (const sm of rm.scopeMetrics) {
      const scope = sm.scope?.name ?? '';
      if (!sm.metrics) continue;
      for (const m of sm.metrics) {
        const metricName = m.name ?? '';
        const points = m.sum?.dataPoints ?? m.gauge?.dataPoints ?? m.histogram?.dataPoints ?? [];
        for (const p of points) {
          if (!p.timeUnixNano) continue;
          let value = 0;
          if ('asInt' in p && p.asInt !== undefined) value = Number(p.asInt);
          else if ('asDouble' in p && p.asDouble !== undefined) value = p.asDouble;
          else if ('sum' in p && typeof p.sum === 'number') value = p.sum;
          yield {
            resourceAttrs,
            scope,
            metricName,
            timeUnixNano: p.timeUnixNano,
            value,
            pointAttrs: attrsToMap(p.attributes),
          };
        }
      }
    }
  }
}
