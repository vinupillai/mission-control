import { AlertTriangle, ArrowLeft, ArrowUpRight, Coins, Film, Zap, TrendingUp, Wrench } from 'lucide-react';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import { pushReturnContext } from '@/lib/return-context';
import { useSession, useSessionComposition, useSessionErrors } from '@/hooks/useApi';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Separator } from '@/components/ui/separator';
import { Donut, type DonutSlice } from '@/components/charts/Donut';
import { Gauge } from '@/components/charts/Gauge';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { KpiTile } from './KpiTile';
import { RankList, type RankItem } from './RankList';
import { SessionCompositionCard } from './SessionComposition';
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
  const tokensTrend = dayKeys.map((k) => byDay.get(k)!.tokens);
  const costTrend = dayKeys.map((k) => byDay.get(k)!.cost);
  const cacheTrend = dayKeys.map((k) => {
    const v = byDay.get(k)!;
    return v.billable === 0 ? 0 : (v.cacheRead / v.billable) * 100;
  });
  const callsTrend = data.daily.map((d) => d.calls);
  const trendLabel = `${dayKeys.length}-day session trend`;
  const callsTrendLabel = `${data.daily.length}-day session trend`;

  return (
    <div className="space-y-6">
      <BackButton onClick={goBack} />

      <div className="flex flex-wrap items-start justify-between gap-3">
        <SurfaceHeader session={s} />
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

      {/* Lead with errors when this session has any — same pattern as
          ToolDetailPage. Errors are the "what should I do here" answer; the
          timeline / tools / cost are secondary context. */}
      {s.error_count > 0 && errorsQuery.data && (
        <RecentErrorsCard
          errors={errorsQuery.data.errors}
          sessionId={s.session_id}
        />
      )}

      <RankRow rank={data.rank} sessionTokens={s.total_tokens} sessionCost={s.cost_usd} />

      {compositionQuery.data && compositionQuery.data.total_events > 0 ? (
        <SessionCompositionCard data={compositionQuery.data} />
      ) : null}

      <SessionTimeline
        sessionId={s.session_id}
        startedAt={s.started_at}
        endedAt={s.ended_at}
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <ToolsCard tools={data.tools} />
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
        />
      </div>

      <DailyBreakdownCard daily={data.daily} deltas={data.deltas} />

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
}: {
  session: { project: string | null; cwd: string | null; model: string | null;
             started_at: string | null; ended_at: string | null; duration_ms: number | null };
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs uppercase tracking-wider text-muted-foreground">Session</p>
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">
          {session.project ?? shortCwd(session.cwd)}
        </h1>
        {session.model && (
          <Badge variant="outline" className="font-mono text-[11px]">
            {session.model.replace('claude-', '')}
          </Badge>
        )}
      </div>
      <div className="num text-xs text-muted-foreground">
        {session.started_at ? `started ${formatRelativeTime(session.started_at)}` : ''}
        {session.duration_ms != null ? ` · ${formatDuration(session.duration_ms)} long` : ''}
      </div>
    </div>
  );
}


