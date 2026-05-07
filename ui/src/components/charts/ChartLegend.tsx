import { cn } from '@/lib/utils';

/**
 * Tiny color legend, used by every chart on the dashboard. Items map to
 * the chart-* tokens in use across the system. New visual conventions add
 * a new `kind` here and a swatchClass branch — never inline new colors.
 */
export type LegendKind =
  | 'low'              // bg-chart-2/55  — quiet activity
  | 'mid'              // bg-chart-2     — average activity
  | 'high'             // bg-chart-1     — busy activity
  | 'peak'             // bg-chart-5     — top intensity
  | 'errors'           // outlined red   — bucket has errors
  | 'now'              // chart-5 dot    — current bucket / pulse
  | 'target'           // 1px chart-1    — target line on a progress bar
  | 'series'           // current colour — generic series swatch (for sparklines)
  | 'series-dotted'    // current colour — dotted line swatch (P25 floor etc.)
  | 'band'             // current colour — translucent band swatch (P25–P75 envelope)
  | 'forecast-today'   // dashed chart-5 — projection at today's rate
  | 'forecast-avg'     // dashed chart-2 — projection at trailing/MTD average
  | 'gate-sealed'      // chart-2 swatch — sealed gate (POP ≥ 85%)
  | 'gate-flight'      // chart-1 swatch — in-flight gate (POP ≥ 65%)
  | 'gate-dev'         // chart-5 swatch — in-development gate (POP ≥ 45%)
  | 'gate-proposed';   // muted swatch   — proposed gate (POP < 45%)

/** Optional `colorClass` overrides the default swatch tint by setting
 *  `color` (currentColor) on the wrapping span — used by `series` /
 *  `series-dotted` / `band` kinds whose swatch is rendered with
 *  current-colour so the same kind can carry different chart-N hues
 *  in the same legend row. */
export type LegendItem = { kind: LegendKind; label: string; colorClass?: string };

export function ChartLegend({
  items,
  className,
}: {
  items: LegendItem[];
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted-foreground',
        className,
      )}
    >
      {items.map((it, i) => (
        <span key={i} className={cn('inline-flex items-center gap-1.5', it.colorClass)}>
          <span aria-hidden className={swatchClass(it.kind)} />
          <span>{it.label}</span>
        </span>
      ))}
    </div>
  );
}

function swatchClass(kind: LegendKind): string {
  switch (kind) {
    case 'low':    return 'h-2 w-3 rounded-sm bg-chart-2/55';
    case 'mid':    return 'h-2 w-3 rounded-sm bg-chart-2';
    case 'high':   return 'h-2 w-3 rounded-sm bg-chart-1';
    case 'peak':   return 'h-2 w-3 rounded-sm bg-chart-5';
    case 'errors': return 'h-2 w-3 rounded-sm border-2 border-destructive';
    case 'now':    return 'h-2 w-2 rounded-full bg-chart-5 ring-1 ring-chart-5/40 ring-offset-1 ring-offset-background';
    case 'target': return 'h-3 w-px bg-chart-1';
    case 'series': return 'h-px w-3 bg-current text-chart-1';
    case 'series-dotted': return 'h-0 w-3 border-t border-dotted border-current';
    case 'band': return 'h-2 w-3 rounded-sm bg-current/30';
    case 'forecast-today': return 'h-0 w-4 border-t border-dashed border-chart-5';
    case 'forecast-avg':   return 'h-0 w-4 border-t border-dashed border-chart-2';
    case 'gate-sealed':    return 'h-2 w-3 rounded-sm bg-chart-2';
    case 'gate-flight':    return 'h-2 w-3 rounded-sm bg-chart-1';
    case 'gate-dev':       return 'h-2 w-3 rounded-sm bg-chart-5';
    case 'gate-proposed':  return 'h-2 w-3 rounded-sm bg-muted-foreground/40';
  }
}

/** Standard ramp for any "intensity-coloured" bar chart (Timeline, MiniBars).
 *  Mirrors the four active tiers in `barColorClass` (chart-2/55 → chart-2 →
 *  chart-1 → chart-5). Empty cells are omitted from the legend (implicit). */
export const INTENSITY_LEGEND: LegendItem[] = [
  { kind: 'low',  label: 'low' },
  { kind: 'mid',  label: 'mid' },
  { kind: 'high', label: 'high' },
  { kind: 'peak', label: 'peak' },
];
