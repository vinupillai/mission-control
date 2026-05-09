import { useMemo, useState } from 'react';
import { useDrillNav } from '@/lib/use-drill-nav';
import {
  ArrowUpRight, BatteryFull, BatteryLow, BatteryMedium, BatteryWarning,
  Plus, Radio, Terminal,
} from 'lucide-react';
import { useLiveSessions } from '@/hooks/useApi';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { formatRelativeTime, formatCount, formatCost, formatCountUnit, formatTokens, formatPercentRaw } from '@/lib/format';
import type { LiveSession } from '@/lib/api';
import { LiveCostLine } from '@/components/charts/LiveCostLine';

const SHELL = 'flex h-full flex-col';
const VISIBLE_ROWS = 3;

/** Loud when something is running, calm when it isn't.
 *  At 8-16+ concurrent sessions: card stays the same height (top-3 by
 *  recency), full list lives in a side sheet. */
export function LiveSessionCard({ className }: { className?: string }) {
  const drillNav = useDrillNav();
  const { data, isLoading } = useLiveSessions();
  const sessions = data?.items ?? [];
  const [sheetOpen, setSheetOpen] = useState(false);

  // Sort active sessions to top — most recent activity first.
  const sorted = useMemo(
    () =>
      [...sessions].sort(
        (a, b) =>
          new Date(b.last_activity).getTime() - new Date(a.last_activity).getTime(),
      ),
    [sessions],
  );

  if (isLoading) {
    return (
      <Card className={cn(SHELL, className)}>
        <CardHeader><Skeleton className="h-5 w-1/3" /></CardHeader>
        <CardContent className="flex-1"><Skeleton className="h-12 w-full" /></CardContent>
      </Card>
    );
  }

  if (sessions.length === 0) {
    return (
      <Card className={cn(SHELL, className)}>
        <CardHeader className="pb-3">
          <div className="flex items-baseline justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-sm">
                <Radio className="h-4 w-4 text-muted-foreground" />
                Nothing running
              </CardTitle>
              <CardDescription className="text-xs">
                Polling every 10s · queue a task to start the agent
              </CardDescription>
            </div>
            <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
              <span className="num text-2xl font-semibold tracking-tight text-muted-foreground">0</span>
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">live</span>
            </span>
          </div>
        </CardHeader>
        <CardContent className="flex flex-1 items-center">
          <Button variant="outline" size="sm" className="gap-2" disabled>
            <Plus className="h-3.5 w-3.5" /> Compose task
          </Button>
        </CardContent>
      </Card>
    );
  }

  const totalRecent = sorted.reduce((s, x) => s + x.tools_recent, 0);
  const maxRecent = sorted.reduce((m, x) => Math.max(m, x.tools_recent), 1);
  const visible = sorted.slice(0, VISIBLE_ROWS);
  const overflow = sorted.length - visible.length;

  return (
    <>
      <Card className={cn(SHELL, 'border-chart-2/40', className)}>
        <CardHeader className="pb-3">
          <div className="flex items-baseline justify-between gap-2">
            <div className="min-w-0">
              <CardTitle className="flex items-center gap-2 text-sm">
                <span className="relative inline-flex h-2 w-2">
                  <span className="absolute inset-0 animate-ping rounded-full bg-chart-2" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-chart-2" />
                </span>
                Live · {formatCountUnit(sorted.length, 'session')}
              </CardTitle>
              <CardDescription className="text-xs">
                Polling every 10s · {formatCountUnit(totalRecent, 'call')} in last minute
              </CardDescription>
            </div>
            <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
              <span className="num text-2xl font-semibold tracking-tight text-chart-2">
                {formatCount(totalRecent)}
              </span>
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">/min</span>
            </span>
          </div>
        </CardHeader>
        <CardContent className="flex flex-1 flex-col gap-3">
          {visible.map((s) => (
            <button
              key={s.session_id}
              type="button"
              data-anchor-id={`live-card-session-${s.session_id}`}
              onClick={() =>
                drillNav(
                  `/session/${s.session_id}`,
                  `Session · ${s.project ?? s.session_id.slice(0, 6)}`,
                )
              }
              className="-mx-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none"
            >
              <SessionRow s={s} maxRecent={maxRecent} />
            </button>
          ))}
          {overflow > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSheetOpen(true)}
              className="num mt-auto h-auto w-fit gap-1 px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              View all {sorted.length} live sessions
              <ArrowUpRight className="h-3 w-3" />
            </Button>
          )}
        </CardContent>
      </Card>

      <LiveSessionsSheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        sessions={sorted}
        maxRecent={maxRecent}
        totalRecent={totalRecent}
      />
    </>
  );
}

