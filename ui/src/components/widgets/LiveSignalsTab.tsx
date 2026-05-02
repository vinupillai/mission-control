import { useMemo } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import {
  AlertCircle, AlertTriangle, CheckCircle2, ChevronRight,
  CircleDot, Clock, Sparkles,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useAttention, useLiveSessions, useCacheInsights, useSummary, useByTool } from '@/hooks/useApi';
import { cn } from '@/lib/utils';
import {
  formatCount, formatCountUnit, formatDuration, formatPercent, formatPercentRaw,
} from '@/lib/format';

// Severity ordering — drives sort + matrix Y-axis.
type Severity = 'critical' | 'warn' | 'info';
const SEV_RANK: Record<Severity, number> = { critical: 0, warn: 1, info: 2 };

type Signal = {
  id: string;
  severity: Severity;
  kind: string;
  title: string;
  detail: string;
  ageMs: number;            // how long this signal has been "true"
  cta?: { label: string; to: string };
};

/** /live?tab=signals — anomalies and warnings derived from existing
 *  endpoints. Visual paradigm: a 2-axis scatter (age × severity) on top,
 *  grouped severity rails below. Distinct from the Now tab's waveform and
 *  from the Decisions tab's question-cards. */
export function LiveSignalsTab() {
  const attention = useAttention();
  const live = useLiveSessions();
  const cache = useCacheInsights('7d');
  const summary = useSummary('today');
  const tools = useByTool('today', 8);

  const signals = useMemo<Signal[]>(() => {
    if (attention.isLoading || live.isLoading) return [];
    const out: Signal[] = [];

    // Top error-bearing tool — drives a specific drill destination on
    // the `errors` attention item rather than dumping the user back at
    // the activity strip.
    const topErrTool = (tools.data?.items ?? [])
      .filter((t) => t.errors > 0)
      .sort((a, b) => b.errors - a.errors)[0];

    // 1) Server-derived attention items.
    for (const a of attention.data?.items ?? []) {
      out.push({
        id: `srv-${a.kind}`,
        severity: (a.severity === 'info' ? 'info' : a.severity === 'critical' ? 'critical' : 'warn'),
        kind: a.kind,
        title: humanKind(a.kind),
        detail: a.message,
        ageMs: 0,
        cta: a.kind === 'errors'
          ? topErrTool
            ? { label: `Open ${topErrTool.tool_name}`, to: `/tool-detail/${encodeURIComponent(topErrTool.tool_name)}` }
            : { label: 'View activity', to: '/live?tab=now' }
          : a.kind === 'stale'
            ? { label: 'Open settings', to: '/settings' }
            : undefined,
      });
    }

    // 2) Per-live-session derived signals.
    for (const s of live.data?.items ?? []) {
      const last = new Date(s.last_activity).getTime();
      const idleMs = Date.now() - last;
      const project = s.project ?? s.session_id.slice(0, 8);

      // Idle live session (>3 min since last tool call).
      if (idleMs > 180_000) {
        out.push({
          id: `idle-${s.session_id}`,
          severity: idleMs > 240_000 ? 'warn' : 'info',
          kind: 'idle',
          title: `${project} idle`,
          detail: `No tool calls in ${formatDuration(idleMs)} — session may be paused or waiting on input.`,
          ageMs: idleMs - 180_000,
          cta: { label: 'Open session', to: `/session/${s.session_id}` },
        });
      }

      // Context near full.
      if (s.context_fill_pct != null) {
        if (s.context_fill_pct >= 95) {
          out.push({
            id: `ctx-${s.session_id}`,
            severity: 'critical',
            kind: 'context_full',
            title: `${project} · context ${formatPercentRaw(s.context_fill_pct)}`,
            detail: `Context window is critically full. /compact will free room.`,
            ageMs: idleMs,
            cta: { label: 'Open session', to: `/session/${s.session_id}` },
          });
        } else if (s.context_fill_pct >= 80) {
          out.push({
            id: `ctx-${s.session_id}`,
            severity: 'warn',
            kind: 'context_warm',
            title: `${project} · context ${formatPercentRaw(s.context_fill_pct)}`,
            detail: `Context approaching full. Consider /compact within the next few turns.`,
            ageMs: idleMs,
            cta: { label: 'Open session', to: `/session/${s.session_id}` },
          });
        }
      }
    }

    // 3) Cache regression — today vs trailing average.
    if (cache.data) {
      const t = cache.data.summary.today_hit_rate;
      const a = cache.data.summary.overall_hit_rate;
      const target = cache.data.summary.target_hit_rate;
      if (t > 0 && a > 0 && t < a - 0.05 && t < target) {
        out.push({
          id: 'cache-regress',
          severity: 'warn',
          kind: 'cache_regression',
          title: `Cache hit ${formatPercent(t)} today`,
          detail: `Down from trailing ${formatPercent(a)} · target ${formatPercent(target)}. Stable system prompts will recover the rate.`,
          ageMs: 0,
          cta: { label: 'Open cache view', to: '/context?tab=cache' },
        });
      }
    }

    // 4) Today error rate — % of tool calls that errored.
    if (summary.data) {
      const calls = summary.data.tool_calls;
      const errs = summary.data.errors;
      if (calls > 50 && errs / calls >= 0.1) {
        out.push({
          id: 'err-rate',
          severity: errs / calls >= 0.2 ? 'critical' : 'warn',
          kind: 'error_rate',
          title: `Error rate ${formatPercent(errs / calls)} today`,
          detail: `${formatCount(errs)} errors across ${formatCount(calls)} tool calls. Investigate the offending tools.`,
          ageMs: 0,
          cta: { label: 'Open activity', to: '/live?tab=now' },
        });
      }
    }

    return out.sort((a, b) => {
      if (a.severity !== b.severity) return SEV_RANK[a.severity] - SEV_RANK[b.severity];
      return b.ageMs - a.ageMs;
    });
  }, [attention.data, attention.isLoading, live.data, live.isLoading, cache.data, summary.data, tools.data]);

  if (attention.isLoading || live.isLoading) return <Loading />;

  if (signals.length === 0) {
    return <EmptyState />;
  }

  return (
    <div className="space-y-6">
      <SignalScatter signals={signals} />
      <SeverityRails signals={signals} />
    </div>
  );
}

