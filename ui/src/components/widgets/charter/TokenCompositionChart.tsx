import { useMemo, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { ArrowUpRight, Lightbulb } from 'lucide-react';
import { max as d3max, extent } from 'd3-array';
import { scaleLinear, scaleTime } from 'd3-scale';
import {
  area as d3area,
  line as d3line,
  stack as d3stack,
  stackOffsetExpand,
  stackOffsetNone,
  stackOrderNone,
} from 'd3-shape';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadingState } from '@/components/widgets/charter/loading-states';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';

import { Donut } from '@/components/charts/Donut';
import { StatBox } from '@/components/widgets/StatBox';

import { findPrimitiveById, findPriorityGapInComponent } from './findPrimitive';
import {
  formatCost,
  formatCount,
  formatPercentRaw,
  formatTokens,
} from '@/lib/format';
import { usePreference } from '@/lib/preferences';
import { cn } from '@/lib/utils';

import type { CharterPrimitive, UsageDay } from '@/lib/api';

// ─── Types & layout ─────────────────────────────────────────────────────────

const VIEW_W = 720;
const VIEW_H = 340;
const MARGIN = { top: 14, right: 56, bottom: 28, left: 56 };
const PLOT_W = VIEW_W - MARGIN.left - MARGIN.right;
const PLOT_H = VIEW_H - MARGIN.top - MARGIN.bottom;

export const TOKEN_KEYS = ['cache_read', 'cache_create', 'input', 'output'] as const;
export type TokenKey = typeof TOKEN_KEYS[number];

type DayDatum = { date: Date; cost: number; sessions: number } & Record<TokenKey, number>;

type Mode = 'absolute' | 'percent' | 'cost';

// Stack order: cheapest at the bottom → most expensive at the top so the
// `output` band sits on top of the area silhouette and reads first.
const BAND_FILL: Record<TokenKey, string> = {
  cache_read:   'fill-chart-2/30',   // cheapest tokens — quiet green
  cache_create: 'fill-chart-1/40',   // building cache — neutral amber
  input:        'fill-chart-3/45',   // user-driven — purple/blue
  output:       'fill-chart-5/65',   // most expensive — should pop
};

const BAND_LABEL: Record<TokenKey, string> = {
  cache_read:   'cache read',
  cache_create: 'cache create',
  input:        'input',
  output:       'output',
};

const BAND_DOT: Record<TokenKey, string> = {
  cache_read:   'bg-chart-2/70',
  cache_create: 'bg-chart-1/80',
  input:        'bg-chart-3/80',
  output:       'bg-chart-5',
};

const BAND_TEXT: Record<TokenKey, string> = {
  cache_read:   'text-chart-2',
  cache_create: 'text-chart-1',
  input:        'text-chart-3',
  output:       'text-chart-5',
};

// ─── Component ──────────────────────────────────────────────────────────────

type Props = {
  days: UsageDay[];
  loading: boolean;
  /** Charter primitives (for the reset-opportunity callout). */
  primitives: CharterPrimitive[];
  /** Caller wires this into `<ActionConfirmSheet>` for one-click installs. */
  onApply: (primitive: CharterPrimitive) => void;
};

