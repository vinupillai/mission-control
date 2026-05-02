import { useMemo } from 'react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

type Props = {
  /** 0..1 — fraction of `max` represented by the needle. */
  value: number;
  /** Big text in the center (typically the formatted value). */
  centerLabel: string;
  /** Small text under the centerLabel. */
  centerSub?: string;
  /** Tailwind text-* class — sets `currentColor` for the filled arc. */
  colorClass?: string;
  /** Optional target tick (0..1). Renders a small mark on the rim. */
  target?: number;
  size?: number;
  thickness?: number;
  /** Hover tooltip content — wraps the whole gauge. Recommended whenever
   *  the gauge represents a specific metric the user might want detail on. */
  tooltip?: React.ReactNode;
  className?: string;
};

/** Semicircular gauge — ¾ ring sweep, value as a colored arc, optional
 *  target tick. Pure SVG; no chart-lib dep. */
export function Gauge({
  value,
  centerLabel,
  centerSub,
  colorClass = 'text-chart-2',
  target,
  size = 120,
  thickness = 0.32,
  tooltip,
  className,
}: Props) {
  const ratio = clamp(value, 0, 1);

  const cx = size / 2;
  const cy = size / 2;
  const rOuter = size / 2 - 2;
  const rInner = rOuter * (1 - thickness);

  // Sweep: start at 8 o'clock, end at 4 o'clock — 270° total.
  const SWEEP_START = Math.PI * 0.75;
  const SWEEP_END = Math.PI * 2.25;
  const SWEEP_TOTAL = SWEEP_END - SWEEP_START;

  const tracker = useMemo(
    () => arcAnnular(cx, cy, rInner, rOuter, SWEEP_START, SWEEP_END),
    [cx, cy, rInner, rOuter],
  );
  const fill = useMemo(
    () => (ratio > 0
      ? arcAnnular(cx, cy, rInner, rOuter, SWEEP_START, SWEEP_START + SWEEP_TOTAL * ratio)
      : ''),
    [cx, cy, rInner, rOuter, ratio],
  );

  const targetTick = useMemo(() => {
    if (target == null) return null;
    const t = clamp(target, 0, 1);
    const a = SWEEP_START + SWEEP_TOTAL * t;
    const [x1, y1] = pol(cx, cy, rInner - 2, a);
    const [x2, y2] = pol(cx, cy, rOuter + 2, a);
    return { x1, y1, x2, y2 };
  }, [cx, cy, rInner, rOuter, target]);

  const body = (
    <div
      className={cn('relative inline-block', className)}
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <path d={tracker} className="text-muted/30" fill="currentColor" />
        {fill && <path d={fill} className={cn(colorClass)} fill="currentColor" />}
        {targetTick && (
          <line
            x1={targetTick.x1} y1={targetTick.y1}
            x2={targetTick.x2} y2={targetTick.y2}
            className="text-chart-1"
            stroke="currentColor"
            strokeWidth={1.5}
          />
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
        <span className="num text-base font-semibold tracking-tight">{centerLabel}</span>
        {centerSub && <span className="text-[10px] text-muted-foreground">{centerSub}</span>}
      </div>
    </div>
  );

  if (!tooltip) return body;
  return (
    <TooltipProvider delayDuration={80}>
      <Tooltip>
        <TooltipTrigger asChild>{body}</TooltipTrigger>
        <TooltipContent side="top">{tooltip}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function pol(cx: number, cy: number, r: number, a: number): [number, number] {
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

function arcAnnular(cx: number, cy: number, rIn: number, rOut: number, a0: number, a1: number) {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  if (a1 - a0 >= Math.PI * 2 - 1e-3) a1 = a0 + Math.PI * 2 - 1e-3;
  const [x0o, y0o] = pol(cx, cy, rOut, a0);
  const [x1o, y1o] = pol(cx, cy, rOut, a1);
  const [x1i, y1i] = pol(cx, cy, rIn, a1);
  const [x0i, y0i] = pol(cx, cy, rIn, a0);
  return [
    `M ${x0o} ${y0o}`,
    `A ${rOut} ${rOut} 0 ${large} 1 ${x1o} ${y1o}`,
    `L ${x1i} ${y1i}`,
    `A ${rIn} ${rIn} 0 ${large} 0 ${x0i} ${y0i}`,
    'Z',
  ].join(' ');
}
