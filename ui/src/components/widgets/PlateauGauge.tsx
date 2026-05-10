import { AlertTriangle, Activity } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import { useCockpitBaseline } from '@/hooks/useApi';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { formatCount } from '@/lib/format';
import { cn } from '@/lib/utils';

/** Session-depth gauge — where THIS session sits along the user's PERSONAL
 *  session-length distribution for the same model. Reads quantile lookups
 *  from `/api/cockpit-baseline`:
 *
 *    • toolCount < P50          → typical territory
 *    • P50 ≤ toolCount < P75    → above median, still in normal range
 *    • P75 ≤ toolCount < P90    → unusually long; cockpit is the place to look
 *    • toolCount ≥ P90          → very deep — sessions rarely go here
 *
 *  The user's session_lengths distribution is shaped by where THEY typically
 *  wrap up — naturally calibrated to their workflow, no global threshold. */
export function PlateauGauge({
  toolCount,
  model,
  className,
}: {
  toolCount: number;
  /** Session's model. Drives per-model baseline lookup. Falls back to
   *  pooled distribution when omitted (cold-start / unknown model). */
  model?: string | null;
  className?: string;
}) {
  const navigate = useNavigate();
  const drillNav = useDrillNav();
  const { data: baseline, isLoading } = useCockpitBaseline('30d', model);

  if (isLoading) {
    return (
      <Card className={cn('flex h-full flex-col', className)}>
        <CardContent className="flex h-full items-center gap-3 p-3">
          <Skeleton className="h-8 w-full" />
        </CardContent>
      </Card>
    );
  }

  // Bail when baseline is statistically thin — fewer than 3 same-model
  // sessions can't anchor a percentile distribution honestly.
  if (!baseline || baseline.session_lengths.n < 3) {
    return null;
  }

  const { p50, p75, p90 } = baseline.session_lengths;
  // Ceiling for the bar: a bit above P90 OR current count, so the marker
  // is always visible even when toolCount overshoots P90.
  const ceiling = Math.max(p90 * 1.15, toolCount * 1.05, p75 * 1.5);
  const pct = Math.max(0, Math.min(100, (toolCount / ceiling) * 100));
  const p50Pct = (p50 / ceiling) * 100;
  const p75Pct = (p75 / ceiling) * 100;
  const p90Pct = (p90 / ceiling) * 100;

  const stage: 'typical' | 'above-median' | 'unusual' | 'deep' =
    toolCount < p50  ? 'typical' :
    toolCount < p75  ? 'above-median' :
    toolCount < p90  ? 'unusual' :
                       'deep';

  const tone =
    stage === 'typical'      ? 'text-chart-2' :
    stage === 'above-median' ? 'text-chart-2/85' :
    stage === 'unusual'      ? 'text-chart-1' :
                               'text-destructive';
  const fill =
    stage === 'typical'      ? 'bg-chart-2' :
    stage === 'above-median' ? 'bg-chart-2/70' :
    stage === 'unusual'      ? 'bg-chart-1' :
                               'bg-destructive';
  const label =
    stage === 'typical'      ? 'Within your typical session range'
    : stage === 'above-median'? 'Above your median session length'
    : stage === 'unusual'    ? 'Unusually long for your sessions'
                             : 'Past your typical depth — open the cockpit';

  // Stage badge — at-a-glance intent without reading the full label.
  const stageBadge =
    stage === 'typical'      ? 'typical'
    : stage === 'above-median'? 'above median'
    : stage === 'unusual'    ? 'unusual'
                             : 'very deep';

  return (
    <Card className={cn('flex h-full flex-col', className)}>
      <CardContent className="flex h-full flex-col gap-2 p-3">
        <div className="flex items-baseline justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
            {stage === 'deep'
              ? <AlertTriangle className="h-3 w-3 text-destructive" />
              : <Activity className="h-3 w-3 text-chart-2" />}
            Session depth
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="num cursor-help text-[11px] text-muted-foreground">
                P50 {formatCount(p50)} · P75 {formatCount(p75)} · P90 {formatCount(p90)}
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-xs space-y-0.5 text-[11px]">
              <div className="font-medium">Your personal session-length distribution</div>
              <div className="num text-muted-foreground">
                P50 = {formatCount(p50)} · half your past sessions ended at or before this point.
                P75 = {formatCount(p75)} · 3 of every 4 ended before this point.
                P90 = {formatCount(p90)} · only 1 in 10 ran this deep.
                Computed across {baseline.sample_size.sessions} sessions{model ? ` on ${model}` : ''} in the last 30 days.
              </div>
            </TooltipContent>
          </Tooltip>
        </div>

        <div className="flex items-baseline gap-2">
          <span className={cn('num text-xl sm:text-2xl font-semibold leading-none', tone)}>
            {formatCount(toolCount)}
          </span>
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
            calls · {stageBadge}
          </span>
        </div>

        <div className="relative h-2 w-full overflow-hidden rounded-sm bg-muted/40">
          <div className={cn('h-full rounded-sm transition-[width]', fill)} style={{ width: `${pct}%` }} />
          {/* P50 / P75 / P90 vertical markers — subtle then sharper */}
          <div className="absolute top-0 h-full w-px bg-foreground/20" style={{ left: `${p50Pct}%` }} />
          <div className="absolute top-0 h-full w-px bg-chart-1/70" style={{ left: `${p75Pct}%` }} />
          <div className="absolute top-0 h-full w-px bg-destructive/70" style={{ left: `${p90Pct}%` }} />
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className={cn('text-[11px]', tone)}>{label}</span>
          <Button
            variant="ghost"
            size="sm"
            className="-mr-2 h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
            data-anchor-id="plateau-open-cockpit"
            onClick={() => drillNav('/live?tab=now', 'Live · Cockpit')
              ?? navigate({ to: '/live' as never })}
          >
            Open cockpit →
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
