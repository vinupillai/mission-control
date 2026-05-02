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
};

/**
 * Inline-SVG sparkline. ~10 lines of geometry. No deps. Uses currentColor so
 * theming follows the parent (text-primary / text-muted-foreground / etc.).
 */
export function Sparkline({
  values,
  width = 96,
  height = 28,
  className,
  showLastDot = true,
  area = true,
}: Props) {
  const { line, fill, lastX, lastY } = useMemo(() => {
    if (values.length === 0) return { line: '', fill: '', lastX: 0, lastY: 0 };
    const max = Math.max(...values, 1);
    const min = Math.min(...values, 0);
    const span = max - min || 1;
    const stepX = values.length > 1 ? width / (values.length - 1) : 0;

    let line = '';
    let lastX = 0;
    let lastY = 0;
    values.forEach((v, i) => {
      const x = i * stepX;
      const y = height - ((v - min) / span) * height;
      line += i === 0 ? `M${x.toFixed(1)},${y.toFixed(1)}` : ` L${x.toFixed(1)},${y.toFixed(1)}`;
      lastX = x;
      lastY = y;
    });

    const fill = `${line} L${width.toFixed(1)},${height.toFixed(1)} L0,${height.toFixed(1)} Z`;
    return { line, fill, lastX, lastY };
  }, [values, width, height]);

  if (values.length === 0) {
    return (
      <div
        className={cn(
          'h-7 w-24 rounded bg-muted/40',
          className,
        )}
        aria-label="no data"
      />
    );
  }

  return (
    <svg
      role="img"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn('overflow-visible text-primary', className)}
      preserveAspectRatio="none"
    >
      {area && (
        <path
          d={fill}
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
