import { useEffect, useMemo, useRef, useState } from 'react';
import { area as d3Area, curveCatmullRom, line as d3Line } from 'd3-shape';
import { scaleLinear } from 'd3-scale';
import { motion } from 'framer-motion';
import { cn } from '@/lib/utils';

export type LiveCostPoint = { ts: string; cost_usd: number };

type Props = {
  points: LiveCostPoint[];
  width?: number;
  height?: number;
  className?: string;
  /** Stable id for the per-instance SVG gradient — required when multiple
   *  copies render in the same DOM, which is the live-session list case. */
  gradientId: string;
  /** Show value labels around the line:
   *    top-left  = peak value
   *    top-right = current (latest) value
   *    bot-left  = start time (HH:MM)
   *    bot-right = elapsed (e.g. "9h ago")
   *  Off by default so the bare sparkline still works as a small inline glyph. */
  axes?: boolean;
  /** Stretch to fill the container's width (measured via ResizeObserver).
   *  When set, the `width` prop becomes the *fallback* used before the
   *  first measure. Use this when the sparkline lives in a flex column
   *  that should own the available space, e.g. the hero strip's right
   *  30%. */
  responsive?: boolean;
  /** Override the "now" label value (top-right when axes=true). Used when
   *  the displayed total must reconcile to a different source than the
   *  curve's last point — e.g. on the hero strip where the cost figure is
   *  authoritative (`session_token_deltas` SQL aggregate) while the curve
   *  uses live JSONL data for shape. Pass `undefined` to use the curve's
   *  computed last point. */
  currentValue?: number;
};

/**
 * Cumulative cost-over-time within a live session, rendered with d3-shape's
 * Catmull-Rom curve interpolation for a continuous, animated feel that
 * matches the "this is happening right now" intent. Theming follows the
 * dashboard's `--chart-1` token so the line picks up dark/light mode and
 * any palette swap automatically.
 *
 * Visual stack:
 *   • Gradient-filled area under the curve (chart-1 → transparent).
 *   • Curve-interpolated line on top (Catmull-Rom α=0.5 — smooth without
 *     overshooting on bursty data).
 *   • Pulsing dot on the latest point — telegraphs "still active".
 *
 * Animation: when `points` updates (poll cadence), Framer Motion tweens
 * the SVG path between the old and new shape. No abrupt jumps.
 */
