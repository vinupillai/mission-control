import { useMemo } from 'react';
import { useDrillNav } from '@/lib/use-drill-nav';
import {
  Activity, BatteryFull, BatteryLow, BatteryMedium, BatteryWarning,
  Clock, Cpu, Folder, Radio, Terminal,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { useActivity, useLiveSessions } from '@/hooks/useApi';
import { LiveCockpitChart } from '@/components/widgets/LiveCockpitChart';
import { cn } from '@/lib/utils';
import {
  formatCount, formatCountUnit, formatDuration, formatPercentRaw,
  formatRelativeTime, formatTokens, shortCwd,
} from '@/lib/format';
import type { ActivityCell, LiveSession } from '@/lib/api';

const STRIP_LEGEND = [
  { kind: 'low'  as const, label: 'idle' },
  { kind: 'mid'  as const, label: 'active' },
  { kind: 'high' as const, label: 'busy' },
  { kind: 'peak' as const, label: 'burst' },
  { kind: 'errors' as const, label: 'errors' },
  { kind: 'now'  as const, label: 'now' },
];

/** /live?tab=now — what is happening *this minute*. Hero = 60-second
 *  waveform polling at 1s. Below = pulse-style live session tiles that
 *  carry richer dimensions than LiveSessionCard (elapsed time, recent
 *  tool tape, model-tier badge). */
export function LiveNowTab() {
  return (
    <div className="space-y-6">
      <SecondStrip />
      <LiveCockpitChart />
      <LiveSessionPulse />
    </div>
  );
}

// ─── Hero ───────────────────────────────────────────────────────────────────
//
// 60 second-cells. Each cell renders as a dot whose vertical position rides
// the call-count, and whose ring-pulse marks the "now" tick. Errors flash a
// red halo. This is a deliberate departure from TimelineStrip's bar paradigm
// — same data shape, but the visual reads as a heart-rate trace rather than
// a histogram.

function SecondStrip() {
  const { data, isLoading, isFetching } = useActivity({
    granularity: 'second',
    buckets: 60,
    bucketSeconds: 1,
  });

  const cells = data?.cells ?? [];
  const max = Math.max(data?.max_tool_calls ?? 0, 1);
  const summary = data?.summary;

  // The "centre line" sits at 50% of the trace area; calls push the dot up
  // toward the top, errors splay it across the full vertical range.
  const trace = useMemo(() => {
    return cells.map((c) => {
      const intensity = c.tool_calls / max;
      // y = 0 at top, 100 at bottom (CSS-friendly). Idle hovers low; bursts
      // climb. Empty cells flatline along the baseline.
      const y = c.tool_calls === 0 ? 86 : Math.max(8, 90 - intensity * 80);
      return { c, y, intensity };
    });
  }, [cells, max]);

  return (
    <Card className="overflow-hidden border-chart-2/40">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-sm">
              <span className="relative inline-flex h-2 w-2">
                <span className={cn(
                  'absolute inset-0 rounded-full',
                  isFetching ? 'animate-ping bg-chart-2' : 'bg-chart-2/60',
                )} />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-chart-2" />
              </span>
              Last 60 seconds
              <span className="text-[10px] font-normal text-muted-foreground">
                · 1s cells · refreshes 1s
              </span>
            </CardTitle>
            <CardDescription className="text-xs">
              Tool-call waveform. Each dot is a second; height tracks call density;
              red halos mark errors.
            </CardDescription>
          </div>
          {summary && !isLoading && (
            <div className="flex items-baseline gap-4 text-[11px] text-muted-foreground">
              <span className="num">
                <span className="text-base font-semibold text-foreground">
                  {formatCount(summary.tool_calls)}
                </span>{' '}
                calls
              </span>
              <span className="num">
                <span className="text-base font-semibold text-foreground">
                  {formatCount(summary.sessions)}
                </span>{' '}
                {summary.sessions === 1 ? 'session' : 'sessions'}
              </span>
              <span className={cn(
                'num',
                summary.errors > 0 ? 'text-destructive' : 'text-muted-foreground',
              )}>
                <span className="text-base font-semibold">
                  {formatCount(summary.errors)}
                </span>{' '}
                err
              </span>
              <span className="num">
                <span className="text-base font-semibold text-foreground">
                  {summary.peak}
                </span>{' '}
                peak
              </span>
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <Skeleton className="h-36 w-full" />
        ) : (
          <TooltipProvider delayDuration={80}>
            <div className="relative h-36 rounded-md border border-border/60 bg-gradient-to-b from-card to-muted/40 p-2">
              {/* baseline */}
              <div className="pointer-events-none absolute inset-x-2 bottom-[12%] h-px bg-border/50" aria-hidden />
              {/* trace svg connecting dots */}
              <svg
                aria-hidden
                className="pointer-events-none absolute inset-2 h-[calc(100%-1rem)] w-[calc(100%-1rem)]"
                preserveAspectRatio="none"
                viewBox="0 0 100 100"
              >
                <polyline
                  fill="none"
                  stroke="hsl(var(--chart-2))"
                  strokeOpacity="0.45"
                  strokeWidth="0.4"
                  points={trace
                    .map((t, i) => {
                      const x = (i / Math.max(trace.length - 1, 1)) * 100;
                      return `${x.toFixed(2)},${t.y.toFixed(2)}`;
                    })
                    .join(' ')}
                />
              </svg>
              {/* dots */}
              <div className="relative flex h-full items-stretch gap-[1px]">
                {trace.map((t, i) => (
                  <Dot key={t.c.ts + i} cell={t.c} y={t.y} intensity={t.intensity} />
                ))}
              </div>
            </div>
          </TooltipProvider>
        )}
        <div className="flex items-center justify-between">
          <div className="num text-[10px] text-muted-foreground">
            {cells[0] && <>−60s · {label(cells[0].label)}</>}
          </div>
          <div className="num text-[10px] text-foreground">
            {cells[cells.length - 1] && <>now · {label(cells[cells.length - 1].label)}</>}
          </div>
        </div>
        <ChartLegend items={STRIP_LEGEND} />
      </CardContent>
    </Card>
  );
}

function Dot({ cell, y, intensity }: { cell: ActivityCell; y: number; intensity: number }) {
  const tone = cell.errors > 0
    ? 'bg-destructive ring-destructive/50'
    : intensity === 0
      ? 'bg-muted-foreground/30 ring-transparent'
      : intensity < 0.34
        ? 'bg-chart-2/55 ring-chart-2/30'
        : intensity < 0.67
          ? 'bg-chart-2 ring-chart-2/50'
          : intensity < 1
            ? 'bg-chart-1 ring-chart-1/50'
            : 'bg-chart-5 ring-chart-5/60';
  const size = cell.errors > 0
    ? 'h-2 w-2'
    : intensity === 0
      ? 'h-1 w-1'
      : intensity < 0.5
        ? 'h-1.5 w-1.5'
        : 'h-2 w-2';

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="relative flex flex-1 cursor-default items-start justify-center"
          style={{ paddingTop: `${y}%` }}
          aria-label={`${cell.label} · ${cell.tool_calls} calls`}
        >
          <span
            className={cn(
              'rounded-full ring-2 transition-all',
              tone,
              size,
              cell.is_now && 'ring-4 ring-chart-5/40 shadow-[0_0_8px_hsl(var(--chart-5))]',
            )}
            aria-hidden
          />
          {cell.is_now && (
            <span
              aria-hidden
              className="absolute h-3 w-3 animate-ping rounded-full bg-chart-5/40"
              style={{ marginTop: '-2px' }}
            />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">
        <div className="space-y-0.5 text-[11px]">
          <div className="font-medium num">{label(cell.label)}</div>
          <div className="num text-muted-foreground">
            {formatCountUnit(cell.tool_calls, 'call')} · {formatCountUnit(cell.sessions, 'session')}
            {cell.errors > 0 && (
              <span className="text-destructive"> · {formatCountUnit(cell.errors, 'err', 'errs')}</span>
            )}
          </div>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function label(iso: string): string {
  // 'YYYY-MM-DDTHH:MM:SS' → 'HH:MM:SS'
  const t = iso.split('T')[1];
  return t ?? iso;
}

// ─── Live session pulse cards ──────────────────────────────────────────────
//
// These add three dimensions LiveSessionCard doesn't show on the Today hub:
//   1. Elapsed runtime since `started_at`.
//   2. The literal sequence of recent tool calls as a "tape" strip.
//   3. Cwd path (full short form) and model tier badge.
// Sessions are tiles, not rows — visual paradigm shift from the Today card.

function LiveSessionPulse() {
  const drillNav = useDrillNav();
  const { data, isLoading } = useLiveSessions();
  const sessions = data?.items ?? [];

  if (isLoading) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Live sessions</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-32 w-full" />
        </CardContent>
      </Card>
    );
  }

  if (sessions.length === 0) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Radio className="h-4 w-4 text-muted-foreground" />
            No sessions running
          </CardTitle>
          <CardDescription className="text-xs">
            Start a session in any project. The strip above will pulse the moment a tool fires.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-sm">
              <Activity className="h-4 w-4 text-chart-2" />
              {formatCountUnit(sessions.length, 'session')} live
            </CardTitle>
            <CardDescription className="text-xs">
              Click any tile to open the session detail · refreshes 5s
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {sessions.map((s) => (
          <PulseTile
            key={s.session_id}
            s={s}
            onClick={() =>
              drillNav(
                `/session/${s.session_id}`,
                `Session · ${s.project ?? s.session_id.slice(0, 6)}`,
              )
            }
          />
        ))}
      </CardContent>
    </Card>
  );
}

function PulseTile({ s, onClick }: { s: LiveSession; onClick: () => void }) {
  const elapsed = s.started_at
    ? Date.now() - new Date(s.started_at).getTime()
    : null;
  const sinceLast = Date.now() - new Date(s.last_activity).getTime();
  // Idle = no tool fired in last 90s. Live = under 10s.
  const isIdle = sinceLast > 90_000;
  const isHot  = sinceLast < 10_000;

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'group flex flex-col gap-3 rounded-md border bg-card px-4 py-3 text-left transition-all',
        'hover:border-chart-2/60 hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        isHot ? 'border-chart-2/50' : isIdle ? 'border-border' : 'border-border',
      )}
    >
      {/* row 1 — pulse, project, model */}
      <div className="flex items-center gap-2">
        <span className="relative inline-flex h-2 w-2 shrink-0">
          {isHot && (
            <span className="absolute inset-0 animate-ping rounded-full bg-chart-2/70" aria-hidden />
          )}
          <span className={cn(
            'relative inline-flex h-2 w-2 rounded-full',
            isHot ? 'bg-chart-2' : isIdle ? 'bg-muted-foreground/50' : 'bg-chart-2/70',
          )} aria-hidden />
        </span>
        <span className="truncate text-sm font-medium">
          {s.project ?? s.session_id.slice(0, 8)}
        </span>
        {s.model && (
          <Badge variant="outline" className="ml-auto font-mono text-[10px]">
            {s.model.replace('claude-', '')}
          </Badge>
        )}
      </div>

      {/* row 2 — cwd */}
      <div className="num flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Folder className="h-3 w-3 shrink-0" />
        <span className="truncate">{shortCwd(s.cwd) || '—'}</span>
      </div>

      {/* row 3 — three stat micro-tiles: elapsed / last / context */}
      <div className="grid grid-cols-3 gap-2 text-[10px]">
        <Stat
          icon={<Clock className="h-3 w-3" />}
          label="elapsed"
          value={elapsed != null ? formatDuration(elapsed) : '—'}
        />
        <Stat
          icon={<Activity className="h-3 w-3" />}
          label="last call"
          value={formatRelativeTime(s.last_activity)}
          tone={isHot ? 'chart-2' : isIdle ? 'muted' : undefined}
        />
        <ContextStat
          pct={s.context_fill_pct}
          current={s.current_input_tokens}
          max={s.max_context_tokens}
        />
      </div>

      {/* row 4 — tool tape: most recent tool sequence */}
      <ToolTape last={s.last_tool} count={s.tools_recent} />
    </button>
  );
}

