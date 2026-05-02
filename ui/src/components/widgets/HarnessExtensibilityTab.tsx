import { useMemo, useState } from 'react';
import { Puzzle } from 'lucide-react';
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
import { useHarnessCharter, useHarnessSkills, useHarnessMcp } from '@/hooks/useApi';
import { formatCount } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  hierarchy as d3hierarchy,
  cluster as d3cluster,
  type HierarchyPointNode,
} from 'd3-hierarchy';
import type { CharterPrimitive } from '@/lib/api';

const VIEW = 520;
const RADIUS = VIEW / 2 - 80;

type ExtTier = 'hook' | 'skill' | 'plugin' | 'mcp';
type ExtNode = {
  name: string;
  kind: 'root' | 'tier' | 'leaf';
  tier?: ExtTier;
  deployed?: boolean;
  children?: ExtNode[];
};

const TIER_ORDER: ExtTier[] = ['hook', 'skill', 'plugin', 'mcp'];
const TIER_LABEL: Record<ExtTier, string> = {
  hook:   'Hook',
  skill:  'Skill',
  plugin: 'Plugin',
  mcp:    'MCP',
};

export function HarnessExtensibilityTab() {
  const qc = useQueryClient();
  const { data: charter, isLoading: loadingCharter } = useHarnessCharter();
  const { data: skills } = useHarnessSkills('30d');
  const { data: mcp } = useHarnessMcp('30d');
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);

  const primitives = useMemo(
    () => (charter?.primitives ?? []).filter((p) => p.component === 'extensibility'),
    [charter],
  );
  const hero = primitives.filter((p) => p.tier === 'priority').slice(0, 1);

  // Hand-build the hierarchy. Tier branches always render even when empty so
  // the visual surface communicates absence at a glance — an empty branch
  // gets a single muted leaf labelled "— empty —".
  const treeRoot = useMemo<ExtNode>(() => {
    const tiers: Record<ExtTier, ExtNode> = {
      hook:   { name: TIER_LABEL.hook,   kind: 'tier', tier: 'hook',   children: [] },
      skill:  { name: TIER_LABEL.skill,  kind: 'tier', tier: 'skill',  children: [] },
      plugin: { name: TIER_LABEL.plugin, kind: 'tier', tier: 'plugin', children: [] },
      mcp:    { name: TIER_LABEL.mcp,    kind: 'tier', tier: 'mcp',    children: [] },
    };

    // Charter primitives → tier leaves keyed by extension_tier. Drop tiers
    // we don't render here (agent / claude-md / command live in other tabs).
    for (const p of primitives) {
      const t = p.extension_tier;
      if (t === 'hook' || t === 'skill' || t === 'plugin' || t === 'mcp') {
        tiers[t].children!.push({
          name: p.title,
          kind: 'leaf',
          tier: t,
          deployed: p.deployed,
        });
      }
    }

    // Skills surface — operational data from /api/harness/skills.
    for (const s of (skills?.items ?? []).slice(0, 12)) {
      tiers.skill.children!.push({
        name: s.label,
        kind: 'leaf',
        tier: 'skill',
        deployed: true,
      });
    }
    // MCP servers — operational data from /api/harness/mcp.
    for (const server of (mcp?.servers ?? []).slice(0, 8)) {
      tiers.mcp.children!.push({
        name: server.server,
        kind: 'leaf',
        tier: 'mcp',
        deployed: true,
      });
    }

    return {
      name: 'Extensibility',
      kind: 'root',
      children: TIER_ORDER.map((t) => {
        const branch = tiers[t];
        if (branch.children!.length === 0) {
          return {
            ...branch,
            children: [{ name: '— empty —', kind: 'leaf' as const, tier: t, deployed: false }],
          };
        }
        return branch;
      }),
    };
  }, [primitives, skills, mcp]);

  // d3 cluster() lays nodes out on equal-radius rings — perfect for a
  // dendrogram. We compute angles + radii here and render with React.
  const radialNodes = useMemo(() => {
    const root = d3hierarchy<ExtNode>(treeRoot);
    d3cluster<ExtNode>().size([2 * Math.PI, RADIUS])(root);
    return root.descendants() as HierarchyPointNode<ExtNode>[];
  }, [treeRoot]);

  const onApplied = () => {
    if (applyTarget) toast.success(`Installed ${applyTarget.title}`);
    setApplyTarget(null);
    qc.invalidateQueries({ queryKey: ['harness-charter'] });
    qc.invalidateQueries({ queryKey: ['actions-log'] });
  };
  const action = applyTarget ? primitiveToActionRequest(applyTarget) : null;

  // Stats
  const skillCount = skills?.items?.length ?? 0;
  const mcpCount = mcp?.servers?.length ?? 0;
  const totalLeaves = radialNodes.filter((n) => !n.children).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <Puzzle className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Extensibility</h2>
            <Badge variant="outline" className="text-[10px]">Component 5 · Extensibility</Badge>
            <Badge variant="outline" className="text-[10px]">Axiom 4 · Context as scarce resource</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Hooks · skills · plugins · MCP — graduated by extension cost-tier. Subsumes the prior Skills and MCP tabs.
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

      {/* Primary viz — radial dendrogram */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Extension surface · radial</CardTitle>
          <CardDescription className="text-xs">
            Root = Extensibility · ring 1 = tiers (hook → mcp, ascending context cost) · ring 2 = deployed items
            and gap primitives.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-center">
            <svg
              viewBox={`-${VIEW / 2} -${VIEW / 2} ${VIEW} ${VIEW}`}
              className="w-full max-w-[520px]"
              role="img"
              aria-label="Extensibility radial dendrogram"
            >
              {/* Edges first so nodes render on top. */}
              {radialNodes
                .filter((n) => n.parent)
                .map((n, i) => {
                  const parent = n.parent!;
                  const x1 = Math.cos(parent.x - Math.PI / 2) * parent.y;
                  const y1 = Math.sin(parent.x - Math.PI / 2) * parent.y;
                  const x2 = Math.cos(n.x - Math.PI / 2) * n.y;
                  const y2 = Math.sin(n.x - Math.PI / 2) * n.y;
                  return (
                    <line
                      key={`e-${i}`}
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      className="stroke-border"
                      strokeWidth={1}
                    />
                  );
                })}

              {/* Nodes + labels. */}
              {radialNodes.map((n, i) => {
                const x = Math.cos(n.x - Math.PI / 2) * n.y;
                const y = Math.sin(n.x - Math.PI / 2) * n.y;
                const isLeaf = !n.children;
                const isRoot = n.depth === 0;
                const r = isRoot ? 8 : isLeaf ? 4 : 6;
                const colorClass = isRoot
                  ? 'fill-foreground'
                  : !isLeaf
                  ? 'fill-chart-1/70'
                  : n.data.deployed
                  ? 'fill-chart-2'
                  : 'fill-muted-foreground/40';

                // Radial label — tier branches sit inside the ring; leaves
                // hang off the outer edge with rotation so long names fit.
                const labelOffset = isLeaf ? 10 : 6;
                const lx = Math.cos(n.x - Math.PI / 2) * (n.y + labelOffset);
                const ly = Math.sin(n.x - Math.PI / 2) * (n.y + labelOffset);
                const rotateDeg = (n.x * 180) / Math.PI - 90;
                const flipped = rotateDeg > 90;
                const labelAngle = flipped ? rotateDeg + 180 : rotateDeg;
                const textAnchor = flipped ? 'end' : 'start';

                return (
                  <Tooltip key={`n-${i}`}>
                    <TooltipTrigger asChild>
                      <g>
                        <circle
                          cx={x}
                          cy={y}
                          r={r}
                          className={cn(colorClass, 'transition-opacity')}
                        />
                        {!isRoot && (
                          <text
                            x={lx}
                            y={ly}
                            textAnchor={textAnchor}
                            transform={isLeaf ? `rotate(${labelAngle}, ${lx}, ${ly})` : undefined}
                            dy="0.35em"
                            fontSize={isLeaf ? 8 : 10}
                            className={cn(
                              'pointer-events-none',
                              isLeaf ? 'fill-muted-foreground' : 'fill-foreground',
                            )}
                          >
                            {n.data.name.slice(0, 22)}
                          </text>
                        )}
                      </g>
                    </TooltipTrigger>
                    <TooltipContent>
                      <div className="space-y-0.5 text-[11px]">
                        <div className="font-medium">{n.data.name}</div>
                        <div className="text-muted-foreground">
                          {isRoot
                            ? 'Component 5 root'
                            : isLeaf
                            ? `${n.data.deployed ? 'deployed' : 'gap'} · ${n.data.tier ?? '—'}`
                            : `tier · ${n.data.tier ?? '—'}`}
                        </div>
                      </div>
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </svg>
          </div>
          <ChartLegend
            className="mt-3"
            items={[
              { kind: 'high', label: 'tier branch' },
              { kind: 'mid',  label: 'deployed leaf' },
              { kind: 'low',  label: 'gap leaf' },
            ]}
          />
        </CardContent>
      </Card>

      {/* Stat strip */}
      <div className="grid gap-3 md:grid-cols-4">
        <StatBox
          kicker="Skills tracked"
          value={formatCount(skillCount)}
          tone="primary"
          sub="from /api/harness/skills"
        />
        <StatBox
          kicker="MCP servers"
          value={formatCount(mcpCount)}
          sub="active in 30d"
        />
        <StatBox
          kicker="Surface leaves"
          value={formatCount(totalLeaves)}
          sub="deployed + gap items"
        />
        <StatBox
          kicker="Extensibility primitives"
          value={formatCount(primitives.length)}
          tone="muted"
          sub="mapped to Component 5"
        />
      </div>

      {/* Primitives ranked */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Extensibility primitives</CardTitle>
          <CardDescription className="text-xs">
            Hooks · skills · plugins · MCP investments · doc-gardening · golden-principles — sorted by leverage
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingCharter ? (
            <Skeleton className="h-32 w-full" />
          ) : primitives.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">
              No primitives mapped to <code>component: extensibility</code> yet.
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
