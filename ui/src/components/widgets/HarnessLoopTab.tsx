import { useEffect, useMemo, useRef, useState } from 'react';
import { Repeat } from 'lucide-react';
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
import { useHarnessCharter, useSessions } from '@/hooks/useApi';
import { formatCount, formatPercentRaw } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  forceCenter,
  forceLink,
  forceManyBody,
  forceSimulation,
  type Simulation,
  type SimulationNodeDatum,
} from 'd3-force';
import type { CharterPrimitive } from '@/lib/api';

// ─── Loop graph data — the canonical agent loop ────────────────────────────

type LoopNodeKind = 'model' | 'tool' | 'result' | 'context';
type LoopHealth = 'ok' | 'warn' | 'pulse';
type LoopNode = SimulationNodeDatum & {
  id: string;
  kind: LoopNodeKind;
  label: string;
  health: LoopHealth;
};
type LoopLink = { source: string; target: string };

const LOOP_NODES: LoopNode[] = [
  { id: 'model',   kind: 'model',   label: 'Model',   health: 'ok' },
  { id: 'tool',    kind: 'tool',    label: 'Tool',    health: 'pulse' },
  { id: 'result',  kind: 'result',  label: 'Result',  health: 'ok' },
  { id: 'context', kind: 'context', label: 'Context', health: 'warn' },
];

const LOOP_LINKS: LoopLink[] = [
  { source: 'model',   target: 'tool' },
  { source: 'tool',    target: 'result' },
  { source: 'result',  target: 'context' },
  { source: 'context', target: 'model' },
];

const VIEW_W = 480;
const VIEW_H = 280;

// ─── Component ─────────────────────────────────────────────────────────────

