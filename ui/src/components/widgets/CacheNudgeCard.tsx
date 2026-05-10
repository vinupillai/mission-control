import { ArrowUpRight, Sparkles } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { useSummary, useCacheInsights } from '@/hooks/useApi';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Sparkline } from '@/components/charts/Sparkline';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { Takeaway } from './charter/Takeaway';
import { cn } from '@/lib/utils';
import { formatPercent, formatTokens, formatCost } from '@/lib/format';

const TARGET = 0.7;
const SHELL = 'flex h-full flex-col';

/** Today's cache-hit rate vs. 70% target + 14d trend + savings-today. */
export function CacheNudgeCard({ className }: { className?: string }) {
  const today = useSummary('today');
  const insights = useCacheInsights('30d');
  const navigate = useNavigate();

  if (today.isLoading) {
    return (
      <Card className={cn(SHELL, className)}>
        <CardHeader><Skeleton className="h-5 w-32" /></CardHeader>
        <CardContent className="flex-1"><Skeleton className="h-32 w-full" /></CardContent>
      </Card>
    );
  }

  const rate = today.data?.cache_hit_rate ?? 0;
  const billable =
    (today.data?.input_tokens ?? 0) +
    (today.data?.cache_read_tokens ?? 0) +
    (today.data?.cache_create_tokens ?? 0);
  const lowSample = billable < 10_000;
  const meetingTarget = rate >= TARGET;

  // 14-day trend + savings.
  const daily = (insights.data?.daily ?? []).slice(-14);
  const trendValues = daily.map((d) => d.hit_rate * 100);
  const todayDay = daily.find((d) => d.date === insights.data?.end_date);
  const savingsToday = todayDay?.savings_usd ?? 0;
  const trailingHits = daily.slice(0, -1).map((d) => d.hit_rate);
  const trailingAvg =
    trailingHits.length > 0
      ? trailingHits.reduce((s, v) => s + v, 0) / trailingHits.length
      : 0;
  const deltaPts = (rate - trailingAvg) * 100;

  const tone = meetingTarget ? 'text-chart-2' : rate >= 0.5 ? 'text-chart-1' : 'text-destructive';

  return (
    <Card className={cn(SHELL, className)}>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Sparkles className="h-3.5 w-3.5 text-chart-2" />
              Cache strategy
            </CardTitle>
            <CardDescription className="text-xs">
              {meetingTarget
                ? `Above target · saved ${formatCost(savingsToday)} today`
                : `Lift to ${formatPercent(TARGET)} by stabilizing the prompt prefix`}
            </CardDescription>
          </div>
          {lowSample && <Badge variant="outline" className="text-[10px]">low sample</Badge>}
        </div>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col gap-3">
        <div className="flex items-baseline justify-between gap-2">
          <span className={cn('num text-2xl md:text-3xl font-semibold tracking-tight', tone)}>
            {formatPercent(rate)}
          </span>
          <div className="flex flex-col items-end gap-0.5">
            {trailingAvg > 0 && (
              <span className="num text-[11px] text-muted-foreground">
                {deltaPts >= 0 ? '+' : ''}{deltaPts.toFixed(1)} pts vs 14-day avg
              </span>
            )}
            <span className="num text-[11px] text-muted-foreground">
              {formatTokens(billable)} billable
            </span>
          </div>
        </div>

        <div className="relative h-12">
          {trendValues.length > 0 ? (
            <>
              <Sparkline
                values={trendValues}
                className="h-full w-full text-chart-1"
                height={48}
                width={400}
              />
              {/* Target line @ 70% — sparkline maps min..max so we can't pin
                  on the source axis cleanly, so a dashed top hint suffices. */}
              <div
                aria-hidden
                className="pointer-events-none absolute inset-x-0 border-t border-dashed border-chart-1/40"
                style={{ top: `${100 - (TARGET / 1) * 100}%` }}
              />
            </>
          ) : (
            <Skeleton className="h-full w-full" />
          )}
        </div>

        <ChartLegend
          className="justify-end"
          items={[
            { kind: 'series', label: 'daily hit %' },
            { kind: 'target', label: `target ${formatPercent(TARGET)}` },
          ]}
        />

        {/* Specific takeaway — call out streak when above target, name the
            gap and give a one-click drill into the cache advisor when not. */}
        <div className="mt-auto flex items-center justify-between gap-2 pt-1">
          {meetingTarget ? (
            <Takeaway className="mt-0 flex-1 border-t-0 pt-0">
              {todayDay && savingsToday > 0 ? (
                <>
                  Cache spared{' '}
                  <span className="num font-semibold text-foreground">
                    {formatCost(savingsToday)}
                  </span>{' '}
                  today vs an uncached run — keep the prefix stable.
                </>
              ) : (
                <>Above the {formatPercent(TARGET)} target — prompt structure is paying off.</>
              )}
            </Takeaway>
          ) : (
            <Takeaway className="mt-0 flex-1 border-t-0 pt-0">
              Lift to {formatPercent(TARGET)} by stabilising the prompt prefix —
              add a cache breakpoint after the system block.
            </Takeaway>
          )}
          {!meetingTarget && (
            <button
              type="button"
              onClick={() => navigate({ to: '/context', search: { tab: 'cache' } as never })}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border bg-card px-2 py-1 text-[11px] font-medium transition-colors hover:bg-accent/40"
            >
              Open advisor
              <ArrowUpRight className="h-3 w-3" />
            </button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
