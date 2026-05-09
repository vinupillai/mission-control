import { useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import { useRestoreDrill } from '@/lib/use-restore-drill';
import {
  AlertTriangle, ArrowUpRight, CheckCircle2, ChevronDown, Coffee, Flame, FlaskConical, Sparkles, TrendingDown, TrendingUp, Zap,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  useSummary, useBaseline, useCacheInsights, useLiveSessions, useByProject, useByTool, useCumulative,
  useTodayCostTimeline,
} from '@/hooks/useApi';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import {
  formatCost, formatPercent, formatPercentRaw, formatTokens,
  formatCountUnit,
} from '@/lib/format';
import { ToolErrorsSheet } from './ToolErrorsSheet';
import { LiveCostLine } from '@/components/charts/LiveCostLine';
import { WhatIfPanel } from '@/components/widgets/WhatIfCard';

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
  const [toolErrorsSheetOpen, setToolErrorsSheetOpen] = useState(false);
  const [whatIfOpen, setWhatIfOpen] = useState(false);
  // Re-open the tool-errors sheet when the user clicks "Back to investigation"
  // from a tool-detail page they reached by drilling through the sheet.
  // Keeps them in the same triage context they left.
  useRestoreDrill((drill) => {
    if (drill.kind === 'tool-errors') setToolErrorsSheetOpen(true);
  });
  const navigate = useNavigate();
  const drillNav = useDrillNav();
  const today = useSummary('today');
  const baseline = useBaseline();
  const cache = useCacheInsights('7d');
  const live = useLiveSessions();
  const projects = useByProject('today', 5);
  const tools = useByTool('today', 8);
  const cumulative = useCumulative();
  const costTimeline = useTodayCostTimeline();

  const isLoading = today.isLoading || baseline.isLoading;
  const noActivity = !isLoading
    && (today.data?.sessions ?? 0) === 0
    && (today.data?.tool_calls ?? 0) === 0
    && (live.data?.items.length ?? 0) === 0;

  // Computed early so the ToolErrorsSheet (rendered as a sibling of every
  // return branch below) can read it without needing the full briefing
  // body to have rendered. Was nested inside the main `<Card>` previously
  // — that broke the back-to-investigation restore: useRestoreDrill fired
  // while the briefing was still showing the loading skeleton, the sheet
  // didn't yet exist in the tree, and the open state was set against a
  // component that wasn't mounted.
  const errorTools = (tools.data?.items ?? []).filter((tool) => tool.errors > 0);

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

  // The ToolErrorsSheet is rendered as a sibling of every branch below so
  // useRestoreDrill can re-open it on `?restore=` even when the briefing
  // is still in its loading skeleton.
  const sheet = (
    <ToolErrorsSheet
      open={toolErrorsSheetOpen}
      onOpenChange={setToolErrorsSheetOpen}
      tools={errorTools}
      rangeLabel="today"
    />
  );

  if (isLoading) {
    return (
      <>
        <Card>
          <CardContent className="space-y-4 p-6">
            <Skeleton className="h-6 w-1/3" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-12 w-full" />
          </CardContent>
        </Card>
        {sheet}
      </>
    );
  }

  if (noActivity) {
    return (
      <>
        <Card className="border-chart-1/30 bg-gradient-to-br from-chart-1/[0.04] via-card to-card">
          <CardContent className="p-6">
            <Headline today={today.data} live={live.data?.items.length ?? 0} noActivity />
          </CardContent>
        </Card>
        {sheet}
      </>
    );
  }

  // ─── Hero stats ───────────────────────────────────────────────────────────
  const dayName = new Date().toLocaleDateString(undefined, { weekday: 'long' });
  const t = today.data;
  const sessions = t?.sessions ?? 0;
  const spend = t?.cost_usd ?? 0;
  const toolCalls = t?.tool_calls ?? 0;
  const errors = t?.errors ?? 0;
  const cacheRate = t?.cache_hit_rate ?? 0;
  const billable = (t?.input_tokens ?? 0) + (t?.cache_read_tokens ?? 0) + (t?.cache_create_tokens ?? 0);
  const liveCount = live.data?.items.length ?? 0;
  const liveSessions = live.data?.items ?? [];

  // Spend delta — % of weekday baseline. <100 means below average.
  const baselinePct = baseline.data?.pct_of_weekday_avg ?? null;
  const weekdayAvg = baseline.data?.weekday_avg_cost ?? null;
  const spendBelowAvg = baselinePct != null && baselinePct < 100;
  const spendOverAvg  = baselinePct != null && baselinePct >= 130;

  // Cache streak (only meaningful with enough billable tokens to credit it).
  const cacheStreak = cache.data?.summary.current_streak_days ?? 0;
  const cacheStreakValid = billable >= 10_000 && cacheStreak >= 3;
  const cacheTone: TileTone =
    billable < 10_000 ? 'muted'
    : cacheRate >= 0.95 ? 'positive'
    : cacheRate < 0.7 ? 'warn'
    : 'muted';

  // Top error tool — drives the errors tile click destination.
  const topErrTool = errorTools.length > 0
    ? [...errorTools].sort((a, b) => b.errors - a.errors)[0]
    : null;
  const errorsTone: TileTone =
    errors === 0 ? 'positive'
    : errors >= 5 ? 'destructive'
    : 'warn';

  // Live tile — count + recent activity rate.
  const recentCalls = liveSessions.reduce((s, x) => s + x.tools_recent, 0);

  const card = (
    <Card className="overflow-hidden border-chart-1/30 bg-gradient-to-br from-chart-1/[0.04] via-card to-card">
      <CardContent className="space-y-5 p-6">
        {/* Day strip */}
        <div className="flex items-baseline justify-between gap-2">
          <div className="inline-flex items-baseline gap-2">
            <Sparkles className="h-4 w-4 self-center text-chart-1" />
            <h2 className="text-base font-semibold tracking-tight">Your {dayName}</h2>
            <span className="num text-[11px] text-muted-foreground">so far</span>
          </div>
          <div className="num flex items-center gap-3 text-[11px] text-muted-foreground">
            <span>{formatCountUnit(sessions, 'session')}</span>
            {liveCount > 0 && (
              <span className="inline-flex items-center gap-1.5 text-chart-2">
                <span className="relative inline-flex h-1.5 w-1.5">
                  <span className="absolute inset-0 animate-ping rounded-full bg-chart-2/60" />
                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-chart-2" />
                </span>
                {liveCount} live
              </span>
            )}
          </div>
        </div>

        {/* COST TILE — hero block + drill button + what-if expansion all
            inside one bordered container. Single visual unit so the chip
            and the inline simulator panel clearly belong to the cost
            number above them, not to the stat tiles below. */}
        <div className="-mx-2 overflow-hidden rounded-lg border border-border/40 bg-muted/[0.04]">
          <button
            type="button"
            data-anchor-id="today-hero-spend"
            onClick={() => drillNav('/cost-detail', 'Cost detail')}
            className="group relative flex w-full items-center justify-between gap-4 p-3 text-left transition-colors hover:bg-muted/20"
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-2.5">
                <span className="num text-4xl font-bold tracking-tight">{formatCost(spend)}</span>
                {baselinePct != null && (
                  <span
                    className={cn(
                      'num inline-flex items-center gap-0.5 text-xs font-medium',
                      spendOverAvg ? 'text-rose-400'
                      : spendBelowAvg ? 'text-emerald-400'
                      : 'text-muted-foreground',
                    )}
                  >
                    {baselinePct >= 100
                      ? <TrendingUp className="h-3 w-3" />
                      : <TrendingDown className="h-3 w-3" />}
                    {formatPercentRaw(baselinePct)} of weekday avg
                  </span>
                )}
              </div>
              <p className="num mt-0.5 text-[11px] text-muted-foreground">
                {weekdayAvg != null && <>weekday avg {formatCost(weekdayAvg)} · </>}
                {formatCountUnit(toolCalls, 'tool call')} · {formatTokens(t?.total_tokens ?? 0)}
              </p>
            </div>

            <div className="hidden flex-1 flex-col items-stretch gap-1 sm:flex">
              <span className="num text-[10px] uppercase tracking-wider text-muted-foreground">
                today's burn · {(costTimeline.data?.items?.length ?? 0)} turn{costTimeline.data?.items?.length === 1 ? '' : 's'}
              </span>
              <LiveCostLine
                points={costTimeline.data?.items ?? []}
                height={52}
                gradientId="hero-today-cost-grad"
                axes
                responsive
                currentValue={spend}
              />
            </div>

            <ArrowUpRight
              aria-hidden
              className="absolute right-2 top-2 h-3.5 w-3.5 text-muted-foreground/40 transition-colors group-hover:text-foreground"
            />
          </button>

          {/* What-if simulator — inline footer of the cost tile. The chip
              sits inside the same bordered container as the hero, separated
              by a thin top divider, so it reads as the cost tile's footer
              rather than a header for the stat-tile row beneath. */}
          <div className="border-t border-border/40 bg-muted/[0.02]">
            <button
              type="button"
              onClick={() => setWhatIfOpen((v) => !v)}
              aria-expanded={whatIfOpen}
              className={cn(
                'group flex w-full items-center justify-between gap-2 px-3 py-2 text-[11px] font-medium transition-colors',
                whatIfOpen
                  ? 'text-chart-2'
                  : 'text-muted-foreground hover:bg-muted/20 hover:text-foreground',
              )}
            >
              <span className="inline-flex items-center gap-1.5">
                <FlaskConical className="h-3.5 w-3.5" />
                What if today had run on a different model?
              </span>
              <ChevronDown
                className={cn(
                  'h-3.5 w-3.5 shrink-0 transition-transform',
                  whatIfOpen && 'rotate-180',
                )}
              />
            </button>
            <AnimatePresence initial={false}>
              {whatIfOpen && (
                <motion.div
                  key="whatif"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.25, ease: 'easeOut' }}
                  className="overflow-hidden"
                >
                  <div className="border-t border-border/30 px-3 py-3">
                    <WhatIfPanel />
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        {/* Stat tiles — Cache · Errors · Live */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <StatTile
            anchorId="today-tile-cache"
            kicker="Cache reuse"
            value={billable >= 10_000 ? formatPercent(cacheRate) : '—'}
            sub={
              billable < 10_000
                ? 'too little traffic to credit'
                : cacheStreakValid
                  ? `${cacheStreak}-day streak ≥ ${formatPercentRaw((cache.data?.summary.streak_threshold ?? 0.9) * 100)}`
                  : cacheRate >= 0.95
                    ? 'excellent today'
                    : cacheRate < 0.7
                      ? 'below 70% target'
                      : 'within band'
            }
            tone={cacheTone}
            onClick={() => navigate({ to: '/context', search: { tab: 'cache' } as never })}
            ctaLabel="Open cache"
          />
          <StatTile
            anchorId="today-tile-errors"
            kicker="Tool errors"
            value={errors.toString()}
            sub={
              errors === 0
                ? 'clean run'
                : topErrTool && topErrTool.errors === errors
                  ? `all from ${topErrTool.tool_name}`
                  : `across ${formatCountUnit(errorTools.length, 'tool')}`
            }
            tone={errorsTone}
            onClick={
              errors === 0
                ? undefined
                : errorTools.length === 1 && topErrTool
                  // Single-tool ownership — drill direct to that tool. Avoids a
                  // pointless launchpad sheet when there's only one row in it.
                  ? () => drillNav(`/tool-detail/${encodeURIComponent(topErrTool.tool_name)}`, `Tool · ${topErrTool.tool_name}`)
                  // Multi-tool spread — open a sheet listing every tool with
                  // errors. The previous direct drill to the worst offender
                  // hid the others, breaking the "across N tools" subtitle's
                  // promise.
                  : () => setToolErrorsSheetOpen(true)
            }
            ctaLabel={
              errors === 0
                ? undefined
                : errorTools.length === 1 && topErrTool
                  ? `Investigate ${topErrTool.tool_name}`
                  : 'Review all'
            }
          />
          <StatTile
            anchorId="today-tile-live"
            kicker="Live now"
            value={liveCount.toString()}
            sub={
              liveCount === 0
                ? 'no active sessions'
                : `${formatCountUnit(recentCalls, 'call')}/min · ${
                    liveSessions[0]?.project ?? '—'
                  }`
            }
            tone={liveCount > 0 ? 'live' : 'muted'}
            onClick={() => navigate({ to: '/live', search: { tab: 'now' } as never })}
            ctaLabel={liveCount > 0 ? 'Open Live' : 'Open Live'}
          />
        </div>

        {/* Secondary signals — only the alert-bearing ones (warn / good
            with high information density). Render compact so the eye
            doesn't get pulled away from the hero. */}
        {signals.length > 0 && (
          <ul className="space-y-1.5 border-t border-border/40 pt-3">
            {signals.slice(0, 3).map((sig, i) => {
              const Icon = sig.icon;
              return (
                <li key={i} className="flex items-baseline gap-2.5 text-[11px]">
                  <span className={cn('relative top-0.5 shrink-0', toneIcon(sig.tone))}>
                    <Icon className="h-3 w-3" />
                  </span>
                  <span className="min-w-0 flex-1 text-foreground/85">{sig.text}</span>
                  {sig.cta && (
                    <button
                      type="button"
                      data-anchor-id={`today-signal-cta-${sig.cta.label}`}
                      onClick={() => {
                        const isHubSwitch = /^\/(today|live|context|harness|library)(\?|$)/.test(sig.cta!.to);
                        if (isHubSwitch) {
                          navigate({ to: sig.cta!.to as never });
                        } else {
                          drillNav(sig.cta!.to, `${sig.cta!.label}`);
                        }
                      }}
                      className="num inline-flex shrink-0 items-center gap-0.5 text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {sig.cta.label}
                      <ArrowUpRight className="h-2.5 w-2.5" />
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
  return <>{card}{sheet}</>;
}

// ─── Stat tile ──────────────────────────────────────────────────────────────

type TileTone = 'positive' | 'warn' | 'destructive' | 'muted' | 'live';

function StatTile({
  kicker, value, sub, tone, onClick, ctaLabel, anchorId,
}: {
  kicker: string;
  value: string;
  sub: string;
  tone: TileTone;
  onClick?: () => void;
  ctaLabel?: string;
  /** When set, the rendered button carries `data-anchor-id="..."` so
   *  useFocusReturn can pulse this tile when the user clicks Back. */
  anchorId?: string;
}) {
  const palette: Record<TileTone, { value: string; border: string; bg: string }> = {
    positive:    { value: 'text-chart-2',     border: 'border-chart-2/30',     bg: 'bg-chart-2/5'     },
    warn:        { value: 'text-chart-1',     border: 'border-chart-1/30',     bg: 'bg-chart-1/5'     },
    destructive: { value: 'text-destructive', border: 'border-destructive/40', bg: 'bg-destructive/5' },
    live:        { value: 'text-chart-2',     border: 'border-chart-2/40',     bg: 'bg-chart-2/5'     },
    muted:       { value: '',                  border: 'border-border/60',      bg: 'bg-muted/20'      },
  };
  const p = palette[tone];
  const Component = onClick ? 'button' : 'div';
  return (
    <Component
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      data-anchor-id={anchorId}
      className={cn(
        'group flex h-full flex-col gap-1 rounded-md border px-3 py-2.5 text-left transition-colors',
        p.border, p.bg,
        onClick && 'hover:brightness-110 cursor-pointer',
      )}
    >
      <span className="flex items-baseline justify-between gap-2 text-[10px] uppercase tracking-wider text-muted-foreground">
        <span>{kicker}</span>
        {onClick && ctaLabel && (
          <span className="num inline-flex items-center gap-0.5 normal-case tracking-normal text-muted-foreground/70 transition-colors group-hover:text-foreground">
            <ArrowUpRight className="h-2.5 w-2.5" />
          </span>
        )}
      </span>
      <span className={cn('num text-2xl font-semibold leading-tight', p.value)}>
        {value}
      </span>
      <span className="num text-[10px] text-muted-foreground">{sub}</span>
    </Component>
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

  // Spend signal — the hero already shows today's cost + delta vs weekday
  // baseline + a click-through to /cost-detail. So the briefing's secondary
  // signals only add value when they say something the hero doesn't. The
  // genuinely-different case: activity exists but cost hasn't been
  // attributed yet (long-running session that started yesterday, late
  // ingest). Without this signal, the user sees a $0 hero with no
  // explanation.
  const hasActivityToday = a.today.sessions > 0 || a.today.tool_calls > 0;
  if (a.today.cost_usd === 0 && hasActivityToday) {
    out.push({
      tone: 'info',
      icon: TrendingUp,
      text: `Activity recorded but spend not yet attributed`,
      detail: `${a.today.sessions} session${a.today.sessions === 1 ? '' : 's'} · ${a.today.tool_calls} tool call${a.today.tool_calls === 1 ? '' : 's'} · cost will appear once token deltas land`,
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
    // Owns-all is the cleanest narrative; otherwise lead with the worst-
    // offender tool. Either way the drill ends on a ToolDetailPage so the
    // user lands on actual error rows, never on a tab-list "find them
    // yourself" surface.
    const ownsAll = a.tools.find((t) => t.errors > 0 && t.errors === a.today.errors);
    const worstOffender = ownsAll ?? [...a.tools].filter((t) => t.errors > 0).sort((x, y) => y.errors - x.errors)[0];
    const errCount = a.tools.filter((t) => t.errors > 0).length;
    out.push({
      tone: 'warn',
      icon: AlertTriangle,
      text: ownsAll
        ? `All ${a.today.errors} tool errors today are from ${ownsAll.tool_name}`
        : worstOffender
          ? `${a.today.errors} tool errors today · ${worstOffender.tool_name} leads with ${worstOffender.errors}`
          : `${a.today.errors} tool errors today across ${errCount} tool${errCount === 1 ? '' : 's'}`,
      detail: worstOffender ? `Investigate ${worstOffender.tool_name}'s failure mode first` : undefined,
      cta: worstOffender
        ? { label: `Open ${worstOffender.tool_name}`, to: `/tool-detail/${encodeURIComponent(worstOffender.tool_name)}` }
        : undefined,
    });
  }

  // Live session callout — count + drill only. The roster (project, model,
  // duration, tool tape, etc.) lives canonically on /live?tab=now. Showing
  // the top session's metadata here duplicated the Live-tab pulse and
  // pulled the briefing into "is anything running?" territory that's
  // better served by a one-click drill.
  if (a.liveCount > 0) {
    out.push({
      tone: 'info',
      icon: Zap,
      text: `${a.liveCount} session${a.liveCount === 1 ? '' : 's'} running right now`,
      cta: { label: 'Open Live', to: '/live?tab=now' },
    });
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
