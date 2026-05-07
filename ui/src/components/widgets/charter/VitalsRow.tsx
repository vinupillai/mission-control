import { useNavigate } from '@tanstack/react-router';
import { ShieldCheck, Brain, Repeat, Wrench, DollarSign, Package } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { LoadingStatBox } from '@/components/widgets/charter/loading-states';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import {
  useSummary,
  useUsage,
  useByTool,
  useSessions,
  useHarnessCharter,
  useHarnessPermissions,
} from '@/hooks/useApi';
import { formatCount, formatCost, formatPercentRaw } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * 6-cell traffic-light strip — the "is everything OK?" answer at a glance.
 *
 * Each cell summarises one harness component into a green/yellow/red verdict
 * plus one supporting metric and a trend qualifier. Hover surfaces the rule
 * that produced the verdict; click routes to the deep-dive tab.
 */

type VitalState = 'green' | 'yellow' | 'red';

type Vital = {
  id: string;
  label: string;
  icon: React.ReactNode;
  state: VitalState;
  metric: string;
  trend: string;
  tooltip: string;
  tabValue: string;
};

const STATE_TONE: Record<VitalState, string> = {
  green:  'bg-chart-2/[0.08] border-chart-2/30',
  yellow: 'bg-chart-1/[0.08] border-chart-1/30',
  red:    'bg-chart-5/[0.10] border-chart-5/40',
};

const STATE_DOT: Record<VitalState, string> = {
  green:  'bg-chart-2 ring-chart-2/40',
  yellow: 'bg-chart-1 ring-chart-1/40',
  red:    'bg-chart-5 ring-chart-5/40',
};

const STATE_LABEL: Record<VitalState, string> = {
  green:  'healthy',
  yellow: 'watch',
  red:    'attention',
};

