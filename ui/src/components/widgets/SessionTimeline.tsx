import { memo, useState } from 'react';
import { motion } from 'framer-motion';
import { useActivity, useIsLive } from '@/hooks/useApi';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { BucketDrillSheet } from '@/components/charts/BucketDrillSheet';
import { cn } from '@/lib/utils';
import type { ActivityCell } from '@/lib/api';

type Props = {
  sessionId: string;
  startedAt: string | null;
  endedAt: string | null;
  className?: string;
};

const TARGET_BARS = 60;

/**
 * Per-session activity bar chart. Spans the session's lifecycle, granularity
 * auto-chosen so we keep ~60 bars regardless of duration.
 *
 * Memoised so SessionDetailPage's useSession refetch (every 5 s on a live
 * session) does NOT re-render the timeline unless its own props actually
 * changed (sessionId / startedAt / endedAt are stable across refetches);
 * the timeline updates only when useActivity refetches its own payload.
 */
export const SessionTimeline = memo(SessionTimelineImpl);
function SessionTimelineImpl({ sessionId, startedAt, endedAt, className }: Props) {
  const [drillTs, setDrillTs] = useState<string | null>(null);

  // Hooks must run unconditionally — earlier versions early-returned
  // before useActivity / useIsLive ran, which would have violated the
  // rules of hooks if startedAt flipped from null to a string mid-mount
  // (a real possibility for brand-new sessions whose first ingest
  // hasn't recorded a start timestamp yet).
  const start = startedAt ? new Date(startedAt) : null;
  const end = endedAt ? new Date(endedAt) : new Date();
  const durationSec = start
    ? Math.max(1, Math.round((end.getTime() - start.getTime()) / 1000))
    : 1;
  const bucketSeconds = Math.max(1, Math.round(durationSec / TARGET_BARS));
  const buckets = Math.min(TARGET_BARS, Math.max(1, Math.ceil(durationSec / bucketSeconds)));

  // Snap start back to bucket boundary so every cell maps cleanly.
  const startSnapped = start
    ? new Date(Math.floor(start.getTime() / 1000 / bucketSeconds) * bucketSeconds * 1000)
    : new Date();

  // This card refetches on the live cadence (5s floor) when the session
  // is in-flight so new buckets fill in real time as tool calls land;
  // closed sessions fall back to the bucket-driven cadence (effectively
  // no polling for a frozen dataset).
  const live = useIsLive(sessionId);
  const { data, isLoading } = useActivity({
    granularity: 'minute',     // coarse hint; bucketSeconds is what really matters
    buckets,
    bucketSeconds,
    startIso: localIsoNoOffset(startSnapped),
    sessionId,
    live,
    enabled: start != null,
  });

  if (!startedAt) {
    return <CardWrap className={className} title="Session timeline" body="no start timestamp" />;
  }

  const cells = data?.cells ?? [];
  const max = data?.max_tool_calls ?? 0;
  const subtitle = `${formatDur(durationSec)} · ${buckets} cells × ${formatDur(bucketSeconds)} each`;

  return (
    <Card className={cn('flex flex-col', className)}>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Session timeline</CardTitle>
        <CardDescription className="text-xs">{subtitle}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <div className="flex h-[140px] items-end gap-[2px] rounded-md border border-border/60 bg-gradient-to-b from-card to-muted/30 p-2">
          {isLoading ? (
            <Skeleton className="h-full w-full rounded-sm" />
          ) : cells.length === 0 ? (
            <span className="m-auto text-xs text-muted-foreground">no activity in window</span>
          ) : (
            <TooltipProvider delayDuration={80}>
              {cells.map((c, i) => (
                <Bar
                  key={c.ts + i}
                  cell={c}
                  max={max}
                  bucketSeconds={bucketSeconds}
                  onClick={(cell) => cell.tool_calls > 0 && setDrillTs(cell.label)}
                />
              ))}
            </TooltipProvider>
          )}
        </div>
        <div className="flex justify-between text-[10px] num text-muted-foreground">
          <span>{cells[0] ? fmtTickLabel(cells[0].label, durationSec) : ''}</span>
          <span>
            {cells[Math.floor(cells.length / 2)]
              ? fmtTickLabel(cells[Math.floor(cells.length / 2)].label, durationSec)
              : ''}
          </span>
          <span className="text-foreground">
            {cells[cells.length - 1] ? fmtTickLabel(cells[cells.length - 1].label, durationSec) : ''}
          </span>
        </div>
        <ChartLegend
          items={[
            { kind: 'low', label: 'low' },
            { kind: 'mid', label: 'mid' },
            { kind: 'high', label: 'high' },
            { kind: 'peak', label: 'peak' },
            { kind: 'errors', label: 'has errors' },
          ]}
          className="mt-auto justify-end"
        />
      </CardContent>

      <BucketDrillSheet
        ts={drillTs}
        granularity="minute"
        bucketSeconds={bucketSeconds}
        sessionId={sessionId}
        onOpenChange={(open) => !open && setDrillTs(null)}
      />
    </Card>
  );
}

