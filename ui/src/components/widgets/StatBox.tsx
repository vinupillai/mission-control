import { cn } from '@/lib/utils';

export type StatTone =
  | 'default'      // foreground
  | 'primary'      // chart-1 (warm/blue)
  | 'positive'     // chart-2 (green)
  | 'peak'         // chart-5 (amber/orange) — matches the chart-5 series colour
  | 'warn'         // chart-1 (amber/blue)
  | 'destructive'  // red
  | 'muted';       // muted-foreground

export type StatBoxProps = {
  kicker: string;
  value: string;
  sub?: string;
  tone?: StatTone;
  className?: string;
};

/**
 * Project-wide stat tile. One canonical look + spacing for every "small
 * metric box" across the app — Today's history summary, the session-detail
 * rank row, the cost-composition right column, the cumulative-month
 * forecast row, and any future metric grid land here.
 *
 * Spacing convention (DNA §15a-equivalent for stat boxes):
 *   border + bg-muted/20  ·  px-3 py-2  ·  internal gap-0.5
 *   kicker text-[10px] uppercase tracking-wider muted-foreground
 *   value  num text-sm font-semibold (tone-coloured)
 *   sub    text-[10px] muted-foreground
 *
 * Containers laying these out should use `grid gap-3` (12px between boxes).
 */
export function StatBox({ kicker, value, sub, tone = 'default', className }: StatBoxProps) {
  return (
    // h-full so every box stretches to fill its grid row — otherwise each
    // card sizes to its own content and a sibling with a wrapped sub-line
    // (2 lines vs 1) renders taller, breaking row alignment.
    <div className={cn('flex h-full flex-col gap-0.5 rounded-md border bg-muted/20 px-3 py-2', className)}>
      <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{kicker}</span>
      <span className={cn('num text-sm font-semibold whitespace-nowrap', toneClass(tone))}>{value}</span>
      {sub && <span className="text-[10px] text-muted-foreground">{sub}</span>}
    </div>
  );
}

function toneClass(tone: StatTone): string {
  switch (tone) {
    case 'primary':     return 'text-chart-1';
    case 'positive':    return 'text-chart-2';
    case 'peak':        return 'text-chart-5';
    case 'warn':        return 'text-chart-1';
    case 'destructive': return 'text-destructive';
    case 'muted':       return 'text-muted-foreground';
    default:            return '';
  }
}