export function TokenCompositionChart({ days: rawDays, loading, primitives, onApply }: Props) {
  const navigate = useNavigate();
  const [pref, setPref] = usePreference('context.tokenChart');
  const mode: Mode = pref.mode;

  // Which bands are visible. Toggling a band recomputes the stack and y-axis.
  const [visible, setVisible] = useState<Record<TokenKey, boolean>>({
    cache_read: true,
    cache_create: true,
    input: true,
    output: true,
  });

  const [hovered, setHovered] = useState<number | null>(null);
  const [drillDate, setDrillDate] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  // ── Day data ────────────────────────────────────────────────────────────

  const days = useMemo<DayDatum[]>(
    () =>
      rawDays.map((d) => ({
        date: new Date(d.date),
        cache_read: d.cache_read_tokens,
        cache_create: d.cache_create_tokens,
        input: d.input_tokens,
        output: d.output_tokens,
        cost: d.cost_usd,
        sessions: d.sessions,
      })),
    [rawDays],
  );

  const visibleKeys = useMemo<TokenKey[]>(
    () => TOKEN_KEYS.filter((k) => visible[k]),
    [visible],
  );

  // ── Adaptive P90 pressure threshold ─────────────────────────────────────

  const pressureThreshold = useMemo(() => {
    if (days.length === 0) return 0;
    const totals = days
      .map((d) => d.cache_read + d.cache_create + d.input + d.output)
      .sort((a, b) => a - b);
    const p90 = totals[Math.floor(totals.length * 0.9)] ?? 0;
    const halfMax = (totals[totals.length - 1] ?? 0) / 2;
    return Math.max(p90, halfMax);
  }, [days]);

  const resetMarkerDates = useMemo(() => {
    if (pressureThreshold === 0) return new Set<string>();
    const set = new Set<string>();
    for (const d of days) {
      if (d.cache_read + d.cache_create + d.input + d.output > pressureThreshold) {
        set.add(isoDay(d.date));
      }
    }
    return set;
  }, [days, pressureThreshold]);

  // ── Scales + paths ──────────────────────────────────────────────────────

  const { stackedSeries, xScale, yScale, costScale, yTicks, xTicks, yAxisLabel } = useMemo(() => {
    if (days.length === 0) {
      return {
        stackedSeries: [] as ReturnType<ReturnType<typeof d3stack<DayDatum, TokenKey>>>,
        xScale: scaleTime().range([0, PLOT_W]),
        yScale: scaleLinear().range([PLOT_H, 0]),
        costScale: scaleLinear().range([PLOT_H, 0]),
        yTicks: [0],
        xTicks: [] as Date[],
        yAxisLabel: '',
      };
    }
    const offset = mode === 'percent' ? stackOffsetExpand : stackOffsetNone;
    const stacked = d3stack<DayDatum, TokenKey>()
      .keys(visibleKeys.length > 0 ? visibleKeys : (TOKEN_KEYS as unknown as TokenKey[]))
      .order(stackOrderNone)
      .offset(offset)(days);

    const dateExtent = extent(days, (d) => d.date) as [Date, Date];
    const stackMax =
      mode === 'percent' ? 1 : (d3max(stacked, (s) => d3max(s, (d) => d[1])) ?? 1);
    const x = scaleTime().domain(dateExtent).range([0, PLOT_W]);
    const y = scaleLinear().domain([0, stackMax]).range([PLOT_H, 0]).nice();

    const costMax = d3max(days, (d) => d.cost) ?? 1;
    const c = scaleLinear().domain([0, Math.max(costMax, 0.01)]).range([PLOT_H, 0]).nice();

    const ticks = mode === 'percent'
      ? [0, 0.25, 0.5, 0.75, 1]
      : (y.ticks(4) as number[]);

    const label =
      mode === 'percent' ? 'share' : mode === 'cost' ? 'tokens · cost' : 'tokens';

    return { stackedSeries: stacked, xScale: x, yScale: y, costScale: c, yTicks: ticks, xTicks: x.ticks(6), yAxisLabel: label };
  }, [days, visibleKeys, mode]);

  const areaGen = useMemo(
    () =>
      d3area<{ 0: number; 1: number; data: DayDatum }>()
        .x((d) => xScale(d.data.date))
        .y0((d) => yScale(d[0]))
        .y1((d) => yScale(d[1])),
    [xScale, yScale],
  );

  const costLineGen = useMemo(
    () => d3line<DayDatum>().x((d) => xScale(d.date)).y((d) => costScale(d.cost)),
    [xScale, costScale],
  );

  // ── Day cell width (used for invisible hover rects + weekend shading) ──

  const cellW = days.length > 1 ? PLOT_W / (days.length - 1) : PLOT_W;

  // ── Insights (computed once, reused below the chart) ────────────────────

  const insights = useMemo(() => {
    if (days.length === 0) {
      return null;
    }
    const totalsByKey: Record<TokenKey, number> = {
      cache_read: 0, cache_create: 0, input: 0, output: 0,
    };
    let grand = 0;
    let topIdx = 0;
    let topVal = -1;
    for (let i = 0; i < days.length; i += 1) {
      const d = days[i];
      const sum = d.cache_read + d.cache_create + d.input + d.output;
      grand += sum;
      totalsByKey.cache_read   += d.cache_read;
      totalsByKey.cache_create += d.cache_create;
      totalsByKey.input        += d.input;
      totalsByKey.output       += d.output;
      const metric = mode === 'cost' ? d.cost : sum;
      if (metric > topVal) { topVal = metric; topIdx = i; }
    }
    const topDay = days[topIdx];
    const topDayTotal = topDay.cache_read + topDay.cache_create + topDay.input + topDay.output;
    const topCategory = (Object.keys(totalsByKey) as TokenKey[]).reduce<TokenKey>(
      (best, k) => (topDay[k] > topDay[best] ? k : best),
      'cache_read',
    );
    const topCategoryShare = topDayTotal > 0 ? topDay[topCategory] / topDayTotal : 0;

    // Cache efficiency trend — first half vs second half
    const half = Math.floor(days.length / 2);
    const firstHalf = days.slice(0, half);
    const secondHalf = days.slice(half);
    const halfShare = (slice: DayDatum[]) => {
      let sum = 0; let cache = 0;
      for (const d of slice) {
        const t = d.cache_read + d.cache_create + d.input + d.output;
        sum += t;
        cache += d.cache_read;
      }
      return sum > 0 ? cache / sum : 0;
    };
    const firstShare = halfShare(firstHalf);
    const secondShare = halfShare(secondHalf);
    const overallCacheShare = grand > 0 ? totalsByKey.cache_read / grand : 0;
    const trend = secondShare > firstShare * 1.05
      ? 'rising'
      : secondShare < firstShare * 0.95
      ? 'falling'
      : 'flat';

    // Reset opportunities — P90+ days
    const resetDays = days.filter(
      (d) => d.cache_read + d.cache_create + d.input + d.output > pressureThreshold,
    );
    let biggest = resetDays[0] ?? null;
    if (biggest) {
      for (const d of resetDays) {
        const a = d.cache_read + d.cache_create + d.input + d.output;
        const b = biggest.cache_read + biggest.cache_create + biggest.input + biggest.output;
        if (a > b) biggest = d;
      }
    }

    return {
      topDay,
      topDayTotal,
      topDayCost: topDay.cost,
      topCategory,
      topCategoryShare,
      overallCacheShare,
      firstShare,
      secondShare,
      trend,
      resetCount: resetDays.length,
      biggestReset: biggest,
      biggestResetTotal: biggest
        ? biggest.cache_read + biggest.cache_create + biggest.input + biggest.output
        : 0,
      grand,
    };
  }, [days, mode, pressureThreshold]);

  // ── Drill day lookup ────────────────────────────────────────────────────

  const drillDay = useMemo(
    () => (drillDate ? days.find((d) => isoDay(d.date) === drillDate) ?? null : null),
    [drillDate, days],
  );

  // ── Render ──────────────────────────────────────────────────────────────

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="text-sm">Token composition · 30d</CardTitle>
            <CardDescription className="text-xs">
              {modeBlurb(mode)} · click any day to drill · click bands in the legend to isolate.
            </CardDescription>
          </div>
          <Tabs
            value={mode}
            onValueChange={(v) => setPref({ mode: v as Mode })}
            className="shrink-0"
          >
            <TabsList className="h-8 p-0.5">
              <TabsTrigger value="absolute" className="h-7 px-2 text-[11px]">Absolute</TabsTrigger>
              <TabsTrigger value="percent"  className="h-7 px-2 text-[11px]">Percent</TabsTrigger>
              <TabsTrigger value="cost"     className="h-7 px-2 text-[11px]">Cost overlay</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </CardHeader>

      <CardContent>
        {loading ? (
          <LoadingState label="Loading token composition…" height="h-[340px]" />
        ) : days.length === 0 ? (
          <p className="py-8 text-center text-[11px] italic text-muted-foreground">
            No usage data in this range.
          </p>
        ) : (
          <div className="relative">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
              className="w-full"
              role="img"
              aria-label="Token composition stacked-area chart"
              onMouseLeave={() => setHovered(null)}
            >
              <g transform={`translate(${MARGIN.left}, ${MARGIN.top})`}>
                {/* Weekend shading */}
                {days.map((d, i) => {
                  const dow = d.date.getDay();
                  if (dow !== 0 && dow !== 6) return null;
                  const cx = xScale(d.date);
                  return (
                    <rect
                      key={`wknd-${i}`}
                      x={cx - cellW / 2}
                      y={0}
                      width={cellW}
                      height={PLOT_H}
                      className="fill-muted/20"
                    />
                  );
                })}

                {/* Y-axis grid + ticks */}
                {yTicks.map((v, i) => (
                  <g key={i} transform={`translate(0, ${yScale(v)})`}>
                    <line x2={PLOT_W} className="stroke-border/40" />
                    <text x={-6} dy="0.32em" textAnchor="end" className="fill-muted-foreground" fontSize="9">
                      {mode === 'percent' ? `${Math.round(v * 100)}%` : formatTokens(v)}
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
                      className={cn(BAND_FILL[key], 'transition-[d,opacity] duration-150')}
                      style={{ transitionTimingFunction: 'cubic-bezier(0.4,0,0.2,1)' }}
                    >
                      <title>{BAND_LABEL[key]}</title>
                    </path>
                  );
                })}

                {/* Cost overlay (only in cost mode) */}
                {mode === 'cost' && (
                  <>
                    <path
                      d={costLineGen(days) ?? ''}
                      fill="none"
                      strokeWidth={1.5}
                      className="stroke-chart-5/90"
                      strokeDasharray="2,2"
                    />
                    {days.map((d, i) => (
                      <circle
                        key={`cost-${i}`}
                        cx={xScale(d.date)}
                        cy={costScale(d.cost)}
                        r={1.6}
                        className="fill-chart-5"
                      />
                    ))}
                  </>
                )}

                {/* P90 pressure markers */}
                {Array.from(resetMarkerDates).map((iso) => {
                  const d = days.find((x) => isoDay(x.date) === iso);
                  if (!d) return null;
                  const cx = xScale(d.date);
                  return (
                    <line
                      key={`mark-${iso}`}
                      x1={cx}
                      x2={cx}
                      y1={0}
                      y2={PLOT_H}
                      className="stroke-chart-5/70"
                      strokeWidth={1}
                      strokeDasharray="3,2"
                    />
                  );
                })}

                {/* Hover crosshair */}
                {hovered != null && days[hovered] && (
                  <line
                    x1={xScale(days[hovered].date)}
                    x2={xScale(days[hovered].date)}
                    y1={0}
                    y2={PLOT_H}
                    className="stroke-foreground/50"
                    strokeWidth={1}
                  />
                )}

                {/* Invisible hit rects, one per day */}
                {days.map((d, i) => {
                  const cx = xScale(d.date);
                  return (
                    <rect
                      key={`hit-${i}`}
                      x={cx - cellW / 2}
                      y={0}
                      width={cellW}
                      height={PLOT_H}
                      fill="transparent"
                      className="cursor-pointer"
                      onMouseEnter={() => setHovered(i)}
                      onClick={() => setDrillDate(isoDay(d.date))}
                    />
                  );
                })}

                {/* X-axis */}
                <line x1={0} x2={PLOT_W} y1={PLOT_H} y2={PLOT_H} className="stroke-border" />
                {xTicks.map((d, i) => (
                  <g key={i} transform={`translate(${xScale(d)}, ${PLOT_H})`}>
                    <line y2={4} className="stroke-border" />
                    <text y={16} textAnchor="middle" className="fill-muted-foreground" fontSize="9">
                      {isoDay(d).slice(5)}
                    </text>
                  </g>
                ))}

                {/* Right-side cost axis label (cost mode only) */}
                {mode === 'cost' && (
                  <g transform={`translate(${PLOT_W}, 0)`}>
                    {costScale.ticks(4).map((v, i) => (
                      <g key={i} transform={`translate(0, ${costScale(v)})`}>
                        <line x2={4} className="stroke-chart-5/40" />
                        <text x={8} dy="0.32em" className="fill-chart-5/80" fontSize="9">
                          {formatCost(v)}
                        </text>
                      </g>
                    ))}
                  </g>
                )}

                {/* Y-axis label */}
                <text
                  transform={`translate(-44, ${PLOT_H / 2}) rotate(-90)`}
                  textAnchor="middle"
                  className="fill-muted-foreground/70"
                  fontSize="9"
                >
                  {yAxisLabel}
                </text>
              </g>
            </svg>

            {/* Hover tooltip */}
            {hovered != null && days[hovered] && (
              <HoverTooltip
                day={days[hovered]}
                isReset={resetMarkerDates.has(isoDay(days[hovered].date))}
                /* Days in the second half of the window pin the tooltip to
                   the left edge so it doesn't escape the card. */
                pinLeft={hovered < days.length / 2}
              />
            )}
          </div>
        )}

        {/* Interactive legend */}
        <InteractiveLegend visible={visible} onToggle={(k) =>
          setVisible((v) => ({ ...v, [k]: !v[k] }))
        } pressureLabel={pressureThreshold > 0 ? `pressure (>${formatTokens(pressureThreshold)} tokens)` : 'pressure'} />

        {/* Insights row */}
        {insights ? (
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
            <StatBox
              kicker={mode === 'cost' ? 'Cost peak day' : 'Top spend day'}
              value={mode === 'cost'
                ? formatCost(insights.topDayCost)
                : formatTokens(insights.topDayTotal)}
              tone="peak"
              sub={`${isoDay(insights.topDay.date)} · ${formatPercentRaw(insights.topCategoryShare * 100)} ${BAND_LABEL[insights.topCategory]}`}
            />
            <StatBox
              kicker="Cache efficiency"
              value={formatPercentRaw(insights.overallCacheShare * 100)}
              tone={insights.trend === 'rising' ? 'positive' : insights.trend === 'falling' ? 'warn' : 'muted'}
              sub={`${insights.trend}: ${formatPercentRaw(insights.firstShare * 100)} → ${formatPercentRaw(insights.secondShare * 100)}`}
            />
            <StatBox
              kicker="Reset opportunities"
              value={formatCount(insights.resetCount)}
              tone={insights.resetCount > 3 ? 'destructive' : 'muted'}
              sub={insights.biggestReset
                ? `biggest: ${isoDay(insights.biggestReset.date)} at ${formatTokens(insights.biggestResetTotal)}`
                : 'no high-pressure days'}
            />
          </div>
        ) : null}
      </CardContent>

      {/* Day drill sheet */}
      <Sheet open={!!drillDate} onOpenChange={(o) => !o && setDrillDate(null)}>
        <SheetContent side="right" className="w-full sm:max-w-[460px]">
          {drillDay ? (
            <DayDrill
              day={drillDay}
              isReset={resetMarkerDates.has(isoDay(drillDay.date))}
              pressureThreshold={pressureThreshold}
              primitives={primitives}
              onApply={(p) => { setDrillDate(null); onApply(p); }}
              onOpenSessions={() => {
                navigate({
                  to: '/library',
                  search: { tab: 'history', date: isoDay(drillDay.date) } as never,
                });
                setDrillDate(null);
              }}
            />
          ) : null}
        </SheetContent>
      </Sheet>
    </Card>
  );
}

