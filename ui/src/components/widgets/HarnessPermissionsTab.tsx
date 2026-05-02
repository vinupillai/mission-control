import { useMemo, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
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
import { useHarnessCharter, useHarnessPermissions } from '@/hooks/useApi';
import { formatCount, formatPercent } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  sankey as d3sankey,
  sankeyLinkHorizontal,
  type SankeyGraph,
  type SankeyNode,
} from 'd3-sankey';
import type { CharterPrimitive, HarnessAuditEntry } from '@/lib/api';

const VIEW_W = 720;
const VIEW_H = 320;

// ─── Sankey graph types ────────────────────────────────────────────────────
//
// Three columns:
//   col 0  tool category (read / write / shell / network / mcp / other)
//   col 1  decision ring (user / sandbox / kernel)
//   col 2  outcome (granted / denied)
// Link weight = number of audit entries flowing along that path.

type NodeCategory = 'category' | 'ring' | 'outcome';
type SankeyN = { name: string; category: NodeCategory };
type SankeyL = { source: number; target: number; value: number };

// Tool-name → coarse category. Read tools first, then write/shell/etc.
function classifyTool(tool: string): string {
  const t = tool.toLowerCase();
  if (t.startsWith('mcp')) return 'mcp';
  if (/^(read|grep|glob|ls|cat|find|search)/.test(t)) return 'read';
  if (/^(write|edit|patch|str_replace|multiedit)/.test(t)) return 'write';
  if (/^(bash|exec|run|shell|launchctl|kill)/.test(t)) return 'shell';
  if (/^(fetch|curl|http|web|gh|git\s+push)/.test(t)) return 'network';
  return 'other';
}

const CATEGORY_ORDER = ['read', 'write', 'shell', 'network', 'mcp', 'other'] as const;
const RING_ORDER = ['user', 'sandbox', 'kernel'] as const;
const OUTCOME_ORDER = ['granted', 'denied'] as const;

function ringColourClass(ring: string): string {
  if (ring === 'user')    return 'fill-chart-2';
  if (ring === 'sandbox') return 'fill-chart-1';
  return 'fill-chart-5';
}

function ringStrokeClass(ring: string): string {
  if (ring === 'user')    return 'stroke-chart-2/40';
  if (ring === 'sandbox') return 'stroke-chart-1/40';
  return 'stroke-chart-5/40';
}

function outcomeColourClass(outcome: string): string {
  return outcome === 'granted' ? 'fill-chart-2/70' : 'fill-chart-5/70';
}

