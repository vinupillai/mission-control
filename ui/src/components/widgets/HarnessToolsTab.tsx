import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Wrench } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadingState, LoadingStrip } from '@/components/widgets/charter/loading-states';
import { StatBox } from '@/components/widgets/StatBox';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { PrimitiveRow } from '@/components/widgets/charter/PrimitiveRow';
import { InsightStrip, type Insight } from '@/components/widgets/charter/InsightStrip';
import { findPrimitiveByPattern, findPrimitiveById } from '@/components/widgets/charter/findPrimitive';
import { DrillSheet, type DrillSection } from '@/components/widgets/charter/DrillSheet';
import { useByTool, useHarnessCharter } from '@/hooks/useApi';
import { useRestoreDrill } from '@/lib/use-restore-drill';
import { pushReturnContext } from '@/lib/return-context';
import { formatCount, formatDuration, formatPercentRaw } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import type { CharterPrimitive, ToolRow } from '@/lib/api';

type SortKey = 'calls' | 'errors' | 'avg_ms' | 'share';
type SortDir = 'asc' | 'desc';

export function HarnessToolsTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: charter, isLoading: loadingCharter } = useHarnessCharter();
  const { data: byTool, isLoading: loadingTools } = useByTool('30d', 12);
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);
  const [selectedTool, setSelectedTool] = useState<ToolRow | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('calls');
  const [sortDir, setSortDir] = useState<SortDir>('desc');

  const primitives = useMemo(
    () => (charter?.primitives ?? []).filter((p) => p.component === 'tools'),
    [charter],
  );
  const allPrimitives = charter?.primitives ?? [];

  const tools = byTool?.items ?? [];

  // Sorted view for the table. avg_ms can be null — null sorts last regardless
  // of direction so the user never lands on a column of dashes.
  const sorted = useMemo(() => {
    const arr = [...tools];
    arr.sort((a, b) => compareTool(a, b, sortKey, sortDir));
    return arr;
  }, [tools, sortKey, sortDir]);

  const totalCalls = tools.reduce((s, t) => s + t.calls, 0);
  const totalErrors = tools.reduce((s, t) => s + t.errors, 0);
  const overallErrorRate = totalCalls > 0 ? totalErrors / totalCalls : 0;
  const maxCalls = Math.max(1, ...tools.map((t) => t.calls));

  // Used to phrase the takeaway — top tool's call count and ratio over second.
  const takeawayLine = useMemo(() => {
    if (tools.length === 0) return 'No tool-call data in this range.';
    const ranked = [...tools].sort((a, b) => b.calls - a.calls);
    const top = ranked[0];
    if (ranked.length === 1) {
      return `${top.tool_name} owns 100% of tool calls — single-tool dominance suggests a missing application-legibility primitive.`;
    }
    const second = ranked[1];
    const ratio = second.calls > 0 ? top.calls / second.calls : top.calls;
    return `${top.tool_name} dominates with ${ratio.toFixed(2)}× the calls of ${second.tool_name} — a candidate for an application-legibility primitive.`;
  }, [tools]);

  const onApplied = () => {
    if (applyTarget) toast.success(`Installed ${applyTarget.title}`);
    setApplyTarget(null);
    qc.invalidateQueries({ queryKey: ['harness-charter'] });
    qc.invalidateQueries({ queryKey: ['actions-log'] });
  };
  const action = applyTarget ? primitiveToActionRequest(applyTarget) : null;

  // Primary action for tool-specific insights — drill into /tool-detail/{name}
  // with a return-context key so the user lands back on Tools tab when they
  // back out. The Apply-primitive becomes secondary (only when matched).
  const drillToToolDetail = (toolName: string, returnLabelPrefix: string) => {
    const key = pushReturnContext({
      label: `${returnLabelPrefix} · ${toolName}`,
      to: '/harness?tab=tools',
    });
    navigate({ to: `/tool-detail/${encodeURIComponent(toolName)}?return=${key}` as never });
  };

  const toolsInsights = useMemo<Insight[]>(() => {
    const out: Insight[] = [];
    if (tools.length === 0) return out;

    // A — top error rate. Primary: drill to that tool's detail page. Secondary:
    // install a matching application-legibility primitive when it exists.
    const ranked = [...tools].sort(
      (a, b) => (b.errors / Math.max(b.calls, 1)) - (a.errors / Math.max(a.calls, 1)),
    );
    const topErr = ranked[0];
    const topErrRate = topErr.calls > 0 ? topErr.errors / topErr.calls : 0;
    if (topErrRate > 0.05 && topErr.errors > 1) {
      const prim =
        findPrimitiveByPattern(allPrimitives, 'application-legibility')
        ?? findPrimitiveById(allPrimitives, 'custom-linters-speak-to-agents');
      out.push({
        observation: `${topErr.tool_name} has ${formatPercentRaw(topErrRate * 100)} error rate — highest in your fleet (${formatCount(topErr.errors)} of ${formatCount(topErr.calls)} calls).`,
        recommendation: 'Application-legibility primitives surface tool errors back to the agent so it can self-correct.',
        severity: 'critical',
        ctaLabel: `View ${truncateLabel(topErr.tool_name, 18)} detail`,
        onCta: () => drillToToolDetail(topErr.tool_name, 'Tools · error investigation'),
        secondaryCtaLabel: prim ? truncateLabel(`Install ${prim.title}`) : undefined,
        onSecondaryCta: prim ? () => setApplyTarget(prim) : undefined,
      });
    }

    // B — token amplifier (calls × avg_ms ratio over second-place). Primary:
    // drill to top tool's detail. Secondary: install MCP coverage scan if the
    // primitive exists in the charter.
    const costRanked = [...tools]
      .filter((t) => t.avg_ms != null)
      .sort((a, b) => (b.calls * (b.avg_ms ?? 0)) - (a.calls * (a.avg_ms ?? 0)));
    if (costRanked.length >= 2) {
      const top = costRanked[0];
      const second = costRanked[1];
      const topCost = top.calls * (top.avg_ms ?? 0);
      const secondCost = second.calls * (second.avg_ms ?? 0);
      if (secondCost > 0 && topCost / secondCost > 2) {
        const ratio = (topCost / secondCost).toFixed(2);
        const prim = findPrimitiveById(allPrimitives, 'mcp-tool-coverage-scan');
        out.push({
          observation: `${top.tool_name} is ${ratio}× the next tool in cost-impact (calls × latency).`,
          recommendation: 'Audit whether this tool deserves its concentration; consider an MCP coverage scan.',
          severity: 'warn',
          ctaLabel: `View ${truncateLabel(top.tool_name, 18)} detail`,
          onCta: () => drillToToolDetail(top.tool_name, 'Tools · cost concentration'),
          secondaryCtaLabel: prim ? truncateLabel(`Install ${prim.title}`) : undefined,
          onSecondaryCta: prim ? () => setApplyTarget(prim) : undefined,
        });
      }
    }

    // C — dead tools (zero calls in returned window). Aggregate insight — the
    // primary opens an in-place sheet listing the dead tools.
    const dead = tools.filter((t) => t.calls === 0);
    if (dead.length > 0) {
      out.push({
        observation: `${formatCount(dead.length)} tool${dead.length === 1 ? '' : 's'} haven't been called in 30 days.`,
        recommendation: 'Consider pruning unused tools to reduce context surface.',
        severity: 'opportunity',
        ctaLabel: 'Review unused tools',
        onCta: () => setDeadToolsOpen(true),
      });
    }
    return out;
  }, [tools, allPrimitives, navigate]); // eslint-disable-line react-hooks/exhaustive-deps

  // Dead-tools drill — opens an in-place sheet listing the unused tools so the
  // user can decide whether to prune without losing the Tools surface context.
  const [deadToolsOpen, setDeadToolsOpen] = useState(false);
  const deadTools = useMemo(() => tools.filter((t) => t.calls === 0), [tools]);

  // Re-open the drill the user came from when ?restore=<key> is present.
  useRestoreDrill((drill) => {
    if (drill.kind === 'tool') {
      const t = tools.find((x) => x.tool_name === drill.id);
      if (t) setSelectedTool(t);
    } else if (drill.kind === 'dead-tools') {
      setDeadToolsOpen(true);
    }
  });

  const onSort = (key: SortKey) => {
    if (key === sortKey) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDir('desc');
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <Wrench className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Tools</h2>
            <Badge variant="outline" className="text-[10px]">Component 2 · Tool execution</Badge>
            <Badge variant="outline" className="text-[10px]">Axiom 5 · Fail-closed</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Tool execution surface · application legibility · architectural invariants over implementation prescriptions
          </p>
        </div>
        {(loadingTools || loadingCharter) ? (
          <div className="ml-auto">
            <LoadingStrip label="Loading tools data…" />
          </div>
        ) : null}
      </div>

      {/* Insight strip — observations + one-click actions */}
      <InsightStrip insights={toolsInsights} loading={loadingTools || loadingCharter} />

      {/* Primary viz — sortable tools table */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Tool footprint · 30d · sortable</CardTitle>
          <CardDescription className="text-xs">
            Real call counts &amp; error rates from <code>/api/tools/by-count</code>. Click a column header to sort.
            Click a row to drill into the tool's stats and related primitives in place.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingTools ? (
            <LoadingState label="Loading tool footprint…" height="h-72" />
          ) : tools.length === 0 ? (
            <p className="py-8 text-center text-[11px] italic text-muted-foreground">
              No tool-call data in this range.
            </p>
          ) : (
            <ToolsTable
              rows={sorted}
              maxCalls={maxCalls}
              sortKey={sortKey}
              sortDir={sortDir}
              onSort={onSort}
              onRowClick={(toolName) => {
                const row = tools.find((t) => t.tool_name === toolName);
                if (row) setSelectedTool(row);
              }}
            />
          )}
          <Takeaway>{takeawayLine}</Takeaway>
        </CardContent>
      </Card>

      {/* Stat strip */}
      <div className="grid gap-3 md:grid-cols-4">
        <StatBox kicker="Tools tracked" value={formatCount(tools.length)} sub="distinct tools · 30d" />
        <StatBox kicker="Total calls" value={formatCount(totalCalls)} tone="primary" />
        <StatBox
          kicker="Overall error rate"
          value={formatPercentRaw(overallErrorRate * 100)}
          tone={overallErrorRate > 0.05 ? 'destructive' : overallErrorRate > 0.01 ? 'warn' : 'positive'}
          sub="errors / calls · 30d"
        />
        <StatBox
          kicker="Tools primitives"
          value={formatCount(primitives.length)}
          tone="muted"
          sub="mapped to Component 2"
        />
      </div>

      {/* Primitives ranked */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Tools primitives</CardTitle>
          <CardDescription className="text-xs">
            Application legibility · invariant linters · architectural constraints — sorted by leverage
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingCharter ? (
            <LoadingState label="Loading tools primitives…" height="h-32" />
          ) : primitives.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">
              No primitives mapped to <code>component: tools</code> yet.
            </p>
          ) : (
            <ul className="space-y-2">
              {[...primitives]
                .sort((a, b) => b.leverage - a.leverage)
                .map((p) => (
                  <PrimitiveRow key={p.id} primitive={p} onApply={() => setApplyTarget(p)} />
                ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {action && applyTarget ? (
        <ActionConfirmSheet
          open={!!applyTarget}
          onOpenChange={(o) => !o && setApplyTarget(null)}
          action={action}
          kind={action.kind}
          onApplied={onApplied}
        />
      ) : null}

      <ToolDrill
        tool={selectedTool}
        tools={tools}
        primitives={primitives}
        allPrimitives={allPrimitives}
        onClose={() => setSelectedTool(null)}
        onApply={(p) => {
          setSelectedTool(null);
          setApplyTarget(p);
        }}
      />

      <DeadToolsDrill
        open={deadToolsOpen}
        onClose={() => setDeadToolsOpen(false)}
        deadTools={deadTools}
      />
    </div>
  );
}

// ─── Tool drill sheet ──────────────────────────────────────────────────────

function ToolDrill({
  tool, tools, primitives, allPrimitives, onClose, onApply,
}: {
  tool: ToolRow | null;
  tools: ToolRow[];
  primitives: CharterPrimitive[];
  allPrimitives: CharterPrimitive[];
  onClose: () => void;
  onApply: (p: CharterPrimitive) => void;
}) {
  const sections = useMemo<DrillSection[]>(() => {
    if (!tool) return [];
    const errorRate = tool.calls > 0 ? tool.errors / tool.calls : 0;

    // Fleet averages for the comparison section. avg_ms can be null on tools
    // without latency samples — treat as zero to keep the bar honest.
    const fleetCalls   = tools.reduce((s, t) => s + t.calls, 0);
    const fleetErrors  = tools.reduce((s, t) => s + t.errors, 0);
    const fleetAvgMs   = tools.length > 0
      ? tools.reduce((s, t) => s + (t.avg_ms ?? 0), 0) / tools.length
      : 0;
    const fleetErrRate = fleetCalls > 0 ? fleetErrors / fleetCalls : 0;
    const avgCallsPerTool = tools.length > 0 ? fleetCalls / tools.length : 0;

    // Primitives whose patterns reference this tool, plus any tools-component
    // primitives — first match per group, capped at 3 to keep the sheet light.
    const lcTool = tool.tool_name.toLowerCase();
    const related: CharterPrimitive[] = [];
    const seen = new Set<string>();
    for (const p of allPrimitives) {
      const matches = (p.patterns ?? []).some((pid) => pid.toLowerCase().includes(lcTool));
      if (matches && !seen.has(p.id)) {
        related.push(p);
        seen.add(p.id);
      }
    }
    for (const p of primitives) {
      if (related.length >= 3) break;
      if (!seen.has(p.id)) {
        related.push(p);
        seen.add(p.id);
      }
    }

    return [
      {
        title: '30-day stats',
        body: (
          <div className="grid grid-cols-2 gap-3">
            <StatBox kicker="Calls" value={formatCount(tool.calls)} tone="primary" />
            <StatBox
              kicker="Errors"
              value={formatCount(tool.errors)}
              tone={errorRate > 0.05 ? 'destructive' : errorRate > 0.01 ? 'warn' : 'positive'}
              sub={formatPercentRaw(errorRate * 100)}
            />
            <StatBox kicker="Avg ms"  value={formatDuration(tool.avg_ms)} sub="per call" />
            <StatBox kicker="Share"   value={formatPercentRaw(tool.share * 100)} sub="of fleet calls" tone="muted" />
          </div>
        ),
      },
      {
        title: 'This tool vs fleet average',
        body: (
          <div className="space-y-2">
            <ComparisonBar
              label="Calls"
              tool={tool.calls}
              fleet={avgCallsPerTool}
              format={(v) => formatCount(Math.round(v))}
            />
            <ComparisonBar
              label="Error rate"
              tool={errorRate * 100}
              fleet={fleetErrRate * 100}
              format={(v) => formatPercentRaw(v)}
            />
            <ComparisonBar
              label="Avg ms"
              tool={tool.avg_ms ?? 0}
              fleet={fleetAvgMs}
              format={(v) => `${v.toFixed(0)} ms`}
            />
          </div>
        ),
      },
      {
        title: 'Related charter primitives',
        body: related.length === 0 ? (
          <p className="text-[11px] italic text-muted-foreground">
            No charter primitives map directly to this tool yet.
          </p>
        ) : (
          <ul className="space-y-2">
            {related.map((p) => (
              <li
                key={p.id}
                className="flex items-start justify-between gap-3 rounded-md border bg-muted/10 p-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    {p.component} × {p.control_type} · {p.action.kind}
                  </div>
                  <div className="truncate text-xs font-medium">{p.title}</div>
                </div>
                <button
                  type="button"
                  onClick={() => onApply(p)}
                  className="shrink-0 rounded-md border border-chart-1/30 bg-chart-1/10 px-2 py-1 text-[10px] font-medium text-chart-1 hover:bg-chart-1/20"
                >
                  Install →
                </button>
              </li>
            ))}
          </ul>
        ),
      },
    ];
  }, [tool, tools, primitives, allPrimitives, onApply]);

  // Highest-leverage tools primitive — used as the sheet's primary CTA when
  // the user wants a "just do something" install button.
  const topPrimitive = useMemo(() => {
    if (primitives.length === 0) return null;
    return [...primitives].sort((a, b) => b.leverage - a.leverage)[0];
  }, [primitives]);

  if (!tool) return null;

  return (
    <DrillSheet
      open={true}
      onOpenChange={(o) => { if (!o) onClose(); }}
      kicker="Tool detail · 30d"
      title={tool.tool_name}
      description={`${formatCount(tool.calls)} calls · ${formatCount(tool.errors)} errors · ${formatDuration(tool.avg_ms)} avg`}
      sections={sections}
      primaryCta={topPrimitive ? {
        label: `Apply ${truncateLabel(topPrimitive.title)}`,
        onClick: () => onApply(topPrimitive),
      } : undefined}
      drillTo={{
        label: 'Open tool detail',
        to: `/tool-detail/${encodeURIComponent(tool.tool_name)}`,
      }}
      returnLabel={`Tool · ${tool.tool_name}`}
      returnTo={'/harness?tab=tools'}
      returnDrill={{ kind: 'tool', id: tool.tool_name }}
    />
  );
}

function ComparisonBar({
  label, tool, fleet, format,
}: {
  label: string;
  tool: number;
  fleet: number;
  format: (v: number) => string;
}) {
  const max = Math.max(tool, fleet, 1);
  const toolPct  = (tool / max) * 100;
  const fleetPct = (fleet / max) * 100;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-muted-foreground">
        <span>{label}</span>
        <span className="num normal-case tracking-normal text-foreground/80">
          {format(tool)} <span className="text-muted-foreground">vs fleet {format(fleet)}</span>
        </span>
      </div>
      <div className="space-y-1">
        <div className="h-2 w-full overflow-hidden rounded bg-muted/30">
          <div className="h-2 rounded bg-chart-1" style={{ width: `${toolPct}%` }} aria-label={`${label} tool`} />
        </div>
        <div className="h-2 w-full overflow-hidden rounded bg-muted/30">
          <div className="h-2 rounded bg-muted-foreground/40" style={{ width: `${fleetPct}%` }} aria-label={`${label} fleet`} />
        </div>
      </div>
    </div>
  );
}

// ─── Dead tools drill (in place, no navigation) ───────────────────────────

function DeadToolsDrill({
  open, onClose, deadTools,
}: {
  open: boolean;
  onClose: () => void;
  deadTools: ToolRow[];
}) {
  return (
    <DrillSheet
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      kicker="Unused tools"
      title={`${formatCount(deadTools.length)} tool${deadTools.length === 1 ? '' : 's'} unused in 30d`}
      description="These tools have zero calls — every prompt still ships their schema."
      sections={[
        {
          title: 'Unused tools',
          body: deadTools.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">No unused tools — every tool earned its slot.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {deadTools.map((t) => (
                <li key={t.tool_name} className="flex items-center justify-between px-3 py-2 text-xs">
                  <span className="truncate font-medium">{t.tool_name}</span>
                  <span className="num text-[10px] text-muted-foreground">0 calls</span>
                </li>
              ))}
            </ul>
          ),
        },
      ]}
      returnLabel={'Tools · unused tools'}
      returnTo={'/harness?tab=tools'}
      returnDrill={{ kind: 'dead-tools', id: 'all' }}
    />
  );
}