function SessionRow({ s, maxRecent }: { s: LiveSession; maxRecent: number }) {
  const sharePct = (s.tools_recent / maxRecent) * 100;
  const costSeries = s.cost_series ?? [];
  const cost = s.cost_usd ?? (costSeries.length > 0 ? costSeries[costSeries.length - 1]?.cost_usd ?? 0 : 0);
  // Stable per-session gradient id — Framer animates the path; the
  // gradient is referenced via url(#…) and must be unique across rows.
  const gradientId = `live-cost-grad-${s.session_id.slice(0, 8)}`;

  return (
    <div className="space-y-1">
      {/* Two-column row: identity/activity on the left, live cost line on
          the right at ~50% of the card width. */}
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Terminal className="h-4 w-4 shrink-0 text-chart-2" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-medium">
                {s.project ?? s.session_id.slice(0, 8)}
              </span>
              {s.model && (
                <Badge variant="outline" className="font-mono text-[10px]">
                  {s.model.replace('claude-', '')}
                </Badge>
              )}
              {s.context_fill_pct != null && s.current_input_tokens != null && (
                <ContextMeter
                  pct={s.context_fill_pct}
                  current={s.current_input_tokens}
                  max={s.max_context_tokens}
                />
              )}
            </div>
            <div className="num truncate text-xs text-muted-foreground">
              {s.last_tool ? `${s.last_tool} · ` : ''}
              {formatCountUnit(s.tools_recent, 'call')} · last {formatRelativeTime(s.last_activity)}
            </div>
          </div>
        </div>

        {/* Live cost — column at ~50% width, inline value above the line.
            The Catmull-Rom curve animates between polls so the user sees
            the burn-rate evolving rather than snapping. */}
        <div className="hidden w-[48%] shrink-0 flex-col items-end gap-0.5 sm:flex">
          <span className="num text-xs font-semibold tracking-tight text-chart-1">
            {formatCost(cost)}
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="cursor-help">
                <LiveCostLine
                  points={costSeries}
                  width={180}
                  height={32}
                  gradientId={gradientId}
                />
              </div>
            </TooltipTrigger>
            <TooltipContent side="top" align="end" className="text-xs">
              <div className="num">
                Cumulative cost · {costSeries.length} turns
                <br />
                Current: {formatCost(cost)}
              </div>
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
      <div aria-hidden className="ml-7 h-0.5 rounded-full bg-chart-2/15">
        <div
          className="h-full rounded-full bg-chart-2/70 transition-all"
          style={{ width: `${Math.max(sharePct, 4)}%` }}
        />
      </div>
    </div>
  );
}

