import { useMemo, useState } from 'react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export type DonutSlice = {
  label: string;
  value: number;
  /** Tailwind text-* class — sets `currentColor` for the slice path. */
  colorClass: string;
  tooltip?: React.ReactNode;
};

type Props = {
  slices: DonutSlice[];
  size?: number;
  /** 0..1; ratio of inner to outer radius. */
  thickness?: number;
  /** Big text in the centre (typically the total). */
  centerLabel?: string;
  centerSub?: string;
  /** Hover tooltip for the centre / hole area. */
  centerTooltip?: React.ReactNode;
  className?: string;
};

/** Pure-SVG donut. Per-slice tooltips use a hover-tracked overlay (Radix's
 *  asChild on SVG paths is unreliable). Center area uses Radix tooltip
 *  since it's wrapping an HTML div. */
export function Donut({
  slices, size = 140, thickness = 0.32, centerLabel, centerSub, centerTooltip, className,
}: Props) {
  const segments = useMemo(() => buildSegments(slices, size, thickness), [slices, size, thickness]);
  const [hovered, setHovered] = useState<number | null>(null);

  if (segments.empty) {
    return (
      <div
        className={cn('flex items-center justify-center text-xs text-muted-foreground', className)}
        style={{ width: size, height: size }}
      >
        no data
      </div>
    );
  }

  const hoveredSlice = hovered != null ? segments.paths[hovered] : null;

  return (
    <TooltipProvider delayDuration={80}>
      <div className={cn('relative inline-block', className)} style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          {segments.paths.map((p, i) => (
            <path
              key={i}
              d={p.d}
              className={cn(
                p.slice.colorClass,
                'transition-opacity',
                hovered != null && hovered !== i ? 'opacity-50' : 'opacity-100',
                'cursor-default',
              )}
              fill="currentColor"
              onMouseEnter={() => setHovered(i)}
              onMouseLeave={() => setHovered((h) => (h === i ? null : h))}
            />
          ))}
        </svg>

        {/* Per-slice tooltip — rendered as a positioned overlay above the
            donut, content swaps with hovered index. */}
        {hoveredSlice && (
          <div
            className="absolute left-1/2 -top-2 z-50 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground shadow-md pointer-events-none"
            role="tooltip"
          >
            {hoveredSlice.slice.tooltip ?? (
              <span>
                {hoveredSlice.slice.label}: {hoveredSlice.slice.value.toLocaleString()} ({(hoveredSlice.share * 100).toFixed(1)}%)
              </span>
            )}
          </div>
        )}

        {(centerLabel || centerSub) && (
          centerTooltip ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="absolute inset-0 flex flex-col items-center justify-center text-center cursor-default">
                  {centerLabel && (
                    <span className="num text-base font-semibold tracking-tight">{centerLabel}</span>
                  )}
                  {centerSub && <span className="text-[10px] text-muted-foreground">{centerSub}</span>}
                </div>
              </TooltipTrigger>
              <TooltipContent side="top">{centerTooltip}</TooltipContent>
            </Tooltip>
          ) : (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
              {centerLabel && (
                <span className="num text-base font-semibold tracking-tight">{centerLabel}</span>
              )}
              {centerSub && <span className="text-[10px] text-muted-foreground">{centerSub}</span>}
            </div>
          )
        )}
      </div>
    </TooltipProvider>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Geometry — a donut is just an annular ring; each slice is two arcs.
// ─────────────────────────────────────────────────────────────────────────────

function buildSegments(slices: DonutSlice[], size: number, thickness: number) {
  const total = slices.reduce((s, x) => s + x.value, 0);
  if (total <= 0) return { empty: true as const, paths: [] };

  const cx = size / 2;
  const cy = size / 2;
  const rOuter = size / 2 - 1;
  const rInner = rOuter * (1 - thickness);

  let cursor = -Math.PI / 2; // start at 12 o'clock
  const paths = slices
    .filter((s) => s.value > 0)
    .map((slice) => {
      const share = slice.value / total;
      const start = cursor;
      const end = cursor + share * Math.PI * 2;
      cursor = end;
      return {
        slice,
        share,
        d: arcPath(cx, cy, rInner, rOuter, start, end),
      };
    });
  return { empty: false as const, paths };
}

function arcPath(cx: number, cy: number, rInner: number, rOuter: number, a0: number, a1: number) {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  if (a1 - a0 >= Math.PI * 2 - 1e-3) a1 = a0 + Math.PI * 2 - 1e-3;
  const [x0o, y0o] = pol(cx, cy, rOuter, a0);
  const [x1o, y1o] = pol(cx, cy, rOuter, a1);
  const [x1i, y1i] = pol(cx, cy, rInner, a1);
  const [x0i, y0i] = pol(cx, cy, rInner, a0);
  return [
    `M ${x0o} ${y0o}`,
    `A ${rOuter} ${rOuter} 0 ${large} 1 ${x1o} ${y1o}`,
    `L ${x1i} ${y1i}`,
    `A ${rInner} ${rInner} 0 ${large} 0 ${x0i} ${y0i}`,
    'Z',
  ].join(' ');
}

function pol(cx: number, cy: number, r: number, a: number): [number, number] {
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}
