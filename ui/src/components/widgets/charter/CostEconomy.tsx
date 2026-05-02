import { useMemo } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadingState } from '@/components/widgets/charter/loading-states';
import { Sparkline } from '@/components/charts/Sparkline';
import { Donut } from '@/components/charts/Donut';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { RankList, type RankItem } from '@/components/widgets/RankList';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import { useUsage, useByTool, useCacheInsights } from '@/hooks/useApi';
import { formatCost, formatPercent, formatTokens } from '@/lib/format';

/**
 * Three peer cards — number+sparkline / donut / ranked list. Each shape
 * answers a different cost-economy question:
 *
 *   $/session trend       single number + sparkline (current state + drift)
 *   cache hit ratio       donut (composition)
 *   token amplifiers      ranked list (where the burn is concentrated)
 *
 * All cards align to the same vertical rhythm via h-full + flex-col.
 */

export function CostEconomy() {
  const { data: usage } = useUsage('30d');
  const { data: tools } = useByTool('30d', 8);
  const { data: cache } = useCacheInsights('30d');

  const dollarsPerSession = useMemo(() => {
    const days = usage?.days ?? [];
    return days.map((d) => (d.sessions > 0 ? d.cost_usd / d.sessions : 0));
  }, [usage]);

  const last7Avg = (() => {
    const arr = dollarsPerSession.slice(-7).filter((v) => v > 0);
    return arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
  })();

  // Ranked tools by amplification = calls × avg_ms (proxy for total active
  // wall-clock; the API doesn't expose avg tokens per tool yet). Surfaces
  // tools that compound burn through high-volume × high-cost-per-call.
  const amplifiers: RankItem[] = useMemo(() => {
    const items = tools?.items ?? [];
    if (items.length === 0) return [];
    const enriched = items
      .map((t) => ({
        tool: t.tool_name,
        calls: t.calls,
        avgMs: t.avg_ms ?? 0,
        amp: t.calls * (t.avg_ms ?? 0),
      }))
      .sort((a, b) => b.amp - a.amp)
      .slice(0, 5);
    const max = enriched[0]?.amp ?? 1;
    return enriched.map((e) => ({
      label: e.tool,
      value: `${(e.amp / 1000).toFixed(1)}k ms·calls`,
      share: max > 0 ? e.amp / max : 0,
      badge: e.calls.toLocaleString() + ' × ' + e.avgMs.toFixed(0) + 'ms',
      badgeTone: 'muted' as const,
    }));
  }, [tools]);

  const cacheReadShare = cache?.summary.overall_hit_rate ?? 0;
  const billable       = cache?.summary.billable_tokens ?? 0;
  const cacheTokens    = cache?.summary.cache_read_tokens ?? 0;
  const freshTokens    = Math.max(billable - cacheTokens, 0);

  const allReady = !!(usage && tools && cache);

  // Concentration: leader vs runner-up. >2× = the burn is clustered.
  const ampLeader = useMemo(() => {
    const items = tools?.items ?? [];
    if (items.length < 2) return null;
    const sorted = [...items]
      .map((t) => ({ tool: t.tool_name, amp: t.calls * (t.avg_ms ?? 0) }))
      .sort((a, b) => b.amp - a.amp);
    if (sorted[1].amp <= 0) return null;
    return { tool: sorted[0].tool, ratio: sorted[0].amp / sorted[1].amp };
  }, [tools]);

  return (
    <div>
    <div className="grid grid-cols-1 items-stretch gap-3 md:grid-cols-3">
      {/* $/session trend */}
      <Card className="flex h-full flex-col">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">$/session · 7d avg</CardTitle>
          <CardDescription className="text-xs line-clamp-1 min-h-[28px]">
            Daily cost ÷ sessions, smoothed across the trailing week
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-1 flex-col gap-3">
          <div className="flex flex-1 flex-col items-center justify-center gap-2 min-h-[120px]">
            {!usage ? (
              <LoadingState label="Loading $/session…" height="h-16" className="w-full" />
            ) : (
              <>
                <span className="num text-3xl font-semibold tracking-tight">{formatCost(last7Avg)}</span>
                <Sparkline values={dollarsPerSession} width={220} height={48} className="text-chart-1" />
              </>
            )}
          </div>
          <div className="mt-auto flex items-center justify-between text-[10px] text-muted-foreground">
            <span>30d daily series</span>
            <ChartLegend items={[{ kind: 'series', label: '$/session' }]} className="text-[9px]" />
          </div>
        </CardContent>
      </Card>

      {/* Cache hit donut */}
      <Card className="flex h-full flex-col">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Cache hit · 30d</CardTitle>
          <CardDescription className="text-xs line-clamp-1 min-h-[28px]">
            Cache-read tokens as a share of all billable input — higher is cheaper
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-1 flex-col gap-3">
          <div className="flex flex-1 items-center justify-center min-h-[120px]">
            {!cache ? (
              <LoadingState label="Loading cache hit…" height="h-32" className="w-32 rounded-full" />
            ) : (
              <Donut
                size={140}
                slices={[
                  { label: 'cache read', value: cacheTokens, colorClass: 'text-chart-2' },
                  { label: 'fresh input', value: freshTokens, colorClass: 'text-chart-5/70' },
                ]}
                centerLabel={formatPercent(cacheReadShare)}
                centerSub="hit rate"
              />
            )}
          </div>
          <div className="mt-auto flex items-center justify-between text-[10px] text-muted-foreground">
            <span className="num">{formatTokens(cacheTokens)} cached · {formatTokens(freshTokens)} fresh</span>
            <ChartLegend
              items={[
                { kind: 'mid', label: 'cache' },
                { kind: 'peak', label: 'fresh' },
              ]}
              className="text-[9px]"
            />
          </div>
        </CardContent>
      </Card>

      {/* Top token amplifiers */}
      <Card className="flex h-full flex-col">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Top amplifiers</CardTitle>
          <CardDescription className="text-xs line-clamp-1 min-h-[28px]">
            Tools where calls × avg latency concentrate burn — the leaders to optimise
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-1 flex-col gap-3">
          <div className="flex flex-1 flex-col justify-center min-h-[120px]">
            {!tools ? (
              <LoadingState label="Loading amplifiers…" height="h-32" />
            ) : amplifiers.length === 0 ? (
              <p className="text-[11px] italic text-muted-foreground">
                No tool aggregates yet.
              </p>
            ) : (
              <RankList items={amplifiers} />
            )}
          </div>
          <div className="mt-auto flex items-center justify-between text-[10px] text-muted-foreground">
            <span>top 5 · 30d</span>
            <ChartLegend items={[{ kind: 'series', label: 'share of leader' }]} className="text-[9px]" />
          </div>
        </CardContent>
      </Card>
      </div>
      {allReady && (
        <Takeaway>
          {(() => {
            const cacheCopy = cacheReadShare >= 0.7
              ? `cache hit ${formatPercent(cacheReadShare)} — cheap reuse is doing the work`
              : cacheReadShare >= 0.4
                ? `cache hit ${formatPercent(cacheReadShare)} — room to push reuse higher`
                : `cache hit ${formatPercent(cacheReadShare)} — fresh input is dominating cost`;
            const ampCopy = ampLeader && ampLeader.ratio >= 2
              ? `${ampLeader.tool} concentrates burn ${ampLeader.ratio.toFixed(1)}× the next tool`
              : ampLeader
                ? `${ampLeader.tool} leads but the load is spread`
                : 'no clear amplifier';
            return `$${last7Avg.toFixed(2)}/session · ${cacheCopy} · ${ampCopy}.`;
          })()}
        </Takeaway>
      )}
    </div>
  );
}