export function VitalsRow() {
  const navigate = useNavigate();
  const { data: summary } = useSummary('30d');
  const { data: usage } = useUsage('30d');
  const { data: byTool } = useByTool('30d', 12);
  const { data: sessions } = useSessions('30d', 50);
  const { data: charter } = useHarnessCharter();
  const { data: permissions } = useHarnessPermissions();

  const ready = !!(summary && usage && byTool && sessions && charter && permissions);
  if (!ready) {
    // Render the same 6-cell grid shape with labelled placeholders so the page
    // doesn't reflow when data arrives — kickers tell the user what's coming.
    const KICKERS = ['Loop', 'Tools', 'Context', 'Permissions', 'Cost', 'Coverage'];
    return (
      <Card>
        <CardContent className="p-3">
          <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-6">
            {KICKERS.map((k) => (
              <LoadingStatBox key={k} kicker={k} />
            ))}
          </div>
        </CardContent>
      </Card>
    );
  }

  const vitals = computeVitals({
    summary,
    usageDays: usage?.days ?? [],
    byTool: byTool?.items ?? [],
    sessions: sessions?.items ?? [],
    charter,
    denyRate: permissions?.summary.deny_rate ?? 0,
  });

  const greens = vitals.filter((v) => v.state === 'green').length;
  const reds   = vitals.filter((v) => v.state === 'red');
  const yellows = vitals.filter((v) => v.state === 'yellow');
  const weakest = reds[0] ?? yellows[0] ?? null;

  return (
    <Card>
      <CardContent className="p-3">
        <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-6">
          {vitals.map((v) => (
            <Tooltip key={v.id}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => navigate({ to: '/harness', search: { tab: v.tabValue } as never })}
                  className={cn(
                    'flex flex-col items-start gap-1 rounded-md border px-3 py-2.5 text-left transition-colors hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    STATE_TONE[v.state],
                  )}
                  aria-label={`${v.label}: ${STATE_LABEL[v.state]} — ${v.metric}`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
                      {v.icon}
                      {v.label}
                    </span>
                    <span aria-hidden className={cn('h-2 w-2 rounded-full ring-2', STATE_DOT[v.state])} />
                  </div>
                  <span className="num text-base font-semibold leading-tight">{v.metric}</span>
                  <span className="line-clamp-2 text-[10px] leading-snug text-muted-foreground">
                    {v.trend}
                  </span>
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="max-w-[280px]">
                <p className="text-[11px] leading-snug">{v.tooltip}</p>
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
        <Takeaway>
          {greens === vitals.length
            ? `All ${greens} vitals in the green — the harness reads steady.`
            : weakest
              ? `${greens} of ${vitals.length} vitals in the green — ${weakest.label} is the ${weakest.state === 'red' ? 'weakest' : 'softest'} signal.`
              : `${greens} of ${vitals.length} vitals in the green.`}
        </Takeaway>
      </CardContent>
    </Card>
  );
}

// ─── verdict computation ────────────────────────────────────────────────────

function computeVitals({
  summary, usageDays, byTool, sessions, charter, denyRate,
}: {
  summary: ReturnType<typeof useSummary>['data'];
  usageDays: NonNullable<ReturnType<typeof useUsage>['data']>['days'];
  byTool: NonNullable<ReturnType<typeof useByTool>['data']>['items'];
  sessions: NonNullable<ReturnType<typeof useSessions>['data']>['items'];
  charter: ReturnType<typeof useHarnessCharter>['data'];
  denyRate: number;
}): Vital[] {
  // Loop — p95 of tool_count per session
  const toolCounts = sessions.map((s) => s.tool_count).sort((a, b) => a - b);
  const loopP95 = toolCounts.length > 0
    ? toolCounts[Math.min(toolCounts.length - 1, Math.floor(toolCounts.length * 0.95))]
    : 0;
  const loopState: VitalState = loopP95 > 80 ? 'red' : loopP95 > 40 ? 'yellow' : 'green';
  const prematureCount = sessions.filter((s) => s.assistant_turns > 1 && s.tool_count === 0).length;

  // Tools — error rate
  const totalCalls  = byTool.reduce((a, t) => a + t.calls, 0);
  const totalErrors = byTool.reduce((a, t) => a + t.errors, 0);
  const toolErrRate = totalCalls > 0 ? totalErrors / totalCalls : 0;
  const toolsState: VitalState = toolErrRate > 0.05 ? 'red' : toolErrRate > 0.02 ? 'yellow' : 'green';

  // Context — share of high-pressure days (>500K total tokens in a single day)
  const PRESSURE = 500_000;
  const pressureDays = usageDays.filter((d) =>
    d.input_tokens + d.output_tokens + d.cache_read_tokens + d.cache_create_tokens > PRESSURE,
  ).length;
  const pressureShare = usageDays.length > 0 ? pressureDays / usageDays.length : 0;
  const contextState: VitalState = pressureShare > 0.3 ? 'red' : pressureShare > 0.15 ? 'yellow' : 'green';

  // Permissions — deny rate
  const permState: VitalState = denyRate > 0.1 ? 'red' : denyRate > 0.03 ? 'yellow' : 'green';

  // Cost — last 7d daily avg vs trailing 30d daily avg
  const costs = usageDays.map((d) => d.cost_usd);
  const last7   = costs.slice(-7);
  const last7Avg  = last7.length > 0 ? last7.reduce((a, b) => a + b, 0) / last7.length : 0;
  const trailingAvg = costs.length > 0 ? costs.reduce((a, b) => a + b, 0) / costs.length : 0;
  const costRatio = trailingAvg > 0 ? last7Avg / trailingAvg : 1;
  const costState: VitalState = costRatio > 1.5 ? 'red' : costRatio > 1.15 ? 'yellow' : 'green';

  // Coverage — primitives deployed share
  const deployed = charter?.summary.deployed ?? 0;
  const total    = charter?.summary.total ?? 0;
  const coverage = total > 0 ? deployed / total : 0;
  const covState: VitalState = coverage < 0.25 ? 'red' : coverage < 0.5 ? 'yellow' : 'green';

  // Cost ratio — used in both metric (delta) and trend semantics.
  const costDeltaPct = (costRatio - 1) * 100;

  return [
    {
      id: 'loop',
      label: 'Loop',
      icon: <Repeat className="h-3 w-3" />,
      state: loopState,
      // Metric shows the number with its unit; the qualifier rides on the
      // trend line so the headline doesn't truncate at narrow widths.
      metric: `${formatCount(loopP95)} iters`,
      trend:
        prematureCount > 0
          ? `p95 · ${formatCount(prematureCount)} sessions wrapped early — investigate`
          : loopState === 'red'
            ? `p95 · loops are very long — consider sprint contracts to chunk the work`
            : loopState === 'yellow'
              ? `p95 · loops trending long — scope check before next session`
              : `p95 · loop length healthy`,
      tooltip:
        'p95 of tool_count per session over 30d. Red >80, Yellow 40–80, Green ≤40. ' +
        'Premature wraps = sessions where the model spoke without acting.',
      tabValue: 'loop',
    },
    {
      id: 'tools',
      label: 'Tools',
      icon: <Wrench className="h-3 w-3" />,
      state: toolsState,
      metric: formatPercentRaw(toolErrRate * 100),
      trend:
        toolsState === 'red'
          ? `${formatCount(totalErrors)} of ${formatCount(totalCalls)} calls failed — install application-legibility hook`
          : toolsState === 'yellow'
            ? `${formatCount(totalErrors)} of ${formatCount(totalCalls)} calls failed — check top-error tool`
            : `${formatCount(totalErrors)} of ${formatCount(totalCalls)} calls clean`,
      tooltip:
        'Aggregate tool error rate across the top 12 tools over 30d. ' +
        'Red >5%, Yellow 2–5%, Green ≤2%.',
      tabValue: 'tools',
    },
    {
      id: 'context',
      label: 'Context',
      icon: <Brain className="h-3 w-3" />,
      state: contextState,
      // No truncation: "25 of 30 days" stays one line at narrow widths.
      metric: `${formatCount(pressureDays)} of ${formatCount(usageDays.length)} days`,
      trend:
        contextState === 'red'
          ? `≥500K tokens routinely — install a context-anxiety hook`
          : contextState === 'yellow'
            ? `≥500K tokens often — /compact earlier in the loop`
            : `≥500K tokens rare — context budget healthy`,
      tooltip:
        'Days where total tokens > 500K — the threshold where a context reset would have helped. ' +
        'Red >30% of days, Yellow 15–30%, Green ≤15%.',
      tabValue: 'context',
    },
    {
      id: 'permissions',
      label: 'Permissions',
      icon: <ShieldCheck className="h-3 w-3" />,
      state: permState,
      metric: formatPercentRaw(denyRate * 100),
      trend:
        permState === 'red'
          ? `30d deny rate — harness is fighting the model, widen the fence`
          : permState === 'yellow'
            ? `30d deny rate — review the most-denied tool`
            : denyRate === 0
              ? `30d deny rate — clean fence`
              : `30d deny rate — fence holding`,
      tooltip:
        'Permission deny rate over 30d. Red >10%, Yellow 3–10%, Green ≤3%. ' +
        'High deny rate = harness is fighting the model.',
      tabValue: 'permissions',
    },
    {
      id: 'cost',
      label: 'Cost',
      icon: <DollarSign className="h-3 w-3" />,
      state: costState,
      metric: `${formatCost(last7Avg)}/day`,
      trend:
        costState === 'red'
          ? `${costDeltaPct >= 0 ? '+' : ''}${costDeltaPct.toFixed(0)}% vs 30d avg — investigate spike`
          : costState === 'yellow'
            ? `${costDeltaPct >= 0 ? '+' : ''}${costDeltaPct.toFixed(0)}% vs 30d avg — watch the trajectory`
            : `tracking 30d avg`,
      tooltip:
        'Last 7d daily-cost average vs trailing 30d daily-cost average. ' +
        'Red >150%, Yellow 115–150%, Green ≤115%.',
      tabValue: 'context',
    },
    {
      id: 'coverage',
      label: 'Coverage',
      icon: <Package className="h-3 w-3" />,
      state: covState,
      // Special-case: 0/0 means "doctrine YAML hasn't mapped any primitives".
      // "0 / 0 · 0% doctrine" is actively misleading (can't have 0% of zero).
      metric:
        total === 0
          ? '—'
          : `${formatCount(deployed)} / ${formatCount(total)}`,
      trend:
        total === 0
          ? `no primitives mapped — extend doctrine YAML`
          : covState === 'red'
            ? `${formatPercentRaw(coverage * 100)} of doctrine deployed — start installing primitives`
            : covState === 'yellow'
              ? `${formatPercentRaw(coverage * 100)} of doctrine deployed — keep building`
              : `${formatPercentRaw(coverage * 100)} of doctrine deployed`,
      tooltip:
        'Charter primitives deployed vs total mapped in the doctrine YAML. ' +
        'Red <25%, Yellow 25–50%, Green ≥50%.',
      tabValue: 'charter',
    },
  ];

  // `summary` referenced for completeness — kept in the dependency list for
  // future cost-budget anchors (today's spend vs subscription allowance).
  void summary;
}