function humanKind(kind: string): string {
  switch (kind) {
    case 'errors':       return 'Tool errors';
    case 'stale':        return 'Sync stale';
    case 'idle':         return 'Idle session';
    case 'context_warm': return 'Context warming';
    case 'context_full': return 'Context full';
    default:             return kind.replace(/_/g, ' ');
  }
}

function Loading() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-64 w-full" />
      <div className="grid gap-4 md:grid-cols-3">
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
      </div>
    </div>
  );
}

function EmptyState() {
  return (
    <Card className="border-chart-2/40 bg-gradient-to-br from-chart-2/[0.05] via-card to-card">
      <CardContent className="flex flex-col items-center gap-3 px-6 py-14 text-center">
        <span className="relative inline-flex h-10 w-10 items-center justify-center rounded-full bg-chart-2/10">
          <CheckCircle2 className="h-5 w-5 text-chart-2" />
        </span>
        <div>
          <p className="text-base font-semibold">All clear</p>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            No anomalies detected. Errors, idle sessions, context warnings, and cache regressions
            will surface here as they happen.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Hero — severity × age scatter ─────────────────────────────────────────
//
// X-axis: signal age (left = fresh, right = stale). Y-axis: severity tier
// (top = critical, bottom = info). Every signal is a dot whose colour
// inherits from its severity. Empty rows render the grid lines so the
// surface communicates "nothing in this band" calmly.

function SignalScatter({ signals }: { signals: Signal[] }) {
  // Age ceiling — clamp the scatter at 30 min so the rightmost area doesn't
  // squash everything into a thin column when one signal is hours old.
  const ceilingMs = 30 * 60_000;
  const tiers: Severity[] = ['critical', 'warn', 'info'];

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-sm">
              <CircleDot className="h-4 w-4 text-chart-5" />
              Signal map
            </CardTitle>
            <CardDescription className="text-xs">
              {formatCountUnit(signals.length, 'signal')} · severity (vertical) × age (horizontal)
            </CardDescription>
          </div>
          <div className="flex items-baseline gap-3 text-[11px] num text-muted-foreground">
            <SevPill severity="critical" count={signals.filter((s) => s.severity === 'critical').length} />
            <SevPill severity="warn"     count={signals.filter((s) => s.severity === 'warn').length} />
            <SevPill severity="info"     count={signals.filter((s) => s.severity === 'info').length} />
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <TooltipProvider delayDuration={80}>
          <div className="rounded-md border border-border/60 bg-gradient-to-b from-card to-muted/20 p-4">
            <div className="grid grid-cols-[60px_1fr] gap-x-3">
              {tiers.map((tier) => (
                <Row
                  key={tier}
                  tier={tier}
                  signals={signals.filter((s) => s.severity === tier)}
                  ceilingMs={ceilingMs}
                />
              ))}
              {/* X-axis labels */}
              <div />
              <div className="num mt-2 flex justify-between text-[10px] text-muted-foreground">
                <span>now</span>
                <span>10m</span>
                <span>20m</span>
                <span>30m+</span>
              </div>
            </div>
          </div>
        </TooltipProvider>
      </CardContent>
    </Card>
  );
}

function Row({
  tier, signals, ceilingMs,
}: {
  tier: Severity;
  signals: Signal[];
  ceilingMs: number;
}) {
  const navigate = useNavigate();
  const drillNav = useDrillNav();
  const tierMeta = {
    critical: { label: 'critical', tone: 'text-destructive', dot: 'bg-destructive ring-destructive/30' },
    warn:     { label: 'warn',     tone: 'text-chart-5',     dot: 'bg-chart-5 ring-chart-5/30' },
    info:     { label: 'info',     tone: 'text-chart-2',     dot: 'bg-chart-2 ring-chart-2/30' },
  }[tier];

  return (
    <>
      <div className={cn(
        'flex items-center justify-end pr-2 text-[10px] uppercase tracking-wider',
        tierMeta.tone,
      )}>
        {tierMeta.label}
      </div>
      <div className="relative h-12 rounded border border-dashed border-border/50 bg-muted/10">
        {/* tick lines at 10/20/30 min */}
        <div className="pointer-events-none absolute inset-0">
          {[33.33, 66.66].map((p) => (
            <div
              key={p}
              aria-hidden
              className="absolute top-0 h-full w-px bg-border/40"
              style={{ left: `${p}%` }}
            />
          ))}
        </div>
        {signals.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <span className="text-[10px] text-muted-foreground/50">—</span>
          </div>
        ) : (
          signals.map((s) => {
            const xPct = Math.min(100, (Math.min(s.ageMs, ceilingMs) / ceilingMs) * 100);
            return (
              <Tooltip key={s.id}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className={cn(
                      'absolute top-1/2 inline-flex h-3 w-3 -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full ring-4 transition-transform hover:scale-125',
                      tierMeta.dot,
                    )}
                    style={{ left: `${xPct}%` }}
                    onClick={() => {
                      if (!s.cta) return;
                      const isHubSwitch = /^\/(today|live|context|harness|library)(\?|$)/.test(s.cta.to);
                      if (isHubSwitch) navigate({ to: s.cta.to as never });
                      else drillNav(s.cta.to, `${s.cta.label} · ${s.title}`);
                    }}
                    aria-label={s.title}
                  />
                </TooltipTrigger>
                <TooltipContent side="top" className="max-w-xs space-y-1">
                  <div className="text-[11px] font-semibold">{s.title}</div>
                  <div className="text-[10px] text-muted-foreground">{s.detail}</div>
                  {s.ageMs > 0 && (
                    <div className="num text-[10px] text-muted-foreground">
                      Active {formatDuration(s.ageMs)}
                    </div>
                  )}
                </TooltipContent>
              </Tooltip>
            );
          })
        )}
      </div>
    </>
  );
}

