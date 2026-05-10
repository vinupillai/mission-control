import { ArrowUpRight } from 'lucide-react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Sparkline } from '@/components/charts/Sparkline';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export type KpiTileProps = {
  icon: React.ReactNode;
  label: string;
  value: string;
  /** Day-over-day percent. null hides the delta line but keeps its slot (alignment). */
  delta?: number | null;
  /** Treat negative delta as positive (e.g. cost going down is good). */
  deltaInvert?: boolean;
  subtitle?: string;
  /** Optional. When omitted or empty, the tile suppresses the spark + legend
   *  block entirely — useful for stat-only tiles where the underlying series
   *  doesn't exist (e.g. percentile-latency tiles whose 14-day trend would be
   *  call-counts, which is misleading). */
  spark?: number[];
  sparkLegend?: string;
  /** Hover content explaining the value — peak / trough / mean over the spark window. */
  tooltip?: React.ReactNode;
  /** When set, the whole tile becomes a drill button preserving return-context. */
  drillTo?: string;
  drillLabel?: string;
  /** Stable id for back-anchor return — set on the rendered element as
   *  `data-anchor-id` so SmartBack can pulse this tile on return.
   *  Convention: `kpi-${kebab-cased-label}` (e.g. `kpi-tokens-today`). */
  anchorId?: string;
  className?: string;
};

/**
 * Shared KPI tile for Today + Session detail. Owl's-lens upgrade — every
 * tile now answers "what does this mean / what trend / can I dive in?"
 * Hover the value to see peak/mean from the 14-day spark; click the tile
 * to drill into the source data when `drillTo` is provided.
 */
export function KpiTile({
  icon,
  label,
  value,
  delta,
  deltaInvert,
  subtitle,
  spark,
  sparkLegend = '14-day trend',
  tooltip,
  drillTo,
  drillLabel,
  anchorId,
  className,
}: KpiTileProps) {
  const drillNav = useDrillNav();
  const positive = delta == null ? null : deltaInvert ? delta < 0 : delta > 0;
  const drillable = !!drillTo;

  const sparkValues = spark ?? [];
  const hasSpark = sparkValues.length > 0;

  // Auto-derive a hover hint from the spark when the caller didn't pass one
  // — peak / trough / mean across the visible window.
  const computedHint = tooltip ?? (hasSpark ? deriveSparkHint(sparkValues) : null);

  const body = (
    <CardContent className="flex flex-1 flex-col gap-1.5 pt-1">
      <div className="h-4 text-xs leading-4">
        {delta != null ? (
          <span
            className={cn(
              'inline-flex items-center gap-0.5 num font-medium',
              positive === true && 'text-emerald-500',
              positive === false && 'text-rose-500',
            )}
          >
            {delta >= 0 ? '↑' : '↓'} {Math.abs(delta).toFixed(0)}%
          </span>
        ) : (
          <span className="text-muted-foreground/40">·</span>
        )}
      </div>
      <div className="h-4 truncate text-xs leading-4 text-muted-foreground">
        {subtitle ?? '\u00A0'}
      </div>

      {/* Sparkline + legend pinned to the bottom — uniform anchor across tiles.
          Suppressed when no spark series is provided. `fill` makes the SVG
          stretch edge-to-edge so the curve uses the tile's full width
          rather than the legacy fixed 96px box that left a long blank
          gutter on wider tiles. */}
      {hasSpark ? (
        <div className="mt-auto space-y-1.5 pt-1">
          <Sparkline values={sparkValues} className="text-chart-1" fill />
          <ChartLegend items={[{ kind: 'series', label: sparkLegend }]} />
        </div>
      ) : null}
    </CardContent>
  );

  return (
    <Card
      className={cn(
        'flex h-full flex-col overflow-hidden',
        drillable && 'group cursor-pointer transition-colors hover:border-foreground/30 hover:bg-accent/20',
        className,
      )}
      data-anchor-id={anchorId}
      onClick={drillable ? () => drillNav(drillTo!, drillLabel ?? label) : undefined}
      role={drillable ? 'button' : undefined}
      tabIndex={drillable ? 0 : undefined}
      onKeyDown={drillable ? (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          drillNav(drillTo!, drillLabel ?? label);
        }
      } : undefined}
    >
      <CardHeader className="pb-2">
        <CardDescription className="flex items-center justify-between gap-2 text-xs">
          <span className="flex items-center gap-1.5">
            <span className="text-muted-foreground [&>svg]:h-3.5 [&>svg]:w-3.5">{icon}</span>
            {label}
          </span>
          {drillable && (
            <ArrowUpRight className="h-3 w-3 text-muted-foreground/0 transition-colors group-hover:text-muted-foreground" />
          )}
        </CardDescription>
        {computedHint ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <CardTitle className="num cursor-help whitespace-nowrap text-xl sm:text-2xl md:text-3xl tracking-tight">
                {value}
              </CardTitle>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-xs space-y-0.5 text-[11px]">
              {computedHint}
            </TooltipContent>
          </Tooltip>
        ) : (
          <CardTitle className="num whitespace-nowrap text-xl sm:text-2xl md:text-3xl tracking-tight">{value}</CardTitle>
        )}
      </CardHeader>
      {body}
    </Card>
  );
}

// Derive a peak / mean / trough hint from a non-empty spark window.
function deriveSparkHint(spark: number[]): React.ReactNode {
  if (spark.length === 0) return null;
  const peak = spark.reduce((m, v) => Math.max(m, v), spark[0]);
  const trough = spark.reduce((m, v) => Math.min(m, v), spark[0]);
  const mean = spark.reduce((s, v) => s + v, 0) / spark.length;
  // Caller renders the value formatted; the hint stays in raw-number space
  // because we don't know which format function applies. Use locale grouping.
  const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 0 });
  return (
    <>
      <div className="font-medium">14-day window</div>
      <div className="num text-muted-foreground">
        Peak {fmt(peak)} · mean {fmt(mean)} · trough {fmt(trough)}
      </div>
    </>
  );
}
