import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

export type LiveCostPoint = { ts: string; cost_usd: number };

type Props = {
  points: LiveCostPoint[];
  width?: number;
  height?: number;
  className?: string;
  /** Show value labels around the line:
   *    top-left  = peak value (when distinct from current)
   *    top-right = current (latest) value
   *    bot-left  = start time (HH:MM)
   *    bot-right = elapsed (e.g. "9h ago")
   *  Off by default so the bare sparkline still works as a small inline glyph. */
  axes?: boolean;
  /** Stretch to fill the container's width (measured via ResizeObserver).
   *  When set, the `width` prop becomes the *fallback* used before the
   *  first measure. */
  responsive?: boolean;
  /** Override the "now" label value. Used when the displayed total must
   *  reconcile to a different source than the curve's last point — e.g. on
   *  the hero strip where the cost figure is authoritative
   *  (`session_token_deltas` SQL aggregate) while the curve uses live JSONL
   *  data for shape. Pass `undefined` to use the curve's last point. */
  currentValue?: number;
};

/**
 * Cumulative cost-over-time within a live session, rendered in the same
 * lightweight aesthetic as `<Sparkline>`: straight line segments, flat
 * `currentColor` area at 12% opacity, static last-point dot. Caller picks
 * the colour by wrapping in `text-chart-1` (the Today surface convention
 * for cost) — `currentColor` inherits.
 *
 * The optional `axes` block surrounds the line with peak/now and
 * start/elapsed metadata as small HTML labels above and below the SVG, so
 * the chart geometry stays uncluttered while the functional context
 * (where's the peak? how long has this been running?) is still visible.
 */
export function LiveCostLine({
  points,
  width = 160,
  height = 44,
  className,
  axes = false,
  responsive = false,
  currentValue,
}: Props) {
  // Container measurement for responsive mode. The hook is always called
  // (rules-of-hooks); the measured value is only consulted when
  // `responsive=true`. ResizeObserver fires when the parent flex column
  // shifts (e.g. sidebar collapse, viewport resize).
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [measuredW, setMeasuredW] = useState<number>(0);
  useEffect(() => {
    if (!responsive) return;
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        const w = Math.floor(e.contentRect.width);
        if (w > 0) setMeasuredW(w);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [responsive]);
  const w = responsive && measuredW > 0 ? measuredW : width;

  const { linePath, areaPath, lastX, lastY, latest, peak, startTs, endTs } = useMemo(() => {
    // Defensive: drop any malformed entries (cost_usd undefined / NaN /
    // negative — naive path math produces NaN coords for those, and SVG
    // serialises NaN as the literal string "NaN", tripping the path
    // parser. Mid-update churn from SSE poll can momentarily land here.
    const valid = (points ?? []).filter(
      (p) => p && typeof p.cost_usd === 'number' && Number.isFinite(p.cost_usd),
    );
    if (valid.length === 0) {
      return {
        linePath: '', areaPath: '', lastX: 0, lastY: height, latest: 0,
        peak: 0, startTs: '', endTs: '',
      };
    }
    const costs = valid.map((p) => p.cost_usd);
    const maxCost = Math.max(...costs);
    const minCost = Math.min(...costs);
    const span = maxCost - minCost || maxCost || 1;
    const stepX = valid.length > 1 ? w / (valid.length - 1) : 0;

    let line = '';
    let lastX = 0;
    let lastY = 0;
    valid.forEach((p, i) => {
      const x = valid.length > 1 ? i * stepX : w / 2;
      const y = height - ((p.cost_usd - minCost) / span) * height;
      line += i === 0 ? `M${x.toFixed(1)},${y.toFixed(1)}` : ` L${x.toFixed(1)},${y.toFixed(1)}`;
      lastX = x;
      lastY = y;
    });

    const areaPath = `${line} L${w.toFixed(1)},${height.toFixed(1)} L0,${height.toFixed(1)} Z`;
    const last = valid[valid.length - 1];

    return {
      linePath: line,
      areaPath,
      lastX,
      lastY,
      latest: last.cost_usd,
      peak: maxCost,
      startTs: valid[0].ts,
      endTs: last.ts,
    };
  }, [points, w, height]);

  // Empty state — driven by the same validity filter the geometry uses.
  if (!linePath) {
    return (
      <div
        ref={wrapRef}
        className={cn('text-[10px] italic text-muted-foreground', responsive && 'w-full', className)}
        style={responsive ? { height } : { width, height }}
      >
        warming up…
      </div>
    );
  }

  const displayLatest = currentValue ?? latest;
  const peakIsCurrent = Math.abs(peak - displayLatest) < 0.005;
  const elapsed = startTs && endTs ? humanizeElapsed(startTs, endTs) : '';
  const startClock = startTs ? clockHHMM(startTs) : '';

  const svg = (
    <svg
      viewBox={`0 0 ${w} ${height}`}
      width={responsive ? '100%' : w}
      height={height}
      className="overflow-visible text-chart-1"
      preserveAspectRatio="none"
      role="img"
      aria-label={`live cost sparkline · current $${latest.toFixed(4)}, peak $${peak.toFixed(4)}`}
    >
      <path d={areaPath} fill="currentColor" fillOpacity={0.12} stroke="none" />
      <path
        d={linePath}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={lastX} cy={lastY} r={2.4} fill="currentColor" />
    </svg>
  );

  if (!axes) {
    return (
      <div
        ref={wrapRef}
        className={cn(responsive ? 'w-full' : 'inline-block', className)}
      >
        {svg}
      </div>
    );
  }

  return (
    <div
      ref={wrapRef}
      className={cn('flex flex-col', responsive && 'w-full', className)}
      style={responsive ? undefined : { width: w }}
    >
      <div className="num flex items-baseline justify-between gap-2 text-[10px] text-muted-foreground">
        <span className="truncate">
          {!peakIsCurrent && <>peak <span className="text-foreground/80">{fmtMoney(peak)}</span></>}
        </span>
        <span className="truncate">
          <span className="text-foreground/80">{fmtMoney(displayLatest)}</span>
          <span className="ml-1 text-muted-foreground">now</span>
        </span>
      </div>
      {svg}
      <div className="num flex items-baseline justify-between gap-2 text-[10px] text-muted-foreground">
        <span className="truncate">{startClock}</span>
        <span className="truncate">{elapsed}</span>
      </div>
    </div>
  );
}

function fmtMoney(n: number): string {
  // Keep cents only when the value is small enough that the decimals
  // matter to the eye — otherwise round so the micro-label fits.
  if (n < 10) return `$ ${n.toFixed(2)}`;
  if (n < 1000) return `$ ${n.toFixed(0)}`;
  return `$ ${Math.round(n).toLocaleString()}`;
}

function clockHHMM(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch {
    return '';
  }
}

function humanizeElapsed(startIso: string, endIso: string): string {
  try {
    const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
    if (ms < 0) return '';
    const s = ms / 1000;
    if (s < 60)   return `${Math.round(s)} s`;
    if (s < 3600) return `${Math.round(s / 60)} min`;
    if (s < 86400) return `${(s / 3600).toFixed(1)} h`;
    return `${(s / 86400).toFixed(1)} d`;
  } catch {
    return '';
  }
}
