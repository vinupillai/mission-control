import { useMemo, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { formatCost, formatTokens, formatPercent, formatCount } from '@/lib/format';
import type { ContextHealth } from '@/lib/api';
import { Takeaway } from '../charter/Takeaway';
import { Swatch, shortDate } from './shared';

/** Three flowing streams (cache-read / cache-create / fresh) stacked with a
 *  silhouette baseline (centred). Cubic-bezier smoothing between days so it
 *  reads like a river. Hover any vertical strip to see that day's breakdown. */
export function CompositionStream({ data }: { data: ContextHealth }) {
  const days = data.daily;
  if (days.length === 0) {
    return (
      <Card className="flex h-full flex-col">
        <CardHeader>
          <CardTitle className="text-sm">Daily input · leak patches</CardTitle>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">No activity in this range.</CardContent>
      </Card>
    );
  }
  const leakDays = days.filter((d) => d.leak_usd > 0.01).length;
  const worstDay = [...days].sort((a, b) => b.leak_usd - a.leak_usd)[0];

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <CardTitle className="text-sm">Daily input · leak patches</CardTitle>
            <CardDescription className="text-xs">
              Calm chart-2 ribbon = total billable per day · orange patches mark days that leaked, sized by leak $
            </CardDescription>
          </div>
          <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
            <span className="num text-xl sm:text-2xl font-semibold tracking-tight">
              {formatCount(leakDays)}
            </span>
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              leak day{leakDays === 1 ? '' : 's'}
            </span>
          </span>
        </div>
      </CardHeader>
      <CardContent>
        <LeakStream days={days} />
        {worstDay && worstDay.leak_usd > 0.01 ? (
          <Takeaway>
            Worst day: <span className="num">{worstDay.date}</span> leaked{' '}
            <span className="num">{formatCost(worstDay.leak_usd)}</span> on{' '}
            <span className="num">{formatPercent(worstDay.fresh_share)}</span> fresh share — hover the patch above to see the breakdown.
          </Takeaway>
        ) : leakDays === 0 ? (
          <Takeaway>
            Clean ribbon — every day's billable input was almost entirely served from cache.
          </Takeaway>
        ) : null}
      </CardContent>
    </Card>
  );
}

const SG_W = 880;
const SG_H = 240;
const SG_PAD_L = 48;
const SG_PAD_R = 16;
const SG_PAD_T = 24;
const SG_PAD_B = 36;

/** Single-ribbon leak visualizer.
 *  Background: smoothed area = total billable per day (chart-2/0.18 fill).
 *  Foreground: chart-5 circles plotted on the ribbon at each day where
 *  leak > $0.01, sized by sqrt(leak / maxLeak). Quiet days = clean ribbon;
 *  leaky days literally show as patches on the stream. */