export function LiveCostLine({
  points,
  width = 160,
  height = 44,
  className,
  gradientId,
  axes = false,
  responsive = false,
  currentValue,
}: Props) {
  // Container measurement for responsive mode. The hook is always called
  // (rules-of-hooks); the measured value is only consulted when
  // `responsive=true`. ResizeObserver fires when the parent flex column
  // shifts (e.g. sidebar collapse, viewport resize), keeping the curve
  // stretched edge-to-edge without ever reflowing the SVG markup.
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

  const { linePath, areaPath, lastX, lastY, latest, peak, peakX, peakY, startTs, endTs } = useMemo(() => {
    // Defensive: drop any malformed entries (cost_usd undefined / NaN /
    // negative — the d3 scale.linear produces NaN coords for those, and
    // SVG attrs serialise NaN as the literal string "undefined" or
    // "NaN", tripping the browser's path-parser. Mid-update churn from
    // SSE poll can momentarily land here.
    const valid = (points ?? []).filter(
      (p) => p && typeof p.cost_usd === 'number' && Number.isFinite(p.cost_usd),
    );
    if (valid.length === 0) {
      return {
        linePath: '', areaPath: '', lastX: 0, lastY: height, latest: 0,
        peak: 0, peakX: 0, peakY: 0, startTs: '', endTs: '',
      };
    }
    if (valid.length === 1) {
      const x = w / 2;
      const y = height / 2;
      return {
        linePath: `M${x},${y} L${x + 0.01},${y}`,
        areaPath: `M0,${height} L${w},${height} Z`,
        lastX: x, lastY: y, latest: valid[0].cost_usd,
        peak: valid[0].cost_usd, peakX: x, peakY: y,
        startTs: valid[0].ts, endTs: valid[0].ts,
      };
    }
    const maxCost = Math.max(...valid.map((p) => p.cost_usd));
    const minCost = Math.min(...valid.map((p) => p.cost_usd));
    const span = maxCost - minCost || maxCost || 1;
    const x = scaleLinear().domain([0, valid.length - 1]).range([0, w]);
    const y = scaleLinear()
      .domain([Math.max(0, minCost - span * 0.05), maxCost + span * 0.05])
      .range([height, 0]);

    const line = d3Line<LiveCostPoint>()
      .x((_, i) => x(i))
      .y((d) => y(d.cost_usd))
      .curve(curveCatmullRom.alpha(0.5));
    const area = d3Area<LiveCostPoint>()
      .x((_, i) => x(i))
      .y0(height)
      .y1((d) => y(d.cost_usd))
      .curve(curveCatmullRom.alpha(0.5));

    const last = valid[valid.length - 1];
    let peakIdx = 0;
    for (let i = 1; i < valid.length; i++) {
      if (valid[i].cost_usd > valid[peakIdx].cost_usd) peakIdx = i;
    }
    return {
      linePath: line(valid) ?? '',
      areaPath: area(valid) ?? '',
      lastX: x(valid.length - 1),
      lastY: y(last.cost_usd),
      latest: last.cost_usd,
      peak: valid[peakIdx].cost_usd,
      peakX: x(peakIdx),
      peakY: y(valid[peakIdx].cost_usd),
      startTs: valid[0].ts,
      endTs: last.ts,
    };
  }, [points, w, height]);

  // Empty state — driven by the same validity filter the geometry uses,
  // so any all-malformed input also falls through to "warming up…"
  // rather than reaching the SVG with empty path strings.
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

  // The displayed "now" value uses the explicit override if the caller
  // passed one (so the sparkline label can reconcile to an authoritative
  // total computed elsewhere). Falls back to the curve's last point.
  const displayLatest = currentValue ?? latest;
  // Peak comparison uses the displayed-now so the "peak" label hides
  // correctly when the override happens to equal the peak.
  const peakIsCurrent = Math.abs(peak - displayLatest) < 0.005;
  const elapsed = startTs && endTs ? humanizeElapsed(startTs, endTs) : '';
  const startClock = startTs ? clockHHMM(startTs) : '';

  // The SVG itself stays exactly as before — animated curve + pulsing
  // "now" dot. Axes (when enabled) sit OUTSIDE the SVG as small HTML
  // labels above and below, so they don't obscure the line and the
  // SVG's viewBox math is unchanged.
  const svg = (
    <svg
      viewBox={`0 0 ${w} ${height}`}
      width={responsive ? '100%' : w}
      height={height}
      className="overflow-visible"
      role="img"
      aria-label={`live cost sparkline · current $${latest.toFixed(4)}, peak $${peak.toFixed(4)}`}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%"   stopColor="hsl(var(--chart-1))" stopOpacity="0.35" />
          <stop offset="100%" stopColor="hsl(var(--chart-1))" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Optional peak reference line — dashed, dimmed, anchors the
          eye to where the highest value sits. Only render when the
          peak isn't the same as the current (otherwise the dashed
          line sits right under the now-dot, which is noise). */}
      {axes && !peakIsCurrent && (
        <line
          x1={0}
          x2={w}
          y1={peakY}
          y2={peakY}
          stroke="hsl(var(--chart-1))"
          strokeWidth={0.6}
          strokeDasharray="2 3"
          opacity={0.35}
        />
      )}

      <motion.path
        d={areaPath}
        fill={`url(#${gradientId})`}
        animate={{ d: areaPath, opacity: 1 }}
        transition={{ duration: 0.5, ease: 'easeOut' }}
        initial={{ opacity: 0 }}
      />
      <motion.path
        d={linePath}
        fill="none"
        stroke="hsl(var(--chart-1))"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        animate={{ d: linePath }}
        transition={{ duration: 0.5, ease: 'easeOut' }}
      />

      {/* "Now" marker — solid dot beneath, pulse halo above */}
      <circle cx={lastX} cy={lastY} r={2.2} fill="hsl(var(--chart-1))" />
      <motion.circle
        cx={lastX}
        cy={lastY}
        r={2.2}
        fill="hsl(var(--chart-1))"
        animate={{ r: [2.2, 7, 2.2], opacity: [0.65, 0, 0.65] }}
        transition={{ duration: 1.8, repeat: Infinity, ease: 'easeOut' }}
      />

      {/* Peak marker — small ring, only when distinct from current */}
      {axes && !peakIsCurrent && (
        <circle
          cx={peakX}
          cy={peakY}
          r={2}
          fill="none"
          stroke="hsl(var(--chart-1))"
          strokeWidth={1.2}
          opacity={0.7}
        />
      )}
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
  // matter to the eye — otherwise round to the nearest dollar so the
  // micro-label fits in the strip.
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
