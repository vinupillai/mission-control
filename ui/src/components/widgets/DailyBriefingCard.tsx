import { useMemo } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import {
  AlertTriangle, ArrowUpRight, CheckCircle2, Coffee, Flame, Sparkles, TrendingDown, TrendingUp, Zap,
} from 'lucide-react';
import {
  useSummary, useBaseline, useCacheInsights, useLiveSessions, useByProject, useByTool, useCumulative,
} from '@/hooks/useApi';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import {
  formatCost, formatPercent, formatPercentRaw, formatTokens,
  formatCountUnit, formatDuration,
} from '@/lib/format';

type SignalTone = 'good' | 'warn' | 'info';

type Signal = {
  tone: SignalTone;
  icon: typeof Sparkles;
  text: string;
  detail?: string;
  cta?: { label: string; to: string };
};

/**
 * Daily briefing — narrative-first opener for the Today screen.
 * Composes signals from existing endpoints (no new backend) so it's a pure
 * frontend addition. Each signal has a tone, an icon, a one-line message,
 * an optional detail, and an optional CTA that navigates somewhere relevant.
 */
export function DailyBriefingCard() {
  const navigate = useNavigate();
  const drillNav = useDrillNav();
  const today = useSummary('today');
  const baseline = useBaseline();
  const cache = useCacheInsights('7d');
  const live = useLiveSessions();
  const projects = useByProject('today', 5);
  const tools = useByTool('today', 8);
  const cumulative = useCumulative();

  const isLoading = today.isLoading || baseline.isLoading;
  const noActivity = !isLoading
    && (today.data?.sessions ?? 0) === 0
    && (today.data?.tool_calls ?? 0) === 0
    && (live.data?.items.length ?? 0) === 0;

  const signals: Signal[] = useMemo(() => {
    if (isLoading || !today.data) return [];
    return buildSignals({
      today: today.data,
      baseline: baseline.data,
      cache: cache.data,
      liveCount: live.data?.items.length ?? 0,
      liveSessions: live.data?.items ?? [],
      projects: projects.data?.items ?? [],
      tools: tools.data?.items ?? [],
      cumulative: cumulative.data,
    });
  }, [isLoading, today.data, baseline.data, cache.data, live.data, projects.data, tools.data, cumulative.data]);

  if (isLoading) {
    return (
      <Card>
        <CardContent className="space-y-4 p-6">
          <Skeleton className="h-6 w-1/3" />
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-12 w-full" />
        </CardContent>
      </Card>
    );
  }

  // Headline-only: "Quiet day · no signal".
  const headlineOnly = signals.length === 0;

  return (
    <Card className="border-chart-1/30 bg-gradient-to-br from-chart-1/[0.04] via-card to-card">
      <CardContent className={cn('p-6', headlineOnly ? '' : 'space-y-4')}>
        <Headline today={today.data} live={live.data?.items.length ?? 0} noActivity={noActivity} />
        {!headlineOnly && (
          <ul className="space-y-2 border-t border-border/40 pt-3">
            {signals.map((sig, i) => {
              const Icon = sig.icon;
              return (
                <li key={i} className="flex items-start gap-3">
                  <span className={cn('mt-0.5 shrink-0', toneIcon(sig.tone))}>
                    <Icon className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm">{sig.text}</p>
                    {sig.detail && (
                      <p className="text-[11px] text-muted-foreground">{sig.detail}</p>
                    )}
                  </div>
                  {sig.cta && (
                    <button
                      type="button"
                      onClick={() => {
                        // Hub tab switches (/context?tab=…, /harness?tab=…)
                        // are explicit context switches — no return-context.
                        // Detail routes (/cost-detail, /tool-detail/…) are
                        // drills — push return-context so the destination
                        // can guide back.
                        const isHubSwitch = /^\/(today|live|context|harness|library)(\?|$)/.test(sig.cta!.to);
                        if (isHubSwitch) {
                          navigate({ to: sig.cta!.to as never });
                        } else {
                          drillNav(sig.cta!.to, `${sig.cta!.label}`);
                        }
                      }}
                      className="inline-flex shrink-0 items-center gap-1 self-center rounded-md border bg-card px-2 py-1 text-[11px] font-medium transition-colors hover:bg-accent/40"
                    >
                      {sig.cta.label}
                      <ArrowUpRight className="h-3 w-3" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Headline ───────────────────────────────────────────────────────────────

function Headline({
  today, live, noActivity,
}: {
  today?: import('@/lib/api').Summary;
  live: number;
  noActivity: boolean;
}) {
  const dayName = new Date().toLocaleDateString(undefined, { weekday: 'long' });
  if (noActivity) {
    return (
      <div className="flex items-baseline gap-2">
        <Coffee className="h-4 w-4 self-center text-muted-foreground" />
        <h2 className="text-base font-semibold tracking-tight">
          Quiet {dayName} · no sessions yet
        </h2>
      </div>
    );
  }
  const sessions = today?.sessions ?? 0;
  const tone = live > 0 ? 'text-chart-2' : 'text-foreground';
  return (
    <div className="flex items-baseline gap-2">
      <Sparkles className={cn('h-4 w-4 self-center', tone)} />
      <h2 className="text-base font-semibold tracking-tight">
        Your {dayName} so far
      </h2>
      <span className="num text-xs text-muted-foreground">
        · {formatCountUnit(sessions, 'session')}
        {live > 0 && (
          <span className="ml-1 text-chart-2">· {live} live</span>
        )}
      </span>
    </div>
  );
}

// ─── Signal builder ─────────────────────────────────────────────────────────

type BuildArgs = {
  today: import('@/lib/api').Summary;
  baseline: import('@/lib/api').Baseline | undefined;
  cache: import('@/lib/api').CacheInsights | undefined;
  liveCount: number;
  liveSessions: import('@/lib/api').LiveSession[];
  projects: import('@/lib/api').ProjectRow[];
  tools: import('@/lib/api').ToolRow[];
  cumulative: import('@/lib/api').CumulativeResponse | undefined;
};

function buildSignals(a: BuildArgs): Signal[] {
  const out: Signal[] = [];

  // Spend signal — emits a neutral-or-warn signal whenever there's enough
  // activity to make a cost drill meaningful. The CTA is universal: ANY
  // runtime with sessions today gets a path to /cost-detail from the
  // briefing, even when cost is $0 (the cost-detail page can still show
  // historical context, baseline calibration progress, and per-session
  // breakdowns with cost=0). Tiers:
  //   1. Heavy day  (≥130% of weekday baseline)   → warn + drill CTA
  //   2. Quiet day  (≤50% of weekday baseline)    → info + drill CTA
  //   3. Within-band day with cost recorded        → info + drill CTA
  //   4. Within-band day with sessions but no cost → info + drill CTA, copy
  //                                                  flags the data gap
  //   5. Baseline n/a + cost recorded             → info + drill CTA
  //   6. Baseline n/a + sessions but no cost      → info + drill CTA, same gap copy
  // The "sessions > 0 but cost === 0" case occurs when the runtime's
  // ingest hasn't yet attributed token usage for today's activity (e.g.
  // a long-running session that started yesterday — its tool_calls land
  // in today's bucket, but session_token_deltas may still be keyed off
  // yesterday's date). Without this tier, those runtimes had no path
  // from the briefing into the cost surface.
  const hasActivityToday = a.today.sessions > 0 || a.today.tool_calls > 0;
  if (a.baseline?.pct_of_weekday_avg != null) {
    const pct = a.baseline.pct_of_weekday_avg;
    if (pct >= 130 && a.today.cost_usd > 0) {
      out.push({
        tone: 'warn',
        icon: TrendingUp,
        text: `Today's spend is ${formatPercentRaw(pct)} of your weekday average — heavier than usual`,
        detail: `${formatCost(a.today.cost_usd)} so far · weekday avg ${formatCost(a.baseline.weekday_avg_cost)}`,
        cta: { label: 'Open cost detail', to: '/cost-detail' },
      });
    } else if (pct <= 50 && a.today.sessions > 0) {
      out.push({
        tone: 'info',
        icon: TrendingDown,
        text: `Today is ${formatPercentRaw(pct)} of your weekday average — quieter than usual`,
        detail: `${formatCost(a.today.cost_usd)} so far · weekday avg ${formatCost(a.baseline.weekday_avg_cost)}`,
        cta: { label: 'Open cost detail', to: '/cost-detail' },
      });
    } else if (a.today.cost_usd > 0) {
      out.push({
        tone: 'info',
        icon: TrendingUp,
        text: `Today's spend ${formatCost(a.today.cost_usd)} · ${formatPercentRaw(pct)} of weekday avg`,
        detail: `weekday avg ${formatCost(a.baseline.weekday_avg_cost)}`,
        cta: { label: 'Open cost detail', to: '/cost-detail' },
      });
    } else if (hasActivityToday) {
      out.push({
        tone: 'info',
        icon: TrendingUp,
        text: `Today's activity recorded · spend not yet attributed`,
        detail: `${a.today.sessions} session${a.today.sessions === 1 ? '' : 's'} · ${a.today.tool_calls} tool call${a.today.tool_calls === 1 ? '' : 's'} · cost will appear once token deltas land for today`,
        cta: { label: 'Open cost detail', to: '/cost-detail' },
      });
    }
  } else if (a.today.cost_usd > 0) {
    // Baseline isn't established yet — typical for a fresh install or a
    // newly-detected runtime. Surface the spend with a neutral signal so
    // the cost-detail drill is still reachable from the briefing.
    out.push({
      tone: 'info',
      icon: TrendingUp,
      text: `Today's spend ${formatCost(a.today.cost_usd)}`,
      detail: 'No weekday baseline yet — comparison will appear once a prior same-weekday session has been ingested',
      cta: { label: 'Open cost detail', to: '/cost-detail' },
    });
  } else if (hasActivityToday) {
    // No baseline AND no cost yet, but sessions exist. This is the Codex-
    // on-day-1 case the comment above anticipated. Emit a neutral signal
    // so the user can still drill into cost detail (and see why it's zero).
    out.push({
      tone: 'info',
      icon: TrendingUp,
      text: `Today's activity recorded · ${a.today.sessions} session${a.today.sessions === 1 ? '' : 's'} · ${a.today.tool_calls} tool call${a.today.tool_calls === 1 ? '' : 's'}`,
      detail: 'No spend attributed yet for today, and no weekday baseline. Both will populate as ingest catches up.',
      cta: { label: 'Open cost detail', to: '/cost-detail' },
    });
  }

  // Cache health
  const cacheRate = a.today.cache_hit_rate ?? 0;
  const billable = a.today.input_tokens + a.today.cache_read_tokens + a.today.cache_create_tokens;
  if (billable >= 10_000) {
    if (cacheRate >= 0.95) {
      // Possible streak callout from the cache insights endpoint
      const streak = a.cache?.summary.current_streak_days ?? 0;
      const streakDetail = streak >= 3
        ? `${streak}-day streak above ${formatPercentRaw((a.cache?.summary.streak_threshold ?? 0.9) * 100)}`
        : undefined;
      out.push({
        tone: 'good',
        icon: CheckCircle2,
        text: `Cache reuse ${formatPercent(cacheRate)} today — excellent`,
        detail: streakDetail,
      });
    } else if (cacheRate < 0.7) {
      out.push({
        tone: 'warn',
        icon: AlertTriangle,
        text: `Cache hit dropped to ${formatPercent(cacheRate)} — below 70% target`,
        detail: 'Stabilise the prompt prefix; add a cache breakpoint after system + tools',
        cta: { label: 'Open advisor', to: '/context?tab=cache' },
      });
    }
  }

  // Errors today
  if (a.today.errors >= 3) {
    const errorTool = a.tools.find((t) => t.errors > 0 && t.errors === a.today.errors);
    out.push({
      tone: 'warn',
      icon: AlertTriangle,
      text: errorTool
        ? `All ${a.today.errors} tool errors today are from ${errorTool.tool_name}`
        : `${a.today.errors} tool errors today across ${a.tools.filter((t) => t.errors > 0).length} tool${a.tools.filter((t) => t.errors > 0).length === 1 ? '' : 's'}`,
      detail: errorTool ? `Investigate this tool's failure mode first` : undefined,
      // Drill to the specific tool when one carries every error today;
      // otherwise route to the multi-tool view.
      cta: errorTool
        ? { label: 'Open tool detail', to: `/tool-detail/${encodeURIComponent(errorTool.tool_name)}` }
        : { label: 'View tool errors', to: '/harness?tab=tools' },
    });
  }

  // Live session callout — what's running right now
  if (a.liveCount > 0) {
    const top = [...a.liveSessions].sort(
      (x, y) => new Date(y.last_activity).getTime() - new Date(x.last_activity).getTime(),
    )[0];
    if (top) {
      const startedMs = top.started_at ? Date.now() - new Date(top.started_at).getTime() : 0;
      const totalRecent = a.liveSessions.reduce((s, x) => s + x.tools_recent, 0);
      out.push({
        tone: 'info',
        icon: Zap,
        text: `${a.liveCount} session${a.liveCount === 1 ? '' : 's'} running on ${top.project ?? top.session_id.slice(0, 8)}`,
        detail: `${formatCountUnit(totalRecent, 'call')}/min · running ${formatDuration(startedMs)}`,
      });
    }
  }

  // Single-project dominance
  if (a.projects.length > 0 && a.projects[0].share >= 0.9 && a.projects.length > 1) {
    out.push({
      tone: 'info',
      icon: Flame,
      text: `${a.projects[0].project} accounts for ${formatPercent(a.projects[0].share)} of today's tokens`,
      detail: `${formatTokens(a.projects[0].tokens)} · ${formatCost(a.projects[0].cost)}`,
    });
  }

  // Cap to top 4 most actionable signals.
  return out.slice(0, 4);
}

function toneIcon(tone: SignalTone): string {
  switch (tone) {
    case 'good': return 'text-chart-2';
    case 'warn': return 'text-chart-5';
    case 'info': return 'text-chart-1';
  }
}
