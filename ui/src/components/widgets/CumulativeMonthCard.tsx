import { useMemo, useRef, useState } from 'react';
import { Info } from 'lucide-react';
import { useCumulative } from '@/hooks/useApi';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { formatCost } from '@/lib/format';
import type { CumulativeResponse, ForecastMilestone } from '@/lib/api';

/**
 * Rolling 30-day cost trajectory + 30-day forward projection.
 * Solid line = actual cumulative over past 30 days.
 * Dashed lines = forecast at today's rate and trailing-30d avg.
 * Vertical markers at +5/+10/+15/+30 day milestones; each intersection
 * dot has a hover tooltip with the projected total and delta.
 */
export function CumulativeMonthCard({ className }: { className?: string }) {
  const { data, isLoading } = useCumulative();

  if (isLoading || !data) {
    return (
      <Card className={cn('flex h-full flex-col', className)}>
        <CardHeader className="pb-3"><Skeleton className="h-9 w-1/2" /></CardHeader>
        <CardContent className="flex flex-1 flex-col gap-3">
          <Skeleton className="h-44 w-full" />
          <Skeleton className="h-20 w-full" />
        </CardContent>
      </Card>
    );
  }

  const todayTotal = data.forecast.today_rate.total;
  const trailingTotal = data.forecast.trailing_30d.total;

  return (
    <Card className={cn('flex h-full flex-col', className)}>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="text-sm">60-day cost trajectory</CardTitle>
            <CardDescription className="text-xs">
              Last 30 days · projected next 30 · {data.forecast.baseline_active_days} active days in baseline
            </CardDescription>
          </div>
          <span className="num text-xl sm:text-2xl font-semibold tracking-tight">
            {formatCost(data.past_30d_total)}
          </span>
        </div>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col gap-3">
        <ProjectionChart data={data} />

        {/* The two forecast endpoints are already the right edge of the
            dashed lines on the chart above. Surfacing them as a number
            range (low → high) plus a daily-rate context line is more
            information per row than two homogeneous StatBoxes that
            restate the chart endpoints at different rates. */}
        <ForecastSummary data={data} todayTotal={todayTotal} trailingTotal={trailingTotal} />

        <div className="mt-auto flex items-center justify-between gap-2">
          <MethodNote data={data} />
          <ChartLegend
            items={[
              { kind: 'series',         label: 'past 30d' },
              { kind: 'forecast-today', label: "today's rate" },
              { kind: 'forecast-avg',   label: '30-day avg' },
            ]}
          />
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Forecast summary — daily rate + next-30d range ────────────────────────

function ForecastSummary({
  data, todayTotal, trailingTotal,
}: {
  data: CumulativeResponse;
  todayTotal: number;
  trailingTotal: number;
}) {
  const todayDaily   = data.today_cost;
  const trailingDaily = data.trailing_avg_cost;
  const dailyDeltaPct = trailingDaily > 0
    ? ((todayDaily / trailingDaily) - 1) * 100
    : null;
  const todayProj    = todayTotal - data.past_30d_total;
  const trailingProj = trailingTotal - data.past_30d_total;
  const lo = Math.min(todayProj, trailingProj);
  const hi = Math.max(todayProj, trailingProj);
  return (
    <div className="grid grid-cols-1 gap-1 rounded-md border bg-muted/15 px-3 py-2 text-[11px] sm:grid-cols-2">
      <div className="flex items-baseline justify-between gap-2 sm:justify-start">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Daily rate</span>
        <span className="num">
          today <span className="text-foreground">{formatCost(todayDaily)}</span>
          {' · '}30d avg <span className="text-foreground">{formatCost(trailingDaily)}</span>
          {dailyDeltaPct != null && Math.abs(dailyDeltaPct) >= 1 && (
            <span
              className={cn(
                'ml-1.5 num',
                dailyDeltaPct > 0 ? 'text-rose-400' : 'text-emerald-400',
              )}
            >
              {dailyDeltaPct > 0 ? '↑' : '↓'}{Math.abs(dailyDeltaPct).toFixed(0)}%
            </span>
          )}
        </span>
      </div>
      <div className="flex items-baseline justify-between gap-2 sm:justify-end">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Next 30d</span>
        <span className="num">
          <span className="text-chart-2">{formatCost(lo)}</span>
          <span className="mx-1.5 text-muted-foreground">→</span>
          <span className="text-chart-5">{formatCost(hi)}</span>
        </span>
      </div>
    </div>
  );
}

// ─── Chart ──────────────────────────────────────────────────────────────────

const W = 600;
const H = 170;
const PAD_T = 10;
const PAD_B = 18;
const PAD_L = 4;
const PAD_R = 4;
const TOTAL_DAYS = 60;             // -30..0..+30
const MILESTONE_X_OFFSETS = [5, 10, 15, 30] as const;

function ProjectionChart({ data }: { data: CumulativeResponse }) {
  const [hoverX, setHoverX] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const built = useMemo(() => {
    const innerW = W - PAD_L - PAD_R;
    const innerH = H - PAD_T - PAD_B;
    const xStep = innerW / TOTAL_DAYS;
    const xAt = (offset: number) => PAD_L + (offset + 30) * xStep;  // -30 → left, +30 → right

    const yMax = Math.max(
      data.forecast.today_rate.total,
      data.forecast.trailing_30d.total,
      data.past_30d_total,
      1,
    ) * 1.08;
    const toY = (v: number) => H - PAD_B - (v / yMax) * innerH;

    const buildPath = (
      pts: { x: number; y: number }[],
      yShift = 0,
    ) => {
      // Defensive: drop any NaN/Infinity coords. Mid-data-load races
      // can briefly produce undefined cum_cost / day_offset; serialising
      // those to the d attribute yields invalid SVG ("undefined" /
      // "NaN") and the browser flags the path.
      const valid = pts.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
      if (valid.length === 0) return '';
      return valid.reduce(
        (acc, p, i) => acc + (i === 0
          ? `M${p.x.toFixed(1)},${(p.y + yShift).toFixed(1)}`
          : ` L${p.x.toFixed(1)},${(p.y + yShift).toFixed(1)}`),
        '',
      );
    };

    const pastPts = data.past.map((d) => ({ x: xAt(d.day_offset), y: toY(d.cum_cost) }));
    const todayPtsRaw = data.forecast.today_rate.path.map((p) => ({ x: xAt(p.day_offset), y: toY(p.cum_cost) }));
    const trailPtsRaw = data.forecast.trailing_30d.path.map((p) => ({ x: xAt(p.day_offset), y: toY(p.cum_cost) }));

    const lastPast = pastPts[pastPts.length - 1];
    const todayPts = lastPast ? [lastPast, ...todayPtsRaw] : todayPtsRaw;
    const trailPts = lastPast ? [lastPast, ...trailPtsRaw] : trailPtsRaw;

    const fillPath = lastPast
      ? `${buildPath(pastPts)} L${lastPast.x.toFixed(1)},${(H - PAD_B).toFixed(1)} L${pastPts[0].x.toFixed(1)},${(H - PAD_B).toFixed(1)} Z`
      : '';

    return {
      pastPath: buildPath(pastPts),
      fillPath,
      todayPath: buildPath(todayPts, -1),
      trailPath: buildPath(trailPts, +1),
      todayDot: lastPast,
      xAt,
      toY,
      yMax,
    };
  }, [data]);

  const milestoneByDays = new Map(data.forecast.milestones.map((m) => [m.days, m]));

  return (
    <div className="relative h-44 w-full">
      <svg
        ref={svgRef}
        role="img"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="h-full w-full overflow-visible"
        style={{ cursor: 'crosshair' }}
        aria-label={`Rolling 30-day cost trajectory + 30-day forecast · max ${formatCost(built.yMax)}`}
        onMouseMove={(e) => {
          const svg = svgRef.current;
          if (!svg) return;
          const rect = svg.getBoundingClientRect();
          const xPx = e.clientX - rect.left;
          const xVb = (xPx / rect.width) * W;
          if (xVb < PAD_L || xVb > W - PAD_R) { setHoverX(null); return; }
          setHoverX(xVb);
        }}
        onMouseLeave={() => setHoverX(null)}
      >
        {/* Regular x-axis ticks at every 10 days from -30 → +30 */}
        {[-30, -20, -10, 10, 20, 30].map((d) => (
          <g key={`tick-${d}`}>
            <line
              x1={built.xAt(d)} x2={built.xAt(d)}
              y1={H - PAD_B} y2={H - PAD_B + 3}
              stroke="hsl(var(--border))"
            />
            <text
              x={built.xAt(d)} y={H - 4}
              textAnchor="middle"
              className="fill-muted-foreground text-[9px]"
            >{d > 0 ? `+${d}d` : `${d}d`}</text>
          </g>
        ))}

        {/* Milestone vertical markers — dotted, behind everything */}
        {MILESTONE_X_OFFSETS.map((d) => (
          <line
            key={`m-${d}`}
            x1={built.xAt(d)} x2={built.xAt(d)}
            y1={PAD_T} y2={H - PAD_B}
            stroke="hsl(var(--muted-foreground))"
            strokeWidth={1}
            strokeDasharray="2 3"
            opacity={0.4}
          />
        ))}

        {/* Today vertical — solid + brighter so it stands out from milestones */}
        <line
          x1={built.xAt(0)} x2={built.xAt(0)}
          y1={PAD_T - 2} y2={H - PAD_B}
          stroke="hsl(var(--chart-1))"
          strokeWidth={1.5}
          opacity={0.85}
        />
        <text
          x={built.xAt(0)} y={H - 4}
          textAnchor="middle"
          className="fill-chart-1 text-[9px] font-medium"
        >today</text>

        {/* Past area + line */}
        <path d={built.fillPath} fill="hsl(var(--chart-1))" fillOpacity={0.10} stroke="none" />
        <path d={built.pastPath} stroke="hsl(var(--chart-1))" strokeWidth={1.6} fill="none" strokeLinecap="round" />

        {/* Forward dashed projections */}
        <path d={built.todayPath} stroke="hsl(var(--chart-5))" strokeWidth={1.4} strokeDasharray="4 3" fill="none" strokeLinecap="round" />
        <path d={built.trailPath} stroke="hsl(var(--chart-2))" strokeWidth={1.4} strokeDasharray="2 3" fill="none" strokeLinecap="round" />

        {/* Hover crosshair — uniform pattern shared with FillChart, the
            cockpit, the degradation curve, and the loop trend. Existing
            per-point dots still carry their own tooltips for precise reads. */}
        {hoverX != null && (
          <line
            x1={hoverX} x2={hoverX}
            y1={PAD_T} y2={H - PAD_B}
            stroke="hsl(var(--foreground))" strokeWidth={1} strokeDasharray="2 3" opacity={0.45}
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>

      {/* Today dot — overlay so it can carry its own Radix Tooltip */}
      {built.todayDot && (
        <TodayDot
          left={`${(built.todayDot.x / W) * 100}%`}
          top={`${(built.todayDot.y / H) * 100}%`}
          data={data}
        />
      )}

      {/* Past-day hover dots — invisible until hovered, reveal cumulative on that date */}
      {data.past.map((p) => {
        const xCss = `${(built.xAt(p.day_offset) / W) * 100}%`;
        const yCss = `${(built.toY(p.cum_cost) / H) * 100}%`;
        return (
          <PastDayDot
            key={p.date}
            left={xCss}
            top={yCss}
            day={p}
          />
        );
      })}

      {/* Forecast-path hover dots — every 5 days along each projection line */}
      {data.forecast.today_rate.path.filter((_, i) => (i + 1) % 5 === 0).map((p) => (
        <ForecastHover
          key={`today-${p.day_offset}`}
          left={`${(built.xAt(p.day_offset) / W) * 100}%`}
          top={`${(built.toY(p.cum_cost) / H) * 100}%`}
          point={p}
          series="today"
          colorClass="bg-chart-5"
        />
      ))}
      {data.forecast.trailing_30d.path.filter((_, i) => (i + 1) % 5 === 0).map((p) => (
        <ForecastHover
          key={`trail-${p.day_offset}`}
          left={`${(built.xAt(p.day_offset) / W) * 100}%`}
          top={`${(built.toY(p.cum_cost) / H) * 100}%`}
          point={p}
          series="trailing"
          colorClass="bg-chart-2"
        />
      ))}

      {/* Milestone hover dots — absolutely positioned over the SVG so Radix Tooltips work reliably */}
      {MILESTONE_X_OFFSETS.map((d) => {
        const m = milestoneByDays.get(d);
        if (!m) return null;
        const xPct = ((PAD_L + (d + 30) * ((W - PAD_L - PAD_R) / TOTAL_DAYS)) / W) * 100;
        const todayY = built.toY(m.today_rate_cum);
        const trailY = built.toY(m.trailing_30d_cum);
        const todayPct = (todayY / H) * 100;
        const trailPct = (trailY / H) * 100;
        return (
          <div key={d}>
            <MilestoneDot
              left={`${xPct}%`} top={`${todayPct}%`}
              colorClass="bg-chart-5"
              milestone={m}
              series="today"
            />
            <MilestoneDot
              left={`${xPct}%`} top={`${trailPct}%`}
              colorClass="bg-chart-2"
              milestone={m}
              series="trailing"
            />
          </div>
        );
      })}
    </div>
  );
}

// ─── Past-day hover dot ─────────────────────────────────────────────────────

function PastDayDot({
  left, top, day,
}: {
  left: string;
  top: string;
  day: CumulativeResponse['past'][number];
}) {
  if (day.is_today) return null;  // today gets its own larger dot
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`${day.date} · ${formatCost(day.cum_cost)} cumulative`}
          className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-chart-1/0 transition-all hover:bg-chart-1 hover:ring-2 hover:ring-chart-1/30 focus:bg-chart-1 focus:outline-none focus:ring-2"
          style={{ left, top }}
        />
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        <div className="font-medium">{day.date}</div>
        <div className="num text-muted-foreground">
          <span className="text-foreground">{formatCost(day.cum_cost)}</span> cumulative
        </div>
        {day.cost > 0 && (
          <div className="num text-muted-foreground">
            +{formatCost(day.cost)} that day
          </div>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

// ─── Forecast-path hover dot ────────────────────────────────────────────────

function ForecastHover({
  left, top, point, series, colorClass,
}: {
  left: string;
  top: string;
  point: { date: string; day_offset: number; cum_cost: number };
  series: 'today' | 'trailing';
  colorClass: string;
}) {
  const seriesLabel = series === 'today' ? "today's rate" : '30-day avg';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`+${point.day_offset}d · ${seriesLabel} · ${formatCost(point.cum_cost)}`}
          className={cn(
            'absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full opacity-0 transition-all hover:scale-150 hover:opacity-100 focus:opacity-100 focus:outline-none',
            colorClass,
          )}
          style={{ left, top }}
        />
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        <div className="font-medium">+{point.day_offset}d · {point.date}</div>
        <div className="num text-muted-foreground">
          <span className="capitalize">{seriesLabel}</span> · <span className="text-foreground">{formatCost(point.cum_cost)}</span>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

// ─── Today hover dot ────────────────────────────────────────────────────────

function TodayDot({
  left, top, data,
}: {
  left: string;
  top: string;
  data: CumulativeResponse;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`Today · ${formatCost(data.past_30d_total)} cumulative · ${formatCost(data.today_cost)} today`}
          className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-chart-1 ring-2 ring-background transition-transform hover:scale-150 focus:scale-150 focus:outline-none"
          style={{ left, top }}
        />
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        <div className="font-medium">Today · {data.today}</div>
        <div className="num text-muted-foreground">
          <span className="text-foreground">{formatCost(data.past_30d_total)}</span> cumulative · last 30d
        </div>
        <div className="num text-muted-foreground">
          {formatCost(data.today_cost)} today
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

// ─── Milestone hover dot ────────────────────────────────────────────────────

function MilestoneDot({
  left, top, colorClass, milestone, series,
}: {
  left: string;
  top: string;
  colorClass: string;
  milestone: ForecastMilestone;
  series: 'today' | 'trailing';
}) {
  const cum = series === 'today' ? milestone.today_rate_cum : milestone.trailing_30d_cum;
  const delta = series === 'today' ? milestone.today_rate_delta : milestone.trailing_30d_delta;
  const seriesLabel = series === 'today' ? "today's rate" : '30-day avg';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`${seriesLabel} at +${milestone.days} days · ${formatCost(cum)} cumulative`}
          className={cn(
            'absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-1 ring-background transition-transform hover:scale-150 focus:scale-150 focus:outline-none',
            colorClass,
          )}
          style={{ left, top }}
        />
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        <div className="font-medium">+{milestone.days} days · {milestone.date}</div>
        <div className="num text-muted-foreground">
          <span className="capitalize">{seriesLabel}</span> · <span className="text-foreground">{formatCost(cum)}</span> cumulative
        </div>
        <div className="num text-muted-foreground">
          +{formatCost(delta)} from today
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

// ─── How-it-was-computed footnote ───────────────────────────────────────────

function MethodNote({ data }: { data: CumulativeResponse }) {
  const factors = data.forecast.weekday_factors;
  const wd = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1 text-[10px] text-muted-foreground transition-colors hover:text-foreground"
        >
          <Info className="h-3 w-3" />
          how is this computed?
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" align="start" className="max-w-[340px] space-y-1.5 text-[11px]">
        <p className="font-medium">Weekday-aware linear projection</p>
        <p className="text-muted-foreground">
          The chart shows cumulative spend over the last 30 days (solid line)
          and projects 30 days forward at two rates. <b>Today's rate</b> uses
          today's daily cost. <b>30-day avg</b> uses the trailing 30-day
          calendar mean (rest days count as zero). Each forward day contributes
          rate × weekday-factor[wd]. Factors are normalized against the
          calendar mean so totals stay honest.
        </p>
        <div className="grid grid-cols-7 gap-1 pt-0.5 text-center text-[10px]">
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <div key={i} className="flex flex-col">
              <span className="text-muted-foreground">{wd[i]}</span>
              <span className="num">{(factors[String(i)] ?? 0).toFixed(2)}×</span>
            </div>
          ))}
        </div>
        <p className="pt-0.5 text-muted-foreground">
          Baseline: {data.forecast.baseline_active_days} active days of {data.forecast.baseline_days}.
          Weekdays you've never used get factor 0.
        </p>
      </TooltipContent>
    </Tooltip>
  );
}