const Bar = memo(function Bar({
  cell, max, bucketSeconds, onClick,
}: {
  cell: ActivityCell;
  max: number;
  bucketSeconds: number;
  onClick: (c: ActivityCell) => void;
}) {
  const intensity = max > 0 ? cell.tool_calls / max : 0;
  const heightPct = max > 0 ? Math.max(2, intensity * 100) : 2;
  const clickable = cell.tool_calls > 0;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => onClick(cell)}
          disabled={!clickable}
          className={cn(
            'group flex h-full flex-1 items-end',
            clickable
              ? 'cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
              : 'cursor-default',
          )}
        >
          <motion.div
            initial={false}
            animate={{ height: `${heightPct}%` }}
            transition={{ duration: 0.4, ease: 'easeOut' }}
            className={cn(
              'w-full rounded-t-sm transition-colors',
              barClass(intensity, cell.tool_calls === 0),
              cell.errors > 0 && 'outline outline-1 outline-destructive/80',
              clickable && 'group-hover:brightness-125',
            )}
          />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">
        <div className="space-y-0.5 text-[11px]">
          <div className="font-medium">{cell.label.replace('T', ' ')}</div>
          <div className="num text-muted-foreground">
            {cell.tool_calls} call{cell.tool_calls === 1 ? '' : 's'}
            {cell.errors > 0 ? ` · ${cell.errors} err` : ''}
            {' · '}{formatDur(bucketSeconds)} bucket
          </div>
          {clickable && <div className="text-[10px] text-muted-foreground">click to drill</div>}
        </div>
      </TooltipContent>
    </Tooltip>
  );
});

function barClass(r: number, empty: boolean): string {
  if (empty) return 'bg-chart-2/15';
  if (r >= 0.85) return 'bg-chart-5';
  if (r >= 0.6)  return 'bg-chart-1';
  if (r >= 0.3)  return 'bg-chart-2';
  return 'bg-chart-2/55';
}

function CardWrap({ className, title, body }: { className?: string; title: string; body: string }) {
  return (
    <Card className={cn('flex flex-col', className)}>
      <CardHeader><CardTitle className="text-sm">{title}</CardTitle></CardHeader>
      <CardContent className="flex h-[140px] items-center justify-center text-xs text-muted-foreground">{body}</CardContent>
    </Card>
  );
}

function localIsoNoOffset(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function formatDur(seconds: number): string {
  if (seconds < 60) return `${seconds.toFixed(0)} s`;
  if (seconds < 3600) return `${(seconds / 60).toFixed(2)} min`;
  if (seconds < 86400) return `${(seconds / 3600).toFixed(2)} hr`;
  return `${(seconds / 86400).toFixed(2)} d`;
}

function fmtTickLabel(label: string, durationSec: number): string {
  const date = label.slice(0, 10);
  const time = label.slice(11, 16);
  if (durationSec >= 86400) return date.slice(5).replace('-', '/');
  return time;
}