function LeakStream({ days }: { days: ContextHealth['daily'] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const built = useMemo(() => {
    const innerW = SG_W - SG_PAD_L - SG_PAD_R;
    const innerH = SG_H - SG_PAD_T - SG_PAD_B;
    const stepX = days.length > 1 ? innerW / (days.length - 1) : 0;
    const xAt = (i: number) => SG_PAD_L + i * stepX;

    const maxBillable = Math.max(...days.map((d) => d.billable_tokens), 1);
    const yAt = (v: number) =>
      SG_PAD_T + (1 - v / maxBillable) * innerH * 0.78 + innerH * 0.05;

    type Pt = { x: number; y: number };
    const top: Pt[] = days.map((d, i) => ({ x: xAt(i), y: yAt(d.billable_tokens) }));
    const baseline = SG_PAD_T + innerH;

    const smooth = (pts: Pt[], reverse = false): string => {
      const arr = reverse ? [...pts].reverse() : pts;
      if (arr.length === 0) return '';
      let path = `${reverse ? 'L' : 'M'}${arr[0].x.toFixed(1)},${arr[0].y.toFixed(1)}`;
      for (let i = 0; i < arr.length - 1; i++) {
        const a = arr[i], b = arr[i + 1];
        const cx = (a.x + b.x) / 2;
        path += ` C${cx.toFixed(1)},${a.y.toFixed(1)} ${cx.toFixed(1)},${b.y.toFixed(1)} ${b.x.toFixed(1)},${b.y.toFixed(1)}`;
      }
      return path;
    };

    const linePath = smooth(top);
    const lastX = top[top.length - 1]?.x ?? SG_PAD_L;
    const firstX = top[0]?.x ?? SG_PAD_L;
    const areaPath = `${linePath} L${lastX.toFixed(1)},${baseline} L${firstX.toFixed(1)},${baseline} Z`;

    const maxLeak = Math.max(...days.map((d) => d.leak_usd), 0.01);
    const patches = days
      .map((d, i) => ({
        idx: i,
        x: xAt(i),
        y: yAt(d.billable_tokens),
        r: 4 + Math.sqrt(d.leak_usd / maxLeak) * 14,
        day: d,
      }))
      .filter((p) => p.day.leak_usd > 0.01);

    const dayDots = days.map((d, i) => ({
      idx: i,
      x: xAt(i),
      y: yAt(d.billable_tokens),
      day: d,
    }));

    return { linePath, areaPath, top, xAt, yAt, baseline, maxBillable, patches, dayDots };
  }, [days]);

  const stride = Math.max(1, Math.ceil(days.length / 7));
  const yTicks = [
    { v: 0, label: '0' },
    { v: built.maxBillable / 2, label: formatTokens(built.maxBillable / 2) },
    { v: built.maxBillable,     label: formatTokens(built.maxBillable) },
  ];

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${SG_W} ${SG_H}`}
        preserveAspectRatio="none"
        className="h-60 w-full overflow-visible"
        role="img"
        aria-label="Daily billable input ribbon with leak patches"
      >
        <line x1={SG_PAD_L} x2={SG_PAD_L} y1={SG_PAD_T} y2={SG_PAD_T + (SG_H - SG_PAD_T - SG_PAD_B)} stroke="hsl(var(--border))" strokeWidth={1} />
        {yTicks.map((t) => (
          <g key={t.label}>
            <line
              x1={SG_PAD_L} x2={SG_W - SG_PAD_R}
              y1={built.yAt(t.v)} y2={built.yAt(t.v)}
              stroke="hsl(var(--border))" strokeWidth={1} strokeDasharray="2 4" opacity={0.35}
            />
            <text x={SG_PAD_L - 6} y={built.yAt(t.v) + 3} textAnchor="end" className="fill-muted-foreground num text-[9px]">
              {t.label}
            </text>
          </g>
        ))}

        <line x1={SG_PAD_L} x2={SG_W - SG_PAD_R} y1={built.baseline} y2={built.baseline} stroke="hsl(var(--border))" strokeWidth={1} />

        <path d={built.areaPath} fill="hsl(var(--chart-2))" fillOpacity={0.18} />
        <path d={built.linePath} stroke="hsl(var(--chart-2))" strokeWidth={1.6} fill="none" strokeLinecap="round" />

        {hoveredIdx != null && (
          <>
            <line
              x1={built.xAt(hoveredIdx)} x2={built.xAt(hoveredIdx)}
              y1={SG_PAD_T} y2={built.baseline}
              stroke="hsl(var(--foreground))"
              strokeWidth={1}
              strokeDasharray="2 3"
              opacity={0.4}
            />
            <circle
              cx={built.dayDots[hoveredIdx].x}
              cy={built.dayDots[hoveredIdx].y}
              r={5}
              fill="hsl(var(--background))"
              stroke="hsl(var(--chart-2))"
              strokeWidth={1.8}
            />
          </>
        )}

        {days.map((d, i) => (i % stride === 0 || i === days.length - 1) && (
          <g key={d.date}>
            <line
              x1={built.xAt(i)} x2={built.xAt(i)}
              y1={built.baseline} y2={built.baseline + 3}
              stroke="hsl(var(--border))"
            />
            <text
              x={built.xAt(i)}
              y={built.baseline + 14}
              textAnchor="middle"
              className={cn(
                'fill-muted-foreground num text-[9px]',
                d.is_today && 'fill-chart-1 font-medium',
              )}
            >
              {shortDate(d.date)}
            </text>
          </g>
        ))}

        <text x={SG_PAD_L} y={SG_PAD_T - 8} className="fill-muted-foreground text-[9px]">
          billable tokens / day
        </text>
      </svg>

      <div
        className="absolute inset-0 flex"
        style={{ paddingLeft: `${(SG_PAD_L / SG_W) * 100}%`, paddingRight: `${(SG_PAD_R / SG_W) * 100}%`, paddingBottom: `${(SG_PAD_B / SG_H) * 100}%`, paddingTop: `${(SG_PAD_T / SG_H) * 100}%`, cursor: 'crosshair' }}
        onMouseLeave={() => setHoveredIdx(null)}
      >
        {days.map((d, i) => (
          <DayHitStrip
            key={d.date}
            day={d}
            onEnter={() => setHoveredIdx(i)}
          />
        ))}
      </div>

      {built.patches.map((p) => (
        <LeakPatch
          key={p.idx}
          left={`${(p.x / SG_W) * 100}%`}
          top={`${(p.y / SG_H) * 100}%`}
          sizePx={p.r * 2}
          day={p.day}
          isHovered={hoveredIdx === p.idx}
          onEnter={() => setHoveredIdx(p.idx)}
          onLeave={() => setHoveredIdx(null)}
        />
      ))}

      <div className="mt-2 flex flex-wrap items-center justify-end gap-x-4 gap-y-1 text-[10px] text-muted-foreground">
        <Swatch colorClass="bg-chart-2/40" label="daily billable" />
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-2.5 w-2.5 rounded-full bg-chart-5/80 ring-2 ring-chart-5/20" />
          <span>leak patch · sized by leak $</span>
        </span>
      </div>
    </div>
  );
}

function DayHitStrip({ day, onEnter }: { day: ContextHealth['daily'][number]; onEnter: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onMouseEnter={onEnter}
          onFocus={onEnter}
          className="h-full flex-1 cursor-crosshair focus:outline-none"
          aria-label={`${day.date} composition`}
        />
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        <div className="font-medium">{day.date}{day.is_today ? ' · today' : ''}</div>
        <div className="num text-muted-foreground">
          {formatTokens(day.billable_tokens)} billable · {formatPercent(day.fresh_share)} fresh
        </div>
        <div className="num text-muted-foreground">
          read {formatTokens(day.cache_read_tokens)} · create {formatTokens(day.cache_create_tokens)} · fresh {formatTokens(day.input_tokens)}
        </div>
        <div className={cn('num', day.leak_usd > 0.01 ? 'text-chart-5' : 'text-chart-2')}>
          {day.leak_usd > 0.01 ? `leak ${formatCost(day.leak_usd)}` : 'no leak'}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function LeakPatch({
  left, top, sizePx, day, isHovered, onEnter, onLeave,
}: {
  left: string;
  top: string;
  sizePx: number;
  day: ContextHealth['daily'][number];
  isHovered: boolean;
  onEnter: () => void;
  onLeave: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onMouseEnter={onEnter}
          onMouseLeave={onLeave}
          onFocus={onEnter}
          onBlur={onLeave}
          aria-label={`${day.date} leak ${formatCost(day.leak_usd)}`}
          className={cn(
            'absolute -translate-x-1/2 -translate-y-1/2 rounded-full bg-chart-5 ring-2 ring-chart-5/25 transition-transform focus:outline-none',
            isHovered ? 'scale-125 ring-chart-5/50' : 'scale-100',
          )}
          style={{ left, top, width: sizePx, height: sizePx, opacity: 0.85 }}
        />
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        <div className="font-medium">{day.date}{day.is_today ? ' · today' : ''}</div>
        <div className="num text-chart-5 font-medium">leak {formatCost(day.leak_usd)}</div>
        <div className="num text-muted-foreground">
          fresh {formatTokens(day.input_tokens)} · {formatPercent(day.fresh_share)} of billable
        </div>
        <div className="num text-muted-foreground">
          read {formatTokens(day.cache_read_tokens)} · create {formatTokens(day.cache_create_tokens)}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}
