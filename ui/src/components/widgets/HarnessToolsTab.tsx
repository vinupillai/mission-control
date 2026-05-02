import { useMemo, useState } from 'react';
import { Wrench } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { StatBox } from '@/components/widgets/StatBox';
import { HeroStrip } from '@/components/widgets/charter/HeroStrip';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { PrimitiveRow } from '@/components/widgets/charter/PrimitiveRow';
import { useByTool, useHarnessCharter } from '@/hooks/useApi';
import { formatCount, formatDuration, formatPercentRaw } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { max as d3max } from 'd3-array';
import { scaleBand, scaleLinear } from 'd3-scale';
import type { CharterPrimitive, ToolRow } from '@/lib/api';

const VIEW_W = 720;
const VIEW_H = 360;
const MARGIN = { top: 16, right: 24, bottom: 28, left: 140 };
const PLOT_W = VIEW_W - MARGIN.left - MARGIN.right;
const PLOT_H = VIEW_H - MARGIN.top - MARGIN.bottom;

export function HarnessToolsTab() {
  const qc = useQueryClient();
  const { data: charter, isLoading: loadingCharter } = useHarnessCharter();
  const { data: byTool, isLoading: loadingTools } = useByTool('30d', 12);
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);

  const primitives = useMemo(
    () => (charter?.primitives ?? []).filter((p) => p.component === 'tools'),
    [charter],
  );
  const hero = primitives.filter((p) => p.tier === 'priority').slice(0, 1);

  // ToolRow: { tool_name, calls, sessions, errors, avg_ms, share }.
  // No per-call timestamps and no token counts — so the dot plot encodes:
  //   x = call count, dot size = avg latency (ms), colour = error rate.
  // The meaning still reads cleanly: dominant tools cluster right, slow tools
  // grow large dots, error-prone tools turn warm.
  const tools = byTool?.items ?? [];

  const { xScale, yScale, sizeScale, xTicks } = useMemo(() => {
    if (tools.length === 0) {
      return {
        xScale: scaleLinear().domain([0, 1]).range([0, PLOT_W]),
        yScale: scaleBand<string>().domain([]).range([0, PLOT_H]),
        sizeScale: scaleLinear().domain([0, 1]).range([3, 14]),
        xTicks: [0],
      };
    }
    const maxCalls = d3max(tools, (t) => t.calls) ?? 1;
    const maxMs = d3max(tools, (t) => t.avg_ms ?? 0) ?? 1;
    const x = scaleLinear().domain([0, maxCalls]).range([0, PLOT_W]).nice();
    const y = scaleBand<string>()
      .domain(tools.map((t) => t.tool_name))
      .range([0, PLOT_H])
      .padding(0.3);
    const size = scaleLinear().domain([0, maxMs]).range([3, 14]);
    return { xScale: x, yScale: y, sizeScale: size, xTicks: x.ticks(5) };
  }, [tools]);

  const totalCalls = tools.reduce((s, t) => s + t.calls, 0);
  const totalErrors = tools.reduce((s, t) => s + t.errors, 0);
  const overallErrorRate = totalCalls > 0 ? totalErrors / totalCalls : 0;

  const onApplied = () => {
    if (applyTarget) toast.success(`Installed ${applyTarget.title}`);
    setApplyTarget(null);
    qc.invalidateQueries({ queryKey: ['harness-charter'] });
    qc.invalidateQueries({ queryKey: ['actions-log'] });
  };
  const action = applyTarget ? primitiveToActionRequest(applyTarget) : null;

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
      </div>

      {/* Per-tab hero */}
      {hero.length > 0 ? (
        <HeroStrip hero={hero} onApply={(p) => setApplyTarget(p)} />
      ) : (
        <Card className="bg-muted/20">
          <CardContent className="px-4 py-6 text-center text-xs italic text-muted-foreground">
            No priority gaps for this component right now.
          </CardContent>
        </Card>
      )}

      {/* Primary viz — dot-density plot */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Tool footprint · 30d</CardTitle>
          <CardDescription className="text-xs">
            Each row is a tool · X = call count · dot size = avg latency · colour = error rate. Dominant tools
            cluster right; slow tools grow large dots; error-prone tools turn warm.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingTools ? (
            <Skeleton className="h-[360px] w-full" />
          ) : tools.length === 0 ? (
            <p className="py-8 text-center text-[11px] italic text-muted-foreground">
              No tool-call data in this range.
            </p>
          ) : (
            <ToolDotPlot
              tools={tools}
              xScale={xScale}
              yScale={yScale}
              sizeScale={sizeScale}
              xTicks={xTicks}
            />
          )}
          <ChartLegend
            className="mt-3"
            items={[
              { kind: 'mid',  label: 'low error' },
              { kind: 'high', label: 'mid error (1–5%)' },
              { kind: 'peak', label: 'high error (>5%)' },
            ]}
          />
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
            <Skeleton className="h-32 w-full" />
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
    </div>
  );
}

