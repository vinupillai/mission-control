import { useMemo } from 'react';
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
export function LiveCostLine({ points, width = 160, height = 44, className, gradientId }: Props) {
  const { linePath, areaPath, lastX, lastY, latest } = useMemo(() => {
    if (!points || points.length === 0) {
      return { linePath: '', areaPath: '', lastX: 0, lastY: height, latest: 0 };
    }
    if (points.length === 1) {
      // One-point edge case: anchor a tiny dot at the centre rather than
      // crashing the line generator (which needs ≥ 2 samples).
      const x = width / 2;
      const y = height / 2;
      return {
        linePath: `M${x},${y} L${x + 0.01},${y}`,
        areaPath: `M0,${height} L${width},${height} Z`,
        lastX: x,
        lastY: y,
        latest: points[0].cost_usd,
      };
    }
    const maxCost = Math.max(...points.map((p) => p.cost_usd));
    const minCost = Math.min(...points.map((p) => p.cost_usd));
    const span = maxCost - minCost || maxCost || 1;
    const x = scaleLinear().domain([0, points.length - 1]).range([0, width]);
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

    const last = points[points.length - 1];
    return {
      linePath: line(points) ?? '',
      areaPath: area(points) ?? '',
      lastX: x(points.length - 1),
      lastY: y(last.cost_usd),
      latest: last.cost_usd,
    };
  }, [points, width, height]);

  if (!points || points.length === 0) {
    return (
      <div
        className={cn('text-[10px] italic text-muted-foreground', className)}
        style={{ width, height }}
      >
        warming up…
      </div>
    );
  }

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      className={cn('overflow-visible', className)}
      role="img"
      aria-label={`live cost sparkline · current $${latest.toFixed(4)}`}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%"   stopColor="hsl(var(--chart-1))" stopOpacity="0.35" />
          <stop offset="100%" stopColor="hsl(var(--chart-1))" stopOpacity="0" />
        </linearGradient>
      </defs>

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
    </svg>
  );
}
