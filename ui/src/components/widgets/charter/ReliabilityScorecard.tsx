import { useMemo } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadingState } from '@/components/widgets/charter/loading-states';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { StatBox } from '@/components/widgets/StatBox';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import {
  useByTool,
  useHarnessSubagents,
  useHarnessPermissions,
  useSessions,
} from '@/hooks/useApi';
import { formatPercentRaw, formatCount } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * Two peer cards — bar chart per surface (mixed-paradigm friend to the
 * timeline above), and a percent gauge on the right. Surfaces:
 *   Tools          calls / errors aggregate
 *   Sub-agents     children / errors
 *   Permissions    deny rate
 *   Loop           premature-wrap rate
 */

type SurfaceRow = {
  id: string;
  label: string;
  rate: number;            // 0..1 — error or risk rate
  context: string;         // small label below the bar
  tone: 'green' | 'yellow' | 'red';
};

const TONE_BAR: Record<SurfaceRow['tone'], string> = {
  green:  'bg-chart-2',
  yellow: 'bg-chart-1',
  red:    'bg-chart-5',
};

export function ReliabilityScorecard() {
  const { data: byTool } = useByTool('30d', 12);
  const { data: subagents } = useHarnessSubagents('30d', 50);
  const { data: permissions } = useHarnessPermissions();
  const { data: sessions } = useSessions('30d', 100);

  // Card-A (per-surface bars) waits on byTool + subagents + permissions +
  // sessions; Card-B (gauge) only needs sessions. Render each independently.
  const cardAReady = !!(byTool && subagents && permissions && sessions);
  const cardBReady = !!sessions;
  const allReady = cardAReady && cardBReady;

  const rows = useMemo<SurfaceRow[]>(() => {
    const result: SurfaceRow[] = [];

    const tools = byTool?.items ?? [];
    const tCalls  = tools.reduce((a, t) => a + t.calls, 0);
    const tErrors = tools.reduce((a, t) => a + t.errors, 0);
    const tRate = tCalls > 0 ? tErrors / tCalls : 0;
    result.push({
      id: 'tools',
      label: 'Tools',
      rate: tRate,
      context: `${formatCount(tErrors)} of ${formatCount(tCalls)} calls`,
      tone: tRate > 0.05 ? 'red' : tRate > 0.02 ? 'yellow' : 'green',
    });

    let saChildren = 0;
    let saErrors   = 0;
    for (const p of subagents?.parents ?? []) {
      for (const c of p.children) {
        saChildren++;
        if (c.status === 'error') saErrors++;
      }
    }
    const saRate = saChildren > 0 ? saErrors / saChildren : 0;
    result.push({
      id: 'subagents',
      label: 'Sub-agents',
      rate: saRate,
      context: `${formatCount(saErrors)} of ${formatCount(saChildren)} children`,
      tone: saRate > 0.1 ? 'red' : saRate > 0.05 ? 'yellow' : 'green',
    });

    const denyRate = permissions?.summary.deny_rate ?? 0;
    const grants = permissions?.summary.grants_30d ?? 0;
    const denies = permissions?.summary.denies_30d ?? 0;
    result.push({
      id: 'permissions',
      label: 'Permissions',
      rate: denyRate,
      context: `${formatCount(denies)} denies / ${formatCount(grants + denies)} decisions`,
      tone: denyRate > 0.1 ? 'red' : denyRate > 0.03 ? 'yellow' : 'green',
    });

    const sList = sessions?.items ?? [];
    const premature = sList.filter((s) => s.assistant_turns > 1 && s.tool_count === 0).length;
    const lRate = sList.length > 0 ? premature / sList.length : 0;
    result.push({
      id: 'loop',
      label: 'Loop',
      rate: lRate,
      context: `${formatCount(premature)} of ${formatCount(sList.length)} sessions premature-wrapped`,
      tone: lRate > 0.1 ? 'red' : lRate > 0.05 ? 'yellow' : 'green',
    });

    return result;
  }, [byTool, subagents, permissions, sessions]);

  // Completion proxy — sessions with 0 errors AND ≥1 tool call
  const completionPct = useMemo(() => {
    const sList = sessions?.items ?? [];
    if (sList.length === 0) return 0;
    const productive = sList.filter((s) => s.error_count === 0 && s.tool_count > 0).length;
    return productive / sList.length;
  }, [sessions]);

  const sListLength = sessions?.items.length ?? 0;
  const productive  = (sessions?.items ?? []).filter(
    (s) => s.error_count === 0 && s.tool_count > 0,
  ).length;

  const maxRate = Math.max(...rows.map((r) => r.rate), 0.01);

  // Pick the weakest surface for the takeaway anchor.
  const weakest = useMemo(
    () => [...rows].sort((a, b) => b.rate - a.rate)[0] ?? null,
    [rows],
  );

  return (
    <div>
    <div className="grid grid-cols-1 items-stretch gap-3 md:grid-cols-3">
      <Card className="flex h-full flex-col md:col-span-2">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Reliability scorecard · 30d</CardTitle>
          <CardDescription className="text-xs line-clamp-1 min-h-[28px]">
            Error rate / risk rate per harness surface — relative to its own tier thresholds
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-1 flex-col gap-3">
          {!cardAReady ? (
            <LoadingState label="Loading reliability surfaces…" height="h-32" />
          ) : (
            <div className="flex flex-1 flex-col gap-2.5 min-h-[160px] justify-center">
              {rows.map((r) => (
                <div key={r.id} className="space-y-1">
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="font-medium">{r.label}</span>
                    <span className="num font-medium tabular-nums">{formatPercentRaw(r.rate * 100)}</span>
                  </div>
                  <div className="relative h-2 w-full overflow-hidden rounded-full bg-muted/50">
                    <div
                      className={cn('h-full rounded-full transition-all', TONE_BAR[r.tone])}
                      style={{ width: `${Math.min(100, (r.rate / maxRate) * 100)}%` }}
                    />
                  </div>
                  <div className="text-[10px] text-muted-foreground">{r.context}</div>
                </div>
              ))}
            </div>
          )}
          <div className="mt-auto flex items-center justify-end">
            <ChartLegend
              items={[
                { kind: 'mid',  label: 'green ≤ tier 1' },
                { kind: 'high', label: 'yellow tier 2' },
                { kind: 'peak', label: 'red tier 3' },
              ]}
              className="text-[9px]"
            />
          </div>
        </CardContent>
      </Card>

      <Card className="flex h-full flex-col">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Productive sessions</CardTitle>
          <CardDescription className="text-xs line-clamp-1 min-h-[28px]">
            Sessions with zero errors and at least one tool call
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-1 flex-col gap-3">
          <div className="flex flex-1 flex-col items-center justify-center gap-2 min-h-[160px]">
            {!cardBReady ? (
              <LoadingState label="Loading productivity gauge…" height="h-24" className="w-24 rounded-full" />
            ) : (
              <>
                <div className="relative">
                  <svg width={120} height={120} viewBox="0 0 120 120" role="img" aria-label="Productive session percentage">
                    <circle cx={60} cy={60} r={50} className="fill-none stroke-muted/50" strokeWidth={10} />
                    <circle
                      cx={60}
                      cy={60}
                      r={50}
                      className={cn(
                        'fill-none transition-all',
                        completionPct >= 0.8 ? 'stroke-chart-2' : completionPct >= 0.5 ? 'stroke-chart-1' : 'stroke-chart-5',
                      )}
                      strokeWidth={10}
                      strokeLinecap="round"
                      strokeDasharray={`${completionPct * 314.16} 314.16`}
                      transform="rotate(-90 60 60)"
                    />
                  </svg>
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                    <span className="num text-2xl font-semibold tracking-tight">{formatPercentRaw(completionPct * 100)}</span>
                    <span className="text-[10px] text-muted-foreground">productive</span>
                  </div>
                </div>
              </>
            )}
          </div>
          <div className="mt-auto">
            <StatBox
              kicker="Productive / total"
              value={`${formatCount(productive)} / ${formatCount(sListLength)}`}
              tone="muted"
              sub="last 100 sessions · 30d"
            />
          </div>
        </CardContent>
      </Card>
      </div>
      {allReady && weakest && (
        <Takeaway>
          {`${formatPercentRaw(completionPct * 100)} of sessions are productive · weakest surface is ${weakest.label} at ${formatPercentRaw(weakest.rate * 100)} ${weakest.id === 'permissions' ? 'deny rate' : weakest.id === 'loop' ? 'premature-wrap rate' : 'error rate'} (${weakest.tone === 'green' ? 'within healthy band' : weakest.tone === 'yellow' ? 'in the watch band' : 'over the alert threshold'}).`}
        </Takeaway>
      )}
    </div>
  );
}
