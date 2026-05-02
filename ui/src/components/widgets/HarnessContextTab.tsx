import { useMemo, useState } from 'react';
import { Brain } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { StatBox } from '@/components/widgets/StatBox';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { PrimitiveRow } from '@/components/widgets/charter/PrimitiveRow';
import { InsightStrip, type Insight } from '@/components/widgets/charter/InsightStrip';
import { findPrimitiveById, findPriorityGapInComponent } from '@/components/widgets/charter/findPrimitive';
import { useHarnessCharter, useUsage } from '@/hooks/useApi';
import { formatCount, formatPercentRaw, formatTokens } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import { max as d3max, extent } from 'd3-array';
import { scaleLinear, scaleTime } from 'd3-scale';
import { area as d3area, stack as d3stack, stackOffsetNone, stackOrderNone } from 'd3-shape';
import type { CharterPrimitive } from '@/lib/api';

const VIEW_W = 720;
const VIEW_H = 280;
const MARGIN = { top: 12, right: 16, bottom: 28, left: 56 };
const PLOT_W = VIEW_W - MARGIN.left - MARGIN.right;
const PLOT_H = VIEW_H - MARGIN.top - MARGIN.bottom;

const TOKEN_KEYS = ['cache_read', 'cache_create', 'input', 'output'] as const;
type TokenKey = typeof TOKEN_KEYS[number];

type DayDatum = { date: Date } & Record<TokenKey, number>;

// Stacked from cheapest at bottom (cache_read) to most expensive at top (output).
const BAND_FILL: Record<TokenKey, string> = {
  cache_read:   'fill-chart-2/40',
  cache_create: 'fill-chart-1/45',
  input:        'fill-chart-3/45',
  output:       'fill-chart-5/55',
};

const BAND_LABEL: Record<TokenKey, string> = {
  cache_read:   'cache read',
  cache_create: 'cache create',
  input:        'input',
  output:       'output',
};

// A day is "high pressure" when it crossed this billable threshold — proxy for
// a session that would have benefited from a context reset.
// TODO: real reset markers when /api/context/resets endpoint lands.
const PRESSURE_THRESHOLD = 500_000;

