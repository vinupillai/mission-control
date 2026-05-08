import { useNavigate } from '@tanstack/react-router';
import { Brain, Repeat, Wrench, DollarSign } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { LoadingStatBox } from '@/components/widgets/charter/loading-states';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import {
  useSummary,
  useUsage,
  useByTool,
  useSessions,
} from '@/hooks/useApi';
import { formatCount, formatCost, formatPercentRaw } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * 4-cell traffic-light strip — the "is everything OK?" answer at a glance.
 *
 * Each cell summarises one harness component into a green/yellow/red verdict
 * plus one supporting metric and a trend qualifier. Hover surfaces the rule
 * that produced the verdict; click routes to the deep-dive tab.
 *
 * Previously a 6th "Coverage" cell measured charter primitives deployed /
 * total mapped — but that's MC's own catalog completion, not user
 * engineering state. Dropped 2026-05-08.
 *
 * Permissions cell dropped 2026-05-08: deny rate fed from
 * `useHarnessPermissions` was `denies / (grants + denies)` where grants
 * were fabricated by `grant_seeds` server-side — a misleading vital.
 * Mission Control has no grant telemetry source; permission-shaped tool
 * errors surface in the Tools cell as part of the aggregate error rate.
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
  /** Full destination path including any ?tab= search. Click handler
   *  routes here verbatim — no string concat in the click site. */
  to: string;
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

  const ready = !!(summary && usage && byTool && sessions);
  if (!ready) {
    // Render the same 4-cell grid shape with labelled placeholders so the page
    // doesn't reflow when data arrives — kickers tell the user what's coming.
    const KICKERS = ['Loop', 'Tools', 'Context', 'Cost'];
    return (
      <Card>
        <CardContent className="p-3">
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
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
  });

  const greens = vitals.filter((v) => v.state === 'green').length;
  const reds   = vitals.filter((v) => v.state === 'red');
  const yellows = vitals.filter((v) => v.state === 'yellow');
  const weakest = reds[0] ?? yellows[0] ?? null;

  return (
    <Card>
      <CardContent className="p-3">
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {vitals.map((v) => (
            <Tooltip key={v.id}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => navigate({ to: v.to as never })}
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
  summary, usageDays, byTool, sessions,
}: {
  summary: ReturnType<typeof useSummary>['data'];
  usageDays: NonNullable<ReturnType<typeof useUsage>['data']>['days'];
  byTool: NonNullable<ReturnType<typeof useByTool>['data']>['items'];
  sessions: NonNullable<ReturnType<typeof useSessions>['data']>['items'];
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

  // Cost — last 7d daily avg vs trailing 30d daily avg
  const costs = usageDays.map((d) => d.cost_usd);
  const last7   = costs.slice(-7);
  const last7Avg  = last7.length > 0 ? last7.reduce((a, b) => a + b, 0) / last7.length : 0;
  const trailingAvg = costs.length > 0 ? costs.reduce((a, b) => a + b, 0) / costs.length : 0;
  const costRatio = trailingAvg > 0 ? last7Avg / trailingAvg : 1;
  const costState: VitalState = costRatio > 1.5 ? 'red' : costRatio > 1.15 ? 'yellow' : 'green';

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
      to: '/harness?tab=loop',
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
      to: '/harness?tab=tools',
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
      to: '/context?tab=health',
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
      to: '/cost-detail',
    },
  ];

  // `summary` referenced for completeness — kept in the dependency list for
  // future cost-budget anchors (today's spend vs subscription allowance).
  void summary;
}
