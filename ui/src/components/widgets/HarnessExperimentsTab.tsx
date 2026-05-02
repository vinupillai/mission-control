import { CheckCircle2, Pause, Activity } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Badge } from '@/components/ui/badge';
import { StatBox } from '@/components/widgets/StatBox';
import { useHarnessExperiments } from '@/hooks/useApi';
import { formatCount, formatCost, formatPercent, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { HarnessExperiment } from '@/lib/api';

/**
 * Experiments tab — each card pairs a horizontal funnel-style variant chart
 * (variant performance, with the winner pulled to the right) with a traffic
 * split donut. Status badge + hypothesis up top.
 *
 * Visual paradigm: funnel-style bars + donut. Distinct from other harness tabs.
 */
export function HarnessExperimentsTab() {
  const { data, isLoading } = useHarnessExperiments();
  if (isLoading || !data) return <Loading />;

  const running = data.experiments.filter((e) => e.status === 'running').length;
  const paused = data.experiments.filter((e) => e.status === 'paused').length;
  const done = data.experiments.filter((e) => e.status === 'completed').length;
  const totalSamples = data.experiments.reduce(
    (s, e) => s + e.variants.reduce((vs, v) => vs + v.samples, 0), 0,
  );

  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between">
        <div>
          <div className="flex items-center">
            <h2 className="text-base font-semibold">A/B harness</h2>
            <Badge variant="outline" className="ml-2 text-[10px]">Analytics</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Active experiments · funnel chart picks the winning variant by metric direction
          </p>
        </div>
        <div className="grid grid-cols-4 gap-3">
          <StatBox kicker="Running"   value={formatCount(running)} tone="positive" />
          <StatBox kicker="Paused"    value={formatCount(paused)}  tone="warn" />
          <StatBox kicker="Completed" value={formatCount(done)}    tone="default" />
          <StatBox kicker="Samples"   value={formatCount(totalSamples)} tone="default" />
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {data.experiments.map((ex) => (
          <ExperimentCard key={ex.id} ex={ex} />
        ))}
      </div>
    </div>
  );
}

// ─── Card ───────────────────────────────────────────────────────────────────

function ExperimentCard({ ex }: { ex: HarnessExperiment }) {
  const winner = pickWinner(ex);
  const total = ex.variants.reduce((s, v) => s + v.samples, 0) || 1;

  return (
    <Card className={cn('overflow-hidden', statusBorder(ex.status))}>
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <CardTitle className="truncate text-sm">{ex.name}</CardTitle>
              <StatusBadge status={ex.status} />
            </div>
            <CardDescription className="text-xs italic">
              {ex.hypothesis}
            </CardDescription>
            <p className="mt-1 text-[10px] text-muted-foreground">
              started {formatRelativeTime(ex.started_at)} · {formatCount(total)} samples ·{' '}
              metric: {ex.metric_label} · {ex.direction === 'min' ? 'lower is better' : 'higher is better'}
            </p>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <FunnelChart ex={ex} winnerName={winner?.name} />
        <TrafficBar ex={ex} total={total} />
      </CardContent>
    </Card>
  );
}

// ─── Traffic split — 2-segment horizontal bar ───────────────────────────────
//
// At 50/50 a donut is illegible at this size. A stacked bar reads cleanly
// at any split and gives the eye a width that maps to share directly.