export function HarnessContextTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: charter, isLoading: loadingCharter } = useHarnessCharter();
  const { data: usage, isLoading: loadingUsage } = useUsage('30d');
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);

  const primitives = useMemo(
    () => (charter?.primitives ?? []).filter((p) => p.component === 'context'),
    [charter],
  );
  const allPrimitives = charter?.primitives ?? [];

  const days = useMemo<DayDatum[]>(
    () =>
      (usage?.days ?? []).map((d) => ({
        date: new Date(d.date),
        cache_read:   d.cache_read_tokens,
        cache_create: d.cache_create_tokens,
        input:        d.input_tokens,
        output:       d.output_tokens,
      })),
    [usage],
  );

  const { stackedSeries, xScale, yScale, yTicks, xTicks } = useMemo(() => {
    if (days.length === 0) {
      return {
        stackedSeries: [] as ReturnType<ReturnType<typeof d3stack<DayDatum, TokenKey>>>,
        xScale: scaleTime().range([0, PLOT_W]),
        yScale: scaleLinear().range([PLOT_H, 0]),
        yTicks: [0],
        xTicks: [] as Date[],
      };
    }
    const stacked = d3stack<DayDatum, TokenKey>()
      .keys(TOKEN_KEYS as unknown as TokenKey[])
      .order(stackOrderNone)
      .offset(stackOffsetNone)(days);
    const dateExtent = extent(days, (d) => d.date) as [Date, Date];
    const stackMax = d3max(stacked, (s) => d3max(s, (d) => d[1])) ?? 1;
    const x = scaleTime().domain(dateExtent).range([0, PLOT_W]);
    const y = scaleLinear().domain([0, stackMax]).range([PLOT_H, 0]).nice();
    return { stackedSeries: stacked, xScale: x, yScale: y, yTicks: y.ticks(4), xTicks: x.ticks(6) };
  }, [days]);

  const areaGen = useMemo(
    () =>
      d3area<{ 0: number; 1: number; data: DayDatum }>()
        .x((d) => xScale(d.data.date))
        .y0((d) => yScale(d[0]))
        .y1((d) => yScale(d[1])),
    [xScale, yScale],
  );

  const resetMarkers = useMemo(
    () =>
      days
        .filter((d) => d.input + d.output + d.cache_read + d.cache_create > PRESSURE_THRESHOLD)
        .map((d) => d.date),
    [days],
  );

  const totals = useMemo(() => {
    const t: Record<TokenKey, number> = { cache_read: 0, cache_create: 0, input: 0, output: 0 };
    for (const d of days) {
      t.cache_read   += d.cache_read;
      t.cache_create += d.cache_create;
      t.input        += d.input;
      t.output       += d.output;
    }
    return t;
  }, [days]);

  const grandTotal = totals.cache_read + totals.cache_create + totals.input + totals.output;
  const cacheReadShare = grandTotal > 0 ? totals.cache_read / grandTotal : 0;

  const onApplied = () => {
    if (applyTarget) toast.success(`Installed ${applyTarget.title}`);
    setApplyTarget(null);
    qc.invalidateQueries({ queryKey: ['harness-charter'] });
    qc.invalidateQueries({ queryKey: ['actions-log'] });
  };
  const action = applyTarget ? primitiveToActionRequest(applyTarget) : null;

  const contextInsights = useMemo<Insight[]>(() => {
    const out: Insight[] = [];
    if (days.length === 0) return out;

    // A — high-pressure days
    if (resetMarkers.length > 5) {
      const prim =
        findPrimitiveById(allPrimitives, 'context-anxiety-detector')
        ?? findPriorityGapInComponent(allPrimitives, 'context');
      out.push({
        observation: `${formatCount(resetMarkers.length)} days exceeded ${formatTokens(PRESSURE_THRESHOLD)} tokens over 30d — sessions hit context pressure repeatedly.`,
        recommendation: 'Install a context-anxiety detector hook to catch premature wraps before context fills.',
        severity: 'critical',
        ctaLabel: prim ? truncateLabel(`Install ${prim.title}`) : 'Browse charter',
        onCta: prim
          ? () => setApplyTarget(prim)
          : () => navigate({ to: '/harness', search: { tab: 'charter' } as never }),
      });
    }

    // B — cache opportunity (cache_read share < 50%)
    if (grandTotal > 0 && cacheReadShare < 0.5) {
      out.push({
        observation: `Cache reads are only ${formatPercentRaw(cacheReadShare * 100)} of total tokens — you're paying full price more than necessary.`,
        recommendation: 'Review whether long-lived context (CLAUDE.md, system prompts) is being cached effectively.',
        severity: 'opportunity',
        ctaLabel: 'View context ops',
        onCta: () => navigate({ to: '/context' as never }),
      });
    }

    // C — output dominance (output > 40%)
    const outputShare = grandTotal > 0 ? totals.output / grandTotal : 0;
    if (outputShare > 0.4) {
      const prim = findPrimitiveById(allPrimitives, 'token-budget-alarm');
      out.push({
        observation: `Output tokens are ${formatPercentRaw(outputShare * 100)} of spend — your sessions skew heavy on generation.`,
        recommendation: 'Consider a token-budget alarm hook to cap per-turn output.',
        severity: 'warn',
        ctaLabel: prim ? truncateLabel(`Install ${prim.title}`) : 'Browse charter',
        onCta: prim
          ? () => setApplyTarget(prim)
          : () => navigate({ to: '/harness', search: { tab: 'charter' } as never }),
      });
    }
    return out;
  }, [days, resetMarkers, grandTotal, cacheReadShare, totals, allPrimitives, navigate]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <Brain className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Context</h2>
            <Badge variant="outline" className="text-[10px]">Component 4 · Context management</Badge>
            <Badge variant="outline" className="text-[10px]">Axiom 4 · Context as scarce resource</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Token budget per turn · per session · context-anxiety detection · reset vs compaction preference.
            For deep operational data, see <a href="/context" className="underline underline-offset-2">/context</a>.
          </p>
        </div>
      </div>

      {/* Insight strip — observations + one-click actions */}
      <InsightStrip insights={contextInsights} loading={loadingUsage || loadingCharter} />

      {/* Primary viz — stacked-area token composition */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Token composition · 30d</CardTitle>
          <CardDescription className="text-xs">
            Stacked by category · output bands rise during heavy reasoning · cache bands rise as the harness
            warms up · vertical dashes mark high-pressure days where a reset would have helped.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingUsage ? (
            <Skeleton className="h-[280px] w-full" />
          ) : days.length === 0 ? (
            <p className="py-8 text-center text-[11px] italic text-muted-foreground">
              No usage data in this range.
            </p>
          ) : (
            <svg
              viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
              className="w-full"
              role="img"
              aria-label="Token composition stacked-area chart"
            >
              <g transform={`translate(${MARGIN.left}, ${MARGIN.top})`}>
                {/* Y axis grid + ticks */}
                {yTicks.map((v) => (
                  <g key={v} transform={`translate(0, ${yScale(v)})`}>
                    <line x2={PLOT_W} className="stroke-border/40" />
                    <text x={-6} dy="0.32em" textAnchor="end" className="fill-muted-foreground" fontSize="9">
                      {formatTokens(v)}
                    </text>
                  </g>
                ))}

                {/* Stacked areas */}
                {stackedSeries.map((s) => {
                  const key = s.key as TokenKey;
                  const path = areaGen(
                    s as unknown as Array<{ 0: number; 1: number; data: DayDatum }>,
                  );
                  if (!path) return null;
                  return (
                    <path
                      key={key}
                      d={path}
                      className={cn(BAND_FILL[key], 'transition-opacity hover:opacity-100')}
                    >
                      <title>{BAND_LABEL[key]}</title>
                    </path>
                  );
                })}

                {/* Reset / high-pressure markers */}
                {resetMarkers.map((d, i) => (
                  <Tooltip key={i}>
                    <TooltipTrigger asChild>
                      <line
                        x1={xScale(d)}
                        x2={xScale(d)}
                        y1={0}
                        y2={PLOT_H}
                        className="stroke-chart-5/70"
                        strokeWidth={1}
                        strokeDasharray="3,2"
                      />
                    </TooltipTrigger>
                    <TooltipContent>
                      <div className="space-y-0.5 text-[11px]">
                        <div className="font-medium">High-pressure day</div>
                        <div className="num text-muted-foreground">{d.toISOString().slice(0, 10)}</div>
                        <div className="text-muted-foreground">reset would have helped</div>
                      </div>
                    </TooltipContent>
                  </Tooltip>
                ))}

                {/* X axis */}
                <line x1={0} x2={PLOT_W} y1={PLOT_H} y2={PLOT_H} className="stroke-border" />
                {xTicks.map((d, i) => (
                  <g key={i} transform={`translate(${xScale(d)}, ${PLOT_H})`}>
                    <line y2={4} className="stroke-border" />
                    <text y={16} textAnchor="middle" className="fill-muted-foreground" fontSize="9">
                      {d.toISOString().slice(5, 10)}
                    </text>
                  </g>
                ))}
              </g>
            </svg>
          )}
          <ChartLegend
            className="mt-3"
            items={[
              { kind: 'mid',  label: 'cache read' },
              { kind: 'high', label: 'cache create' },
              { kind: 'low',  label: 'input' },
              { kind: 'peak', label: 'output' },
              { kind: 'now',  label: 'high-pressure day · reset opportunity' },
            ]}
          />
        </CardContent>
      </Card>

      {/* Stat strip */}
      <div className="grid gap-3 md:grid-cols-4">
        <StatBox kicker="Total tokens · 30d" value={formatTokens(grandTotal)} tone="primary" />
        <StatBox
          kicker="Cache-read share"
          value={grandTotal > 0 ? formatPercentRaw(cacheReadShare * 100) : '—'}
          tone="positive"
          sub="cheapest tokens"
        />
        <StatBox
          kicker="High-pressure days"
          value={formatCount(resetMarkers.length)}
          tone={resetMarkers.length > 5 ? 'destructive' : 'muted'}
          sub="reset opportunity"
        />
        <StatBox
          kicker="Context primitives"
          value={formatCount(primitives.length)}
          tone="muted"
          sub="mapped to Component 4"
        />
      </div>

      {/* Primitives ranked */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Context primitives</CardTitle>
          <CardDescription className="text-xs">
            Anxiety detectors · compaction trackers · reset skills · token-budget alarms — sorted by leverage
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingCharter ? (
            <Skeleton className="h-32 w-full" />
          ) : primitives.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">
              No primitives mapped to <code>component: context</code> yet.
            </p>
          ) : (
            <ul className="space-y-2">
              {[...primitives]
                .sort((a, b) => b.leverage - a.leverage)
                .map((p) => (
                  <PrimitiveRow key={p.id} primitive={p} onApply={() => setApplyTarget(p)} />
                ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {action && applyTarget ? (
        <ActionConfirmSheet
          open={!!applyTarget}
          onOpenChange={(o) => !o && setApplyTarget(null)}
          action={action}
          kind={action.kind}
          onApplied={onApplied}
        />
      ) : null}
    </div>
  );
}

function truncateLabel(label: string, max = 28): string {
  return label.length <= max ? label : `${label.slice(0, max - 1)}…`;
}
