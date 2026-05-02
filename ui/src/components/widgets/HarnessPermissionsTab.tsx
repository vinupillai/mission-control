import { useState } from 'react';
import { Shield, ShieldOff, ShieldCheck, X, Check } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { StatBox } from '@/components/widgets/StatBox';
import { useHarnessPermissions } from '@/hooks/useApi';
import { formatCount, formatPercent, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { HarnessPermissionRing } from '@/lib/api';

/**
 * Permissions tab — left: a concentric ring boundary map (kernel → sandbox →
 * user), with permitted / denied chips visible per ring. Right: audit log
 * scroller with grant/deny rows colour-coded by outcome.
 *
 * Visual paradigm: concentric rings + audit log. Distinct from other harness tabs.
 */
export function HarnessPermissionsTab() {
  const { data, isLoading } = useHarnessPermissions();
  const [activeRing, setActiveRing] = useState<HarnessPermissionRing['id']>('user');

  if (isLoading || !data) return <Loading />;

  const ring = data.rings.find((r) => r.id === activeRing) ?? data.rings[0];

  return (
    <div className="space-y-6">
      <Header summary={data.summary} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <BoundaryMap
          rings={data.rings}
          active={activeRing}
          onActivate={setActiveRing}
        />
        <RingDetail ring={ring} />
      </div>
      <AuditLog
        audit={data.audit}
        onActorClick={(ringId) => setActiveRing(ringId)}
      />
    </div>
  );
}

function Header({ summary }: { summary: { grants_30d: number; denies_30d: number; deny_rate: number } }) {
  return (
    <div className="flex items-end justify-between">
      <div>
        <div className="flex items-center">
          <h2 className="text-base font-semibold">Permissions &amp; sandbox boundary</h2>
          <Badge variant="outline" className="ml-2 text-[10px]">Component 3</Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          Concentric rings — user scope inside, kernel surface outside · click a ring to inspect
        </p>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <StatBox kicker="Grants"     value={formatCount(summary.grants_30d)} tone="positive" />
        <StatBox kicker="Denies"     value={formatCount(summary.denies_30d)} tone="peak" />
        <StatBox kicker="Deny rate"  value={formatPercent(summary.deny_rate)} tone="warn" />
      </div>
    </div>
  );
}

// ─── Boundary map (SVG concentric rings) ────────────────────────────────────

const SVG_W = 420;
const SVG_H = 360;
const CX = SVG_W / 2;
const CY = SVG_H / 2;

function BoundaryMap({
  rings, active, onActivate,
}: {
  rings: HarnessPermissionRing[];
  active: HarnessPermissionRing['id'];
  onActivate: (id: HarnessPermissionRing['id']) => void;
}) {
  // Outer-to-inner radii. Outer = kernel, then sandbox, then user (innermost).
  // We reverse the rings array since the API order goes innermost-first
  // (user, sandbox, kernel).
  const outerOrder: HarnessPermissionRing[] = [...rings].reverse();
  const radii = [150, 105, 60];

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Boundary map</CardTitle>
        <CardDescription className="text-xs">
          Click a ring to see what crosses through it
        </CardDescription>
      </CardHeader>
      <CardContent>
        <svg
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          preserveAspectRatio="xMidYMid meet"
          className="h-[320px] w-full"
          role="img"
          aria-label="Concentric permission rings — outer kernel, middle sandbox, inner user"
        >
          {/* Outer rings drawn first so inner rings layer on top */}
          {outerOrder.map((r, i) => {
            const radius = radii[i];
            const isActive = r.id === active;
            const tint = ringTint(r.id);
            return (
              <Tooltip key={r.id}>
                <TooltipTrigger asChild>
                  <g
                    className="cursor-pointer focus:outline-none"
                    role="button"
                    tabIndex={0}
                    onClick={() => onActivate(r.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onActivate(r.id);
                      }
                    }}
                  >
                    <circle
                      cx={CX}
                      cy={CY}
                      r={radius}
                      className={cn(
                        'transition-all',
                        isActive ? tint.fillActive : tint.fill,
                        tint.stroke,
                      )}
                      strokeWidth={isActive ? 2 : 1.2}
                    />
                    <text
                      x={CX}
                      y={CY - radius + 16}
                      textAnchor="middle"
                      className={cn('text-[10px] uppercase tracking-wider', tint.label)}
                    >
                      {r.label}
                    </text>
                  </g>
                </TooltipTrigger>
                <TooltipContent side="right" className="space-y-0.5 text-[11px]">
                  <div className="font-medium">{r.label}</div>
                  <div className="text-muted-foreground">{r.description}</div>
                  <div className="num text-muted-foreground">
                    {r.permitted.length} permitted · {r.denied.length} denied
                  </div>
                </TooltipContent>
              </Tooltip>
            );
          })}

          {/* Compass labels — sliver of meaning around the rings */}
          <text x={CX} y={20} textAnchor="middle" className="fill-muted-foreground text-[9px] uppercase tracking-wider">
            outer surface
          </text>
          <text x={CX} y={SVG_H - 8} textAnchor="middle" className="fill-muted-foreground text-[9px] uppercase tracking-wider">
            inner scope
          </text>

          {/* Centre dot — "the agent" */}
          <circle cx={CX} cy={CY} r={4} className="fill-foreground" />
          <text x={CX} y={CY + 18} textAnchor="middle" className="fill-foreground text-[10px] font-medium">
            agent
          </text>
        </svg>
      </CardContent>
    </Card>
  );
}

