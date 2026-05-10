import { useMemo } from 'react';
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
  /** Stretch to fill the parent's full width. The `width` prop becomes
   *  the viewBox dimension for path geometry; the rendered SVG uses
   *  CSS width:100%. Use this when the sparkline lives inside a card
   *  that should own the available horizontal space (KPI tiles on the
   *  session detail page, hero strip, etc.). */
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
    const stepX = valid.length > 1 ? width / (valid.length - 1) : 0;

    let line = '';
    let lastX = 0;
    let lastY = 0;
    valid.forEach((v, i) => {
      const x = i * stepX;
      const y = height - ((v - min) / span) * height;
      line += i === 0 ? `M${x.toFixed(1)},${y.toFixed(1)}` : ` L${x.toFixed(1)},${y.toFixed(1)}`;
      lastX = x;
      lastY = y;
    });

    // `fillPath` is the closed area-under-curve shape used when
    // `area=true`. Renamed from `fill` to avoid the prop name collision.
    const fillPath = `${line} L${width.toFixed(1)},${height.toFixed(1)} L0,${height.toFixed(1)} Z`;
    return { line, fillPath, lastX, lastY };
  }, [values, width, height]);

  // Empty state — driven by the validity-filtered output, so an
  // all-malformed input also falls through to the placeholder rather
  // than reaching the SVG with empty path strings.
  if (!line) {
    return (
      <div
        className={cn(
          fill ? 'h-7 w-full rounded bg-muted/40' : 'h-7 w-24 rounded bg-muted/40',
          className,
        )}
        aria-label="no data"
      />
    );
  }

  return (
    <svg
      role="img"
      width={fill ? '100%' : width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn(
        'overflow-visible text-chart-1',
        fill && 'block w-full',
        className,
      )}
      preserveAspectRatio="none"
    >
      {area && (
        <path
          d={fillPath}
          fill="currentColor"
          fillOpacity={0.12}
          stroke="none"
        />
      )}
      <path d={line} stroke="currentColor" strokeWidth={1.5} fill="none" strokeLinecap="round" />
      {showLastDot && (
        <circle cx={lastX} cy={lastY} r={2.4} fill="currentColor" />
      )}
    </svg>
  );
}
