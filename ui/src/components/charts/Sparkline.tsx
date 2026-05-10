import { useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

type Props = {
  values: number[];
  width?: number;
  height?: number;
  className?: string;
  /** Show a dot on the last point. */
  showLastDot?: boolean;
  /** Render as area (filled under curve) instead of just line. */
  area?: boolean;
  /** Stretch to fill the parent's full width. The path geometry is
   *  recomputed to match the measured container width via
   *  ResizeObserver, so the curve isn't stretched non-uniformly by an
   *  SVG viewBox transform. Use this when the sparkline lives inside a
   *  card that should own the available horizontal space (KPI tiles on
   *  the session detail page, hero strip, etc.). */
  fill?: boolean;
};

/**
 * Inline-SVG sparkline. ~10 lines of geometry. No deps. Uses currentColor so
 * theming follows the parent. Default is `text-chart-1` (the blue accent in
 * dark mode) — the Today surface convention. Callers override via className
 * when a per-metric tint is intentional (e.g. red for an error trend), but
 * the default is one consistent colour across the dashboard.
 */
export function Sparkline({
  values,
  width = 96,
  height = 28,
  className,
  showLastDot = true,
  area = true,
  fill = false,
}: Props) {
  // ResizeObserver measures the actual rendered width when `fill=true`
  // so the path geometry is computed for that exact width — not a
  // 96-wide viewBox that gets stretched by `preserveAspectRatio=none`.
  // Stretching causes the curve to look horizontally elongated and
  // makes the area-fill rectangle extend past the line's last point
  // when there are fewer data points than the viewBox would imply
  // proportionally. Hook is always called (rules-of-hooks); the
  // measured value is only consulted when `fill=true`.
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [measuredW, setMeasuredW] = useState<number>(0);
  useEffect(() => {
    if (!fill) return;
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
  }, [fill]);
  const w = fill && measuredW > 0 ? measuredW : width;

  const { line, fillPath, lastX, lastY } = useMemo(() => {
    // Defensive: drop non-finite entries (undefined / NaN / Infinity).
    // SSE updates and stale-data states can momentarily land here, and
    // the d3-style `Math.max(...[NaN])` produces NaN coords that
    // serialise into the SVG path attribute as "NaN" / "undefined" —
    // the browser flags the path as invalid (`<path d="undefined">`).
    const valid = (values ?? []).filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (valid.length === 0) return { line: '', fillPath: '', lastX: 0, lastY: 0 };
    const max = Math.max(...valid, 1);
    const min = Math.min(...valid, 0);
    const span = max - min || 1;
    const stepX = valid.length > 1 ? w / (valid.length - 1) : 0;

    let line = '';
    let lastX = 0;
    let lastY = 0;
    valid.forEach((v, i) => {
      const x = valid.length > 1 ? i * stepX : w / 2;
      const y = height - ((v - min) / span) * height;
      line += i === 0 ? `M${x.toFixed(1)},${y.toFixed(1)}` : ` L${x.toFixed(1)},${y.toFixed(1)}`;
      lastX = x;
      lastY = y;
    });

    // Area-under-curve closes at the LAST POINT's x, then drops to the
    // baseline, then back to the start. Earlier the path went all the
    // way to (width, height), which produced a "shelf" extending past
    // the line whenever the data ended before the right edge — visible
    // as a stretched-looking rectangle to the right of the dot.
    const fillPath = `${line} L${lastX.toFixed(1)},${height.toFixed(1)} L0,${height.toFixed(1)} Z`;
    return { line, fillPath, lastX, lastY };
  }, [values, w, height]);

  // Empty state — driven by the validity-filtered output, so an
  // all-malformed input also falls through to the placeholder rather
  // than reaching the SVG with empty path strings.
  if (!line) {
    return (
      <div
        ref={wrapRef}
        className={cn(
          fill ? 'h-7 w-full rounded bg-muted/40' : 'h-7 w-24 rounded bg-muted/40',
          className,
        )}
        aria-label="no data"
      />
    );
  }

  const svg = (
    <svg
      role="img"
      width={fill ? '100%' : w}
      height={height}
      viewBox={`0 0 ${w} ${height}`}
      className={cn(
        'overflow-visible text-chart-1',
        fill && 'block w-full',
        className,
      )}
    >
      {area && (
        <path
          d={fillPath}
          fill="currentColor"
          fillOpacity={0.12}
          stroke="none"
        />
      )}
      <path d={line} stroke="currentColor" strokeWidth={1.5} fill="none" strokeLinecap="round" strokeLinejoin="round" />
      {showLastDot && (
        <circle cx={lastX} cy={lastY} r={2.4} fill="currentColor" />
      )}
    </svg>
  );

  // Wrapper carries the ResizeObserver target. When fill=false the
  // wrapper is just an inline-block passthrough (no extra layout cost).
  return fill ? (
    <div ref={wrapRef} className={cn('block w-full', className?.includes('h-') ? className : undefined)}>
      {svg}
    </div>
  ) : (
    <div ref={wrapRef} className="inline-block">
      {svg}
    </div>
  );
}
