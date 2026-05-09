import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/** YYYY-MM-DD → MM/DD. Used by every child chart with a date axis. */
export function shortDate(iso: string): string {
  const [, m, d] = iso.split('-');
  return `${m}/${d}`;
}

/** A row for the LeakHero / Amortization counterfactual bars: kicker on the
 *  left, total on the right, segments inside the bar.
 *
 *  `barClassName` lets the caller cap the bar's width without affecting
 *  the kicker+total header (which still spans the full row). LeakHero
 *  uses `w-1/2` so the You-paid / Without-cache bars don't sprawl across
 *  the full right column. Default is `w-full` for legacy callers. */
export function BarRow({
  kicker, total, sub, children, barClassName,
}: {
  kicker: string;
  total: string;
  sub: string;
  children: React.ReactNode;
  barClassName?: string;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-[11px]">
        <span className="uppercase tracking-wider text-muted-foreground">{kicker}</span>
        <span className="num font-semibold">{total}</span>
      </div>
      <div className={cn('flex h-6 overflow-hidden rounded-md bg-muted/30 ring-1 ring-border', barClassName ?? 'w-full')}>
        {children}
      </div>
      <span className="text-[10px] text-muted-foreground">{sub}</span>
    </div>
  );
}

/** Single coloured slice in a `BarRow`. Hidden when its width is < 0.1%. */
export function Segment({
  widthPct, colorClass, tooltip,
}: {
  widthPct: number;
  colorClass: string;
  tooltip: string;
}) {
  if (widthPct <= 0.1) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={tooltip}
          className={cn('h-full transition-opacity hover:opacity-80', colorClass)}
          style={{ width: `${widthPct}%` }}
        />
      </TooltipTrigger>
      <TooltipContent side="top" className="text-[11px]">
        {tooltip}
      </TooltipContent>
    </Tooltip>
  );
}

/** Colour-coded swatch used by the legends below each chart. */
export function Swatch({ colorClass, label }: { colorClass: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className={cn('h-2 w-3 rounded-sm', colorClass)} />
      <span>{label}</span>
    </span>
  );
}