function TrafficBar({ ex, total }: { ex: HarnessExperiment; total: number }) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between text-[10px] uppercase tracking-wider text-muted-foreground">
        <span>traffic split</span>
        <span className="num normal-case">{formatCount(total)} samples</span>
      </div>
      <div className="flex h-3 w-full overflow-hidden rounded-md ring-1 ring-border/60">
        {ex.variants.map((v, i) => {
          const colour = VARIANT_COLOURS[i % VARIANT_COLOURS.length];
          return (
            <Tooltip key={v.name}>
              <TooltipTrigger asChild>
                <span
                  className={cn('h-full transition-opacity hover:opacity-80', colour.bg)}
                  style={{ width: `${v.traffic * 100}%` }}
                  aria-label={`${v.name} ${formatPercent(v.traffic)} traffic`}
                />
              </TooltipTrigger>
              <TooltipContent side="top" className="space-y-0.5 text-[11px]">
                <div className="font-medium">{v.name}</div>
                <div className="num text-muted-foreground">
                  {formatPercent(v.traffic)} traffic · {formatCount(v.samples)} samples
                </div>
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
      <div className="flex items-center justify-between gap-3 text-[10px] text-muted-foreground">
        {ex.variants.map((v, i) => (
          <span key={v.name} className="inline-flex items-center gap-1.5">
            <span aria-hidden className={cn('h-2 w-3 rounded-sm', VARIANT_COLOURS[i % VARIANT_COLOURS.length].bg)} />
            <span className="num">{v.name} · {formatPercent(v.traffic)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: HarnessExperiment['status'] }) {
  if (status === 'running') {
    return (
      <Badge className="gap-1 border-chart-2/40 bg-chart-2/10 text-chart-2">
        <Activity className="h-3 w-3" /> running
      </Badge>
    );
  }
  if (status === 'paused') {
    return (
      <Badge className="gap-1 border-chart-1/40 bg-chart-1/10 text-chart-1">
        <Pause className="h-3 w-3" /> paused
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="gap-1 text-muted-foreground">
      <CheckCircle2 className="h-3 w-3" /> completed
    </Badge>
  );
}

function statusBorder(s: HarnessExperiment['status']): string {
  if (s === 'running')  return 'border-chart-2/40';
  if (s === 'paused')   return 'border-chart-1/40';
  return 'border-border';
}

// ─── Funnel chart ───────────────────────────────────────────────────────────
//
// Variants are stacked rows with a horizontal funnel: each row narrows from
// the maximum metric value down to its own value, anchored to the right
// (the "winning" edge). The winning variant is filled solid; losers are
// rendered as a tapered hollow gradient. Mouse-over shows the precise metric.

const VARIANT_COLOURS = [
  { text: 'text-chart-1', bg: 'bg-chart-1', soft: 'bg-chart-1/20' },
  { text: 'text-chart-2', bg: 'bg-chart-2', soft: 'bg-chart-2/20' },
  { text: 'text-chart-4', bg: 'bg-chart-4', soft: 'bg-chart-4/20' },
] as const;

function FunnelChart({
  ex, winnerName,
}: {
  ex: HarnessExperiment;
  winnerName: string | undefined;
}) {
  const values = ex.variants.map((v) => v.metric_value);
  const max = Math.max(...values, 1e-9);
  const min = Math.min(...values, 0);
  // Funnel scaling — keep the worst variant from collapsing to a sliver.
  // Floor each row at 22% of the max so labels stay legible.
  const FLOOR = 0.22;
  const scale = (v: number) => {
    if (max === min) return 1;
    return FLOOR + (1 - FLOOR) * ((v - min) / (max - min));
  };

  return (
    <div className="space-y-2">
      {ex.variants.map((v, i) => {
        const isWinner = v.name === winnerName;
        const widthPct = scale(v.metric_value) * 100;
        const colour = VARIANT_COLOURS[i % VARIANT_COLOURS.length];

        return (
          <Tooltip key={v.name}>
            <TooltipTrigger asChild>
              <button
                type="button"
                className="group relative block w-full cursor-default rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/40"
                aria-label={`${v.name} ${formatMetric(v.metric_value, ex.metric_unit)}`}
              >
                <div className="flex items-center justify-end overflow-hidden rounded-md bg-muted/15 ring-1 ring-border/60">
                  <div
                    className={cn(
                      'flex h-9 items-center gap-2 px-3 transition-[width]',
                      isWinner ? colour.bg : colour.soft,
                    )}
                    style={{
                      width: `${widthPct}%`,
                      // Funnel taper — clip the left edge so the row narrows like a funnel
                      clipPath: 'polygon(8% 0, 100% 0, 100% 100%, 0 100%)',
                    }}
                  >
                    <span className={cn(
                      'shrink-0 text-[11px] font-mono',
                      isWinner ? 'text-primary-foreground' : 'text-foreground',
                    )}>
                      {v.name}
                    </span>
                    <span className="ml-auto num text-[11px] font-semibold tabular-nums">
                      {formatMetric(v.metric_value, ex.metric_unit)}
                    </span>
                  </div>
                </div>
                {isWinner && (
                  <span className="absolute -right-1 top-1/2 inline-flex -translate-y-1/2 items-center gap-1 rounded-full border border-chart-2/50 bg-background px-1.5 py-0.5 text-[9px] uppercase tracking-wider text-chart-2 shadow-sm">
                    winner
                  </span>
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent side="left" className="space-y-0.5 text-[11px]">
              <div className="font-medium">{v.name}{isWinner ? ' · winner' : ''}</div>
              <div className="num text-muted-foreground">
                {formatPercent(v.traffic)} traffic · {formatCount(v.samples)} samples
              </div>
              <div className="num">{ex.metric_label}: {formatMetric(v.metric_value, ex.metric_unit)}</div>
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}

// Metric direction — read from the API's explicit `direction` field. The UI
// never infers winner direction from labels; the backend is the source of
// truth for whether lower or higher metric values win.
function pickWinner(ex: HarnessExperiment) {
  if (ex.variants.length === 0) return null;
  const minimise = ex.direction === 'min';
  const sorted = [...ex.variants].sort((a, b) =>
    minimise ? a.metric_value - b.metric_value : b.metric_value - a.metric_value,
  );
  return sorted[0];
}

function formatMetric(v: number, unit: HarnessExperiment['metric_unit']): string {
  if (unit === 'pct') return formatPercent(v);
  if (unit === 'usd') return formatCost(v);
  // count / scalar — 2 decimals if non-integer, raw locale otherwise
  return Number.isInteger(v) ? formatCount(v) : v.toFixed(2);
}

function Loading() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-12 w-full" />
      <div className="grid gap-4 lg:grid-cols-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-64 rounded-lg" />
        ))}
      </div>
    </div>
  );
}