function ToolsCard({
  tools,
}: {
  tools: {
    tool_name: string; calls: number; errors: number;
    avg_ms: number | null; max_ms: number | null; share: number;
  }[];
}) {
  const items: RankItem[] = tools.slice(0, 12).map((t) => ({
    label: t.tool_name,
    value: `${formatCount(t.calls)}${t.avg_ms != null ? ` · ${formatDuration(t.avg_ms)}` : ''}`,
    share: t.share,
    badge: t.errors > 0 ? `${t.errors} err` : undefined,
    badgeTone: t.errors > 0 ? 'destructive' : 'muted',
  }));
  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Tools used</CardTitle>
        <CardDescription className="text-xs">
          {tools.length} distinct tool{tools.length === 1 ? '' : 's'} · ranked by call count
        </CardDescription>
      </CardHeader>
      <CardContent className="flex-1">
        <RankList items={items} empty="No tool calls in this session." />
      </CardContent>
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
  assistantTurns, toolCount,
}: {
  input: number; output: number; cacheRead: number; cacheCreate: number;
  totalCost: number; model: string | null; durationMs: number | null;
  assistantTurns: number; toolCount: number;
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
  const cacheSaved = (cacheRead * (pIn - pRead)) / 1_000_000
                   - (cacheCreate * (pCreate - pIn)) / 1_000_000;
  const wouldHaveCost = totalCost + cacheSaved;
  const savingsPct = wouldHaveCost > 0 ? (cacheSaved / wouldHaveCost) * 100 : 0;

  const costPerTurn = assistantTurns > 0 ? totalCost / assistantTurns : null;
  const costPerTool = toolCount > 0 ? totalCost / toolCount : null;

  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Cost composition</CardTitle>
        <CardDescription className="text-xs">
          {model ? `priced at ${model.replace('claude-', '')} rates` : 'estimated'}
          {ratePerMin != null && ` · ${formatCost(ratePerMin)} / min`}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col items-center gap-4">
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

        <Separator />

        <div className="grid w-full grid-cols-[auto_1fr] items-center gap-4">
          <div className="flex flex-col items-center gap-1">
            <Gauge
              value={savingsPct / 100}
              centerLabel={cacheSaved > 0 ? formatPercentRaw(savingsPct) : '0%'}
              centerSub="cache saved"
              colorClass="text-chart-2"
              size={120}
              tooltip={
                cacheSaved > 0 ? (
                  <div className="space-y-0.5 text-[11px]">
                    <div className="font-medium">Cache savings</div>
                    <div className="num text-muted-foreground">
                      {formatPercentRaw(savingsPct)} saved · {formatCost(cacheSaved)} of {formatCost(wouldHaveCost)} (uncached)
                    </div>
                  </div>
                ) : (
                  <div className="text-[11px]">No cache use in this session.</div>
                )
              }
            />
            <ChartLegend
              items={[{ kind: 'series', label: 'cache vs no-cache' }]}
              className="text-chart-2"
            />
          </div>
          <div className="grid gap-3">
            <StatBox
              kicker="Saved"
              value={cacheSaved > 0 ? formatCost(cacheSaved) : '—'}
              sub={cacheSaved > 0 ? `vs uncached ${formatCost(wouldHaveCost)}` : 'no cache use'}
              tone={cacheSaved > 0 ? 'positive' : 'default'}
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
        </div>
      </CardContent>
    </Card>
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
  daily, deltas,
}: {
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
      <CardContent className="space-y-2.5">
        {rows.map((r) => {
          const dt = new Date(r.date + 'T00:00:00');
          const dayName = dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
          const cacheHit = r.billable > 0 ? r.cacheRead / r.billable : 0;
          return (
            <div
              key={r.date}
              className="grid grid-cols-1 items-center gap-2 rounded-md border bg-card/40 p-3 sm:grid-cols-[140px_1fr_auto]"
            >
              <div className="num text-xs">
                <div className="text-foreground">{dayName}</div>
                <div className="text-muted-foreground">{r.date}</div>
              </div>

              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="text-muted-foreground">tool calls</span>
                <span className="num">
                  {formatCount(r.calls)}
                  {r.errors > 0 && (
                    <span className="ml-1 text-destructive">· {r.errors} err</span>
                  )}
                </span>
              </div>

              <div className="flex flex-col items-end gap-0.5 text-xs num min-w-[120px]">
                <span className="text-foreground font-medium">{formatTokens(r.tokens)}</span>
                <span className="text-muted-foreground">{formatCost(r.cost)}</span>
                {r.billable > 0 && (
                  <span className="text-muted-foreground">cache {formatPercent(cacheHit)}</span>
                )}
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-b border-border/30 pb-1.5 last:border-0 last:pb-0">
      <span>{k}</span>
      <span className="text-foreground/90 truncate">{v}</span>
    </div>
  );
}

function RecentErrorsCard({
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
