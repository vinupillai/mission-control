import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, AlertCircle, ArrowRight } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { LoadingRow } from '@/components/widgets/charter/loading-states';
import { StatBox } from '@/components/widgets/StatBox';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import { DrillSheet, type DrillSection } from '@/components/widgets/charter/DrillSheet';
import {
  usePatternsIntelligence,
  useUsage,
  useByTool,
  useHarnessSubagents,
  useHarnessCharter,
} from '@/hooks/useApi';
import { formatCount, formatCost, formatPercentRaw, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { CharterPrimitive, PatternKind } from '@/lib/api';

/**
 * Anomaly board — top-N escalation queue. Two source families:
 *
 *  1. Pattern detector recent fires — `usePatternsIntelligence()` already
 *     exposes cache_bust / stuck_loop / skill_emergence groups with case
 *     evidence. Each pattern collapses into one anomaly row carrying its
 *     latest detection timestamp + confidence.
 *
 *  2. Threshold breaches computed inline:
 *       cost-day spike     · daily cost > 2× trailing 7d avg
 *       error-spike day    · daily error rate > 2× trailing 7d avg (proxy
 *                            via daily session count vs error count is not
 *                            in usage; fall back to top-tool error blow-up)
 *       latency outlier    · tool with avg_ms > p95 of all tools' avg_ms
 *       sub-agent ROI miss · child with token-budget ratio < 7×
 *                            (proxy: child duration > 8 min and status='ok')
 *
 * Cap at 8 rows. Empty-state copy keeps reassuring tone consistent with the
 * narrative banner.
 *
 * Row click opens a DrillSheet (in-place detail) instead of switching tabs.
 * Defect-2 fix: tab teleportation killed user context — drill-on-click now
 * keeps the user where they were and offers an explicit "Open X tab" link
 * inside the sheet for cases where they really do want to switch surface.
 */

type Severity = 'warn' | 'alert';

type Anomaly = {
  id: string;
  /** Pattern ID when this anomaly originated from the detector — used to
   *  match against `CharterPrimitive.patterns[]` for one-click Apply. */
  patternId: string | null;
  severity: Severity;
  headline: string;
  source: string;
  /** Stand-alone "what the data shows" line — drives the drill detail. */
  detail: string;
  /** Plain-English "why this matters" — phrased by severity. */
  why: string;
  ts: string | null;            // ISO; null when threshold-derived without ts
  /** Specific item this anomaly focuses on. When set, the drill footer
   *  routes to its detail page (tool / pattern). When null, the drill
   *  has no jump-out — list/aggregate anomalies rely on the back banner. */
  drillTo: { label: string; to: string } | null;
};

const PATTERN_KIND_LABEL: Record<PatternKind, string> = {
  cache_bust:        'cache_bust',
  stuck_loop:        'stuck_loop',
  skill_emergence:   'skill_emergence',
  instruction_decay: 'instruction_decay',
};

export function AnomalyBoard({
  onApply,
  initialSelectedId,
}: {
  onApply?: (primitive: CharterPrimitive) => void;
  /** When set on mount (e.g. via ?restore= return-context), auto-open the
   *  matching anomaly's drill sheet so the user resumes where they left off. */
  initialSelectedId?: string | null;
}) {
  const { data: patterns,  isLoading: l1 } = usePatternsIntelligence('30d');
  const { data: usage,     isLoading: l2 } = useUsage('30d');
  const { data: byTool,    isLoading: l3 } = useByTool('30d', 12);
  const { data: subagents, isLoading: l4 } = useHarnessSubagents('30d', 50);
  const { data: charter,   isLoading: l5 } = useHarnessCharter();

  const loading = l1 || l2 || l3 || l4 || l5;
  const [selected, setSelected] = useState<Anomaly | null>(null);

  /**
   * Index every primitive by every pattern ID it claims to address. When an
   * anomaly carries a `patternId`, we look it up here and surface a one-click
   * Apply CTA instead of the default Investigate link.
   */
  const primitiveByPatternId = useMemo(() => {
    const map = new Map<string, CharterPrimitive>();
    for (const p of charter?.primitives ?? []) {
      for (const pid of p.patterns ?? []) {
        // First-write-wins; primitives.json is authored highest-leverage-first.
        if (!map.has(pid)) map.set(pid, p);
      }
    }
    return map;
  }, [charter]);

  const anomalies = useMemo<Anomaly[]>(() => {
    if (loading) return [];
    const list: Anomaly[] = [];

    // ── Pattern detector fires ────────────────────────────────────────────
    for (const p of patterns?.patterns ?? []) {
      const fires = p.evidence.length;
      const horizon = p.impact.horizon === 'day' ? '/d'
                    : p.impact.horizon === 'week' ? '/wk'
                    : p.impact.horizon === 'month' ? '/mo'
                    : '';
      const impact = p.impact.kind === 'cost' ? formatCost(p.impact.estimate)
                   : p.impact.kind === 'time' ? `${p.impact.estimate.toFixed(0)} min`
                   : `${formatCount(p.impact.estimate)} errors`;
      const sev: Severity = p.confidence >= 0.7 ? 'alert' : 'warn';
      list.push({
        id: `pattern-${p.id}`,
        patternId: p.id,
        severity: sev,
        headline: `${p.title} — ${formatCount(fires)} fires · ${impact}${horizon} impact`,
        source: `Detector: ${PATTERN_KIND_LABEL[p.kind]}`,
        detail: `Detector ${PATTERN_KIND_LABEL[p.kind]} fired ${formatCount(fires)} time${fires === 1 ? '' : 's'} in the last 30 days · projected impact ${impact}${horizon} · detector confidence ${formatPercentRaw(p.confidence * 100)}.`,
        why: sev === 'alert'
          ? 'High-confidence detector — the pattern has fired enough times to warrant a primitive install.'
          : 'Detector fired but below the confidence threshold — review evidence before acting.',
        ts: p.detected_at,
        drillTo: {
          label: 'Open pattern detail',
          to: `/patterns/${encodeURIComponent(p.id)}`,
        },
      });
    }

    // ── Cost-day spikes ──────────────────────────────────────────────────
    const days = usage?.days ?? [];
    if (days.length >= 8) {
      // Compare each day vs the trailing 7d average ending the day before it.
      for (let i = 7; i < days.length; i++) {
        const window = days.slice(i - 7, i);
        const avg = window.reduce((a, d) => a + d.cost_usd, 0) / 7;
        const today = days[i];
        if (avg > 0 && today.cost_usd > 2 * avg) {
          list.push({
            id: `cost-spike-${today.date}`,
            patternId: null,
            severity: 'alert',
            headline: `Cost spike on ${today.date} — ${formatCost(today.cost_usd)} vs ${formatCost(avg)} 7d avg`,
            source: 'Threshold: cost-day-spike',
            detail: `On ${today.date}, daily spend was ${formatCost(today.cost_usd)} — ${(today.cost_usd / avg).toFixed(2)}× the trailing 7-day average of ${formatCost(avg)}.`,
            why: 'Cost spikes that ignore a 7-day baseline usually signal a context blow-up or a runaway loop — worth a context-health drill.',
            ts: `${today.date}T12:00:00Z`,
            // No detail page for "spend on this date" — back banner is the escape.
            drillTo: null,
          });
        }
      }
    }

    // ── Latency outliers — tools with avg_ms past p95 of the tool set ─────
    const latencies = (byTool?.items ?? [])
      .map((t) => t.avg_ms ?? 0)
      .filter((v) => v > 0)
      .sort((a, b) => a - b);
    if (latencies.length >= 4) {
      const p95 = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))];
      for (const t of byTool?.items ?? []) {
        if ((t.avg_ms ?? 0) > p95 && t.calls >= 5) {
          list.push({
            id: `latency-${t.tool_name}`,
            patternId: null,
            severity: 'warn',
            headline: `${t.tool_name} latency outlier — ${(t.avg_ms ?? 0).toFixed(0)} ms avg over ${formatCount(t.calls)} calls`,
            source: 'Threshold: latency-spike',
            detail: `${t.tool_name} averages ${(t.avg_ms ?? 0).toFixed(0)} ms across ${formatCount(t.calls)} calls — past the p95 latency of every tool in the fleet.`,
            why: 'A single tool past fleet p95 either masks a slow MCP server or a heavy schema; either way it amortises across every loop iteration.',
            ts: null,
            drillTo: {
              label: 'Open tool detail',
              to: `/tool-detail/${encodeURIComponent(t.tool_name)}`,
            },
          });
        }
      }
    }

    // ── Tool error-spike: any tool with err rate > 2× fleet avg + ≥5 calls ─
    const toolItems = byTool?.items ?? [];
    const fleetCalls  = toolItems.reduce((a, t) => a + t.calls, 0);
    const fleetErrors = toolItems.reduce((a, t) => a + t.errors, 0);
    const fleetErrRate = fleetCalls > 0 ? fleetErrors / fleetCalls : 0;
    for (const t of toolItems) {
      if (t.calls < 5 || t.errors === 0) continue;
      const rate = t.errors / Math.max(t.calls, 1);
      if (fleetErrRate > 0 && rate > 2 * fleetErrRate) {
        list.push({
          id: `err-${t.tool_name}`,
          patternId: null,
          severity: 'alert',
          headline: `${t.tool_name} error spike — ${formatPercentRaw(rate * 100)} (${formatCount(t.errors)}/${formatCount(t.calls)}) vs ${formatPercentRaw(fleetErrRate * 100)} fleet`,
          source: 'Threshold: error-spike',
          detail: `${t.tool_name} threw errors on ${formatCount(t.errors)} of ${formatCount(t.calls)} calls (${formatPercentRaw(rate * 100)}) — more than twice the fleet rate of ${formatPercentRaw(fleetErrRate * 100)}.`,
          why: 'Persistent tool errors invite the loop to retry; the cheapest fix is an application-legibility hook so the agent can self-correct.',
          ts: null,
          drillTo: {
            label: 'Open tool detail',
            to: `/tool-detail/${encodeURIComponent(t.tool_name)}`,
          },
        });
      }
    }

    // ── Sub-agent ROI proxy: child runs > 8 min that returned ok ─────────
    // Real ROI requires token budgets the API doesn't yet expose; flag long
    // ok-status children as suspect ROI until a proper ratio lands.
    for (const parent of subagents?.parents ?? []) {
      for (const c of parent.children) {
        if (c.status !== 'ok') continue;
        if ((c.duration_ms ?? 0) > 8 * 60_000) {
          list.push({
            id: `subagent-${c.tool_use_id}`,
            patternId: null,
            severity: 'warn',
            headline: `Long sub-agent run — ${(c.agent_type)} took ${((c.duration_ms ?? 0) / 60_000).toFixed(2)} min`,
            source: 'Threshold: sub-agent-duration',
            detail: `${c.agent_type} sub-agent ran for ${((c.duration_ms ?? 0) / 60_000).toFixed(2)} min and returned ok — a long-running child without a measurable token-saving ratio.`,
            why: 'Sub-agents earn their cost when they cut tokens by ~7× — long ok-runs without that ratio are an ROI smell.',
            ts: c.started_at,
            // No per-sub-agent-run detail page yet — back banner is the escape.
            drillTo: null,
          });
        }
      }
    }

    // Most recent first; tie-break alerts above warns.
    list.sort((a, b) => {
      if (a.severity !== b.severity) return a.severity === 'alert' ? -1 : 1;
      const ta = a.ts ? new Date(a.ts).getTime() : 0;
      const tb = b.ts ? new Date(b.ts).getTime() : 0;
      return tb - ta;
    });

    return list.slice(0, 8);
  }, [loading, patterns, usage, byTool, subagents]);

  // Auto-restore on mount when a return-context restore handler asks for it.
  // Fires once per `initialSelectedId` value — the parent flips it back to
  // null after restore so a subsequent click on the same row still works.
  useEffect(() => {
    if (!initialSelectedId) return;
    if (anomalies.length === 0) return;
    const match = anomalies.find((a) => a.id === initialSelectedId);
    if (match) setSelected(match);
  }, [initialSelectedId, anomalies]);

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Anomaly board</CardTitle>
          <CardDescription className="text-xs">
            What the harness escalated in the last 30d — pattern detector fires + threshold breaches · sorted alert → warn → recent
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="space-y-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <LoadingRow key={i} height="h-9" />
              ))}
            </div>
          ) : anomalies.length === 0 ? (
            <p className="py-6 text-center text-[11px] italic text-muted-foreground">
              Quiet — no anomalies in this window. The harness reads steady.
            </p>
          ) : (
            <ul className="divide-y">
              {anomalies.map((a) => {
                const matched = a.patternId ? primitiveByPatternId.get(a.patternId) : undefined;
                const canApply = !!(matched && onApply);
                return (
                  <li key={a.id}>
                    <div className="group flex w-full items-center gap-3 py-2 transition-colors hover:bg-muted/30">
                      <button
                        type="button"
                        onClick={() => setSelected(a)}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-none"
                        aria-label={`Open detail for ${a.headline}`}
                      >
                        <SeverityIcon severity={a.severity} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm">{a.headline}</div>
                          <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                            <Badge variant="outline" className="px-1.5 py-0 text-[10px]">{a.source}</Badge>
                            {a.ts && <span className="num">{formatRelativeTime(a.ts)}</span>}
                            {canApply && matched && (
                              <span className="truncate text-foreground/70">
                                · primitive: <span className="text-foreground">{matched.title}</span>
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                      {canApply && matched ? (
                        <button
                          type="button"
                          onClick={() => onApply!(matched)}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-chart-1/30 bg-chart-1/10 px-2 py-1 text-[10px] font-medium text-chart-1 transition-colors hover:bg-chart-1/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-chart-1/40"
                        >
                          Apply
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {!loading && anomalies.length > 0 && (
            <Takeaway>{buildAnomalyTakeaway(anomalies, primitiveByPatternId)}</Takeaway>
          )}
        </CardContent>
      </Card>

      <AnomalyDrill
        anomaly={selected}
        primitive={selected?.patternId ? primitiveByPatternId.get(selected.patternId) : undefined}
        onClose={() => setSelected(null)}
        onApply={(p) => {
          setSelected(null);
          onApply?.(p);
        }}
      />
    </>
  );
}

// ─── Drill sheet ──────────────────────────────────────────────────────────

function AnomalyDrill({
  anomaly,
  primitive,
  onClose,
  onApply,
}: {
  anomaly: Anomaly | null;
  primitive: CharterPrimitive | undefined;
  onClose: () => void;
  onApply: (p: CharterPrimitive) => void;
}) {
  const sections = useMemo<DrillSection[]>(() => {
    if (!anomaly) return [];
    const out: DrillSection[] = [];

    out.push({
      title: 'What the data shows',
      body: <p className="text-xs text-foreground/90">{anomaly.detail}</p>,
    });

    out.push({
      title: 'Why it matters',
      body: <p className="text-xs text-muted-foreground">{anomaly.why}</p>,
    });

    out.push({
      title: 'Signal',
      body: (
        <div className="grid grid-cols-2 gap-3">
          <StatBox kicker="Severity" value={anomaly.severity === 'alert' ? 'alert' : 'warn'} tone={anomaly.severity === 'alert' ? 'destructive' : 'warn'} />
          <StatBox kicker="Detected" value={anomaly.ts ? formatRelativeTime(anomaly.ts) : '—'} sub={anomaly.source} />
        </div>
      ),
    });

    if (primitive) {
      out.push({
        title: 'Recommended action',
        body: (
          <div className="rounded-md border bg-muted/10 p-3">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              {primitive.component} × {primitive.control_type} · {primitive.action.kind}
            </div>
            <div className="mt-1 text-sm font-medium leading-tight">{primitive.title}</div>
            <p className="mt-1 text-[11px] text-muted-foreground">{primitive.description}</p>
          </div>
        ),
      });
    } else {
      out.push({
        title: 'Recommended action',
        body: (
          <p className="text-xs text-muted-foreground">
            {anomaly.drillTo
              ? 'No charter primitive maps directly to this anomaly yet — open the item\'s detail page to drill the underlying data.'
              : 'No charter primitive maps directly to this anomaly yet — review the data above and act from the relevant surface.'}
          </p>
        ),
      });
    }
    return out;
  }, [anomaly, primitive]);

  if (!anomaly) return null;

  return (
    <DrillSheet
      open={true}
      onOpenChange={(o) => { if (!o) onClose(); }}
      kicker={anomaly.source}
      title={anomaly.headline}
      description={anomaly.ts ? `Detected ${formatRelativeTime(anomaly.ts)}` : undefined}
      badges={[{ label: anomaly.severity === 'alert' ? 'alert' : 'warn' }]}
      sections={sections}
      primaryCta={primitive ? {
        label: `Apply ${primitive.title}`,
        onClick: () => onApply(primitive),
      } : undefined}
      drillTo={anomaly.drillTo ?? undefined}
      returnLabel={`Anomaly · ${anomaly.headline}`}
      returnTo={'/harness?tab=overview'}
      returnDrill={{ kind: 'anomaly', id: anomaly.id }}
    />
  );
}

function buildAnomalyTakeaway(
  anomalies: Anomaly[],
  byPattern: Map<string, CharterPrimitive>,
): string {
  const total = anomalies.length;
  const detectors = anomalies.filter((a) => a.patternId !== null).length;
  const applicable = anomalies.filter((a) => a.patternId && byPattern.has(a.patternId)).length;
  const alerts = anomalies.filter((a) => a.severity === 'alert').length;
  if (applicable > 0) {
    return `${formatCount(total)} event${total === 1 ? '' : 's'} surfaced · ${formatCount(applicable)} ha${applicable === 1 ? 's' : 've'} a one-click primitive — install the highest-leverage above.`;
  }
  if (alerts > 0) {
    return `${formatCount(alerts)} alert${alerts === 1 ? '' : 's'} of ${formatCount(total)} · no matching primitive yet — investigate the top row.`;
  }
  return `${formatCount(total)} event${total === 1 ? '' : 's'} (${formatCount(detectors)} from detectors) — all warnings, no alerts.`;
}

function SeverityIcon({ severity }: { severity: Severity }) {
  const Icon = severity === 'alert' ? AlertCircle : AlertTriangle;
  return (
    <Icon
      className={cn(
        'h-4 w-4 flex-shrink-0',
        severity === 'alert' ? 'text-chart-5' : 'text-chart-1',
      )}
      aria-hidden
    />
  );
}
