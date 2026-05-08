import { useMemo } from 'react';
import { ArrowRight } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadingState } from '@/components/widgets/charter/loading-states';
import { useUsage, useByTool, useCacheInsights } from '@/hooks/useApi';
import { useDrillNav } from '@/lib/use-drill-nav';
import { formatCost, formatPercent } from '@/lib/format';

/**
 * Cost economy — single synthesis card.
 *
 * Trimmed from a 3-card grid (number+sparkline / donut / ranked list)
 * to one synthesis line + drill-outs. Reason: each of the three sub-cards
 * duplicated a canonical home — $/session is on Today + /cost-detail,
 * cache hit donut on /context?tab=cache, top amplifiers on
 * /tool-detail/$tool. Keeping them all on Overview was cost lens
 * triple-shown without adding signal.
 *
 * The takeaway-style line synthesises three numbers into one read; the
 * footer offers three drill-outs to the canonical surfaces for anyone
 * wanting the deep view.
 */

export function CostEconomy() {
  const drillNav = useDrillNav();
  const { data: usage } = useUsage('30d');
  const { data: tools } = useByTool('30d', 8);
  const { data: cache } = useCacheInsights('30d');

  const last7Avg = useMemo(() => {
    const days = usage?.days ?? [];
    const arr = days
      .slice(-7)
      .map((d) => (d.sessions > 0 ? d.cost_usd / d.sessions : 0))
      .filter((v) => v > 0);
    return arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
  }, [usage]);

  const cacheReadShare = cache?.summary.overall_hit_rate ?? 0;

  // Concentration — the tool that compounds the most burn (calls × avg
  // latency). Used to point the drill at the right /tool-detail page.
  const ampLeader = useMemo(() => {
    const items = tools?.items ?? [];
    if (items.length < 2) return null;
    const sorted = [...items]
      .map((t) => ({ tool: t.tool_name, amp: t.calls * (t.avg_ms ?? 0) }))
      .sort((a, b) => b.amp - a.amp);
    if (sorted[1].amp <= 0) return null;
    return { tool: sorted[0].tool, ratio: sorted[0].amp / sorted[1].amp };
  }, [tools]);

  const allReady = !!(usage && tools && cache);

  const summaryLine = (() => {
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
    return `${formatCost(last7Avg)}/session · ${cacheCopy} · ${ampCopy}.`;
  })();

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Cost economy · 30d</CardTitle>
        <CardDescription className="text-xs">
          One-line synthesis — drill into any angle for the full breakdown
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!allReady ? (
          <LoadingState label="Loading cost synthesis…" height="h-12" />
        ) : (
          <p className="text-[13px] leading-relaxed text-foreground">
            {summaryLine}
          </p>
        )}
        {/* Drill-out buttons use useDrillNav so SmartBack on the
            destination page knows to return here (Harness Overview)
            instead of falling through to its hardcoded fallback. Each
            button carries data-anchor-id so the back-pulse focuses the
            link the user clicked from. */}
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-t pt-2 text-[11px]">
          <DrillLink
            label="$/session breakdown"
            sub="cost detail"
            anchorId="cost-economy-drill-cost"
            onClick={() => drillNav('/cost-detail', 'Harness · Cost economy')}
          />
          <DrillLink
            label="Cache reuse plan"
            sub="context · cache"
            anchorId="cost-economy-drill-cache"
            onClick={() => drillNav('/context?tab=cache', 'Harness · Cost economy')}
          />
          {ampLeader ? (
            <DrillLink
              label={`${ampLeader.tool} detail`}
              sub="top amplifier"
              anchorId="cost-economy-drill-amplifier"
              onClick={() =>
                drillNav(
                  `/tool-detail/${encodeURIComponent(ampLeader.tool)}`,
                  'Harness · Cost economy',
                )
              }
            />
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function DrillLink({
  label, sub, anchorId, onClick,
}: {
  label: string;
  sub: string;
  anchorId: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-anchor-id={anchorId}
      onClick={onClick}
      className="group inline-flex items-baseline gap-1.5 text-muted-foreground transition-colors hover:text-foreground"
    >
      <span className="font-medium">{label}</span>
      <span className="text-[10px] uppercase tracking-wider">{sub}</span>
      <ArrowRight className="h-3 w-3 self-center transition-transform group-hover:translate-x-0.5" />
    </button>
  );
}
