import { Repeat, Wrench, ShieldCheck, Brain, Puzzle, Database, Network, ArrowRight, Check, Flame } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { cn } from '@/lib/utils';
import { formatCount, formatCountUnit } from '@/lib/format';
import type { CharterPrimitive } from '@/lib/api';

/**
 * Charter primitives organised by harness component (swimlanes).
 *
 * Replaces the original 2D matrix — that shape forced 28 fixed cells and
 * was sparse at any realistic primitive count. The swimlane shape:
 *  - Always shows all 7 components (the doctrine is visible even when empty)
 *  - Scales naturally as primitive count grows (chips wrap; lane scrolls)
 *  - Each chip carries its full charter coordinate (control_type · extension_tier)
 *    so no lens toggle is needed — both labels are visible.
 *  - Sort within a lane: priority → candidate → consider → monitor → deployed,
 *    leverage descending within tier.
 */

type ComponentMeta = {
  id: string;
  label: string;
  icon: React.ReactNode;
};

const COMPONENTS: ComponentMeta[] = [
  { id: 'agent-loop',    label: 'Agent loop',    icon: <Repeat className="h-3.5 w-3.5" /> },
  { id: 'tools',         label: 'Tools',         icon: <Wrench className="h-3.5 w-3.5" /> },
  { id: 'permissions',   label: 'Permissions',   icon: <ShieldCheck className="h-3.5 w-3.5" /> },
  { id: 'context',       label: 'Context',       icon: <Brain className="h-3.5 w-3.5" /> },
  { id: 'extensibility', label: 'Extensibility', icon: <Puzzle className="h-3.5 w-3.5" /> },
  { id: 'persistence',   label: 'Persistence',   icon: <Database className="h-3.5 w-3.5" /> },
  { id: 'sub-agents',    label: 'Sub-agents',    icon: <Network className="h-3.5 w-3.5" /> },
];

const TIER_ORDER: Record<string, number> = {
  priority: 0,
  candidate: 1,
  consider: 2,
  monitor: 3,
  deployed: 4,
};

export function DoctrinePrimitives({
  primitives,
  onApply,
  onChipClick,
}: {
  primitives: CharterPrimitive[];
  onApply: (p: CharterPrimitive) => void;
  /** Optional — open the cell sheet (component × control_type) when a chip is clicked. */
  onChipClick?: (component: string, controlType: string) => void;
}) {
  const byComponent = groupByComponent(primitives);

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-3">
          <div>
            <CardTitle className="text-sm">Primitives by component</CardTitle>
            <CardDescription className="text-xs">
              7 charter components · primitives sorted by leverage within each tier ·
              click a chip to drill into its cell
            </CardDescription>
          </div>
          <ChartLegend
            items={[
              { kind: 'now',          label: 'priority' },
              { kind: 'high',         label: 'candidate' },
              { kind: 'mid',          label: 'consider' },
              { kind: 'low',          label: 'monitor' },
              { kind: 'gate-sealed',  label: 'deployed' },
            ]}
          />
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        {COMPONENTS.map((comp) => (
          <ComponentLane
            key={comp.id}
            meta={comp}
            primitives={byComponent[comp.id] ?? []}
            onApply={onApply}
            onChipClick={onChipClick}
          />
        ))}
      </CardContent>
    </Card>
  );
}

function groupByComponent(primitives: CharterPrimitive[]): Record<string, CharterPrimitive[]> {
  const out: Record<string, CharterPrimitive[]> = {};
  for (const p of primitives) {
    (out[p.component] ??= []).push(p);
  }
  return out;
}

