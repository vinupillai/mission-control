import { useMemo, useState } from 'react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { StatBox } from '@/components/widgets/StatBox';
import { useHarnessGraph } from '@/hooks/useApi';
import { formatCount, formatCountUnit } from '@/lib/format';
import { cn } from '@/lib/utils';
import { usePreference } from '@/lib/preferences';
import type { HarnessNode, HarnessGraphResponse, Range } from '@/lib/api';

const RANGES: { value: Range; label: string }[] = [
  { value: '7d',  label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'all', label: 'All' },
];

const VW = 980;
const VH = 560;
const CX = VW / 2;
const CY = VH / 2;

// Concentric ring radii — projects ring 0 (centre cluster), tools ring 1,
// MCP ring 2, models ring 3. Tuned for a 980×560 viewport.
const R = { project: 90, tool: 200, mcp: 280, model: 130 };

export function HarnessGraphTab() {
  const [{ value: range }, setRange] = usePreference('range.harness');
  const { data, isLoading } = useHarnessGraph(range);

  return (
    <div className="space-y-6">
      <Header range={range} onRange={(v) => setRange({ value: v })} summary={data?.summary} />
      {isLoading ? (
        <Skeleton className="h-[560px] w-full rounded-lg" />
      ) : !data || data.nodes.length === 0 ? (
        <EmptyGraph />
      ) : (
        <GraphCanvas data={data} />
      )}
    </div>
  );
}

// ─── Header ─────────────────────────────────────────────────────────────────