export function HarnessLoopTab() {
  const qc = useQueryClient();
  const { data: charter, isLoading: loadingCharter } = useHarnessCharter();
  const { data: sessionsData, isLoading: loadingSessions } = useSessions('30d', 50);
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);

  const primitives = useMemo(
    () => (charter?.primitives ?? []).filter((p) => p.component === 'agent-loop'),
    [charter],
  );
  const hero = primitives.filter((p) => p.tier === 'priority').slice(0, 1);
  const sessions = sessionsData?.items ?? [];

  // Iteration distribution from tool_count per session in last 30d. Premature-
  // wrap heuristic: assistant_turns > 1 with tool_count == 0 means the model
  // wrapped without taking action.
  const loopStats = useMemo(() => {
    if (sessions.length === 0) {
      return { medianIters: 0, p95Iters: 0, prematureRate: 0, sampledSessions: 0 };
    }
    const tools = sessions.map((s) => s.tool_count).sort((a, b) => a - b);
    const median = tools[Math.floor(tools.length / 2)] ?? 0;
    const p95 = tools[Math.min(tools.length - 1, Math.floor(tools.length * 0.95))] ?? 0;
    const premature = sessions.filter((s) => s.assistant_turns > 1 && s.tool_count === 0).length;
    return {
      medianIters: median,
      p95Iters: p95,
      prematureRate: premature / sessions.length,
      sampledSessions: sessions.length,
    };
  }, [sessions]);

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
        <Repeat className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Loop</h2>
            <Badge variant="outline" className="text-[10px]">Component 1 · Agent loop</Badge>
            <Badge variant="outline" className="text-[10px]">Axiom 1 · Model reasons, harness enforces</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Reasoning loop health · iteration count · premature-wrap detection
          </p>
        </div>
      </div>

      {/* Per-tab hero — top-1 priority gap for this component */}
      {hero.length > 0 ? (
        <HeroStrip hero={hero} onApply={(p) => setApplyTarget(p)} />
      ) : (
        <Card className="bg-muted/20">
          <CardContent className="px-4 py-6 text-center text-xs italic text-muted-foreground">
            No priority gaps for this component right now — the loop reads quiet.
          </CardContent>
        </Card>
      )}

      {/* Primary viz — d3 force-directed loop topology */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Loop topology</CardTitle>
          <CardDescription className="text-xs">
            The canonical agent loop · node colour = health · pulse = active node · edges = state transitions
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingSessions ? (
            <Skeleton className="h-[280px] w-full" />
          ) : (
            <LoopForceGraph />
          )}
          <ChartLegend
            className="mt-3"
            items={[
              { kind: 'mid',  label: 'healthy' },
              { kind: 'high', label: 'warn' },
              { kind: 'now',  label: 'currently active' },
              { kind: 'peak', label: 'premature-wrap risk' },
            ]}
          />
        </CardContent>
      </Card>

      {/* Loop stats — operational body */}
      <div className="grid gap-3 md:grid-cols-4">
        <StatBox
          kicker="Median iterations"
          value={formatCount(loopStats.medianIters)}
          sub={`of ${formatCount(loopStats.sampledSessions)} sessions · 30d`}
        />
        <StatBox
          kicker="P95 iterations"
          value={formatCount(loopStats.p95Iters)}
          tone="primary"
          sub="upper-tail loop length"
        />
        <StatBox
          kicker="Premature-wrap rate"
          value={formatPercentRaw(loopStats.prematureRate * 100)}
          tone={loopStats.prematureRate > 0.1 ? 'destructive' : 'positive'}
          sub="sessions with no tool calls"
        />
        <StatBox
          kicker="Loop primitives"
          value={formatCount(primitives.length)}
          tone="muted"
          sub="mapped to Component 1"
        />
      </div>

      {/* Primitives ranked */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Loop primitives</CardTitle>
          <CardDescription className="text-xs">
            Doctrine-mapped primitives that regulate the agent loop · ranked by leverage
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingCharter ? (
            <Skeleton className="h-32 w-full" />
          ) : primitives.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">
              No primitives mapped to <code>component: agent-loop</code> in <code>harness-doctrine-map.yml</code> yet.
              Extend the YAML to surface investments here.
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

// ─── d3 force-directed graph ───────────────────────────────────────────────
//
// React owns the SVG; d3-force only computes node positions. Each tick pushes
// fresh coordinates into state and re-renders. The simulation runs once on
// mount and is stopped on unmount — no imperative d3 selections.

function LoopForceGraph() {
  const svgRef = useRef<SVGSVGElement>(null);
  const [nodes, setNodes] = useState<LoopNode[]>(() => LOOP_NODES.map((n) => ({ ...n })));
  const links = useRef<LoopLink[]>(LOOP_LINKS.map((l) => ({ ...l })));

  useEffect(() => {
    const simNodes = LOOP_NODES.map((n) => ({ ...n }));
    const simLinks = LOOP_LINKS.map((l) => ({ ...l }));

    const sim: Simulation<LoopNode, undefined> = forceSimulation<LoopNode>(simNodes)
      .force(
        'link',
        forceLink<LoopNode, LoopLink>(simLinks)
          .id((d) => d.id)
          .distance(140)
          .strength(0.6),
      )
      .force('charge', forceManyBody().strength(-380))
      .force('center', forceCenter(VIEW_W / 2, VIEW_H / 2))
      .alphaDecay(0.03);

    sim.on('tick', () => {
      setNodes(simNodes.map((n) => ({ ...n })));
    });

    return () => {
      sim.stop();
    };
  }, []);

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
      className="w-full"
      role="img"
      aria-label="Agent loop topology — model, tool, result, context"
    >
      <defs>
        <marker
          id="loop-arrow"
          viewBox="0 -5 10 10"
          refX="20"
          refY="0"
          markerWidth="6"
          markerHeight="6"
          orient="auto"
        >
          <path d="M0,-5L10,0L0,5" className="fill-border" />
        </marker>
      </defs>

      {/* Edges */}
      {links.current.map((l, i) => {
        const source = nodes.find((n) => n.id === l.source);
        const target = nodes.find((n) => n.id === l.target);
        if (!source || !target) return null;
        return (
          <line
            key={i}
            x1={source.x ?? 0}
            y1={source.y ?? 0}
            x2={target.x ?? 0}
            y2={target.y ?? 0}
            className="stroke-border"
            strokeWidth={1.5}
            markerEnd="url(#loop-arrow)"
          />
        );
      })}

      {/* Nodes */}
      {nodes.map((n) => (
        <Tooltip key={n.id}>
          <TooltipTrigger asChild>
            <g transform={`translate(${n.x ?? 0}, ${n.y ?? 0})`} className="cursor-default">
              {n.health === 'pulse' && (
                <circle r={32} className="fill-chart-1/15">
                  <animate attributeName="r" from="22" to="36" dur="1.6s" repeatCount="indefinite" />
                  <animate attributeName="opacity" from="0.6" to="0" dur="1.6s" repeatCount="indefinite" />
                </circle>
              )}
              <circle
                r={22}
                className={cn(
                  'stroke-2 transition-colors',
                  n.health === 'ok'    && 'fill-chart-2/15 stroke-chart-2/60',
                  n.health === 'warn'  && 'fill-chart-1/15 stroke-chart-1/60',
                  n.health === 'pulse' && 'fill-chart-1/30 stroke-chart-1',
                )}
              />
              <text
                textAnchor="middle"
                dy="0.35em"
                className="pointer-events-none fill-foreground font-medium"
                fontSize="11"
              >
                {n.label}
              </text>
            </g>
          </TooltipTrigger>
          <TooltipContent>
            <div className="space-y-0.5 text-[11px]">
              <div className="font-medium">{n.label}</div>
              <div className="text-muted-foreground">
                {n.kind === 'model'   && 'Reasoning step — model emits intents'}
                {n.kind === 'tool'    && 'Action step — model invokes a tool'}
                {n.kind === 'result'  && 'Observation step — tool result returns'}
                {n.kind === 'context' && 'State step — context updates'}
              </div>
            </div>
          </TooltipContent>
        </Tooltip>
      ))}
    </svg>
  );
}
