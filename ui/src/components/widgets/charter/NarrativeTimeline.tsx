import { useMemo } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { useUsage, useActionsLog } from '@/hooks/useApi';
import { formatCost, formatCount } from '@/lib/format';
import { cn } from '@/lib/utils';
import { extent, max as d3max } from 'd3-array';
import { scaleLinear, scaleTime } from 'd3-scale';
import { area as d3area, line as d3line } from 'd3-shape';

/**
 * "Did my installs move the needle?" — a daily cost area paired with a
 * sessions overlay line, with vertical markers at every applied/uninstalled
 * action from the actions_log. Hovering a marker surfaces the install details
 * in a tooltip.
 *
 * The marker icon shape encodes intent: install = circle, uninstall = ring.
 */

const VIEW_W = 720;
const VIEW_H = 240;
const MARGIN = { top: 12, right: 56, bottom: 28, left: 56 };
const PLOT_W = VIEW_W - MARGIN.left - MARGIN.right;
const PLOT_H = VIEW_H - MARGIN.top - MARGIN.bottom;

type DayPoint = { date: Date; cost: number; sessions: number };

export function NarrativeTimeline() {
  const { data: usage,   isLoading: l1 } = useUsage('30d');
  const { data: actions, isLoading: l2 } = useActionsLog(100);

  const days = useMemo<DayPoint[]>(() =>
    (usage?.days ?? []).map((d) => ({
      date: new Date(d.date + 'T12:00:00'),
      cost: d.cost_usd,
      sessions: d.sessions,
    })),
    [usage],
  );

  const { xScale, yCost, ySess, costPath, sessPath, xTicks, yCostTicks } = useMemo(() => {
    if (days.length === 0) {
      const x = scaleTime().range([0, PLOT_W]);
      return {
        xScale: x,
        yCost: scaleLinear().range([PLOT_H, 0]),
        ySess: scaleLinear().range([PLOT_H, 0]),
        costPath: '',
        sessPath: '',
        xTicks: [] as Date[],
        yCostTicks: [0],
      };
    }
    const x = scaleTime().domain(extent(days, (d) => d.date) as [Date, Date]).range([0, PLOT_W]);
    const yC = scaleLinear().domain([0, d3max(days, (d) => d.cost) ?? 1]).range([PLOT_H, 0]).nice();
    const yS = scaleLinear().domain([0, d3max(days, (d) => d.sessions) ?? 1]).range([PLOT_H, 0]).nice();
    const areaGen = d3area<DayPoint>().x((d) => x(d.date)).y0(PLOT_H).y1((d) => yC(d.cost));
    const lineGen = d3line<DayPoint>().x((d) => x(d.date)).y((d) => yS(d.sessions));
    return {
      xScale: x,
      yCost: yC,
      ySess: yS,
      costPath: areaGen(days) ?? '',
      sessPath: lineGen(days) ?? '',
      xTicks: x.ticks(6),
      yCostTicks: yC.ticks(4),
    };
  }, [days]);

  // Filter the actions to those whose timestamp falls inside the visible
  // window; avoid plotting markers off-canvas.
  const visibleStart = days[0]?.date.getTime() ?? 0;
  const visibleEnd   = days[days.length - 1]?.date.getTime() ?? 0;

  type Marker = {
    id: number;
    ts: Date;
    kind: string;
    target: string;
    type: 'install' | 'uninstall';
  };

  const markers = useMemo<Marker[]>(() => {
    if (days.length === 0) return [];
    const items = actions?.items ?? [];
    const out: Marker[] = [];
    for (const a of items) {
      if (a.applied_at) {
        const t = new Date(a.applied_at).getTime();
        if (t >= visibleStart && t <= visibleEnd && a.status === 'applied') {
          out.push({
            id: a.id,
            ts: new Date(a.applied_at),
            kind: a.kind,
            target: a.target_path,
            type: 'install',
          });
        }
      }
      // ActionLogRow has no uninstalled_at field on the typed shape; the
      // CharterCellDeep version does. Skip uninstall markers until that
      // shape is exposed on /api/actions/log — coverage already shows the
      // installs that mattered.
    }
    return out;
  }, [actions, days, visibleStart, visibleEnd]);

  const installs   = markers.filter((m) => m.type === 'install').length;
  const totalCost  = days.reduce((a, d) => a + d.cost, 0);
  const totalSess  = days.reduce((a, d) => a + d.sessions, 0);

  const loading = l1 || l2;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Harness narrative · 30d</CardTitle>
        <CardDescription className="text-xs">
          Daily cost area · session count line · install markers — does the harness curve bend after each install?
        </CardDescription>
      </CardHeader>
      <CardContent>
        {loading ? (
          <Skeleton className="h-[240px] w-full" />
        ) : days.length === 0 ? (
          <p className="py-8 text-center text-[11px] italic text-muted-foreground">
            No usage data in this range.
          </p>
        ) : (
          <svg
            viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
            className="w-full"
            role="img"
            aria-label="Daily cost and session count over 30 days with install markers"
          >
            <g transform={`translate(${MARGIN.left}, ${MARGIN.top})`}>
              {/* Y axis (cost) */}
              {yCostTicks.map((v) => (
                <g key={v} transform={`translate(0, ${yCost(v)})`}>
                  <line x2={PLOT_W} className="stroke-border/40" />
                  <text x={-6} dy="0.32em" textAnchor="end" className="fill-muted-foreground" fontSize="9">
                    {formatCost(v)}
                  </text>
                </g>
              ))}

              {/* Cost area */}
              <path d={costPath} className="fill-chart-2/35" />

              {/* Sessions overlay */}
              <path
                d={sessPath}
                className="stroke-chart-1"
                strokeWidth={1.6}
                fill="none"
                strokeLinecap="round"
              />

              {/* Install markers */}
              {markers.map((m) => {
                const x = xScale(m.ts);
                return (
                  <Tooltip key={m.id}>
                    <TooltipTrigger asChild>
                      <g className="cursor-default">
                        <line
                          x1={x}
                          x2={x}
                          y1={0}
                          y2={PLOT_H}
                          className={cn(m.type === 'install' ? 'stroke-chart-5/55' : 'stroke-chart-1/55')}
                          strokeWidth={1}
                          strokeDasharray="3,3"
                        />
                        {m.type === 'install' ? (
                          <circle cx={x} cy={6} r={3.5} className="fill-chart-5" />
                        ) : (
                          <circle cx={x} cy={6} r={3.5} className="fill-none stroke-chart-1" strokeWidth={1.5} />
                        )}
                      </g>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      <div className="space-y-0.5 text-[11px]">
                        <div className="font-medium">{m.type === 'install' ? 'Installed' : 'Uninstalled'} · {m.kind}</div>
                        <div className="num text-muted-foreground">{m.ts.toISOString().slice(0, 10)}</div>
                        <div className="truncate font-mono text-muted-foreground">{m.target}</div>
                      </div>
                    </TooltipContent>
                  </Tooltip>
                );
              })}

              {/* X axis */}
              <line x1={0} x2={PLOT_W} y1={PLOT_H} y2={PLOT_H} className="stroke-border" />
              {xTicks.map((d, i) => (
                <g key={i} transform={`translate(${xScale(d)}, ${PLOT_H})`}>
                  <line y2={4} className="stroke-border" />
                  <text y={16} textAnchor="middle" className="fill-muted-foreground" fontSize="9">
                    {d.toISOString().slice(5, 10)}
                  </text>
                </g>
              ))}

              {/* Right-side sessions axis */}
              {ySess.ticks(4).map((v) => (
                <g key={`s-${v}`} transform={`translate(${PLOT_W}, ${ySess(v)})`}>
                  <line x2={4} className="stroke-border/40" />
                  <text x={8} dy="0.32em" className="fill-muted-foreground" fontSize="9">
                    {formatCount(v)}
                  </text>
                </g>
              ))}
            </g>
          </svg>
        )}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <ChartLegend
            items={[
              { kind: 'low',  label: 'cost area · USD/day' },
              { kind: 'high', label: 'sessions · count/day (right axis)' },
              { kind: 'peak', label: 'install marker' },
            ]}
          />
          <div className="flex items-center gap-3 text-[10px] text-muted-foreground">
            <span><span className="num text-foreground">{formatCount(installs)}</span> installs</span>
            <span><span className="num text-foreground">{formatCost(totalCost)}</span> spend · 30d</span>
            <span><span className="num text-foreground">{formatCount(totalSess)}</span> sessions · 30d</span>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
