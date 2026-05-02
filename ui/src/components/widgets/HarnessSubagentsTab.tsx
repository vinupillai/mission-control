import { useMemo, useState } from 'react';
import { Network } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { StatBox } from '@/components/widgets/StatBox';
import { HeroStrip } from '@/components/widgets/charter/HeroStrip';
import { PrimitiveRow } from '@/components/widgets/charter/PrimitiveRow';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { useHarnessCharter, useHarnessSubagents } from '@/hooks/useApi';
import { formatCount, formatDuration, formatPercent } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { chord as d3chord, ribbon as d3ribbon } from 'd3-chord';
import { arc as d3arc } from 'd3-shape';
import { descending } from 'd3-array';
import type { CharterPrimitive } from '@/lib/api';

const VIEW = 480;
const INNER_R = (VIEW / 2) - 90;
const OUTER_R = (VIEW / 2) - 70;
const TOP_PROJECTS = 6;

// Strip the user's home-dir prefix on cwd-style paths so labels read short.
const shortenLabel = (s: string) => s.replace(/^\/Users\/[^/]+\//, '~/');

export function HarnessSubagentsTab() {
  const qc = useQueryClient();
  const { data: charter, isLoading: loadingCharter } = useHarnessCharter();
  const { data: subagents, isLoading: loadingSubagents } = useHarnessSubagents('30d', 200);
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);

  const primitives = useMemo(
    () => (charter?.primitives ?? []).filter((p) => p.component === 'sub-agents'),
    [charter],
  );
  const hero = primitives.filter((p) => p.tier === 'priority').slice(0, 1);

  // Aggregate parents → children into a project × agent-type matrix. d3-chord
  // wants a square symmetric matrix indexed by a flat id list, so we
  // concatenate [projects..., agentTypes...] and mirror counts across the
  // diagonal. Top-N projects keeps the diagram readable at 480px.
  const { matrix, projectLabels, agentLabels, parentTotal, childTotal, errorTotal, durations } =
    useMemo(() => {
      const empty = {
        matrix: [] as number[][],
        projectLabels: [] as string[],
        agentLabels: [] as string[],
        parentTotal: 0,
        childTotal: 0,
        errorTotal: 0,
        durations: [] as number[],
      };
      if (!subagents || subagents.parents.length === 0) return empty;

      const counts: Record<string, Record<string, number>> = {};
      const allDurations: number[] = [];
      let errors = 0;
      for (const p of subagents.parents) {
        const proj = p.parent_project ?? '(unknown project)';
        counts[proj] ??= {};
        for (const c of p.children) {
          counts[proj][c.agent_type] = (counts[proj][c.agent_type] ?? 0) + 1;
          if (c.duration_ms != null) allDurations.push(c.duration_ms);
          if (c.status === 'error') errors += 1;
        }
      }
      const projects = Object.keys(counts)
        .map((proj) => ({ proj, total: Object.values(counts[proj]).reduce((s, v) => s + v, 0) }))
        .sort((a, b) => descending(a.total, b.total))
        .slice(0, TOP_PROJECTS);
      const projectIds = projects.map((p) => p.proj);

      const agentTypeSet = new Set<string>();
      for (const proj of projectIds) for (const at of Object.keys(counts[proj])) agentTypeSet.add(at);
      const agentTypes = Array.from(agentTypeSet).sort();

      const n = projectIds.length + agentTypes.length;
      const m: number[][] = Array.from({ length: n }, () => Array(n).fill(0));
      projectIds.forEach((proj, i) => {
        agentTypes.forEach((at, j) => {
          const v = counts[proj][at] ?? 0;
          m[i][projectIds.length + j] = v;
          m[projectIds.length + j][i] = v;
        });
      });

      return {
        matrix: m,
        projectLabels: projectIds.map(shortenLabel),
        agentLabels: agentTypes,
        parentTotal: subagents.summary.parents,
        childTotal: subagents.summary.children,
        errorTotal: errors,
        durations: allDurations,
      };
    }, [subagents]);

  const chordData = useMemo(() => {
    if (matrix.length === 0) return null;
    return d3chord().padAngle(0.04).sortSubgroups(descending)(matrix);
  }, [matrix]);

  // Cast both generators to the string-returning overload — d3-shape exposes
  // a (Datum) → void overload as well, and TS narrows to it without an
  // explicit cast. The runtime always returns `string | null` here because
  // we never set a rendering context on either generator.
  const arcGen = useMemo(
    () =>
      d3arc<{ startAngle: number; endAngle: number }>()
        .innerRadius(INNER_R)
        .outerRadius(OUTER_R) as (d: { startAngle: number; endAngle: number }) => string | null,
    [],
  );
  const ribbonGen = useMemo(
    () => d3ribbon().radius(INNER_R) as unknown as (d: unknown) => string | null,
    [],
  );

  const allLabels = [...projectLabels, ...agentLabels];
  const splitIdx = projectLabels.length;

  const avgMs = durations.length > 0 ? durations.reduce((s, d) => s + d, 0) / durations.length : null;
  const errRate = childTotal > 0 ? errorTotal / childTotal : 0;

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
        <Network className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Sub-agents</h2>
            <Badge variant="outline" className="text-[10px]">Component 7 · Sub-agent coordination</Badge>
            <Badge variant="outline" className="text-[10px]">Axiom 2 · Graduated layering</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Sub-agent dispatch ROI · planner / generator / evaluator triad · 7× context budget rule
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

      {/* Primary viz — chord */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Dispatch chord · 30d</CardTitle>
          <CardDescription className="text-xs">
            Top {TOP_PROJECTS} projects + sub-agent types share one ring · ribbons weighted by dispatch
            count · hover an arc or ribbon for the underlying counts.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingSubagents ? (
            <Skeleton className="h-[480px] w-full" />
          ) : !chordData ? (
            <p className="py-8 text-center text-[11px] italic text-muted-foreground">
              No sub-agent dispatches in this range.
            </p>
          ) : (
            <div className="flex items-center justify-center">
              <svg
                viewBox={`-${VIEW / 2} -${VIEW / 2} ${VIEW} ${VIEW}`}
                className="w-full max-w-[480px]"
                role="img"
                aria-label="Sub-agent dispatch chord diagram"
              >
                {/* Ribbons rendered first so arcs sit on top of them. */}
                {chordData.map((c, i) => {
                  const path = ribbonGen(c);
                  if (!path) return null;
                  return (
                    <Tooltip key={`r-${i}`}>
                      <TooltipTrigger asChild>
                        <path
                          d={path}
                          className="fill-chart-1/30 stroke-chart-1/40 transition-colors hover:fill-chart-1/55"
                          strokeWidth={0.5}
                        />
                      </TooltipTrigger>
                      <TooltipContent>
                        <div className="space-y-0.5 text-[11px]">
                          <div className="font-medium">
                            {allLabels[c.source.index]} ↔ {allLabels[c.target.index]}
                          </div>
                          <div className="num text-muted-foreground">
                            {formatCount(c.source.value)} dispatches
                          </div>
                        </div>
                      </TooltipContent>
                    </Tooltip>
                  );
                })}

                {/* Arcs (groups) + radial labels. */}
                {chordData.groups.map((g, i) => {
                  const isProject = i < splitIdx;
                  const total = matrix[i].reduce((a, b) => a + b, 0);
                  const path = arcGen(g);
                  if (!path) return null;
                  const angle = (g.startAngle + g.endAngle) / 2;
                  const labelR = OUTER_R + 12;
                  const lx = Math.cos(angle - Math.PI / 2) * labelR;
                  const ly = Math.sin(angle - Math.PI / 2) * labelR;
                  return (
                    <Tooltip key={`a-${i}`}>
                      <TooltipTrigger asChild>
                        <g>
                          <path
                            d={path}
                            className={cn(
                              isProject ? 'fill-chart-1/70' : 'fill-chart-2/70',
                              'transition-opacity hover:opacity-100',
                            )}
                          />
                          <text
                            x={lx}
                            y={ly}
                            textAnchor={lx > 0 ? 'start' : 'end'}
                            dy="0.35em"
                            className="pointer-events-none fill-muted-foreground"
                            fontSize="9"
                          >
                            {(allLabels[i] ?? '').slice(0, 18)}
                          </text>
                        </g>
                      </TooltipTrigger>
                      <TooltipContent>
                        <div className="space-y-0.5 text-[11px]">
                          <div className="font-medium">{allLabels[i]}</div>
                          <div className="num text-muted-foreground">
                            {isProject ? 'project' : 'agent type'} · {formatCount(total)} dispatches
                          </div>
                        </div>
                      </TooltipContent>
                    </Tooltip>
                  );
                })}
              </svg>
            </div>
          )}
          <ChartLegend
            className="mt-3"
            items={[
              { kind: 'high', label: 'project arc' },
              { kind: 'mid',  label: 'agent-type arc' },
              { kind: 'low',  label: 'dispatch ribbon' },
            ]}
          />
        </CardContent>
      </Card>

      {/* Stat strip */}
      <div className="grid gap-3 md:grid-cols-4">
        <StatBox
          kicker="Parent sessions"
          value={formatCount(parentTotal)}
          tone="primary"
          sub="dispatched at least one sub-agent"
        />
        <StatBox
          kicker="Sub-agent runs"
          value={formatCount(childTotal)}
          sub={avgMs != null ? `avg ${formatDuration(avgMs)}` : 'avg —'}
        />
        <StatBox
          kicker="Error rate"
          value={childTotal > 0 ? formatPercent(errRate) : '—'}
          tone={errRate > 0.05 ? 'destructive' : 'positive'}
          sub={`${formatCount(errorTotal)} of ${formatCount(childTotal)}`}
        />
        <StatBox
          kicker="Sub-agent primitives"
          value={formatCount(primitives.length)}
          tone="muted"
          sub="mapped to Component 7"
        />
      </div>

      {/* Primitives ranked */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Sub-agent primitives</CardTitle>
          <CardDescription className="text-xs">
            ROI detector · evaluator template · sprint contract · planner-generator-evaluator triad — sorted by leverage
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingCharter ? (
            <Skeleton className="h-32 w-full" />
          ) : primitives.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">
              No primitives mapped to <code>component: sub-agents</code> yet.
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