// ─── Hover tooltip ──────────────────────────────────────────────────────────

function HoverTooltip({
  day,
  isReset,
  pinLeft,
}: {
  day: DayDatum;
  isReset: boolean;
  pinLeft: boolean;
}) {
  const total = day.cache_read + day.cache_create + day.input + day.output;
  const cacheShare = total > 0 ? day.cache_read / total : 0;
  return (
    <div
      className={cn(
        'pointer-events-none absolute top-2 z-30 w-[220px] rounded-md border bg-background/95 px-3 py-2 text-[11px] shadow-md backdrop-blur',
        pinLeft ? 'left-2' : 'right-2',
      )}
      role="status"
    >
      <div className="flex items-baseline justify-between">
        <div className="text-xs font-medium">{formatDayLong(day.date)}</div>
        {isReset && (
          <span className="rounded-sm border border-chart-5/40 bg-chart-5/10 px-1 text-[9px] uppercase tracking-wider text-chart-5">
            pressure
          </span>
        )}
      </div>
      <div className="mt-1 space-y-0.5">
        {(TOKEN_KEYS as readonly TokenKey[]).map((k) => {
          const v = day[k];
          const share = total > 0 ? v / total : 0;
          return (
            <div key={k} className="flex items-center gap-1.5">
              <span aria-hidden className={cn('h-1.5 w-2 rounded-sm', BAND_DOT[k])} />
              <span className="flex-1 capitalize text-muted-foreground">{BAND_LABEL[k]}</span>
              <span className="num">{formatTokens(v)}</span>
              <span className="num text-[10px] text-muted-foreground">
                {formatPercentRaw(share * 100)}
              </span>
            </div>
          );
        })}
      </div>
      <div className="mt-1.5 grid grid-cols-2 gap-x-2 gap-y-0.5 border-t pt-1.5 text-[10px] text-muted-foreground">
        <div>total</div><div className="num text-right text-foreground">{formatTokens(total)}</div>
        <div>cost</div><div className="num text-right text-foreground">{formatCost(day.cost)}</div>
        <div>sessions</div><div className="num text-right text-foreground">{formatCount(day.sessions)}</div>
        <div>cache eff.</div><div className="num text-right text-foreground">{formatPercentRaw(cacheShare * 100)}</div>
      </div>
    </div>
  );
}