// ─── Dot-density plot ──────────────────────────────────────────────────────

type Scales = {
  tools: ToolRow[];
  xScale: ReturnType<typeof scaleLinear<number, number>>;
  yScale: ReturnType<typeof scaleBand<string>>;
  sizeScale: ReturnType<typeof scaleLinear<number, number>>;
  xTicks: number[];
};

function ToolDotPlot({ tools, xScale, yScale, sizeScale, xTicks }: Scales) {
  const bandwidth = yScale.bandwidth();

  return (
    <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} className="w-full" role="img" aria-label="Tool call dot-density plot">
      <g transform={`translate(${MARGIN.left}, ${MARGIN.top})`}>
        {/* Y axis — tool labels */}
        {tools.map((t) => (
          <text
            key={t.tool_name}
            x={-8}
            y={(yScale(t.tool_name) ?? 0) + bandwidth / 2}
            textAnchor="end"
            dy="0.35em"
            className="fill-muted-foreground"
            fontSize="10"
          >
            {t.tool_name}
          </text>
        ))}

        {/* Row guidelines */}
        {tools.map((t) => (
          <line
            key={`grid-${t.tool_name}`}
            x1={0}
            x2={PLOT_W}
            y1={(yScale(t.tool_name) ?? 0) + bandwidth / 2}
            y2={(yScale(t.tool_name) ?? 0) + bandwidth / 2}
            className="stroke-border/40"
            strokeDasharray="2 3"
          />
        ))}

        {/* X axis */}
        <line x1={0} x2={PLOT_W} y1={PLOT_H} y2={PLOT_H} className="stroke-border" />
        {xTicks.map((v) => (
          <g key={v} transform={`translate(${xScale(v)}, ${PLOT_H})`}>
            <line y2={4} className="stroke-border" />
            <text y={16} textAnchor="middle" className="fill-muted-foreground" fontSize="9">
              {formatCount(v)}
            </text>
          </g>
        ))}

        {/* Dots */}
        {tools.map((t) => {
          const cy = (yScale(t.tool_name) ?? 0) + bandwidth / 2;
          const cx = xScale(t.calls);
          const r = sizeScale(t.avg_ms ?? 0);
          const errorRate = t.calls > 0 ? t.errors / t.calls : 0;
          const tone =
            errorRate > 0.05 ? 'fill-chart-5/70 stroke-chart-5' :
            errorRate > 0.01 ? 'fill-chart-1/70 stroke-chart-1' :
                               'fill-chart-2/70 stroke-chart-2';
          return (
            <Tooltip key={t.tool_name}>
              <TooltipTrigger asChild>
                <circle
                  cx={cx}
                  cy={cy}
                  r={r}
                  className={cn('transition-opacity hover:opacity-100', tone)}
                  strokeWidth={1}
                />
              </TooltipTrigger>
              <TooltipContent>
                <div className="space-y-0.5 text-[11px]">
                  <div className="font-medium">{t.tool_name}</div>
                  <div className="num text-muted-foreground">
                    {formatCount(t.calls)} calls · {formatDuration(t.avg_ms)} avg
                  </div>
                  <div className="num text-muted-foreground">
                    error rate {formatPercentRaw(errorRate * 100)}
                  </div>
                </div>
              </TooltipContent>
            </Tooltip>
          );
        })}
      </g>
    </svg>
  );
}
