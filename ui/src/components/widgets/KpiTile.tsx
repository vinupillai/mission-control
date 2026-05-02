import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Sparkline } from '@/components/charts/Sparkline';
import { ChartLegend } from '@/components/charts/ChartLegend';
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
  spark: number[];
  sparkLegend?: string;
  className?: string;
};

/**
 * Shared KPI tile for Today + Session detail. Every row has a fixed height so
 * tiles align across the row regardless of which props are filled. Sparkline
 * area is reserved even on single-point series so heights match.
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
  className,
}: KpiTileProps) {
  const positive = delta == null ? null : deltaInvert ? delta < 0 : delta > 0;

  return (
    <Card className={cn('flex h-full flex-col overflow-hidden', className)}>
      <CardHeader className="pb-2">
        <CardDescription className="flex items-center gap-1.5 text-xs">
          <span className="text-muted-foreground [&>svg]:h-3.5 [&>svg]:w-3.5">{icon}</span>
          {label}
        </CardDescription>
        <CardTitle className="num text-3xl tracking-tight">{value}</CardTitle>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col gap-1.5 pt-1">
        {/* Always-rendered delta + subtitle rows. Fixed h-4 each so tiles align. */}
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

        {/* Sparkline + legend pinned to the bottom — uniform anchor across tiles. */}
        <div className="mt-auto space-y-1.5 pt-1">
          <Sparkline values={spark} className="text-primary" />
          <ChartLegend items={[{ kind: 'series', label: sparkLegend }]} />
        </div>
      </CardContent>
    </Card>
  );
}