// ─── Interactive legend ─────────────────────────────────────────────────────

function InteractiveLegend({
  visible,
  onToggle,
  pressureLabel,
}: {
  visible: Record<TokenKey, boolean>;
  onToggle: (k: TokenKey) => void;
  pressureLabel: string;
}) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
      {(TOKEN_KEYS as readonly TokenKey[]).map((k) => {
        const on = visible[k];
        return (
          <button
            key={k}
            type="button"
            onClick={() => onToggle(k)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-sm px-1 py-0.5 transition-opacity',
              on ? 'opacity-100' : 'opacity-30',
              'hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
            )}
            aria-pressed={on}
          >
            <span aria-hidden className={cn('h-2 w-3 rounded-sm', BAND_DOT[k])} />
            <span>{BAND_LABEL[k]}</span>
          </button>
        );
      })}
      <span className="ml-2 inline-flex items-center gap-1.5">
        <span aria-hidden className="h-2 w-3 border-l border-dashed border-chart-5/70" />
        <span>{pressureLabel}</span>
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden className="h-2 w-3 rounded-sm bg-muted/40" />
        <span>weekend</span>
      </span>
    </div>
  );
}

// ─── Day drill sheet body ──────────────────────────────────────────────────

function DayDrill({
  day,
  isReset,
  pressureThreshold,
  primitives,
  onApply,
  onOpenSessions,
}: {
  day: DayDatum;
  isReset: boolean;
  pressureThreshold: number;
  primitives: CharterPrimitive[];
  onApply: (p: CharterPrimitive) => void;
  onOpenSessions: () => void;
}) {
  const total = day.cache_read + day.cache_create + day.input + day.output;
  const cacheEff = total > 0 ? day.cache_read / total : 0;
  const costPerToken = total > 0 ? day.cost / total : 0;
  const slices = (TOKEN_KEYS as readonly TokenKey[])
    .map((k) => ({
      label: BAND_LABEL[k],
      value: day[k],
      colorClass: BAND_TEXT[k],
    }))
    .filter((s) => s.value > 0);

  // Reset-opportunity primitive lookup
  const resetPrim =
    findPrimitiveById(primitives, 'context-anxiety-detector')
    ?? findPrimitiveById(primitives, 'context-reset-skill')
    ?? findPriorityGapInComponent(primitives, 'context');

  return (
    <>
      <SheetHeader className="space-y-1.5 pb-4">
        <SheetTitle className="text-base">{formatDayLong(day.date)}</SheetTitle>
        <SheetDescription className="text-[11px]">
          {formatTokens(total)} tokens · {formatCount(day.sessions)} session{day.sessions === 1 ? '' : 's'} · {formatCost(day.cost)}
        </SheetDescription>
      </SheetHeader>

      {/* Donut + 4-row split */}
      <div className="mt-2 flex items-center gap-4">
        <Donut
          slices={slices}
          size={132}
          thickness={0.34}
          centerLabel={formatTokens(total)}
          centerSub="tokens"
        />
        <div className="flex-1 space-y-1.5 text-[11px]">
          {(TOKEN_KEYS as readonly TokenKey[]).map((k) => {
            const v = day[k];
            const share = total > 0 ? v / total : 0;
            return (
              <div key={k} className="flex items-center gap-1.5">
                <span aria-hidden className={cn('h-2 w-2 rounded-sm', BAND_DOT[k])} />
                <span className="flex-1 capitalize text-muted-foreground">{BAND_LABEL[k]}</span>
                <span className={cn('num font-medium', BAND_TEXT[k])}>
                  {formatTokens(v)}
                </span>
                <span className="num text-[10px] text-muted-foreground">
                  {formatPercentRaw(share * 100)}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Stat strip */}
      <div className="mt-4 grid grid-cols-2 gap-3">
        <StatBox kicker="Cost" value={formatCost(day.cost)} tone="peak" />
        <StatBox kicker="Sessions" value={formatCount(day.sessions)} tone="primary" />
        <StatBox
          kicker="Cache efficiency"
          value={formatPercentRaw(cacheEff * 100)}
          tone={cacheEff >= 0.6 ? 'positive' : 'muted'}
        />
        <StatBox
          kicker="Cost / 1M tokens"
          value={formatCost(costPerToken * 1_000_000)}
          tone="muted"
          sub="effective rate"
        />
      </div>

      {/* Reset-opportunity callout */}
      {isReset && (
        <div className="mt-4 flex items-start gap-2 rounded-md border border-chart-5/30 bg-chart-5/5 p-3 text-[11px]">
          <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-chart-5" />
          <div className="flex-1 space-y-1.5">
            <div className="font-medium text-chart-5">Pressure day · reset would have helped</div>
            <div className="text-muted-foreground">
              This day exceeded the P90 threshold of {formatTokens(pressureThreshold)} —
              installing a context-anxiety detector would catch the next one before
              context fills.
            </div>
            {resetPrim && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 gap-1 border-chart-5/40 text-[11px] hover:bg-chart-5/10"
                onClick={() => onApply(resetPrim)}
              >
                <Lightbulb className="h-3 w-3" /> Install {resetPrim.title}
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Cross-link */}
      <div className="mt-4">
        <Button variant="outline" size="sm" className="h-7 gap-1.5 text-[11px]" onClick={onOpenSessions}>
          Open this date in /library <ArrowUpRight className="h-3 w-3" />
        </Button>
      </div>
    </>
  );
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function isoDay(d: Date): string {
  // Keep local-time bucketing — UTC drifts evening sessions.
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDayLong(d: Date): string {
  return d.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

function modeBlurb(mode: Mode): string {
  switch (mode) {
    case 'percent': return 'Percent share — reveals composition shifts (cache up, output down)';
    case 'cost':    return 'Cost overlay — token quantity vs actual dollars (cache reads are nearly free)';
    case 'absolute':
    default:        return 'Absolute tokens — output in chart-5 sits on top, cache read in chart-2 underneath';
  }
}