function ringTint(id: HarnessPermissionRing['id']): {
  fill: string; fillActive: string; stroke: string; label: string;
} {
  if (id === 'user') {
    return {
      fill: 'fill-chart-2/[0.07] hover:fill-chart-2/[0.12]',
      fillActive: 'fill-chart-2/20',
      stroke: 'stroke-chart-2',
      label: 'fill-chart-2',
    };
  }
  if (id === 'sandbox') {
    return {
      fill: 'fill-chart-1/[0.05] hover:fill-chart-1/[0.10]',
      fillActive: 'fill-chart-1/15',
      stroke: 'stroke-chart-1',
      label: 'fill-chart-1',
    };
  }
  return {
    fill: 'fill-chart-5/[0.04] hover:fill-chart-5/[0.08]',
    fillActive: 'fill-chart-5/15',
    stroke: 'stroke-chart-5',
    label: 'fill-chart-5',
  };
}

// ─── Per-ring detail card ───────────────────────────────────────────────────

function RingDetail({ ring }: { ring: HarnessPermissionRing }) {
  const Icon = ringIcon(ring.id);
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center gap-2">
          <Icon className={cn('h-4 w-4', ringIconClass(ring.id))} />
          <CardTitle className="text-sm">{ring.label}</CardTitle>
          <Badge variant="outline" className="ml-auto text-[10px] uppercase tracking-wider">
            {ring.id}
          </Badge>
        </div>
        <CardDescription className="text-xs">{ring.description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div>
          <p className="mb-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
            permitted at this ring
          </p>
          <div className="flex flex-wrap gap-1.5">
            {ring.permitted.map((p) => (
              <Tooltip key={p}>
                <TooltipTrigger asChild>
                  <span className="inline-flex items-center gap-1 rounded-full border border-chart-2/30 bg-chart-2/[0.08] px-2 py-0.5 font-mono text-[10px] text-chart-2">
                    <Check className="h-2.5 w-2.5" />
                    {p}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top" className="text-[11px]">
                  Permitted at {ring.label}
                </TooltipContent>
              </Tooltip>
            ))}
          </div>
        </div>
        <div>
          <p className="mb-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
            blocked at this ring
          </p>
          <div className="flex flex-wrap gap-1.5">
            {ring.denied.map((p) => (
              <Tooltip key={p}>
                <TooltipTrigger asChild>
                  <span className="inline-flex items-center gap-1 rounded-full border border-chart-5/30 bg-chart-5/[0.08] px-2 py-0.5 font-mono text-[10px] text-chart-5">
                    <X className="h-2.5 w-2.5" />
                    {p}
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top" className="text-[11px]">
                  Rejected at {ring.label}
                </TooltipContent>
              </Tooltip>
            ))}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function ringIcon(id: HarnessPermissionRing['id']) {
  if (id === 'user') return ShieldCheck;
  if (id === 'sandbox') return Shield;
  return ShieldOff;
}
function ringIconClass(id: HarnessPermissionRing['id']): string {
  if (id === 'user') return 'text-chart-2';
  if (id === 'sandbox') return 'text-chart-1';
  return 'text-chart-5';
}

// ─── Audit log ──────────────────────────────────────────────────────────────

function AuditLog({
  audit, onActorClick,
}: {
  audit: { ts: string; outcome: 'grant' | 'deny'; actor: string; tool: string; ring: HarnessPermissionRing['id']; reason: string }[];
  onActorClick: (ring: HarnessPermissionRing['id']) => void;
}) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <CardTitle className="text-sm">Audit log</CardTitle>
            <CardDescription className="text-xs">
              Most recent {audit.length} events · click a ring tag to focus the boundary map
            </CardDescription>
          </div>
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
            grant / deny stream
          </span>
        </div>
      </CardHeader>
      <CardContent className="px-0">
        {audit.length === 0 ? (
          <p className="px-6 py-8 text-center text-xs text-muted-foreground">No audit entries yet.</p>
        ) : (
          <ScrollArea className="h-[320px]">
            <div className="divide-y">
              {audit.map((row, i) => (
                <div
                  key={`${row.ts}::${i}`}
                  className="flex items-center gap-3 px-6 py-2 text-xs"
                >
                  <span
                    aria-hidden
                    className={cn(
                      'h-2 w-2 shrink-0 rounded-full',
                      row.outcome === 'grant' ? 'bg-chart-2' : 'bg-chart-5',
                    )}
                  />
                  <span className={cn(
                    'w-12 shrink-0 text-[10px] font-medium uppercase tracking-wider',
                    row.outcome === 'grant' ? 'text-chart-2' : 'text-chart-5',
                  )}>
                    {row.outcome}
                  </span>
                  <span className="w-44 shrink-0 truncate font-mono">{row.tool}</span>
                  <button
                    type="button"
                    onClick={() => onActorClick(row.ring)}
                    className="shrink-0 rounded-full border bg-background px-1.5 py-0.5 text-[9px] uppercase tracking-wider text-muted-foreground hover:border-foreground/30 hover:text-foreground"
                  >
                    {row.ring}
                  </button>
                  <span className="num min-w-0 flex-1 truncate text-muted-foreground">{row.reason}</span>
                  <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                    {row.actor}
                  </span>
                  <span className="num shrink-0 text-[10px] text-muted-foreground">
                    {formatRelativeTime(row.ts)}
                  </span>
                </div>
              ))}
            </div>
          </ScrollArea>
        )}
      </CardContent>
    </Card>
  );
}

function Loading() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-12 w-full" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-[360px] rounded-lg" />
        <Skeleton className="h-[360px] rounded-lg" />
      </div>
      <Skeleton className="h-[320px] rounded-lg" />
    </div>
  );
}