function ComponentLane({
  meta,
  primitives,
  onApply,
  onChipClick,
}: {
  meta: ComponentMeta;
  primitives: CharterPrimitive[];
  onApply: (p: CharterPrimitive) => void;
  onChipClick?: (component: string, controlType: string) => void;
}) {
  const sorted = [...primitives].sort((a, b) => {
    const ta = TIER_ORDER[a.tier] ?? 99;
    const tb = TIER_ORDER[b.tier] ?? 99;
    if (ta !== tb) return ta - tb;
    return b.leverage - a.leverage;
  });

  const deployed = primitives.filter((p) => p.deployed).length;
  const total = primitives.length;
  const gap = total - deployed;
  const heat = laneHeat(primitives);
  const hasPriority = primitives.some((p) => p.tier === 'priority');

  return (
    <div
      className={cn(
        'rounded-lg border bg-muted/10 px-3 py-2 transition-colors',
        hasPriority && 'border-chart-5/30 bg-chart-5/[0.03]',
      )}
    >
      <header className="flex items-center justify-between gap-2 pb-2">
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground">{meta.icon}</span>
          <span className="text-sm font-medium">{meta.label}</span>
          {hasPriority && (
            <Badge className="border-chart-5/40 bg-chart-5/15 text-chart-5 text-[10px]">
              <Flame className="mr-0.5 h-2.5 w-2.5" /> priority
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
          {total === 0 ? (
            <span>none mapped</span>
          ) : (
            <>
              <span className="num">
                <span className="text-chart-2">{formatCount(deployed)}</span> deployed
              </span>
              <span className="num">
                <span className={cn(gap === 0 ? 'text-muted-foreground' : 'text-foreground')}>{formatCount(gap)}</span> gap
              </span>
              <HeatPill heat={heat} />
            </>
          )}
        </div>
      </header>

      {sorted.length === 0 ? (
        <p className="px-1 py-1 text-[11px] italic text-muted-foreground">
          No primitives mapped to this component yet — extend <code className="text-[10px]">harness-doctrine-map.yml</code>.
        </p>
      ) : (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {sorted.map((p) => (
            <PrimitiveChip
              key={p.id}
              primitive={p}
              onApply={() => onApply(p)}
              onClick={() => onChipClick?.(p.component, p.control_type)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function PrimitiveChip({
  primitive,
  onApply,
  onClick,
}: {
  primitive: CharterPrimitive;
  onApply: () => void;
  onClick?: () => void;
}) {
  const tone = TIER_TONE[primitive.tier];
  const effortLabel = primitive.effort_minutes < 30 ? '<30m'
                    : primitive.effort_minutes <= 60 ? '~1h'
                    : '~half-day';

  // Charter API exposes only a single rolled-up pain count (no per-day series at
  // this level — that lives in the cell drill). Render the count + an intensity
  // pill rather than a fabricated trend.
  const intensityClass =
    primitive.pain_norm >= 0.75 ? 'bg-chart-5'
    : primitive.pain_norm >= 0.4 ? 'bg-chart-1'
    : primitive.pain_norm > 0    ? 'bg-chart-2'
    :                              'bg-muted-foreground/30';

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* div + role="button" rather than <button> because the card embeds
            an Install <Button> for a separate action. Nesting <button>
            inside <button> is invalid HTML (validateDOMNesting warning). */}
        <div
          role="button"
          tabIndex={0}
          onClick={onClick}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onClick?.();
            }
          }}
          className={cn(
            'group flex w-[220px] flex-shrink-0 cursor-pointer flex-col gap-1.5 rounded-md border bg-card p-2.5 text-left',
            'transition-all hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30',
            tone.border,
            tone.background,
          )}
        >
          {/* Tier label + status icon */}
          <div className="flex items-center justify-between gap-2">
            <span className={cn('text-[10px] font-medium uppercase tracking-wider', tone.text)}>
              {primitive.tier}
            </span>
            {primitive.deployed && (
              <Check className="h-3 w-3 text-chart-2" />
            )}
          </div>

          {/* Title */}
          <div className="line-clamp-2 text-xs font-medium leading-tight">{primitive.title}</div>

          {/* Tier label pair (sensor·hook) */}
          <div className="text-[10px] text-muted-foreground">
            {primitive.control_type} · {primitive.extension_tier}
          </div>

          {/* Pain summary — single rolled-up count + intensity pill (no per-day
              trend at this level; full series available in the cell drill). */}
          {(primitive.pain > 0 || !primitive.deployed) && (
            <div className="flex items-center gap-2">
              <span aria-hidden className={cn('h-1.5 w-8 rounded-full', intensityClass)} />
              <span className="num text-[10px] text-muted-foreground">
                {primitive.pain > 0 ? formatCountUnit(primitive.pain, 'fire') : '—'}
              </span>
            </div>
          )}

          {/* Charter coords + effort + apply */}
          <div className="mt-0.5 flex items-center justify-between gap-1">
            <div className="flex flex-wrap gap-1">
              {primitive.charter.axiom != null && (
                <span className="rounded border border-border/60 px-1.5 py-px text-[9px] text-muted-foreground">
                  Ax {primitive.charter.axiom}
                </span>
              )}
              {primitive.charter.improvement != null && (
                <span className="rounded border border-border/60 px-1.5 py-px text-[9px] text-muted-foreground">
                  Imp {primitive.charter.improvement}
                </span>
              )}
              <span className="rounded border border-border/60 px-1.5 py-px text-[9px] text-muted-foreground">
                {effortLabel}
              </span>
            </div>
            {!primitive.deployed && (
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[10px]"
                onClick={(e) => {
                  e.stopPropagation();
                  onApply();
                }}
              >
                Install <ArrowRight className="ml-0.5 h-2.5 w-2.5" />
              </Button>
            )}
          </div>
        </div>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-xs">
        <div className="space-y-1 text-[11px]">
          <div className="font-medium">{primitive.title}</div>
          <div className="text-muted-foreground">{primitive.description}</div>
          <div className="text-[10px] text-muted-foreground">
            {primitive.component} × {primitive.control_type} · {primitive.extension_tier} tier · {primitive.tier} tier
          </div>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

const TIER_TONE: Record<string, { border: string; background: string; text: string }> = {
  priority:  { border: 'border-chart-5/40', background: 'bg-chart-5/[0.06]', text: 'text-chart-5' },
  candidate: { border: 'border-chart-1/40', background: 'bg-chart-1/[0.05]', text: 'text-chart-1' },
  consider:  { border: 'border-chart-2/30', background: 'bg-chart-2/[0.04]', text: 'text-chart-2' },
  monitor:   { border: 'border-border',     background: 'bg-card',           text: 'text-muted-foreground' },
  deployed:  { border: 'border-chart-2/30', background: 'bg-chart-2/[0.04]', text: 'text-chart-2' },
};

type LaneHeat = 'quiet' | 'low' | 'mid' | 'hot';

function laneHeat(primitives: CharterPrimitive[]): LaneHeat {
  const max = Math.max(0, ...primitives.map((p) => p.pain_norm));
  if (max >= 0.75) return 'hot';
  if (max >= 0.4)  return 'mid';
  if (max > 0)     return 'low';
  return 'quiet';
}

function HeatPill({ heat }: { heat: LaneHeat }) {
  if (heat === 'quiet') return <span className="text-muted-foreground/60">quiet</span>;
  const map: Record<Exclude<LaneHeat, 'quiet'>, { label: string; cls: string }> = {
    low: { label: 'low pain',  cls: 'text-chart-2' },
    mid: { label: 'mid pain',  cls: 'text-chart-1' },
    hot: { label: 'hot',       cls: 'text-chart-5 font-medium' },
  };
  const m = map[heat];
  return (
    <span className={cn('inline-flex items-center gap-1', m.cls)}>
      {heat === 'hot' && <Flame className="h-2.5 w-2.5" />}
      {m.label}
    </span>
  );
}
