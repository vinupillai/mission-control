import { memo, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { useActivity } from '@/hooks/useApi';
import { useInView } from '@/hooks/useInView';
import { usePreference, type ActivityFilter } from '@/lib/preferences';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Skeleton } from '@/components/ui/skeleton';
import { Separator } from '@/components/ui/separator';
import { cn } from '@/lib/utils';
import { formatTokens, formatCost, formatPercent, formatCountUnit, formatDuration } from '@/lib/format';
import type { ActivityCell, ActivityGranularity, ActivitySummary } from '@/lib/api';
import { BucketDrillSheet } from './BucketDrillSheet';
import { ChartLegend, INTENSITY_LEGEND } from './ChartLegend';

const TIMELINE_LEGEND = [
  ...INTENSITY_LEGEND,
  { kind: 'errors' as const, label: 'has errors' },
  { kind: 'now'    as const, label: 'current' },
];

// ---------------------------------------------------------------------------
// Filter → query parameters
// ---------------------------------------------------------------------------

/**
 * Each filter pairs a rolling window with a cell width, targeting ~24-84
 * bars regardless of window size. Bucket size is decoupled from the
 * granularity enum on purpose — the backend buckets by index, so any width
 * works (e.g. 2-hour cells for 7 days, 12-hour cells for Month).
 */
type FilterShape = {
  granularity: ActivityGranularity;     // for drill drilldown semantics
  buckets: number;                       // cell count
  bucketSeconds: number;                 // cell width
  startIso?: () => string;               // optional left anchor (Day → midnight)
  subtitle: string;
};

const MIN = 60, HOUR = 3600;

const FILTER_LABEL: Record<ActivityFilter, string> = {
  minute: 'Minute', hour: 'Hour', day: 'Day', week: '7 days', month: 'Month',
};

const FILTERS: Record<ActivityFilter, FilterShape> = {
  minute: { granularity: 'minute', buckets: 60, bucketSeconds: MIN,
            subtitle: 'Last 60 minutes · 1-min cells · 5s' },
  hour:   { granularity: 'hour',   buckets: 24, bucketSeconds: HOUR,
            subtitle: 'Last 24 hours · 1-hour cells · 30s' },
  day:    { granularity: 'hour',   buckets: 24, bucketSeconds: HOUR,
            startIso: () => localIso(midnightToday()),
            subtitle: 'Today (00:00 → midnight) · 1-hour cells · 30s' },
  week:   { granularity: 'hour',   buckets: 84, bucketSeconds: 2 * HOUR,
            subtitle: 'Last 7 days · 2-hour cells · 60s' },
  month:  { granularity: 'day',    buckets: 60, bucketSeconds: 12 * HOUR,
            subtitle: 'Last 30 days · 12-hour cells · 60s' },
};

function midnightToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function localIso(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function TimelineStrip({ className }: { className?: string }) {
  const [activity, setActivity] = usePreference('activity');
  const [drillTs, setDrillTs] = useState<string | null>(null);
  const filter = activity.filter;
  const shape = FILTERS[filter];

  // Pause polling when the widget scrolls off-screen.
  const { ref, inView } = useInView<HTMLDivElement>('200px');

  // Day's start-of-day shifts at local midnight; otherwise stable per filter.
  const startIso = useMemo(() => shape.startIso?.(), [filter, shape]);

  const { data, isLoading, isFetching } = useActivity({
    granularity: shape.granularity,
    buckets: shape.buckets,
    bucketSeconds: shape.bucketSeconds,
    startIso,
    enabled: inView,
  });

  const cells = data?.cells ?? [];
  const max = data?.max_tool_calls ?? 0;
  const summary = data?.summary;
  const last = cells[cells.length - 1];
  const windowSeconds = shape.buckets * shape.bucketSeconds;

  return (
    <Card ref={ref} className={cn('flex h-full flex-col overflow-hidden', className)}>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm">Activity timeline</CardTitle>
              <span
                className={cn(
                  'inline-flex h-1.5 w-1.5 rounded-full',
                  inView && isFetching ? 'animate-ping bg-chart-2' : 'bg-chart-2/60',
                )}
                aria-hidden
              />
              {!inView && (
                <span className="text-[10px] text-muted-foreground">paused</span>
              )}
            </div>
            <CardDescription className="text-xs">{shape.subtitle}</CardDescription>
          </div>

          <Tabs
            value={filter}
            onValueChange={(v) => setActivity({ filter: v as ActivityFilter })}
          >
            <TabsList className="h-7">
              {(Object.keys(FILTERS) as ActivityFilter[]).map((f) => (
                <TabsTrigger key={f} value={f} className="h-5 px-2 text-[11px]">
                  {FILTER_LABEL[f]}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col gap-3">
        <div className="grid flex-1 gap-4 lg:grid-cols-[1fr_220px]">
          {/* Chart column — bars and axis labels share one bordered box so its
              bottom aligns with the summary card's bottom. */}
          <div className="flex h-full flex-col rounded-md border border-border/60 bg-gradient-to-b from-card to-muted/30 p-2">
            <div className="flex flex-1 items-end gap-[2px] min-h-[140px]">
              {isLoading ? (
                <Skeleton className="h-full w-full rounded-sm" />
              ) : (
                <TooltipProvider delayDuration={80}>
                  {cells.map((cell, i) => (
                    <Bar
                      key={cell.ts + i}
                      cell={cell}
                      max={max}
                      windowSeconds={windowSeconds}
                      onClick={(c) => c.tool_calls > 0 && setDrillTs(c.label)}
                    />
                  ))}
                </TooltipProvider>
              )}
            </div>
            <div className="mt-2 flex justify-between text-[10px] num text-muted-foreground">
              <span>{cells[0] ? readable(cells[0].label, windowSeconds, 'edge') : ''}</span>
              <span>
                {cells[Math.floor(cells.length / 2)]
                  ? readable(cells[Math.floor(cells.length / 2)].label, windowSeconds, 'mid')
                  : ''}
              </span>
              <span className="text-foreground">
                {last ? readable(last.label, windowSeconds, 'now') : ''}
              </span>
            </div>
            <ChartLegend items={TIMELINE_LEGEND} className="mt-2 justify-end" />
          </div>

          <SummaryPanel
            summary={summary}
            filterLabel={FILTER_LABEL[filter]}
            granularity={shape.granularity}
          />
        </div>
      </CardContent>

      <BucketDrillSheet
        ts={drillTs}
        granularity={shape.granularity}
        bucketSeconds={shape.bucketSeconds}
        onOpenChange={(open) => !open && setDrillTs(null)}
      />
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Bar (memoized — re-renders only when its cell shape actually changes)
// ---------------------------------------------------------------------------

const Bar = memo(function Bar({
  cell,
  max,
  windowSeconds,
  onClick,
}: {
  cell: ActivityCell;
  max: number;
  windowSeconds: number;
  onClick: (c: ActivityCell) => void;
}) {
  const intensity = max > 0 ? cell.tool_calls / max : 0;
  const heightPct = max > 0 ? Math.max(2, intensity * 100) : 2;
  const color = barColorClass(intensity, cell.tool_calls === 0);
  const clickable = cell.tool_calls > 0;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => onClick(cell)}
          disabled={!clickable}
          aria-label={`${cell.label} · ${cell.tool_calls} tool calls`}
          className={cn(
            'group relative flex h-full flex-1 items-end',
            clickable
              ? 'cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
              : 'cursor-default',
          )}
        >
          <motion.div
            initial={false}
            animate={{ height: `${heightPct}%` }}
            transition={{ duration: 0.45, ease: 'easeOut' }}
            className={cn(
              'w-full rounded-t-sm transition-colors',
              color,
              cell.errors > 0 && 'outline outline-1 outline-destructive/80',
              cell.is_now &&
                'shadow-[0_0_12px_-2px_hsl(var(--chart-5))] ring-1 ring-chart-5/80',
              clickable && 'group-hover:brightness-125',
            )}
          />
          {cell.is_now && (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 h-full animate-pulse rounded-t-sm bg-chart-5/15"
            />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">
        <div className="space-y-0.5 text-[11px]">
          <div className="font-medium">{readable(cell.label, windowSeconds, 'tooltip')}</div>
          <div className="num text-muted-foreground">
            {cell.tool_calls} call{cell.tool_calls === 1 ? '' : 's'} · {cell.sessions} session{cell.sessions === 1 ? '' : 's'}
            {cell.errors > 0 ? ` · ${cell.errors} err` : ''}
          </div>
          {clickable && <div className="text-[10px] text-muted-foreground">click to drill</div>}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}, areCellsEqual);

function areCellsEqual(
  a: { cell: ActivityCell; max: number },
  b: { cell: ActivityCell; max: number },
): boolean {
  return (
    a.max === b.max &&
    a.cell.ts === b.cell.ts &&
    a.cell.tool_calls === b.cell.tool_calls &&
    a.cell.sessions === b.cell.sessions &&
    a.cell.errors === b.cell.errors &&
    a.cell.is_now === b.cell.is_now
  );
}

// ---------------------------------------------------------------------------
// Summary panel (right side of the card)
// ---------------------------------------------------------------------------

function SummaryPanel({
  summary,
  filterLabel,
  granularity,
}: {
  summary: ActivitySummary | undefined;
  filterLabel: string;
  granularity: ActivityGranularity;
}) {
  if (!summary) {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-5 w-1/2" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    );
  }
  const peakUnit = peakUnitFor(granularity);

  return (
    <div className="flex h-full flex-col gap-3 rounded-md border border-border/60 bg-muted/20 p-3">
      <div className="flex items-baseline justify-between">
        <span className="text-xs uppercase tracking-wider text-muted-foreground">
          {filterLabel} summary
        </span>
        <span className="num text-[10px] text-muted-foreground">
          {summary.active_cells}/{summary.total_cells} active
        </span>
      </div>

      <dl className="grid grid-cols-1 gap-1.5 text-sm">
        <Stat k="Tool calls" v={formatCountUnit(summary.tool_calls, 'call')} accent="primary" />
        <Stat k="Sessions"   v={formatCountUnit(summary.sessions, 'session')} accent="positive" />
        <Stat
          k="Errors"
          v={formatCountUnit(summary.errors, 'error')}
          accent={summary.errors > 0 ? 'error' : 'muted'}
        />
        <Stat
          k={`Peak${peakUnit ? ` · ${peakUnit}` : ''}`}
          v={summary.peak > 0 ? formatCountUnit(summary.peak, 'call') : '—'}
          accent={summary.peak > 0 ? 'peak' : 'muted'}
        />
        {summary.avg_call_duration_ms != null && (
          <Stat k="Avg call" v={formatDuration(summary.avg_call_duration_ms)} />
        )}
      </dl>

      {summary.daily_metrics && (
        <>
          <Separator />
          <dl className="grid grid-cols-1 gap-1.5 text-sm">
            <Stat
              k="Tokens"
              v={formatTokens(summary.daily_metrics.total_tokens)}
            />
            <Stat
              k="Cost"
              v={formatCost(summary.daily_metrics.cost_usd)}
              accent="primary"
            />
            <Stat
              k="Cache hit"
              v={formatPercent(summary.daily_metrics.cache_hit_rate)}
              accent={summary.daily_metrics.cache_hit_rate > 0.7 ? 'positive' : 'muted'}
            />
          </dl>
        </>
      )}
    </div>
  );
}

function Stat({
  k,
  v,
  accent,
}: {
  k: string;
  v: string;
  accent?: 'primary' | 'positive' | 'peak' | 'error' | 'muted';
}) {
  const accentClass =
    accent === 'primary' ? 'text-foreground'
    : accent === 'positive' ? 'text-chart-2'
    : accent === 'peak' ? 'text-chart-1'
    : accent === 'error' ? 'text-destructive'
    : accent === 'muted' ? 'text-muted-foreground'
    : 'text-foreground';
  return (
    <div className="flex items-baseline justify-between gap-2 border-b border-border/30 pb-1 last:border-0 last:pb-0">
      <dt className="text-xs text-muted-foreground">{k}</dt>
      <dd className={cn('num text-sm font-medium', accentClass)}>{v}</dd>
    </div>
  );
}

function peakUnitFor(g: ActivityGranularity): string {
  return g === 'second' ? '/s' : g === 'minute' ? '/min' : g === 'hour' ? '/hr' : '/day';
}

// ---------------------------------------------------------------------------
// Color ramp + label formatting
// ---------------------------------------------------------------------------

function barColorClass(intensity: number, empty: boolean): string {
  if (empty) return 'bg-chart-2/15';
  if (intensity >= 0.85) return 'bg-chart-5';
  if (intensity >= 0.6)  return 'bg-chart-1';
  if (intensity >= 0.3)  return 'bg-chart-2';
  return 'bg-chart-2/55';
}

/** Format a cell ISO label for the timeline. Uses the *window* size to choose
 *  whether axis ticks favor calendar (MM/DD) or clock (HH:MM) representation. */
function readable(
  label: string,
  windowSeconds: number,
  position: 'edge' | 'mid' | 'now' | 'tooltip',
): string {
  const date = label.slice(0, 10);            // YYYY-MM-DD
  const time = label.slice(11, 16);           // HH:MM
  if (position === 'tooltip') return `${date} ${time}`;
  if (position === 'now') return 'now';
  if (windowSeconds >= 7 * 86400) return date.slice(5).replace('-', '/');  // MM/DD
  return time;                                // HH:MM
}