function Header({
  range, onRange, summary,
}: {
  range: Range;
  onRange: (r: Range) => void;
  summary?: HarnessGraphResponse['summary'];
}) {
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center">
            <h2 className="text-base font-semibold">Entity graph</h2>
            <Badge variant="outline" className="ml-2 text-[10px]">Cross-cutting</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Projects · tools · MCP · models — edges weighted by call count
          </p>
        </div>
        <Tabs value={range} onValueChange={(v) => onRange(v as Range)}>
          <TabsList className="h-8">
            {RANGES.map((r) => (
              <TabsTrigger key={r.value} value={r.value} className="h-6 px-3 text-xs">
                {r.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatBox kicker="Nodes"    value={formatCount(summary?.nodes ?? 0)}    sub={`${formatCountUnit(summary?.edges ?? 0, 'edge')}`} />
        <StatBox kicker="Projects" value={formatCount(summary?.projects ?? 0)} tone="primary" sub="centre cluster" />
        <StatBox kicker="Tools"    value={formatCount(summary?.tools ?? 0)}    tone="positive" sub="ring 1 — built-ins" />
        <StatBox kicker="MCP"      value={formatCount(summary?.mcp ?? 0)}      tone="peak"     sub="ring 2 — extensions" />
      </div>
    </div>
  );
}

// ─── Graph canvas ───────────────────────────────────────────────────────────

type LaidOutNode = HarnessNode & { x: number; y: number; radius: number };

function layoutNodes(nodes: HarnessNode[]): LaidOutNode[] {
  const groups: Record<HarnessNode['kind'], HarnessNode[]> = {
    project: [], tool: [], mcp: [], model: [],
  };
  for (const n of nodes) groups[n.kind].push(n);

  const placed: LaidOutNode[] = [];

  // Projects — single tight ring near centre, sorted clockwise by calls.
  groups.project.sort((a, b) => b.calls - a.calls);
  const projectRadius = groups.project.length === 1 ? 0 : R.project;
  groups.project.forEach((n, i) => {
    const a = (i / Math.max(groups.project.length, 1)) * Math.PI * 2 - Math.PI / 2;
    placed.push({
      ...n,
      x: CX + Math.cos(a) * projectRadius,
      y: CY + Math.sin(a) * projectRadius,
      radius: nodeRadius(n),
    });
  });

  // Tools — outer ring, evenly spaced, sorted by calls so heaviest tools sit
  // toward the top. Slight radius wobble keeps it from looking like a wheel.
  groups.tool.sort((a, b) => b.calls - a.calls);
  groups.tool.forEach((n, i) => {
    const a = (i / Math.max(groups.tool.length, 1)) * Math.PI * 2 - Math.PI / 2;
    const r = R.tool + (i % 2 === 0 ? 12 : -12);
    placed.push({ ...n, x: CX + Math.cos(a) * r, y: CY + Math.sin(a) * r, radius: nodeRadius(n) });
  });

  // MCP servers — outermost ring. Group by server slug so all tools from the
  // same MCP server sit adjacent (gives the eye a story even with no edges).
  groups.mcp.sort((a, b) => (a.server ?? '').localeCompare(b.server ?? '') || (b.calls - a.calls));
  groups.mcp.forEach((n, i) => {
    const a = (i / Math.max(groups.mcp.length, 1)) * Math.PI * 2 + Math.PI / 6;
    const r = R.mcp + (i % 3) * 14;
    placed.push({ ...n, x: CX + Math.cos(a) * r, y: CY + Math.sin(a) * r, radius: nodeRadius(n) });
  });

  // Models — small ring inside the project cluster (it visually anchors the
  // centre while staying out of the way).
  groups.model.sort((a, b) => b.calls - a.calls);
  groups.model.forEach((n, i) => {
    const a = (i / Math.max(groups.model.length, 1)) * Math.PI * 2 + Math.PI / 4;
    placed.push({
      ...n,
      x: CX + Math.cos(a) * R.model,
      y: CY + Math.sin(a) * R.model,
      radius: nodeRadius(n),
    });
  });

  return placed;
}

function nodeRadius(n: HarnessNode): number {
  // sqrt scaling so a 1000-call node is ~3× the radius of a 100-call node.
  const base = n.kind === 'project' ? 14 : n.kind === 'model' ? 10 : 7;
  return base + Math.min(18, Math.sqrt(n.calls) * 0.5);
}

function GraphCanvas({ data }: { data: HarnessGraphResponse }) {
  const drillNav = useDrillNav();
  const [hoverId, setHoverId] = useState<string | null>(null);

  const placed = useMemo(() => layoutNodes(data.nodes), [data.nodes]);
  const byId = useMemo(() => Object.fromEntries(placed.map((n) => [n.id, n])), [placed]);
  const maxEdge = useMemo(
    () => Math.max(1, ...data.edges.map((e) => e.calls)),
    [data.edges],
  );

  // Neighbour-set for hover highlighting — every edge that touches `hoverId`.
  const neighbours = useMemo(() => {
    if (!hoverId) return new Set<string>();
    const set = new Set<string>([hoverId]);
    for (const e of data.edges) {
      if (e.source === hoverId) set.add(e.target);
      if (e.target === hoverId) set.add(e.source);
    }
    return set;
  }, [hoverId, data.edges]);

  const isFaded = (id: string) => hoverId !== null && !neighbours.has(id);

  const onNodeClick = (n: HarnessNode) => {
    if (n.kind === 'project') {
      drillNav(`/project/${n.label}`, `Project · ${n.label}`);
    } else if (n.kind === 'mcp') {
      // MCP node ids are `mcp:mcp__<server>__<tool>`. The tool-detail route
      // expects the canonical `mcp__server__tool` form so identical short
      // labels across servers don't collide.
      const fullName = n.id.replace(/^mcp:/, '');
      drillNav(
        `/tool-detail/${encodeURIComponent(fullName)}`,
        `Tool · ${n.label}`,
      );
    } else if (n.kind === 'tool') {
      drillNav(
        `/tool-detail/${encodeURIComponent(n.label)}`,
        `Tool · ${n.label}`,
      );
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <CardTitle className="text-sm">Continuous radial graph</CardTitle>
            <CardDescription className="text-xs">
              Hover any node to highlight its neighbours · click projects/tools to drill in
            </CardDescription>
          </div>
          <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
            <span className="num text-2xl font-semibold tracking-tight">
              {formatCount(data.summary.edges)}
            </span>
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              edges
            </span>
          </span>
        </div>
      </CardHeader>
      <CardContent>
        <div className="relative">
          <svg
            viewBox={`0 0 ${VW} ${VH}`}
            className="w-full max-h-[640px]"
            role="img"
            aria-label="Entity graph"
          >
            {/* Faint ring guides — quietly cue the radial structure */}
            <g aria-hidden="true">
              {[R.model, R.project, R.tool, R.mcp].map((r) => (
                <circle
                  key={r}
                  cx={CX} cy={CY} r={r}
                  fill="none"
                  stroke="hsl(var(--border))"
                  strokeWidth={0.6}
                  strokeDasharray="2 4"
                  opacity={0.35}
                />
              ))}
            </g>

            {/* Edges — drawn under the nodes */}
            <g>
              {data.edges.map((e) => {
                const a = byId[e.source]; const b = byId[e.target];
                if (!a || !b) return null;
                const w = 0.4 + (e.calls / maxEdge) * 3.2;
                const isHot = hoverId !== null && (e.source === hoverId || e.target === hoverId);
                const fade = hoverId !== null && !isHot;
                return (
                  <EdgeArc key={`${e.source}->${e.target}`}
                    a={a} b={b}
                    width={w}
                    hot={isHot}
                    fade={fade}
                    calls={e.calls}
                  />
                );
              })}
            </g>

            {/* Nodes */}
            <g>
              {placed.map((n) => (
                <NodeMark key={n.id}
                  node={n}
                  isHover={hoverId === n.id}
                  isFaded={isFaded(n.id)}
                  onEnter={() => setHoverId(n.id)}
                  onLeave={() => setHoverId((id) => (id === n.id ? null : id))}
                  onClick={() => onNodeClick(n)}
                />
              ))}
            </g>

            {/* Centre crosshair when nothing is hovered */}
            {hoverId === null && (
              <text x={CX} y={CY + 4} textAnchor="middle" className="fill-muted-foreground text-[10px]">
                hover · click
              </text>
            )}
          </svg>
        </div>
        <ChartLegend
          className="mt-3 justify-end"
          items={[
            { kind: 'high',   label: 'project · centre' },
            { kind: 'mid',    label: 'tool · ring 1' },
            { kind: 'peak',   label: 'mcp · ring 2' },
            { kind: 'series', label: 'model · inner' },
            { kind: 'errors', label: 'has errors' },
            { kind: 'mid',    label: 'edge weight = calls' },
            { kind: 'peak',   label: 'edge highlighted' },
          ]}
        />
      </CardContent>
    </Card>
  );
}

function EdgeArc({
  a, b, width, hot, fade, calls,
}: {
  a: LaidOutNode; b: LaidOutNode;
  width: number; hot: boolean; fade: boolean; calls: number;
}) {
  // Quadratic bezier with control point pulled toward centre — gives the
  // graph its "drawn radial" look instead of a star burst.
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const towardCenterX = mx + (CX - mx) * 0.18;
  const towardCenterY = my + (CY - my) * 0.18;
  const d = `M${a.x.toFixed(1)},${a.y.toFixed(1)} Q${towardCenterX.toFixed(1)},${towardCenterY.toFixed(1)} ${b.x.toFixed(1)},${b.y.toFixed(1)}`;
  const stroke = hot ? 'hsl(var(--chart-5))' : 'hsl(var(--chart-2))';
  const opacity = hot ? 0.85 : fade ? 0.05 : 0.22;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <path
          d={d}
          fill="none"
          stroke={stroke}
          strokeWidth={width}
          opacity={opacity}
          style={{ transition: 'opacity 120ms, stroke 120ms' }}
        />
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        <div className="font-medium">{a.label} → {b.label}</div>
        <div className="num text-muted-foreground">{formatCountUnit(calls, 'call')}</div>
      </TooltipContent>
    </Tooltip>
  );
}

function NodeMark({
  node, isHover, isFaded, onEnter, onLeave, onClick,
}: {
  node: LaidOutNode;
  isHover: boolean;
  isFaded: boolean;
  onEnter: () => void;
  onLeave: () => void;
  onClick: () => void;
}) {
  const colour =
    node.kind === 'project' ? 'hsl(var(--chart-1))' :
    node.kind === 'tool'    ? 'hsl(var(--chart-2))' :
    node.kind === 'mcp'     ? 'hsl(var(--chart-5))' :
                              'hsl(var(--chart-3))';
  const ring = isHover ? 2.5 : 0;
  const opacity = isFaded ? 0.18 : 1;
  const labelDy = node.kind === 'project' ? 0 : node.radius + 12;
  const showLabel = node.kind === 'project' || node.kind === 'model' || isHover || node.calls > 0;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <g
          onMouseEnter={onEnter}
          onMouseLeave={onLeave}
          onFocus={onEnter}
          onBlur={onLeave}
          onClick={onClick}
          tabIndex={0}
          role="button"
          aria-label={`${node.kind} · ${node.label}`}
          className="cursor-pointer focus:outline-none"
          style={{ opacity, transition: 'opacity 120ms' }}
        >
          <circle
            cx={node.x} cy={node.y} r={node.radius}
            fill={colour}
            fillOpacity={node.kind === 'project' ? 0.85 : 0.7}
            stroke={(node.errors ?? 0) > 0 ? 'hsl(var(--destructive))' : colour}
            strokeWidth={(node.errors ?? 0) > 0 ? 1.4 : ring}
          />
          {isHover && (
            <circle
              cx={node.x} cy={node.y} r={node.radius + 4}
              fill="none"
              stroke={colour}
              strokeWidth={1}
              opacity={0.5}
            />
          )}
          {showLabel && (
            <text
              x={node.x}
              y={node.y + labelDy}
              textAnchor="middle"
              className={cn(
                'pointer-events-none select-none num text-[10px]',
                isHover ? 'fill-foreground font-semibold' : 'fill-muted-foreground',
              )}
            >
              {truncate(node.label, 14)}
            </text>
          )}
        </g>
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        <div className="flex items-center gap-1.5 font-medium">
          <Badge variant="outline" className="font-mono text-[9px]">{node.kind}</Badge>
          {node.label}
        </div>
        {node.server && <div className="text-muted-foreground">server: {node.server}</div>}
        <div className="num text-muted-foreground">
          {formatCountUnit(node.calls, 'call')} · {formatCountUnit(node.sessions, 'session')}
        </div>
        {(node.errors ?? 0) > 0 && (
          <div className="num text-destructive">{formatCountUnit(node.errors!, 'error')}</div>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function EmptyGraph() {
  return (
    <Card>
      <CardContent className="flex flex-col items-center justify-center gap-2 py-16 text-center">
        <p className="text-sm font-medium">No graph data yet</p>
        <p className="max-w-md text-xs text-muted-foreground">
          The graph populates as Claude Code sessions accumulate tool calls. Once a few sessions
          have been synced, projects, tools, MCP servers, and models will appear here connected
          by usage edges.
        </p>
      </CardContent>
    </Card>
  );
}