function SevPill({ severity, count }: { severity: Severity; count: number }) {
  if (count === 0) return null;
  const tone = severity === 'critical'
    ? 'border-destructive/40 text-destructive bg-destructive/10'
    : severity === 'warn'
      ? 'border-chart-5/40 text-chart-5 bg-chart-5/10'
      : 'border-chart-2/40 text-chart-2 bg-chart-2/10';
  return (
    <span className={cn(
      'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium',
      tone,
    )}>
      <span className="num text-[11px] font-semibold">{count}</span>
      <span className="uppercase tracking-wider">{severity}</span>
    </span>
  );
}

// ─── Severity rails — grouped detail ───────────────────────────────────────

function SeverityRails({ signals }: { signals: Signal[] }) {
  const groups: Severity[] = ['critical', 'warn', 'info'];
  return (
    <div className="grid gap-4 md:grid-cols-3">
      {groups.map((sev) => {
        const list = signals.filter((s) => s.severity === sev);
        return <Rail key={sev} severity={sev} list={list} />;
      })}
    </div>
  );
}

function Rail({ severity, list }: { severity: Severity; list: Signal[] }) {
  const navigate = useNavigate();
  const drillNav = useDrillNav();
  const meta = {
    critical: { Icon: AlertCircle, label: 'Critical', accent: 'border-destructive/40 text-destructive', bar: 'bg-destructive' },
    warn:     { Icon: AlertTriangle, label: 'Warn',  accent: 'border-chart-5/40 text-chart-5',           bar: 'bg-chart-5' },
    info:     { Icon: Sparkles,  label: 'Info',      accent: 'border-chart-2/40 text-chart-2',           bar: 'bg-chart-2' },
  }[severity];
  const Icon = meta.Icon;
  return (
    <Card className={cn('flex flex-col', list.length === 0 && 'opacity-70')}>
      <CardHeader className="pb-2">
        <div className="flex items-baseline justify-between gap-2">
          <CardTitle className={cn('flex items-center gap-1.5 text-sm', meta.accent.split(' ')[1])}>
            <Icon className="h-4 w-4" />
            {meta.label}
          </CardTitle>
          <span className="num text-2xl font-semibold tracking-tight">{formatCount(list.length)}</span>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-2 pt-0">
        {list.length === 0 ? (
          <div className="flex flex-1 items-center justify-center py-4 text-[11px] text-muted-foreground">
            none
          </div>
        ) : (
          list.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => {
                if (!s.cta) return;
                const isHubSwitch = /^\/(today|live|context|harness|library)(\?|$)/.test(s.cta.to);
                if (isHubSwitch) navigate({ to: s.cta.to as never });
                else drillNav(s.cta.to, `${s.cta.label} · ${s.title}`);
              }}
              disabled={!s.cta}
              className={cn(
                'group flex items-start gap-2 rounded-md border bg-card px-3 py-2 text-left transition-colors',
                s.cta && 'hover:border-foreground/20 hover:bg-accent/30 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              )}
            >
              <span className={cn('mt-1 inline-block h-1.5 w-1.5 shrink-0 rounded-full', meta.bar)} aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[12px] font-medium">{s.title}</span>
                </div>
                <div className="num mt-0.5 line-clamp-2 text-[10px] text-muted-foreground">
                  {s.detail}
                </div>
                <div className="num mt-1 flex items-center gap-2 text-[10px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    {s.ageMs > 0 ? formatDuration(s.ageMs) : 'just now'}
                  </span>
                  <Badge variant="outline" className="font-mono text-[9px]">
                    {s.kind}
                  </Badge>
                </div>
              </div>
              {s.cta && (
                <ChevronRight className="mt-1 h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
              )}
            </button>
          ))
        )}
      </CardContent>
    </Card>
  );
}
