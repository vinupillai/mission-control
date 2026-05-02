import { memo } from 'react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

type Bar = {
  label: string;
  value: number;
  tooltip?: React.ReactNode;
  /** Marks the bar as belonging to a clickable set; surfaces a focus ring + hover glow. */
  clickable?: boolean;
};

type Props = {
  bars: Bar[];
  height?: number;
  className?: string;
  /** Hue ramp — chart-2 (low) → chart-1 → chart-5 (peak). */
  colorize?: boolean;
  /** Per-bar click handler. Bars with value 0 are still clickable if onBarClick is set. */
  onBarClick?: (bar: Bar, index: number) => void;
};

/** Compact discrete bar chart. Shadcn chart-* tokens, framer-free for cheapness. */
export const MiniBars = memo(function MiniBars({
  bars, height = 56, className, colorize = true, onBarClick,
}: Props) {
  const max = Math.max(...bars.map((b) => b.value), 1);
  const interactive = !!onBarClick;
  return (
    <TooltipProvider delayDuration={80}>
      <div
        className={cn('flex items-end gap-[2px]', className)}
        style={{ height }}
      >
        {bars.map((b, i) => {
          const r = b.value / max;
          const h = b.value === 0 ? 4 : Math.max(4, r * height);
          const cls = cn(
            'flex-1 rounded-t-sm transition-all',
            colorize ? barClass(r, b.value === 0) : 'bg-chart-2/60',
            interactive &&
              'cursor-pointer hover:brightness-125 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          );
          const inner = (
            <div
              className={cls}
              style={{ height: `${h}px` }}
              aria-label={`${b.label}: ${b.value}`}
            />
          );
          return (
            <Tooltip key={i}>
              <TooltipTrigger asChild>
                {interactive ? (
                  <button
                    type="button"
                    onClick={() => onBarClick(b, i)}
                    className="flex flex-1 items-end"
                    style={{ height: '100%' }}
                  >
                    {inner}
                  </button>
                ) : (
                  inner
                )}
              </TooltipTrigger>
              <TooltipContent side="top">
                {b.tooltip ?? <span className="text-[11px]">{b.label}: {b.value}</span>}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
    </TooltipProvider>
  );
});

function barClass(r: number, empty: boolean): string {
  if (empty) return 'bg-chart-2/15';
  if (r >= 0.85) return 'bg-chart-5';
  if (r >= 0.6)  return 'bg-chart-1';
  if (r >= 0.3)  return 'bg-chart-2';
  return 'bg-chart-2/55';
}
