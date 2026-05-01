import { Repeat, Wrench, ShieldCheck, Brain, Puzzle, Database, Network, Circle } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { cn } from '@/lib/utils';
import { usePreference } from '@/lib/preferences';
import type { CharterMatrix, CharterMatrixCell } from '@/lib/api';

const COMPONENT_META: Record<string, { label: string; icon: React.ReactNode }> = {
  'agent-loop':   { label: 'Agent loop',     icon: <Repeat className="h-3.5 w-3.5" /> },
  'tools':        { label: 'Tools',          icon: <Wrench className="h-3.5 w-3.5" /> },
  'permissions':  { label: 'Permissions',    icon: <ShieldCheck className="h-3.5 w-3.5" /> },
  'context':      { label: 'Context',        icon: <Brain className="h-3.5 w-3.5" /> },
  'extensibility':{ label: 'Extensibility',  icon: <Puzzle className="h-3.5 w-3.5" /> },
  'persistence':  { label: 'Persistence',    icon: <Database className="h-3.5 w-3.5" /> },
  'sub-agents':   { label: 'Sub-agents',     icon: <Network className="h-3.5 w-3.5" /> },
};

const CONTROL_TYPES = ['guide', 'sensor', 'action', 'audit'] as const;
const EXTENSION_TIERS = ['hook', 'skill', 'plugin', 'mcp'] as const;

export type Lens = 'control_types' | 'extension_tiers';

const LENS_TOOLTIP: Record<Lens, Record<string, string>> = {
  control_types: {
    guide:  'Feedforward — anticipatory steering before action',
    sensor: 'Feedback — observation enabling self-correction after action',
    action: 'Apply — capability the model can invoke',
    audit:  'Record — append-only trace of what happened',
  },
  extension_tiers: {
    hook:   'Deterministic lifecycle event handler',
    skill:  'Lazy-loaded conditional capability',
    plugin: 'Bundled feature with own lifecycle',
    mcp:    'External tool surface via MCP server',
  },
};

export function DoctrineMatrix({
  matrix,
  onCellClick,
}: {
  matrix: CharterMatrix;
  onCellClick?: (component: string, axisVal: string, lens: Lens) => void;
}) {
  const [{ value: lens }, setLens] = usePreference('charter.lens');
  const cols = lens === 'control_types' ? CONTROL_TYPES : EXTENSION_TIERS;
  const dataMap = lens === 'control_types' ? matrix.by_control_type : matrix.by_extension_tier;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-3">
          <div>
            <CardTitle className="text-sm">Doctrine matrix</CardTitle>
            <CardDescription className="text-xs">
              7 components × {cols.length} {lens === 'control_types' ? 'control types' : 'extension tiers'} ·
              filled = deployed · hollow = gap · colour = pain
            </CardDescription>
          </div>
          <Tabs value={lens} onValueChange={(v) => setLens({ value: v as Lens })}>
            <TabsList className="h-7">
              <TabsTrigger value="control_types" className="h-5 px-2 text-[11px]">Control types</TabsTrigger>
              <TabsTrigger value="extension_tiers" className="h-5 px-2 text-[11px]">Extension tiers</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        <ChartLegend
          className="mt-2"
          items={[
            { kind: 'low',  label: 'quiet' },
            { kind: 'mid',  label: 'low pain' },
            { kind: 'high', label: 'mid' },
            { kind: 'peak', label: 'hot' },
            { kind: 'now',  label: 'priority cell' },
          ]}
        />
      </CardHeader>
      <CardContent>
        <div className="space-y-1">
          {/* Column headers */}
          <div className="grid grid-cols-[140px_repeat(4,1fr)] gap-1 text-[10px] uppercase tracking-wider text-muted-foreground">
            <span />
            {cols.map((c) => (
              <Tooltip key={c}>
                <TooltipTrigger asChild>
                  <span className="cursor-default text-center">{c}</span>
                </TooltipTrigger>
                <TooltipContent>{LENS_TOOLTIP[lens][c]}</TooltipContent>
              </Tooltip>
            ))}
          </div>
          {/* Rows */}
          {Object.keys(COMPONENT_META).map((comp) => {
            const meta = COMPONENT_META[comp];
            const row = (dataMap[comp] ?? {}) as Record<string, CharterMatrixCell>;
            return (
              <div key={comp} className="grid grid-cols-[140px_repeat(4,1fr)] gap-1">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  {meta.icon}
                  <span>{meta.label}</span>
                </div>
                {cols.map((c) => {
                  const cell = row[c];
                  return (
                    <CellTile
                      key={c}
                      cell={cell}
                      onClick={() => cell && onCellClick?.(comp, c, lens)}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

function CellTile({ cell, onClick }: { cell?: CharterMatrixCell; onClick?: () => void }) {
  if (!cell || (cell.deployed === 0 && cell.gap === 0)) {
    return <div aria-hidden className="h-16 rounded-md bg-muted/20" />;
  }
  const painBg =
    cell.active_pain >= 0.75 ? 'bg-chart-5/40' :
    cell.active_pain >= 0.5  ? 'bg-chart-1/30' :
    cell.active_pain >= 0.25 ? 'bg-chart-2/30' :
    'bg-muted/40';
  const ring =
    cell.tier === 'priority'  ? 'ring-2 ring-chart-5 animate-pulse' :
    cell.tier === 'candidate' ? 'ring-1 ring-primary/60' :
    cell.tier === 'deployed'  ? 'ring-1 ring-chart-2/40' :
    '';
  const interactive = !!onClick;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onClick}
          disabled={!interactive}
          className={cn(
            'flex h-16 flex-col items-center justify-center gap-1 rounded-md border transition-all',
            painBg,
            ring,
            interactive ? 'cursor-pointer hover:scale-[1.02]' : 'cursor-default',
          )}
        >
          <div className="flex gap-0.5">
            {Array.from({ length: cell.deployed }).map((_, i) =>
              <Circle key={`f-${i}`} className="h-2 w-2 fill-current text-foreground" />)}
            {Array.from({ length: Math.min(cell.gap, 4) }).map((_, i) =>
              <Circle key={`h-${i}`} className="h-2 w-2 text-muted-foreground" />)}
          </div>
          <span className="num text-[9px] text-muted-foreground">
            {cell.deployed} dep · {cell.gap} gap
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">
        <div className="space-y-0.5 text-[11px]">
          <div className="font-medium capitalize">{cell.tier} cell</div>
          <div className="text-muted-foreground">
            {cell.deployed} deployed · {cell.gap} unmet · click to drill
          </div>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}
