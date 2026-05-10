import { memo, useState } from 'react';
import { AlertTriangle, ArrowLeft, ArrowUpRight, Coins, Film, Zap, TrendingUp, Wrench } from 'lucide-react';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import { pushReturnContext } from '@/lib/return-context';
import { useSession, useSessionComposition, useSessionErrors, useSessionSeries } from '@/hooks/useApi';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Donut, type DonutSlice } from '@/components/charts/Donut';
import { Sparkline } from '@/components/charts/Sparkline';
import { KpiTile } from './KpiTile';
import { RankList, type RankItem } from './RankList';
import { ErrorBadge } from './ErrorBadge';
import { LiveChip } from './LiveChip';
import { SessionCompositionCard } from './SessionComposition';
import { SessionErrorsSheet } from './SessionErrorsSheet';
import { SessionTimeline } from './SessionTimeline';
import { StatBox } from './StatBox';
import {
  formatTokens, formatCost, formatPercent, formatPercentRaw,
  formatCount, formatCountUnit, formatDuration, formatRelativeTime, shortCwd,
} from '@/lib/format';

export function SessionDetailPage({ sessionId }: { sessionId: string }) {
  const navigate = useNavigate();
  const router = useRouter();
  const { data, isLoading, isError } = useSession(sessionId);
  // Per-turn cumulative series for the KPI sparklines. Polls live (5s)
  // when the session is active, no-poll otherwise. Falls back to the
  // daily aggregate below when the series is empty (legacy sessions
  // before this column shipped, or sessions whose JSONL we can't read).
  const { data: seriesData } = useSessionSeries(sessionId);
  // Errors are fetched eagerly when the session has any. The recent-errors
  // card sits right under the KPI strip (lead-with-errors pattern, mirroring
  // ToolDetailPage), so the user lands on actionable rows instead of having
  // to read the timeline's red outlines and figure out where to drill.
  const errorsQuery = useSessionErrors(
    data && data.session.error_count > 0 ? sessionId : null,
  );
  // Composition lives at /session/{id} now (moved out of /replay). It's a
  // session-character glimpse, not a time-travel concern. The hook is
  // staleTime=5min — composition is immutable for a closed session.
  const compositionQuery = useSessionComposition(data ? sessionId : null);

  // Browser-history-aware back: returns to whichever page opened this session.
  // Direct deep-links fall back to Today.
  const goBack = () => {
    if (window.history.length > 1) router.history.back();
    else navigate({ to: '/today' });
  };

  if (isError) {
    return (
      <div className="space-y-4">
        <BackButton onClick={goBack} />
        <Card>
          <CardHeader>
            <CardTitle>Session not found</CardTitle>
            <CardDescription className="num text-xs">{sessionId}</CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }
  if (isLoading || !data) return <Loading onBack={goBack} />;

  const s = data.session;
  const billable = s.input_tokens + s.cache_read_tokens + s.cache_create_tokens;
  const cacheHit = billable > 0 ? s.cache_read_tokens / billable : 0;
  const dailyMax = data.daily.reduce((m, d) => Math.max(m, d.calls), 0);

  // Per-day trends for the KPI sparklines. Sums across models within a day.
  const byDay = new Map<string, { tokens: number; cost: number; cacheRead: number; billable: number }>();
  for (const d of data.deltas) {
    const cur = byDay.get(d.date) ?? { tokens: 0, cost: 0, cacheRead: 0, billable: 0 };
    cur.tokens += d.input_tokens + d.output_tokens + d.cache_read_tokens + d.cache_create_tokens;
    cur.cost += d.cost_usd;
    cur.cacheRead += d.cache_read_tokens;
    cur.billable += d.input_tokens + d.cache_read_tokens + d.cache_create_tokens;
    byDay.set(d.date, cur);
  }
  const dayKeys = Array.from(byDay.keys()).sort();
  // Per-turn cumulative series for the KPI sparklines. Each point
  // corresponds to one assistant turn. For an in-progress session the
  // arrays grow turn-by-turn and the sparkline visibly evolves on every
  // 5 s poll. When the series is unavailable (server pre-this-feature
  // or unreadable JSONL), we fall back to the legacy daily-aggregate
  // input below — which renders as a single dot for same-day sessions
  // but at least doesn't crash.
  const seriesPoints = seriesData?.items ?? [];
  const haveSeries = seriesPoints.length > 1;
  const tokensTrend = haveSeries
    ? seriesPoints.map((p) => p.total_tokens)
    : dayKeys.map((k) => byDay.get(k)!.tokens);
  const costTrend = haveSeries
    ? seriesPoints.map((p) => p.cost_usd)
    : dayKeys.map((k) => byDay.get(k)!.cost);
  const cacheTrend = haveSeries
    ? seriesPoints.map((p) => p.cache_hit_rate * 100)
    : dayKeys.map((k) => {
        const v = byDay.get(k)!;
        return v.billable === 0 ? 0 : (v.cacheRead / v.billable) * 100;
      });
  const callsTrend = haveSeries
    ? seriesPoints.map((p) => p.tool_count)
    : data.daily.map((d) => d.calls);
  const trendLabel = haveSeries
    ? `${seriesPoints.length}-turn session trend`
    : `${dayKeys.length}-day session trend`;
  const callsTrendLabel = haveSeries
    ? `${seriesPoints.length}-turn session trend`
    : `${data.daily.length}-day session trend`;

  return (
    <div className="space-y-6">
      <BackButton onClick={goBack} />

      <div className="flex flex-wrap items-start justify-between gap-3">
        <SurfaceHeader session={s} sessionId={s.session_id} />
        <ReplayLink sessionId={s.session_id} />
      </div>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <KpiTile
          icon={<Zap />}
          label="Total tokens"
          value={formatTokens(s.total_tokens)}
          subtitle={dayKeys.length > 1 ? `across ${dayKeys.length} days` : 'single-day session'}
          spark={tokensTrend}
          sparkLegend={trendLabel}
        />
        <KpiTile
          icon={<Coins />}
          label="Cost"
          value={formatCost(s.cost_usd)}
          subtitle={dayKeys.length > 1 ? `daily avg ${formatCost(s.cost_usd / dayKeys.length)}` : undefined}
          spark={costTrend}
          sparkLegend={trendLabel}
        />
        <KpiTile
          icon={<TrendingUp />}
          label="Cache hit"
          value={formatPercent(cacheHit)}
          subtitle={`${formatTokens(s.cache_read_tokens)} of ${formatTokens(billable)}`}
          spark={cacheTrend}
          sparkLegend={trendLabel}
        />
        <KpiTile
          icon={<Wrench />}
          label="Tool calls"
          value={formatCountUnit(s.tool_count, 'call')}
          subtitle={s.error_count > 0 ? `${formatCount(s.error_count)} errors` : 'no errors'}
          spark={callsTrend}
          sparkLegend={callsTrendLabel}
        />
      </div>

      {/* Row 2 — Context composition is THE highlight. Answers "what kind
          of session was this?" — the question every arrival path leads
          with. Promoted above even the errors block: errors are an
          actionable secondary signal, but composition is the character
          headline. The errors KPI on the strip already pulls the eye
          when N > 0; the recent-errors panel below pays off the click. */}
      {compositionQuery.data && compositionQuery.data.total_events > 0 ? (
        <SessionCompositionCard data={compositionQuery.data} />
      ) : null}

      {/* Row 3 — actionable errors detail. Below composition because
          composition tells you whether this session was the kind of run
          where errors matter; investigating them in context beats
          diving in cold. Same pattern as ToolDetailPage — leads with
          context, then errors. */}
      {s.error_count > 0 && errorsQuery.data && (
        <RecentErrorsCard
          errors={errorsQuery.data.errors}
          sessionId={s.session_id}
        />
      )}

      {/* Row 3 — comparative meta. Single thin row that answers "is this
          session unusual" relative to the fleet. Lightweight; sits
          comfortably between the character row and the heavy
          investigation pair. */}
      <RankRow rank={data.rank} sessionTokens={s.total_tokens} sessionCost={s.cost_usd} />

      {/* Row 4 — the primary investigation pair: Tools used + Cost
          composition. This is what the user came here for in most
          arrival paths (clicked from a recent-sessions row, a bucket
          drill, a cost-detail link). Subgrid pins kicker / description /
          body (1fr) / footer to shared tracks (rule 20e) so the cards
          share top, centre-line, and bottom regardless of how many
          tools fired or how dense the cost panel renders. */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2 md:grid-rows-[auto_auto_1fr_auto]">
        <ToolsCard sessionId={s.session_id} tools={data.tools} />
        <CostCompositionCard
          input={s.input_tokens}
          output={s.output_tokens}
          cacheRead={s.cache_read_tokens}
          cacheCreate={s.cache_create_tokens}
          totalCost={s.cost_usd}
          model={s.model}
          durationMs={s.duration_ms}
          assistantTurns={s.assistant_turns}
          toolCount={s.tool_count}
          deltas={data.deltas}
        />
      </div>

      {/* Row 5 — temporal shape across the session. Heavy visual but
          deeper drill: only matters once the user knows what they're
          looking at. */}
      <SessionTimeline
        sessionId={s.session_id}
        startedAt={s.started_at}
        endedAt={s.ended_at}
      />

      {/* Row 6 — cross-day audit. Often degenerate for single-day
          sessions, hence demoted below the in-session timeline. */}
      <DailyBreakdownCard
        sessionId={s.session_id}
        daily={data.daily}
        deltas={data.deltas}
      />

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Identifiers</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 num text-xs text-muted-foreground">
          <Row k="session_id"  v={s.session_id} />
          <Row k="cwd"         v={shortCwd(s.cwd)} />
          <Row k="git_branch"  v={s.git_branch ?? '—'} />
          <Row k="started_at"  v={s.started_at ? formatRelativeTime(s.started_at) : '—'} />
          <Row k="ended_at"    v={s.ended_at ? formatRelativeTime(s.ended_at) : '—'} />
          <Row k="duration"    v={formatDuration(s.duration_ms)} />
          {dailyMax > 0 && <Row k="busiest day calls" v={formatCount(dailyMax)} />}
        </CardContent>
      </Card>
    </div>
  );
}

// -- subcomponents -----------------------------------------------------------

function ReplayLink({ sessionId }: { sessionId: string }) {
  const drillNav = useDrillNav();
  return (
    <button
      type="button"
      data-anchor-id="session-open-replay"
      onClick={() => drillNav(`/replay/${sessionId}`, `Replay · ${sessionId.slice(0, 6)}`)}
      className="group inline-flex items-center gap-2 rounded-md border border-chart-2/40 bg-chart-2/10 px-3 py-2 text-xs font-medium text-chart-2 transition-colors hover:bg-chart-2/20"
    >
      <Film className="h-3.5 w-3.5" />
      Open replay timeline
      <ArrowUpRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
    </button>
  );
}

function SurfaceHeader({
  session,
  sessionId,
}: {
  session: { project: string | null; cwd: string | null; model: string | null;
             started_at: string | null; ended_at: string | null; duration_ms: number | null };
  sessionId: string;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs uppercase tracking-wider text-muted-foreground">Session</p>
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-xl sm:text-2xl font-semibold tracking-tight">
          {session.project ?? shortCwd(session.cwd)}
        </h1>
        {session.model && (
          <Badge variant="outline" className="font-mono text-[11px]">
            {session.model.replace('claude-', '')}
          </Badge>
        )}
        {/* Pulsating chip — only renders when the session id is in
            useLiveSessions().items. Self-removes when the session
            goes idle. The chip itself is the user-facing signal that
            every card on this page is refetching ~5 s. */}
        <LiveChip sessionId={sessionId} />
      </div>
      <div className="num text-xs text-muted-foreground">
        {session.started_at ? `started ${formatRelativeTime(session.started_at)}` : ''}
        {session.duration_ms != null ? ` · ${formatDuration(session.duration_ms)} long` : ''}
      </div>
    </div>
  );
}


function ToolsCard({
  sessionId, tools,
}: {
  sessionId: string;
  tools: {
    tool_name: string; calls: number; errors: number;
    avg_ms: number | null; max_ms: number | null; share: number;
  }[];
}) {
  const items: RankItem[] = tools.slice(0, 12).map((t) => ({
    label: t.tool_name,
    value: `${formatCount(t.calls)}${t.avg_ms != null ? ` · ${formatDuration(t.avg_ms)}` : ''}`,
    share: t.share,
    // Per-tool err badge opens SessionErrorsSheet narrowed to this tool.
    // CLAUDE.md rule 29 — every err badge is a drill, not decoration.
    badge: t.errors > 0
      ? <ErrorBadge errors={t.errors} sessionId={sessionId} toolName={t.tool_name} prefix={null} />
      : undefined,
  }));
  return (
    <Card className="md:row-span-4 md:[grid-template-rows:subgrid]">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Tools used</CardTitle>
        <CardDescription className="text-xs">
          {tools.length} distinct tool{tools.length === 1 ? '' : 's'} · ranked by call count
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col justify-start">
        <RankList items={items} empty="No tool calls in this session." />
      </CardContent>
      <div /> {/* footer slot to match Cost card's anatomy — keeps both bottoms aligned */}
    </Card>
  );
}

// Per-million pricing for the common Anthropic tiers — mirrors backend's
// pricing.py just enough to break a session's total cost into category shares.
const PRICING: Record<string, [number, number, number, number]> = {
  'claude-opus-4-7':   [15, 75, 1.5, 18.75],
  'claude-opus-4-6':   [15, 75, 1.5, 18.75],
  'claude-opus-4':     [15, 75, 1.5, 18.75],
  'claude-sonnet-4-6': [3,  15, 0.3,  3.75],
  'claude-sonnet-4-5': [3,  15, 0.3,  3.75],
  'claude-sonnet-4':   [3,  15, 0.3,  3.75],
  'claude-haiku-4-5':  [1,   5, 0.1,  1.25],
  'claude-haiku-4':    [1,   5, 0.1,  1.25],
};
const DEFAULT_PRICING: [number, number, number, number] = [3, 15, 0.3, 3.75];

function CostCompositionCard({
  input, output, cacheRead, cacheCreate, totalCost, model, durationMs,
  assistantTurns, toolCount, deltas,
}: {
  input: number; output: number; cacheRead: number; cacheCreate: number;
  totalCost: number; model: string | null; durationMs: number | null;
  assistantTurns: number; toolCount: number;
  deltas: { date: string; cost_usd: number }[];
}) {
  const [pIn, pOut, pRead, pCreate] = PRICING[model ?? ''] ?? DEFAULT_PRICING;
  const cIn      = (input        * pIn)     / 1_000_000;
  const cOut     = (output       * pOut)    / 1_000_000;
  const cRead    = (cacheRead    * pRead)   / 1_000_000;
  const cCreate  = (cacheCreate  * pCreate) / 1_000_000;
  const totalEst = cIn + cOut + cRead + cCreate;
  const sliceTip = (label: string, value: number, tokens: number) => (
    <div className="space-y-0.5 text-[11px]">
      <div className="font-medium">{label}</div>
      <div className="num text-muted-foreground">
        {formatCost(value)} ({formatPercentRaw((value / (totalEst || 1)) * 100)}) ·
        {' '}{formatTokens(tokens)} tok
      </div>
    </div>
  );
  const slices: DonutSlice[] = totalEst > 0 ? [
    { label: 'output',       value: cOut,    colorClass: 'text-chart-1', tooltip: sliceTip('output',       cOut,    output) },
    { label: 'cache create', value: cCreate, colorClass: 'text-chart-5', tooltip: sliceTip('cache create', cCreate, cacheCreate) },
    { label: 'input',        value: cIn,     colorClass: 'text-chart-2', tooltip: sliceTip('input',        cIn,     input) },
    { label: 'cache read',   value: cRead,   colorClass: 'text-chart-4', tooltip: sliceTip('cache read',   cRead,   cacheRead) },
  ] : [];

  // Cost rate per minute over the session's lifetime
  const minutes = durationMs != null ? durationMs / 60000 : 0;
  const ratePerMin = minutes > 0 ? totalCost / minutes : null;

  // Cache savings vs. an uncached counterfactual: cache_read tokens would have
  // been billed as input ($p_in) instead of $p_read; cache_create costs a
  // small premium over input ($p_create > $p_in). Net = read-savings minus
  // create-premium.
  const readSavings = (cacheRead * (pIn - pRead)) / 1_000_000;
  const createPremium = (cacheCreate * (pCreate - pIn)) / 1_000_000;
  const cacheSaved = readSavings - createPremium;
  const wouldHaveCost = totalCost + cacheSaved;
  const savingsPct = wouldHaveCost > 0 ? (cacheSaved / wouldHaveCost) * 100 : 0;

  const costPerTurn = assistantTurns > 0 ? totalCost / assistantTurns : null;
  const costPerTool = toolCount > 0 ? totalCost / toolCount : null;
  const costPerMtokOut = output > 0 ? (totalCost / output) * 1_000_000 : null;

  // Daily cost array for the burn-rate sparkline. Rolled up by date so a
  // single day with multiple model rows collapses into one point.
  const dailyCost = (() => {
    const map = new Map<string, number>();
    for (const d of deltas) map.set(d.date, (map.get(d.date) ?? 0) + d.cost_usd);
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, v]) => v);
  })();
  const avgDaily = dailyCost.length > 0 ? totalCost / dailyCost.length : 0;
  const peakDaily = dailyCost.length > 0 ? Math.max(...dailyCost) : 0;

  return (
    <Card className="md:row-span-4 md:[grid-template-rows:subgrid]">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Cost composition</CardTitle>
        <CardDescription className="text-xs">
          {model ? `priced at ${model.replace('claude-', '')} rates` : 'estimated'}
          {ratePerMin != null && ` · ${formatCost(ratePerMin)} / min`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {/* Donut + legend pair — composition in dollar terms */}
        <div className="flex flex-col items-center gap-3">
          <Donut
            slices={slices}
            size={140}
            centerLabel={formatCost(totalCost)}
            centerSub={`est. ${formatCost(totalEst)}`}
            centerTooltip={
              <div className="space-y-0.5 text-[11px]">
                <div className="font-medium">Cost composition</div>
                <div className="num text-muted-foreground">
                  {formatCost(totalCost)} actual · {formatCost(totalEst)} estimated
                  {model ? ` · ${model.replace('claude-', '')} rates` : ''}
                </div>
              </div>
            }
          />
          <ul className="grid w-full grid-cols-2 gap-x-4 gap-y-1 text-[11px]">
            {slices.map((s) => {
              const pct = totalEst > 0 ? (s.value / totalEst) * 100 : 0;
              return (
                <li key={s.label} className="flex items-center gap-1.5">
                  <span className={`h-2 w-2 rounded-sm ${s.colorClass} bg-current`} />
                  <span className="truncate">{s.label}</span>
                  <span className="num ml-auto text-muted-foreground">
                    {formatPercentRaw(pct)}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>

        {/* Cache-savings donut — the counterfactual (no-cache) cost
            decomposes cleanly into three slices that sum to the total:
            what you actually paid + what caching saved + the premium
            cache_create added. Donut > waterfall here because the math
            is additive (actual + savings + premium = no-cache); a donut
            makes that relationship visual at a glance, where four
            sequential bars read as unrelated. */}
        <CacheSavingsDonut
          actualCost={totalCost}
          readSavings={readSavings}
          createPremium={createPremium}
          wouldHaveCost={wouldHaveCost}
          savingsPct={savingsPct}
        />

        {/* Burn-rate sparkline — cost per active day across the session's
            lifetime, with avg + peak callouts. Useful for sessions that
            span multiple days; degenerate but still informative on
            single-day sessions (one tall bar). */}
        {dailyCost.length > 0 ? (
          <div className="space-y-1">
            <div className="flex items-baseline justify-between text-[11px]">
              <span className="text-muted-foreground">Burn rate · cost / day</span>
              <span className="num text-muted-foreground">
                avg <span className="font-medium text-foreground">{formatCost(avgDaily)}</span> · peak <span className="font-medium text-foreground">{formatCost(peakDaily)}</span>
              </span>
            </div>
            <Sparkline
              values={dailyCost}
              width={260}
              height={36}
              area
              className="w-full text-chart-1"
            />
          </div>
        ) : null}
      </CardContent>

      {/* Footer slot — pinned to the bottom track via subgrid so both
          cards' bottoms align. Four cells: cache saved, per-turn cost,
          per-tool cost, $/Mtok output (the efficiency number). */}
      <div className="grid grid-cols-2 gap-3 px-6 pb-6">
        <StatBox
          kicker="Cache saved"
          value={cacheSaved > 0 ? formatCost(cacheSaved) : '—'}
          sub={cacheSaved > 0 ? `${formatPercentRaw(savingsPct)} of uncached ${formatCost(wouldHaveCost)}` : 'no cache use'}
          tone={cacheSaved > 0 ? 'positive' : 'default'}
        />
        <StatBox
          kicker="$ / Mtok output"
          value={costPerMtokOut != null ? formatCost(costPerMtokOut) : '—'}
          sub={costPerMtokOut != null ? `${formatTokens(output)} output tokens` : 'no output'}
          tone="default"
        />
        <StatBox
          kicker="Per assistant turn"
          value={costPerTurn != null ? formatCost(costPerTurn) : '—'}
          sub={`${formatCount(assistantTurns)} turn${assistantTurns === 1 ? '' : 's'}`}
        />
        <StatBox
          kicker="Per tool call"
          value={costPerTool != null ? formatCost(costPerTool) : '—'}
          sub={`${formatCount(toolCount)} call${toolCount === 1 ? '' : 's'}`}
        />
      </div>
    </Card>
  );
}

// Cache-savings donut — three-slice composition of the counterfactual
// (no-cache) cost: actual + savings + premium = no-cache total. The
// donut makes the additive relationship obvious in a way the prior
// waterfall didn't (the four bars read as unrelated; the donut reads
// as a single pie of "what your cost would have been without caching").
function CacheSavingsDonut({
  actualCost, readSavings, createPremium, wouldHaveCost, savingsPct,
}: {
  actualCost: number;
  readSavings: number;
  createPremium: number;
  wouldHaveCost: number;
  savingsPct: number;
}) {
  if (wouldHaveCost <= 0) return null;
  const slices: DonutSlice[] = [
    {
      label: 'actual paid',
      value: actualCost,
      colorClass: 'text-primary',
      tooltip: (
        <div className="space-y-0.5 text-[11px]">
          <div className="font-medium">Actual paid</div>
          <div className="num text-muted-foreground">
            {formatCost(actualCost)} ({formatPercentRaw((actualCost / wouldHaveCost) * 100)} of uncached)
          </div>
        </div>
      ),
    },
    {
      label: 'cache savings',
      value: readSavings,
      colorClass: 'text-chart-2',
      tooltip: (
        <div className="space-y-0.5 text-[11px]">
          <div className="font-medium">Cache savings</div>
          <div className="num text-muted-foreground">
            − {formatCost(readSavings)} you didn't pay (cache_read tokens)
          </div>
        </div>
      ),
    },
  ];
  if (createPremium > 0) {
    slices.push({
      label: 'cache create premium',
      value: createPremium,
      colorClass: 'text-chart-1',
      tooltip: (
        <div className="space-y-0.5 text-[11px]">
          <div className="font-medium">Cache create premium</div>
          <div className="num text-muted-foreground">
            + {formatCost(createPremium)} extra (cache_create costs more than input)
          </div>
        </div>
      ),
    });
  }

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between text-[11px]">
        <span className="text-muted-foreground">Counterfactual</span>
        <span className="num text-muted-foreground">
          would have cost <span className="font-medium text-foreground">{formatCost(wouldHaveCost)}</span> uncached
        </span>
      </div>
      <div className="grid grid-cols-[auto_1fr] items-center gap-5">
        {/* Bumped to 156 so the centre text sits comfortably — at 132,
            "11.3% of uncached" overflowed the donut hole's left edge.
            Inner hole at 32% thickness on a 156 disc gives ~106px of
            usable hole width, enough for the formatted cost + sub. */}
        <Donut
          slices={slices}
          size={156}
          thickness={0.28}
          centerLabel={formatCost(actualCost)}
          centerSub={`${formatPercentRaw((actualCost / wouldHaveCost) * 100)} of uncached`}
          centerTooltip={
            <div className="space-y-0.5 text-[11px]">
              <div className="font-medium">Cache impact</div>
              <div className="num text-muted-foreground">
                {formatCost(actualCost)} actual + {formatCost(readSavings)} saved
                {createPremium > 0 ? ` − ${formatCost(createPremium)} premium` : ''}
                {' '}= {formatCost(wouldHaveCost)} no-cache
              </div>
            </div>
          }
        />
        {/* Legend order mirrors the mental math: start with the
            counterfactual (no-cache total), subtract savings, add the
            premium, arrive at the actual. The "= actual paid" row sits
            on the bottom under a divider so the equation reads
            top-to-bottom. */}
        <ul className="grid gap-1.5 text-[11px]">
          <li className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-sm bg-muted-foreground/40" />
            <span className="text-muted-foreground">No-cache total</span>
            <span className="num ml-auto font-medium tabular-nums">{formatCost(wouldHaveCost)}</span>
          </li>
          <li className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-sm bg-chart-2" />
            <span className="text-muted-foreground">− cache read savings</span>
            <span className="num ml-auto font-medium tabular-nums text-chart-2">− {formatCost(readSavings)}</span>
          </li>
          {createPremium > 0 ? (
            <li className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-sm bg-chart-1" />
              <span className="text-muted-foreground">+ cache create premium</span>
              <span className="num ml-auto font-medium tabular-nums text-chart-1">+ {formatCost(createPremium)}</span>
            </li>
          ) : null}
          <li className="flex items-center gap-2 border-t pt-1.5">
            <span className="h-2 w-2 rounded-sm bg-primary" />
            <span className="font-medium text-foreground">= Actual paid</span>
            <span className="num ml-auto font-semibold tabular-nums">{formatCost(actualCost)}</span>
          </li>
        </ul>
      </div>
      {savingsPct > 0 ? (
        <p className="text-[10.5px] text-chart-2">
          Caching saved <span className="num font-semibold">{formatPercentRaw(savingsPct)}</span> — you paid <span className="num font-semibold">{formatPercentRaw(100 - savingsPct)}</span> of the no-cache cost.
        </p>
      ) : null}
    </div>
  );
}


function RankRow({
  rank, sessionTokens, sessionCost,
}: {
  rank: { global: { by_tokens: { rank: number; total: number }; by_cost: { rank: number; total: number } };
          project: { project: string; by_tokens: { rank: number; total: number }; by_cost: { rank: number; total: number } } | null };
  sessionTokens: number;
  sessionCost: number;
}) {
  // Suppress noise when the user only has 1 session (nothing to compare against)
  if (rank.global.by_tokens.total <= 1) return null;
  void sessionTokens; void sessionCost;

  const cells: { k: string; main: string; sub: string; tone?: 'good' | 'warn' }[] = [
    {
      k: 'Tokens · across all sessions',
      main: `#${rank.global.by_tokens.rank} of ${rank.global.by_tokens.total}`,
      sub: bandLabel(rank.global.by_tokens),
      tone: rank.global.by_tokens.rank <= 3 ? 'warn' : undefined,
    },
    {
      k: 'Cost · across all sessions',
      main: `#${rank.global.by_cost.rank} of ${rank.global.by_cost.total}`,
      sub: bandLabel(rank.global.by_cost),
      tone: rank.global.by_cost.rank <= 3 ? 'warn' : undefined,
    },
  ];
  if (rank.project) {
    cells.push(
      {
        k: `Tokens · within ${rank.project.project}`,
        main: `#${rank.project.by_tokens.rank} of ${rank.project.by_tokens.total}`,
        sub: bandLabel(rank.project.by_tokens),
      },
      {
        k: `Cost · within ${rank.project.project}`,
        main: `#${rank.project.by_cost.rank} of ${rank.project.by_cost.total}`,
        sub: bandLabel(rank.project.by_cost),
      },
    );
  }

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {cells.map((c) => (
        <StatBox
          key={c.k}
          kicker={c.k}
          value={c.main}
          sub={c.sub}
          tone={c.tone === 'warn' ? 'warn' : 'default'}
        />
      ))}
    </div>
  );
}

/** Plain-English position description.
 *  rank=1 → "highest of N"
 *  rank=N → "lowest of N"
 *  otherwise → "top X%" or "bottom X%" depending on which half */
function bandLabel(r: { rank: number; total: number }): string {
  if (r.total <= 1) return 'only session';
  if (r.rank === 1) return `highest of ${r.total}`;
  if (r.rank === r.total) return `lowest of ${r.total}`;
  const fromTop = (r.rank / r.total) * 100;
  if (fromTop <= 50) return `top ${formatPercentRaw(fromTop)}`;
  const fromBottom = ((r.total - r.rank + 1) / r.total) * 100;
  return `bottom ${formatPercentRaw(fromBottom)}`;
}

function DailyBreakdownCard({
  sessionId, daily, deltas,
}: {
  sessionId: string;
  daily: { date: string; calls: number; errors: number }[];
  deltas: {
    date: string; model: string;
    input_tokens: number; output_tokens: number;
    cache_read_tokens: number; cache_create_tokens: number;
    cost_usd: number;
  }[];
}) {
  // Merge by date — both arrays may have unique dates; sum across models per day.
  const map = new Map<string, {
    calls: number; errors: number;
    tokens: number; cost: number;
    cacheRead: number; billable: number;
    models: Set<string>;
  }>();
  const get = (date: string) => {
    let r = map.get(date);
    if (!r) {
      r = { calls: 0, errors: 0, tokens: 0, cost: 0, cacheRead: 0, billable: 0, models: new Set() };
      map.set(date, r);
    }
    return r;
  };
  for (const d of daily) {
    const r = get(d.date);
    r.calls += d.calls;
    r.errors += d.errors;
  }
  for (const d of deltas) {
    const r = get(d.date);
    r.tokens += d.input_tokens + d.output_tokens + d.cache_read_tokens + d.cache_create_tokens;
    r.cost += d.cost_usd;
    r.cacheRead += d.cache_read_tokens;
    r.billable += d.input_tokens + d.cache_read_tokens + d.cache_create_tokens;
    r.models.add(d.model);
  }

  const rows = Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, r]) => ({ date, ...r }));

  if (rows.length === 0) return null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Daily breakdown</CardTitle>
        <CardDescription className="text-xs">
          {rows.length} active day{rows.length === 1 ? '' : 's'} · calls, errors, tokens, cost per day
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {rows.map((r) => {
          const dt = new Date(r.date + 'T00:00:00');
          const dayName = dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
          const cacheHit = r.billable > 0 ? r.cacheRead / r.billable : 0;
          return (
            <div
              key={r.date}
              className="grid items-stretch gap-3 rounded-md border bg-card/40 p-3 md:grid-cols-[140px_1fr]"
            >
              {/* Date column — left rail; stays narrow */}
              <div className="num flex flex-col justify-center text-xs">
                <div className="font-medium text-foreground">{dayName}</div>
                <div className="text-muted-foreground">{r.date}</div>
              </div>

              {/* Metric grid — 4 StatBoxes (calls, tokens, cost, cache).
                  Errors render as a destructive-toned StatBox if > 0,
                  otherwise the calls box absorbs the slot. The errors
                  StatBox is a button that opens SessionErrorsSheet. */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {r.errors > 0 ? (
                  <DailyErrorButton
                    sessionId={sessionId}
                    calls={r.calls}
                    errors={r.errors}
                  />
                ) : (
                  <StatBox kicker="Tool calls" value={formatCount(r.calls)} sub="0 errors" />
                )}
                <StatBox
                  kicker="Tokens"
                  value={formatTokens(r.tokens)}
                  sub={`${r.models.size} model${r.models.size === 1 ? '' : 's'}`}
                />
                <StatBox kicker="Cost" value={formatCost(r.cost)} sub="day total" />
                <StatBox
                  kicker="Cache hit"
                  value={r.billable > 0 ? formatPercent(cacheHit) : '—'}
                  sub={r.billable > 0 ? `${formatTokens(r.cacheRead)} read` : 'no billable input'}
                  tone={r.billable > 0 && cacheHit >= 0.8 ? 'positive' : 'default'}
                />
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

// Tool-call StatBox that doubles as a "click to see errors" launcher.
// The err count opens the SessionErrorsSheet — no more dead-end "5 err"
// text per CLAUDE.md rule 29 (UI feedback is rule-level: drill in
// everywhere, not just on this surface). The shared <ErrorBadge>
// component covers other surfaces; here we render a full StatBox-as-
// button because the daily row is dense enough that a separate badge
// would read as noise.
function DailyErrorButton({
  sessionId, calls, errors,
}: {
  sessionId: string;
  calls: number;
  errors: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Open ${errors} error${errors === 1 ? '' : 's'} for this day`}
        className="rounded-md border border-destructive/40 bg-destructive/[0.04] p-2 text-left transition hover:border-destructive/60 hover:bg-destructive/[0.08]"
      >
        <div className="text-[10px] font-semibold uppercase tracking-wider text-destructive">
          Errors
        </div>
        <div className="num text-base font-semibold text-destructive tabular-nums">
          {formatCount(errors)}
        </div>
        <div className="num text-[10.5px] text-muted-foreground">
          of {formatCount(calls)} call{calls === 1 ? '' : 's'} · drill →
        </div>
      </button>
      <SessionErrorsSheet
        sessionId={open ? sessionId : null}
        onOpenChange={(o) => { if (!o) setOpen(false); }}
      />
    </>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-2 border-b border-border/30 pb-1.5 last:border-0 last:pb-0">
      <span className="shrink-0">{k}</span>
      <span className="min-w-0 truncate text-right text-foreground/90" title={v}>{v}</span>
    </div>
  );
}

// Memoised so the parent's 5s useSession refetch does not re-render the
// errors list — its data reference (errors array from useSessionErrors)
// only changes when that query itself fetches a new payload.
const RecentErrorsCard = memo(RecentErrorsCardImpl);
function RecentErrorsCardImpl({
  errors, sessionId,
}: {
  errors: import('@/lib/api').SessionErrorRow[];
  sessionId: string;
}) {
  const navigate = useNavigate();
  // Drill straight to the failing tool_use_id in replay (skips any sheet —
  // the replay page IS the failing-event detail view). Pushes a return
  // context key so SmartBack lands here.
  const drill = (toolUseId: string) => {
    const key = pushReturnContext({
      label: `Session · ${sessionId.slice(0, 6)}`,
      to: `/session/${sessionId}`,
    });
    navigate({
      to: `/replay/${sessionId}?event=${encodeURIComponent(toolUseId)}&return=${key}` as never,
    });
  };
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <AlertTriangle className="h-3.5 w-3.5 text-destructive" />
          Recent errors
        </CardTitle>
        <CardDescription className="text-xs">
          {errors.length} failing tool call{errors.length === 1 ? '' : 's'} · click a row to replay the failure
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-1.5 pb-4">
        {errors.slice(0, 8).map((e) => (
          <button
            key={e.tool_use_id}
            type="button"
            onClick={() => drill(e.tool_use_id)}
            className="group flex w-full min-w-0 items-center gap-2.5 rounded-md border bg-muted/15 px-3 py-2 text-left hover:bg-muted/30"
          >
            <Wrench className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span className="shrink-0 text-xs font-medium">{e.tool_name}</span>
            <span className="num shrink-0 text-[11px] text-muted-foreground">
              {formatRelativeTime(e.ts)}
            </span>
            {e.duration_ms != null && (
              <span className="num shrink-0 text-[11px] text-muted-foreground">
                · {formatDuration(e.duration_ms)}
              </span>
            )}
            <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
              {e.error_text ?? 'no error text captured'}
            </span>
          </button>
        ))}
      </CardContent>
    </Card>
  );
}

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="ghost" size="sm" className="-ml-2 gap-1.5 text-muted-foreground" onClick={onClick}>
      <ArrowLeft className="h-3.5 w-3.5" /> Back
    </Button>
  );
}

function Loading({ onBack }: { onBack: () => void }) {
  return (
    <div className="space-y-6">
      <BackButton onClick={onBack} />
      <Skeleton className="h-9 w-64" />
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-28" />)}
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Skeleton className="h-64" />
        <Skeleton className="h-64" />
      </div>
    </div>
  );
}