function Stat({
  icon, label, value, tone,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  tone?: 'chart-2' | 'muted';
}) {
  return (
    <div className="flex flex-col gap-0.5 rounded border bg-muted/20 px-2 py-1.5">
      <span className="flex items-center gap-1 text-[9px] uppercase tracking-wider text-muted-foreground">
        {icon}
        {label}
      </span>
      <span className={cn(
        'num text-[11px] font-semibold',
        tone === 'chart-2' && 'text-chart-2',
        tone === 'muted' && 'text-muted-foreground',
      )}>
        {value}
      </span>
    </div>
  );
}

function ContextStat({
  pct, current, max,
}: {
  pct: number | null;
  current: number | null;
  max: number;
}) {
  if (pct == null || current == null) {
    return (
      <div className="flex flex-col gap-0.5 rounded border bg-muted/20 px-2 py-1.5">
        <span className="text-[9px] uppercase tracking-wider text-muted-foreground">context</span>
        <span className="num text-[11px] font-semibold text-muted-foreground">—</span>
      </div>
    );
  }
  const tier = pct < 50 ? 'safe' : pct < 80 ? 'warm' : pct < 95 ? 'warn' : 'critical';
  const Icon = tier === 'safe' ? BatteryFull
    : tier === 'warm' ? BatteryMedium
      : tier === 'warn' ? BatteryLow
        : BatteryWarning;
  const toneClass = {
    safe:     'text-chart-2',
    warm:     'text-chart-1',
    warn:     'text-chart-5',
    critical: 'text-destructive',
  }[tier];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="flex cursor-help flex-col gap-0.5 rounded border bg-muted/20 px-2 py-1.5">
          <span className="flex items-center gap-1 text-[9px] uppercase tracking-wider text-muted-foreground">
            <Icon className="h-3 w-3" />
            context
          </span>
          <span className={cn('num text-[11px] font-semibold', toneClass)}>
            {formatPercentRaw(pct)}
          </span>
        </div>
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        <div className="font-medium">Context window fill</div>
        <div className="num text-muted-foreground">
          {formatTokens(current)} of {formatTokens(max)} input tokens
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function ToolTape({ last, count }: { last: string | null; count: number }) {
  // The /api/sessions/live endpoint returns last_tool + tools_recent only.
  // Visual: a row of N small pills (capped at 8) representing recent tool
  // calls, with the last one highlighted. This isn't real per-call history
  // but it expresses "rate" without re-using a sparkline.
  const visible = Math.min(count, 8);
  const overflow = Math.max(count - 8, 0);
  return (
    <div className="flex items-center gap-1 border-t border-border/60 pt-2.5">
      <Terminal className="h-3 w-3 shrink-0 text-muted-foreground" />
      <div className="flex flex-1 items-center gap-0.5 overflow-hidden">
        {Array.from({ length: visible }).map((_, i) => {
          const isLast = i === visible - 1;
          return (
            <span
              key={i}
              aria-hidden
              className={cn(
                'h-1.5 rounded-full',
                isLast ? 'w-3 bg-chart-2' : 'w-1.5 bg-chart-2/40',
              )}
            />
          );
        })}
        {overflow > 0 && (
          <span className="num ml-1 text-[10px] text-muted-foreground">
            +{overflow}
          </span>
        )}
        {visible === 0 && (
          <span className="num text-[10px] text-muted-foreground">no calls in last minute</span>
        )}
      </div>
      <span className="num inline-flex items-center gap-1 truncate text-[10px] text-muted-foreground">
        <Cpu className="h-3 w-3" />
        {last ?? '—'}
      </span>
    </div>
  );
}
