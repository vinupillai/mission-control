import { ArrowRight, Sparkles, Flame, Trophy, Zap } from 'lucide-react';
import { useCacheInsights } from '@/hooks/useApi';
import { useDrillNav } from '@/lib/use-drill-nav';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Sparkline } from '@/components/charts/Sparkline';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { Gauge } from '@/components/charts/Gauge';
import { Donut, type DonutSlice } from '@/components/charts/Donut';
import { LiveChip } from './LiveChip';
import { StatBox } from './StatBox';
import { RankList, type RankItem } from './RankList';
import { Takeaway } from './charter/Takeaway';
import { LoadingState } from './charter/loading-states';
import {
  formatCost, formatTokens, formatPercent, formatPercentRaw,
} from '@/lib/format';
import { usePreference } from '@/lib/preferences';
import type { CacheInsights, Range } from '@/lib/api';

const RANGES: { value: Range; label: string }[] = [
  { value: '7d',  label: '7 days' },
  { value: '30d', label: '30 days' },
];

const MODEL_COLORS = ['text-chart-1', 'text-chart-2', 'text-chart-5', 'text-chart-4', 'text-chart-3'];

/** Backfill fields the legacy backend response may omit so the page never crashes
 *  on undefined. Restart the FastAPI server to get the real numbers. */
function withDefaults(s: CacheInsights['summary']): CacheInsights['summary'] {
  return {
    ...s,
    actual_cost_usd: s.actual_cost_usd ?? 0,
    would_have_cost_usd: s.would_have_cost_usd ?? 0,
    efficiency_multiplier: s.efficiency_multiplier ?? 1,
    savings_per_hour: s.savings_per_hour ?? 0,
    hours_worked: s.hours_worked ?? 0,
    streak_threshold: s.streak_threshold ?? 0.9,
    current_streak_days: s.current_streak_days ?? 0,
    longest_streak_days: s.longest_streak_days ?? 0,
    annualized_savings_usd: s.annualized_savings_usd ?? 0,
    peak_day: s.peak_day ?? null,
  };
}

/**
 * Pillar 1 advisor — Anthropic prompt-cache effectiveness.
 * Hero: counterfactual + efficiency multiplier.
 * Then: streak / peak / velocity callouts.
 * Then: gauge + trend, by-model + by-project, recommendations.
 */
export function ContextCacheTab() {
  const [{ value: range }, setRange] = usePreference('range.context');
  const { data, isLoading } = useCacheInsights(range);

  // Header renders before data so the range selector and the surface title
  // never blink off-screen during a refetch.
  return (
    <div className="space-y-6">
      <Header range={range} onRange={(v) => setRange({ value: v })} />
      {isLoading || !data ? (
        <LoadingState label="Computing cache counterfactual…" height="h-44" />
      ) : (
        <CacheBody data={data} />
      )}
    </div>
  );
}

function CacheBody({ data }: { data: CacheInsights }) {
  const s = withDefaults(data.summary);
  return (
    <>
      <Hero summary={s} />

      <CalloutRow summary={s} />

      <div className="grid gap-6 lg:grid-cols-3">
        <HeadlineGauge summary={s} />
        <TrendCard daily={data.daily} target={s.target_hit_rate} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <ByModelCard items={data.by_model} />
        <ByProjectCard items={data.by_project} />
      </div>

      <Recommendations summary={s} byProject={data.by_project} byModel={data.by_model} />
    </>
  );
}

// ─── Header ─────────────────────────────────────────────────────────────────