// ─── Sortable tools table ──────────────────────────────────────────────────

function ToolsTable({
  rows, maxCalls, sortKey, sortDir, onSort, onRowClick,
}: {
  rows: ToolRow[];
  maxCalls: number;
  sortKey: SortKey;
  sortDir: SortDir;
  onSort: (k: SortKey) => void;
  onRowClick: (toolName: string) => void;
}) {
  return (
    <div className="overflow-hidden rounded-md border">
      {/* Header */}
      <div
        className="grid items-center gap-3 border-b bg-muted/30 px-3 py-2 text-[10px] uppercase tracking-wider text-muted-foreground"
        style={{ gridTemplateColumns: '2fr 1fr 1fr 1fr 1fr 1.5fr' }}
      >
        <div>Tool</div>
        <SortHeader label="Calls"      k="calls"   sortKey={sortKey} sortDir={sortDir} onSort={onSort} align="right" />
        <SortHeader label="Errors"     k="errors"  sortKey={sortKey} sortDir={sortDir} onSort={onSort} align="right" />
        <SortHeader label="Avg ms"     k="avg_ms"  sortKey={sortKey} sortDir={sortDir} onSort={onSort} align="right" />
        <SortHeader label="Share"      k="share"   sortKey={sortKey} sortDir={sortDir} onSort={onSort} align="right" />
        <div className="text-left">Density</div>
      </div>
      {/* Rows */}
      <ul className="divide-y">
        {rows.map((t) => {
          const errorRate = t.calls > 0 ? t.errors / t.calls : 0;
          const errorTone =
            errorRate > 0.05 ? 'text-destructive' :
            errorRate > 0.01 ? 'text-chart-1' :
            'text-foreground/80';
          const widthPct = Math.min(100, Math.max(2, (t.calls / maxCalls) * 100));
          return (
            <li key={t.tool_name}>
              <button
                type="button"
                onClick={() => onRowClick(t.tool_name)}
                className="grid w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-muted/30"
                style={{ gridTemplateColumns: '2fr 1fr 1fr 1fr 1fr 1.5fr' }}
              >
                <div className="truncate text-xs font-medium">{t.tool_name}</div>
                <div className="num text-right text-xs">{formatCount(t.calls)}</div>
                <div className={cn('num text-right text-xs', errorTone)}>{formatCount(t.errors)}</div>
                <div className="num text-right text-xs text-muted-foreground">{formatDuration(t.avg_ms)}</div>
                <div className="num text-right text-xs text-muted-foreground">{formatPercentRaw(t.share * 100)}</div>
                <div className="flex items-center">
                  <div className="h-2 w-full rounded bg-chart-1/15">
                    <div
                      className="h-2 rounded bg-chart-1/60"
                      style={{ width: `${widthPct}%` }}
                      aria-label={`${t.tool_name} density ${formatPercentRaw(widthPct)}`}
                    />
                  </div>
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function SortHeader({
  label, k, sortKey, sortDir, onSort, align,
}: {
  label: string;
  k: SortKey;
  sortKey: SortKey;
  sortDir: SortDir;
  onSort: (k: SortKey) => void;
  align: 'left' | 'right';
}) {
  const active = sortKey === k;
  const Icon = sortDir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <button
      type="button"
      onClick={() => onSort(k)}
      className={cn(
        'flex items-center gap-1 text-[10px] uppercase tracking-wider transition-colors hover:text-foreground',
        align === 'right' ? 'justify-end' : 'justify-start',
        active ? 'text-foreground' : 'text-muted-foreground',
      )}
    >
      <span>{label}</span>
      {active ? <Icon className="h-3 w-3" aria-hidden /> : null}
    </button>
  );
}

function truncateLabel(label: string, max = 28): string {
  return label.length <= max ? label : `${label.slice(0, max - 1)}…`;
}

function compareTool(a: ToolRow, b: ToolRow, key: SortKey, dir: SortDir): number {
  const sign = dir === 'desc' ? -1 : 1;
  if (key === 'avg_ms') {
    // Nulls sort to the bottom regardless of direction.
    if (a.avg_ms == null && b.avg_ms == null) return 0;
    if (a.avg_ms == null) return 1;
    if (b.avg_ms == null) return -1;
    return sign * (a.avg_ms - b.avg_ms);
  }
  return sign * (a[key] - b[key]);
}