// Context-window fill meter — battery-style pill, distinct visual paradigm
// from the activity bar below it. Tier-coloured: chart-2 (safe) → chart-1
// (warm) → chart-5 (warn) → destructive (critical).
function ContextMeter({
  pct, current, max,
}: {
  pct: number;
  current: number;
  max: number;
}) {
  const tier = pct < 50 ? 'safe'
    : pct < 80 ? 'warm'
    : pct < 95 ? 'warn'
    : 'critical';
  const Icon = tier === 'safe' ? BatteryFull
    : tier === 'warm' ? BatteryMedium
    : tier === 'warn' ? BatteryLow
    : BatteryWarning;
  const tone = {
    safe:     'border-chart-2/40 text-chart-2 bg-chart-2/10',
    warm:     'border-chart-1/40 text-chart-1 bg-chart-1/10',
    warn:     'border-chart-5/40 text-chart-5 bg-chart-5/10',
    critical: 'border-destructive/40 text-destructive bg-destructive/10',
  }[tier];
  const advice = tier === 'critical'
    ? 'critical — /compact soon to free room'
    : tier === 'warn'
      ? 'approaching full — consider /compact'
      : tier === 'warm'
        ? 'over half · room to keep working'
        : 'plenty of headroom';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            'inline-flex shrink-0 cursor-help items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium',
            tone,
          )}
        >
          <Icon className="h-3 w-3" />
          <span className="num">{formatPercentRaw(pct)}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        <div className="font-medium">Context window fill</div>
        <div className="num text-muted-foreground">
          {formatTokens(current)} of {formatTokens(max)} input tokens
        </div>
        <div className="text-muted-foreground">{advice}</div>
      </TooltipContent>
    </Tooltip>
  );
}

function LiveSessionsSheet({
  open, onOpenChange, sessions, maxRecent, totalRecent,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  sessions: LiveSession[];
  maxRecent: number;
  totalRecent: number;
}) {
  const drillNav = useDrillNav();

  // Group by project, sort groups by most-recent activity, sessions within
  // each group also sorted by recency.
  const groups = useMemo(() => {
    const map = new Map<string, LiveSession[]>();
    for (const s of sessions) {
      const key = s.project ?? '(no project)';
      const list = map.get(key) ?? [];
      list.push(s);
      map.set(key, list);
    }
    return [...map.entries()]
      .map(([project, list]) => {
        list.sort(
          (a, b) =>
            new Date(b.last_activity).getTime() - new Date(a.last_activity).getTime(),
        );
        const latest = list[0]
          ? new Date(list[0].last_activity).getTime()
          : 0;
        const callsRecent = list.reduce((s, x) => s + x.tools_recent, 0);
        return { project, list, latest, callsRecent };
      })
      .sort((a, b) => b.latest - a.latest);
  }, [sessions]);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-[480px] flex-col gap-0 sm:max-w-[480px]">
        <SheetHeader className="border-b pb-4">
          <SheetTitle className="flex items-center gap-2 text-sm">
            <span className="relative inline-flex h-2 w-2">
              <span className="absolute inset-0 animate-ping rounded-full bg-chart-2" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-chart-2" />
            </span>
            All live sessions · {sessions.length} across {groups.length} project{groups.length === 1 ? '' : 's'}
          </SheetTitle>
          <SheetDescription className="text-xs">
            Grouped by project · sorted by most recent activity · {formatCountUnit(totalRecent, 'call')} in the last minute
          </SheetDescription>
        </SheetHeader>
        <ScrollArea className="flex-1">
          <div className="divide-y">
            {groups.map((g) => (
              <div key={g.project}>
                <div className="sticky top-0 z-10 flex items-baseline justify-between gap-2 border-b bg-card/95 px-4 py-2 backdrop-blur">
                  <span className="truncate font-mono text-xs font-medium">{g.project}</span>
                  <span className="num text-[10px] text-muted-foreground">
                    {g.list.length} session{g.list.length === 1 ? '' : 's'} · {formatCountUnit(g.callsRecent, 'call')}/min
                  </span>
                </div>
                <div className="divide-y">
                  {g.list.map((s) => (
                    <button
                      key={s.session_id}
                      type="button"
                      data-anchor-id={`live-sheet-session-${s.session_id}`}
                      onClick={() => {
                        onOpenChange(false);
                        drillNav(
                          `/session/${s.session_id}`,
                          `Session · ${s.project ?? s.session_id.slice(0, 6)}`,
                        );
                      }}
                      className="block w-full px-4 py-3 text-left transition-colors hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none"
                    >
                      <SessionRow s={s} maxRecent={maxRecent} />
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}