function Header({ range, onRange }: { range: Range; onRange: (r: Range) => void }) {
  return (
    <div className="flex items-center justify-between">
      <div>
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold">Cache strategy</h2>
          <LiveChip watchAny />
        </div>
        <p className="text-xs text-muted-foreground">
          Anthropic prompt-cache effectiveness · target {formatPercentRaw(70)}
        </p>
      </div>
      <Tabs value={range} onValueChange={(v) => onRange(v as Range)}>
        <TabsList className="h-8">
          {RANGES.map((r) => (
            <TabsTrigger key={r.value} value={r.value} className="h-6 px-3 text-xs">
              {r.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </div>
  );
}

// ─── Hero counterfactual ────────────────────────────────────────────────────

function Hero({ summary }: { summary: CacheInsights['summary'] }) {
  const hasSavings = summary.savings_usd > 0;
  return (
    <Card className="border-chart-2/30 bg-gradient-to-br from-chart-2/5 via-card to-card">
      <CardContent className="flex flex-col gap-4 p-6 sm:flex-row sm:items-baseline sm:justify-between">
        <div className="flex flex-col gap-1">
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
            You saved
          </span>
          <span className="num text-3xl sm:text-4xl md:text-5xl font-semibold tracking-tight text-chart-2">
            {formatCost(summary.savings_usd)}
          </span>
          <span className="text-sm text-muted-foreground">
            in the last {summary.active_days} active day{summary.active_days === 1 ? '' : 's'} · vs an uncached workflow
          </span>
        </div>

        <div className="flex flex-col gap-2 sm:items-end">
          <div className="flex items-baseline gap-2 num text-sm">
            <span className="text-muted-foreground">spent</span>
            <span>{formatCost(summary.actual_cost_usd)}</span>
            <span className="text-muted-foreground">·</span>
            <span className="text-muted-foreground line-through">{formatCost(summary.would_have_cost_usd)}</span>
            <span className="text-muted-foreground">uncached</span>
          </div>
          {hasSavings && (
            <Badge variant="outline" className="border-chart-2/50 num text-chart-2">
              {summary.efficiency_multiplier.toFixed(1)}× more efficient
            </Badge>
          )}
          <div className="text-[11px] text-muted-foreground num">
            at this pace · {formatCost(summary.annualized_savings_usd)} per year
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Callout row: velocity + streak + peak day ──────────────────────────────

function CalloutRow({ summary }: { summary: CacheInsights['summary'] }) {
  const peak = summary.peak_day;
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
      <Callout
        icon={<Zap className="h-4 w-4 text-chart-1" />}
        kicker="Savings velocity"
        value={`${formatCost(summary.savings_per_hour)} / hr`}
        sub={`${summary.hours_worked.toFixed(2)} hr of tool activity in range`}
      />
      <Callout
        icon={<Flame className="h-4 w-4 text-chart-5" />}
        kicker="Streak"
        value={
          summary.current_streak_days > 0
            ? `${summary.current_streak_days} day${summary.current_streak_days === 1 ? '' : 's'}`
            : '—'
        }
        sub={
          summary.current_streak_days > 0
            ? `≥${formatPercentRaw(summary.streak_threshold * 100)} hit · best ${summary.longest_streak_days} days`
            : `best run ${summary.longest_streak_days} day${summary.longest_streak_days === 1 ? '' : 's'} ≥${formatPercentRaw(summary.streak_threshold * 100)}`
        }
      />
      <Callout
        icon={<Trophy className="h-4 w-4 text-chart-2" />}
        kicker="Peak day"
        value={peak ? formatCost(peak.savings_usd) : '—'}
        sub={
          peak
            ? `${peak.date} · ${formatPercent(peak.hit_rate)} hit · ${formatTokens(peak.billable_tokens)} billable`
            : 'no qualifying day yet'
        }
      />
    </div>
  );
}

function Callout({
  icon, kicker, value, sub,
}: {
  icon: React.ReactNode;
  kicker: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="flex items-start gap-3 rounded-md border bg-muted/20 px-4 py-3">
      <div className="mt-0.5 shrink-0">{icon}</div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{kicker}</span>
        <span className="num text-base font-semibold leading-tight">{value}</span>
        <span className="text-[11px] text-muted-foreground">{sub}</span>
      </div>
    </div>
  );
}

// ─── Hero gauge ─────────────────────────────────────────────────────────────

function HeadlineGauge({ summary }: { summary: CacheInsights['summary'] }) {
  const tone = summary.overall_hit_rate >= summary.target_hit_rate ? 'text-chart-2'
    : summary.overall_hit_rate >= 0.5 ? 'text-chart-1'
    : 'text-destructive';
  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Cache hit · range</CardTitle>
        <CardDescription className="text-xs">
          {formatPercent(summary.overall_hit_rate)} of billable tokens served from cache
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col items-center justify-center gap-3">
        <Gauge
          value={summary.overall_hit_rate}
          centerLabel={formatPercent(summary.overall_hit_rate)}
          centerSub="cache hit"
          colorClass={tone}
          target={summary.target_hit_rate}
          size={160}
          tooltip={
            <div className="space-y-0.5 text-[11px]">
              <div className="font-medium">Cache hit · {formatPercent(summary.overall_hit_rate)}</div>
              <div className="num text-muted-foreground">
                {formatTokens(summary.cache_read_tokens)} of {formatTokens(summary.billable_tokens)} billable · target {formatPercentRaw(summary.target_hit_rate * 100)}
              </div>
            </div>
          }
        />
        <ChartLegend
          items={[
            { kind: 'series', label: 'cache hit' },
            { kind: 'target', label: `target ${formatPercentRaw(summary.target_hit_rate * 100)}` },
          ]}
        />
      </CardContent>
    </Card>
  );
}

// ─── Trend ──────────────────────────────────────────────────────────────────

function TrendCard({
  daily, target,
}: {
  daily: CacheInsights['daily'];
  target: number;
}) {
  const values = daily.map((d) => d.hit_rate * 100);
  const peakHit = Math.max(...values, 0);
  const lowHit = Math.min(...values.filter((v) => v > 0), 100);
  return (
    <Card className="flex h-full flex-col lg:col-span-2">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Daily trend</CardTitle>
        <CardDescription className="text-xs">
          Cache hit rate over the range · target line at {formatPercentRaw(target * 100)}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3">
        <div className="relative h-32">
          <Sparkline
            values={values}
            className="h-full w-full text-chart-1"
            height={128}
            width={400}
          />
          <div
            className="pointer-events-none absolute left-0 right-0 border-t border-dashed border-chart-1/60"
            style={{ top: `calc(${100 - target * 100}%)` }}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <StatBox
            kicker="Peak hit"
            value={formatPercentRaw(peakHit)}
            sub="best day in range"
            tone="positive"
          />
          <StatBox
            kicker="Lowest hit"
            value={lowHit < 100 ? formatPercentRaw(lowHit) : '—'}
            sub="weakest day"
            tone={lowHit < 50 ? 'warn' : 'default'}
          />
        </div>
        <ChartLegend
          items={[
            { kind: 'series', label: 'daily hit %' },
            { kind: 'target', label: 'target' },
          ]}
          className="justify-end"
        />
      </CardContent>
    </Card>
  );
}

// ─── By model ───────────────────────────────────────────────────────────────

function ByModelCard({ items }: { items: CacheInsights['by_model'] }) {
  if (items.length === 0) {
    return (
      <Card className="flex h-full flex-col">
        <CardHeader><CardTitle className="text-sm">By model</CardTitle></CardHeader>
        <CardContent className="flex-1 text-xs text-muted-foreground">No model activity in range.</CardContent>
      </Card>
    );
  }
  const totalBillable = items.reduce((s, m) => s + m.billable_tokens, 0) || 1;
  const slices: DonutSlice[] = items.slice(0, 5).map((m, i) => ({
    label: m.model.replace('claude-', ''),
    value: m.billable_tokens,
    colorClass: MODEL_COLORS[i],
    tooltip: (
      <div className="space-y-0.5 text-[11px]">
        <div className="font-medium">{m.model.replace('claude-', '')}</div>
        <div className="num text-muted-foreground">
          {formatTokens(m.billable_tokens)} billable · {formatPercent(m.hit_rate)} hit · saved {formatCost(m.savings_usd)}
        </div>
      </div>
    ),
  }));
  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">By model</CardTitle>
        <CardDescription className="text-xs">
          Cache effectiveness per model · {items.length} active
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col items-center gap-4">
        <Donut
          slices={slices}
          size={140}
          centerLabel={formatTokens(totalBillable)}
          centerSub="billable"
          centerTooltip={
            <div className="space-y-0.5 text-[11px]">
              <div className="font-medium">Token mix · models</div>
              <div className="num text-muted-foreground">{formatTokens(totalBillable)} billable</div>
            </div>
          }
        />
        <ul className="grid w-full grid-cols-1 gap-1.5 text-xs">
          {items.slice(0, 5).map((m, i) => {
            const tone = m.hit_rate >= 0.7 ? 'text-chart-2' : m.hit_rate >= 0.5 ? 'text-chart-1' : 'text-destructive';
            return (
              <li key={m.model} className="flex items-center gap-2">
                <span className={`h-2 w-2 rounded-sm ${MODEL_COLORS[i]} bg-current`} />
                <span className="truncate font-mono">{m.model.replace('claude-', '')}</span>
                <span className={`num ml-auto font-medium ${tone}`}>{formatPercent(m.hit_rate)}</span>
                <span className="num w-16 text-right text-muted-foreground">{formatTokens(m.billable_tokens)}</span>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

// ─── By project ─────────────────────────────────────────────────────────────

function ByProjectCard({ items }: { items: CacheInsights['by_project'] }) {
  const drillNav = useDrillNav();
  const rankItems: RankItem[] = items.map((p) => ({
    label: p.project,
    value: `${formatPercent(p.hit_rate)} · ${formatTokens(p.billable_tokens)}`,
    share: items[0] ? p.billable_tokens / items[0].billable_tokens : 0,
    badge: p.hit_rate < 0.5 ? 'low' : undefined,
    badgeTone: p.hit_rate < 0.5 ? 'destructive' : 'muted',
    onClick: () => drillNav(
      `/project/${encodeURIComponent(p.project)}`,
      `Project · ${p.project}`,
    ),
    anchorId: `rank-project-${p.project}`,
  }));
  // Worst eligible project for the takeaway — meaningful only when a real gap
  // exists between best and worst at non-trivial volume.
  const eligible = items.filter((p) => p.billable_tokens >= 10_000);
  const sorted = [...eligible].sort((a, b) => a.hit_rate - b.hit_rate);
  const worst = sorted[0];
  const best  = sorted[sorted.length - 1];

  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">By project</CardTitle>
        <CardDescription className="text-xs">
          Cache hit rate per project · click any row to drill
        </CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        <RankList items={rankItems} empty="No project activity in this range." />
        {worst && best && best !== worst && (best.hit_rate - worst.hit_rate) >= 0.2 ? (
          <Takeaway>
            Spread of <span className="num">{formatPercentRaw((best.hit_rate - worst.hit_rate) * 100)}</span> between projects:{' '}
            <span className="font-mono">{worst.project}</span> ({formatPercent(worst.hit_rate)}) vs{' '}
            <span className="font-mono">{best.project}</span> ({formatPercent(best.hit_rate)}). Compare prefix structure.
          </Takeaway>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ─── Recommendations ────────────────────────────────────────────────────────

type RecCta = { label: string; to: string; drillLabel: string } | null;
type Rec = { tone: 'good' | 'warn' | 'note'; text: string; detail?: string; cta?: RecCta };

function Recommendations({
  summary, byProject, byModel,
}: {
  summary: CacheInsights['summary'];
  byProject: CacheInsights['by_project'];
  byModel: CacheInsights['by_model'];
}) {
  const drillNav = useDrillNav();
  const recs: Rec[] = [];

  if (summary.overall_hit_rate >= 0.95) {
    recs.push({
      tone: 'good',
      text: `You're elite. ${formatPercent(summary.overall_hit_rate)} cache hit puts you in the top tier.`,
      detail: `Push from ${formatPercent(summary.overall_hit_rate)} → 99% by stabilising your tool-definition order — the most volatile prefix is usually tool injection.`,
    });
  } else if (summary.overall_hit_rate >= summary.target_hit_rate) {
    recs.push({
      tone: 'good',
      text: `Cache is healthy at ${formatPercent(summary.overall_hit_rate)}.`,
      detail: `${formatCost(summary.savings_usd)} saved versus uncached. Look for the next biggest token sink — try Context · Health.`,
      cta: { label: 'Open Context · Health', to: '/context?tab=health', drillLabel: 'Context · Health' },
    });
  } else {
    recs.push({
      tone: 'warn',
      text: `Cache hit at ${formatPercent(summary.overall_hit_rate)} — below ${formatPercentRaw(summary.target_hit_rate * 100)} target.`,
      detail: 'Add a stable prefix breakpoint after your system prompt and tool definitions.',
    });
  }

  const eligible = byProject.filter((p) => p.billable_tokens >= 10_000);
  if (eligible.length >= 2) {
    const sorted = [...eligible].sort((a, b) => a.hit_rate - b.hit_rate);
    const worst = sorted[0];
    const best = sorted[sorted.length - 1];
    if (best.hit_rate - worst.hit_rate >= 0.3) {
      recs.push({
        tone: 'note',
        text: `${worst.project} is at ${formatPercent(worst.hit_rate)} while ${best.project} hits ${formatPercent(best.hit_rate)}.`,
        detail: 'Compare prompt structures — the higher-hit project likely has a more stable prefix.',
        cta: {
          label: `Drill into ${worst.project}`,
          to: `/project/${encodeURIComponent(worst.project)}`,
          drillLabel: `Project · ${worst.project}`,
        },
      });
    }
  }

  const eligibleModels = byModel.filter((m) => m.billable_tokens >= 10_000);
  const lowModel = eligibleModels.find((m) => m.hit_rate < 0.5);
  if (lowModel) {
    recs.push({
      tone: 'warn',
      text: `${lowModel.model.replace('claude-', '')} has cache hit at ${formatPercent(lowModel.hit_rate)}.`,
      detail: `That model alone forfeits roughly ${formatCost(lowModel.savings_usd < 0 ? 0 : lowModel.savings_usd)} of potential savings.`,
    });
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Sparkles className="h-3.5 w-3.5 text-chart-2" />
          Recommendations
        </CardTitle>
        <CardDescription className="text-xs">
          Auto-derived from the metrics above · click named projects to drill
        </CardDescription>
      </CardHeader>
      <CardContent>
        {recs.length === 0 ? (
          <p className="text-sm text-muted-foreground">No suggestions — keep going.</p>
        ) : (
          <ul className="space-y-2.5">
            {recs.map((r, i) => (
              <li key={i} className="flex items-start gap-3">
                <Badge variant="outline" className={badgeClass(r.tone)}>
                  {toneLabel(r.tone)}
                </Badge>
                <div className="min-w-0 flex-1">
                  <p className="text-sm">{r.text}</p>
                  {r.detail && <p className="text-xs text-muted-foreground">{r.detail}</p>}
                  {r.cta && (
                    <button
                      type="button"
                      data-anchor-id={`cache-rec-${i}`}
                      onClick={() => r.cta && drillNav(r.cta.to, r.cta.drillLabel)}
                      className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-chart-1 hover:underline focus:outline-none focus:underline"
                    >
                      {r.cta.label}
                      <ArrowRight className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function toneLabel(t: 'good' | 'warn' | 'note'): string {
  return t === 'good' ? 'good' : t === 'warn' ? 'watch' : 'note';
}
function badgeClass(t: 'good' | 'warn' | 'note'): string {
  if (t === 'good') return 'border-chart-2/50 text-chart-2';
  if (t === 'warn') return 'border-destructive/50 text-destructive';
  return 'border-border text-muted-foreground';
}

