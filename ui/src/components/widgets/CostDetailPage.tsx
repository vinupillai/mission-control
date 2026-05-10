import { useMemo } from 'react';
import { Coins, TrendingUp, Sparkles, AlertTriangle } from 'lucide-react';
import { SmartBack } from '@/components/shell/SmartBack';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import { useUsage, useByProject, useCacheInsights, useSessionsQuery } from '@/hooks/useApi';
import { useManifest } from '@/lib/runtime';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Sparkline } from '@/components/charts/Sparkline';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { KpiTile } from './KpiTile';
import { RankList, type RankItem } from './RankList';
import { formatCost, formatPercentRaw, formatTokens } from '@/lib/format';

export function CostDetailPage() {
  const navigate = useNavigate();
  const router = useRouter();
  const drillNav = useDrillNav();
  const usage = useUsage('30d');
  const projects = useByProject('30d', 8);
  const cache = useCacheInsights('30d');
  const topSessions = useSessionsQuery({ range: '30d', limit: 8, sort: 'cost' });
  const { manifest } = useManifest();
  const ratesAttribution = manifest?.vocab.rates_attribution ?? 'published rates';

  const goBack = () => {
    if (window.history.length > 1) router.history.back();
    else navigate({ to: '/today' });
  };

  const days = usage.data?.days ?? [];
  const costSpark = days.map((d) => d.cost_usd);
  const tokenSpark = days.map((d) =>
    d.input_tokens + d.output_tokens + d.cache_read_tokens + d.cache_create_tokens,
  );
  const total = useMemo(() => days.reduce((s, d) => s + d.cost_usd, 0), [days]);
  const totalTokens = useMemo(
    () => days.reduce(
      (s, d) => s + d.input_tokens + d.output_tokens + d.cache_read_tokens + d.cache_create_tokens, 0,
    ), [days],
  );
  const avgPerDay = days.length > 0 ? total / days.length : 0;
  const dollarPerMillion = totalTokens > 0 ? (total / totalTokens) * 1_000_000 : 0;
  const peak = days.reduce(
    (m, d) => d.cost_usd > m.cost_usd ? d : m,
    { date: '—', cost_usd: 0 } as { date: string; cost_usd: number },
  );
  const cacheSaved = cache.data?.summary.savings_usd ?? null;
  const cacheHit = cache.data?.summary.overall_hit_rate ?? null;

  const projectItems: RankItem[] = (projects.data?.items ?? []).map((p) => ({
    label: p.project,
    value: formatCost(p.cost),
    share: p.share,
    badge: `${formatTokens(p.tokens)}`,
    onClick: () => drillNav(`/project/${p.project}`, `Project · ${p.project}`),
    anchorId: `rank-project-${p.project}`,
  }));

  const sessionItems: RankItem[] = (topSessions.data?.items ?? []).map((s) => ({
    label: s.project ?? s.session_id.slice(0, 8),
    value: formatCost(s.cost_usd),
    share: total > 0 ? s.cost_usd / total : 0,
    badge: `${formatTokens(s.total_tokens)}`,
    onClick: () => drillNav(`/session/${s.session_id}`, `Session · ${s.session_id.slice(0, 6)}`),
    anchorId: `rank-session-${s.session_id}`,
  }));

  const isLoading = usage.isLoading || projects.isLoading;

  return (
    <div className="space-y-6">
      <SmartBack fallback={goBack} />

      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Coins className="h-4 w-4 text-chart-1" />
          <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
            Cost detail
          </Badge>
        </div>
        <h1 className="text-xl sm:text-2xl font-semibold tracking-tight">Where the spend goes</h1>
        <p className="text-xs text-muted-foreground">
          30-day rolling — fleet-wide cost forensics. For one session's cost composition,
          open the session detail page.
        </p>
      </div>

      {isLoading ? (
        <div className="space-y-4">
          <Skeleton className="h-32" />
          <Skeleton className="h-72" />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <KpiTile
              icon={<Coins />}
              label="30-day spend"
              value={formatCost(total)}
              subtitle={`avg ${formatCost(avgPerDay)} / day`}
              spark={costSpark}
              sparkLegend="daily cost"
              tooltip={
                <>
                  <div className="font-medium">Total cost over the last 30 days</div>
                  <div className="text-muted-foreground">
                    Sum of daily cost (USD) computed from token mix at {ratesAttribution} per
                    model. The subtitle shows the simple per-day average over the same window.
                    The sparkline carries the daily trend so you can spot the shape, not just the
                    total.
                  </div>
                </>
              }
            />
            <KpiTile
              icon={<TrendingUp />}
              label="Peak day"
              value={formatCost(peak.cost_usd)}
              subtitle={peak.date}
              spark={costSpark}
              sparkLegend="daily cost"
              tooltip={
                <>
                  <div className="font-medium">Highest single-day spend in this window</div>
                  <div className="text-muted-foreground">
                    The most expensive day in the last 30. Subtitle is the calendar date.
                    Useful to identify outlier days; if peak ≫ average, drill in to see whether
                    one session dominated.
                  </div>
                </>
              }
            />
            <KpiTile
              icon={<Sparkles />}
              label="$ / 1M tokens"
              value={formatCost(dollarPerMillion)}
              subtitle={`${formatTokens(totalTokens)} processed`}
              spark={tokenSpark}
              sparkLegend="daily tokens"
              tooltip={
                <>
                  <div className="font-medium">Effective unit cost</div>
                  <div className="text-muted-foreground">
                    Total cost divided by total tokens × 1M — the blended dollars-per-million-tokens
                    rate across input, output, cache-read, and cache-create. Lower means your
                    workload is dominated by cheap classes (cache reads, output) rather than fresh
                    input tokens.
                  </div>
                </>
              }
            />
            <KpiTile
              icon={<Sparkles />}
              label="Cache saved"
              value={cacheSaved != null ? formatCost(cacheSaved) : '—'}
              subtitle={cacheHit != null ? `${formatPercentRaw(cacheHit * 100)} hit rate` : undefined}
              spark={costSpark}
              sparkLegend="daily cost"
              tooltip={
                <>
                  <div className="font-medium">Cache savings over the window</div>
                  <div className="text-muted-foreground">
                    Estimated cost avoided by serving cache-read tokens at the discounted rate
                    instead of re-billing them at the fresh-input rate. The subtitle shows the
                    cache-hit ratio that produced this savings — higher hit rate = bigger savings.
                  </div>
                </>
              }
            />
          </div>

          <div className="grid items-start gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm">Spend by project</CardTitle>
                <CardDescription className="text-xs">
                  {projects.data?.items.length ?? 0} projects · 30d window · click to drill
                </CardDescription>
              </CardHeader>
              <CardContent>
                <RankList items={projectItems} empty="No project spend in this window." />
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <AlertTriangle className="h-3.5 w-3.5 text-chart-5" />
                  Top spend sessions
                </CardTitle>
                <CardDescription className="text-xs">
                  costliest 8 sessions in the last 30 days
                </CardDescription>
              </CardHeader>
              <CardContent>
                <RankList items={sessionItems} empty="No session spend yet." />
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Daily cost vs token volume</CardTitle>
              <CardDescription className="text-xs">
                30-day trend · efficiency steady ⇒ both lines move together; diverging means model
                tier shifted or cache leverage changed.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <DualSpark cost={costSpark} tokens={tokenSpark} dates={days.map((d) => d.date)} />
              <ChartLegend
                items={[
                  { kind: 'series', label: 'cost ($)', colorClass: 'text-chart-1' },
                  { kind: 'series', label: 'tokens',   colorClass: 'text-chart-4' },
                ]}
              />
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

function DualSpark({ cost, tokens }: { cost: number[]; tokens: number[]; dates: string[] }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">cost</span>
        <Sparkline values={cost} width={520} height={48} className="text-chart-1" />
      </div>
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">tokens</span>
        <Sparkline values={tokens} width={520} height={48} className="text-chart-1" />
      </div>
    </div>
  );
}