export function HarnessPermissionsTab() {
  const qc = useQueryClient();
  const { data: charter, isLoading: loadingCharter } = useHarnessCharter();
  const { data: perms, isLoading: loadingPerms } = useHarnessPermissions();
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);

  const primitives = useMemo(
    () => (charter?.primitives ?? []).filter((p) => p.component === 'permissions'),
    [charter],
  );
  const hero = primitives.filter((p) => p.tier === 'priority').slice(0, 1);

  // Build the 3-column sankey from the audit log. Each entry contributes one
  // unit of weight along category → ring → outcome.
  const sankeyGraph = useMemo(() => {
    const audit = perms?.audit ?? [];
    if (audit.length === 0) return null;

    // Aggregate edge weights by (category, ring) and (ring, outcome).
    const catRing = new Map<string, number>();
    const ringOut = new Map<string, number>();
    const catSet = new Set<string>();
    const ringSet = new Set<string>();
    const outcomeSet = new Set<string>();
    for (const a of audit as HarnessAuditEntry[]) {
      const cat = classifyTool(a.tool);
      const outcome = a.outcome === 'grant' ? 'granted' : 'denied';
      const k1 = `${cat}::${a.ring}`;
      const k2 = `${a.ring}::${outcome}`;
      catRing.set(k1, (catRing.get(k1) ?? 0) + 1);
      ringOut.set(k2, (ringOut.get(k2) ?? 0) + 1);
      catSet.add(cat); ringSet.add(a.ring); outcomeSet.add(outcome);
    }
    if (catRing.size === 0) return null;

    // Stable ordering: predefined arrays filtered to what's present.
    const cats     = CATEGORY_ORDER.filter((c) => catSet.has(c));
    const rings    = RING_ORDER.filter((r) => ringSet.has(r));
    const outcomes = OUTCOME_ORDER.filter((o) => outcomeSet.has(o));

    const nodes: SankeyN[] = [
      ...cats.map((c) => ({ name: c, category: 'category' as const })),
      ...rings.map((r) => ({ name: r, category: 'ring' as const })),
      ...outcomes.map((o) => ({ name: o, category: 'outcome' as const })),
    ];

    const idx = (name: string, cat: NodeCategory) =>
      nodes.findIndex((n) => n.name === name && n.category === cat);

    const links: SankeyL[] = [];
    for (const [k, v] of catRing) {
      const [c, r] = k.split('::');
      links.push({ source: idx(c, 'category'), target: idx(r, 'ring'), value: v });
    }
    for (const [k, v] of ringOut) {
      const [r, o] = k.split('::');
      links.push({ source: idx(r, 'ring'), target: idx(o, 'outcome'), value: v });
    }

    const layout = d3sankey<SankeyN, SankeyL>()
      .nodeWidth(14)
      .nodePadding(18)
      .extent([[10, 10], [VIEW_W - 10, VIEW_H - 20]]);

    return layout({
      nodes: nodes.map((n) => ({ ...n })),
      links: links.map((l) => ({ ...l })),
    }) as SankeyGraph<SankeyN, SankeyL>;
  }, [perms]);

  const linkPath = useMemo(() => sankeyLinkHorizontal<SankeyN, SankeyL>(), []);

  const onApplied = () => {
    if (applyTarget) toast.success(`Installed ${applyTarget.title}`);
    setApplyTarget(null);
    qc.invalidateQueries({ queryKey: ['harness-charter'] });
    qc.invalidateQueries({ queryKey: ['actions-log'] });
  };
  const action = applyTarget ? primitiveToActionRequest(applyTarget) : null;

  // Stat strip — pull from `summary` (always present) plus derived ring counts.
  const grants = perms?.summary.grants_30d ?? 0;
  const denies = perms?.summary.denies_30d ?? 0;
  const denyRate = perms?.summary.deny_rate ?? 0;
  const ringCount = perms?.rings.length ?? 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <ShieldCheck className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Permissions</h2>
            <Badge variant="outline" className="text-[10px]">Component 3 · Permission system</Badge>
            <Badge variant="outline" className="text-[10px]">Axiom 5 · Fail-closed</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Graduated authorisation · deny-first defaults · auto-approve baseline · multi-signer (Improvement #3)
          </p>
        </div>
      </div>

      {/* Per-tab hero — top-1 priority gap for this component */}
      {hero.length > 0 ? (
        <HeroStrip hero={hero} onApply={(p) => setApplyTarget(p)} />
      ) : (
        <Card className="bg-muted/20">
          <CardContent className="px-4 py-6 text-center text-xs italic text-muted-foreground">
            No priority gaps for this component right now.
          </CardContent>
        </Card>
      )}

      {/* Primary viz — d3 sankey */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Permission flow</CardTitle>
          <CardDescription className="text-xs">
            Tool category → decision ring → outcome · ribbon thickness = audit count over the last 30d
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingPerms ? (
            <Skeleton className="h-[320px] w-full" />
          ) : !sankeyGraph ? (
            <p className="py-8 text-center text-[11px] italic text-muted-foreground">
              No permission audit entries in this range.
            </p>
          ) : (
            <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} className="w-full" aria-label="Permission flow sankey">
              {/* Links — colour by the ring on either end so the eye traces the
                  three-ring boundary visually through every ribbon. */}
              {sankeyGraph.links.map((link, i) => {
                const path = linkPath(link);
                if (!path) return null;
                const sourceNode = link.source as SankeyNode<SankeyN, SankeyL>;
                const targetNode = link.target as SankeyNode<SankeyN, SankeyL>;
                // The ring sits in either source (col 0→1 link) or target (col 1→2 link).
                const ringName = sourceNode.category === 'ring' ? sourceNode.name
                              :  targetNode.category === 'ring' ? targetNode.name
                              :  null;
                const strokeClass = ringName ? ringStrokeClass(ringName) : 'stroke-muted-foreground/40';
                return (
                  <Tooltip key={i}>
                    <TooltipTrigger asChild>
                      <path
                        d={path}
                        className={cn(strokeClass, 'fill-none transition-opacity hover:opacity-100')}
                        strokeOpacity={0.6}
                        strokeWidth={Math.max(1, link.width ?? 1)}
                      />
                    </TooltipTrigger>
                    <TooltipContent>
                      <div className="space-y-0.5 text-[11px]">
                        <div className="font-medium">
                          {sourceNode.name} → {targetNode.name}
                        </div>
                        <div className="num text-muted-foreground">
                          {formatCount(link.value)} {link.value === 1 ? 'decision' : 'decisions'}
                        </div>
                      </div>
                    </TooltipContent>
                  </Tooltip>
                );
              })}

              {/* Nodes — colour key:
                    category column = muted (no opinion expressed here)
                    ring column     = chart-2 / chart-1 / chart-5 (user / sandbox / kernel)
                    outcome column  = chart-2 (granted) or chart-5 (denied) */}
              {sankeyGraph.nodes.map((node, i) => {
                const fillClass =
                  node.category === 'ring'    ? ringColourClass(node.name) :
                  node.category === 'outcome' ? outcomeColourClass(node.name) :
                                                'fill-muted-foreground/40';
                const x0 = node.x0 ?? 0;
                const x1 = node.x1 ?? 0;
                const y0 = node.y0 ?? 0;
                const y1 = node.y1 ?? 0;
                const labelLeft = x0 < VIEW_W / 2;
                return (
                  <Tooltip key={i}>
                    <TooltipTrigger asChild>
                      <g>
                        <rect
                          x={x0}
                          y={y0}
                          width={x1 - x0}
                          height={y1 - y0}
                          className={cn(fillClass, 'transition-opacity hover:opacity-90')}
                        />
                        <text
                          x={labelLeft ? x0 - 6 : x1 + 6}
                          y={(y0 + y1) / 2}
                          textAnchor={labelLeft ? 'end' : 'start'}
                          dy="0.35em"
                          className="pointer-events-none fill-muted-foreground"
                          fontSize="10"
                        >
                          {node.name}
                        </text>
                      </g>
                    </TooltipTrigger>
                    <TooltipContent>
                      <div className="space-y-0.5 text-[11px]">
                        <div className="font-medium">{node.name}</div>
                        <div className="text-muted-foreground capitalize">{node.category} column</div>
                        <div className="num text-muted-foreground">
                          {formatCount((node.value ?? 0))} {((node.value ?? 0) === 1) ? 'decision' : 'decisions'}
                        </div>
                      </div>
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </svg>
          )}
          <ChartLegend
            className="mt-3"
            items={[
              { kind: 'mid',  label: 'user ring · auto-approve' },
              { kind: 'high', label: 'sandbox ring · ask' },
              { kind: 'peak', label: 'kernel ring · deny / boundary' },
            ]}
          />
        </CardContent>
      </Card>

      {/* Stat strip */}
      <div className="grid gap-3 md:grid-cols-4">
        <StatBox
          kicker="Grants"
          value={formatCount(grants)}
          tone="positive"
          sub="last 30d"
        />
        <StatBox
          kicker="Denies"
          value={formatCount(denies)}
          tone="peak"
          sub="fail-closed protections"
        />
        <StatBox
          kicker="Deny rate"
          value={formatPercent(denyRate)}
          tone={denyRate > 0.2 ? 'destructive' : 'default'}
          sub="of all decisions"
        />
        <StatBox
          kicker="Permission primitives"
          value={formatCount(primitives.length)}
          tone="muted"
          sub={`across ${formatCount(ringCount)} rings`}
        />
      </div>

      {/* Primitives ranked */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Permission primitives</CardTitle>
          <CardDescription className="text-xs">
            Decision trace · auto-approve baseline · multi-signer rules — sorted by leverage
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingCharter ? (
            <Skeleton className="h-32 w-full" />
          ) : primitives.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">
              No primitives mapped to <code>component: permissions</code> yet.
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
