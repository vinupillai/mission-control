import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

/**
 * Tiny segmented confidence indicator. 4 dots fill in steps of 25%; the
 * trailing label keeps the percent legible without forcing the eye onto a
 * second row. The wrapper is a shadcn `<Badge variant="outline">` so the
 * pill inherits the canonical badge shape (rounded, border, padding) — only
 * the dot-grid is bespoke.
 */
export function ConfidencePill({ confidence }: { confidence: number }) {
  const pct = Math.max(0, Math.min(1, confidence));
  const filled = Math.round(pct * 4);
  const tone =
    pct >= 0.85 ? 'text-chart-2' :
    pct >= 0.70 ? 'text-chart-1' :
    pct >= 0.50 ? 'text-chart-5' :
                  'text-muted-foreground';
  return (
    <Badge
      variant="outline"
      className={cn('num gap-1.5 px-1.5 py-0 text-[10px] font-normal', tone)}
    >
      <span className="inline-flex gap-0.5" aria-hidden>
        {[0, 1, 2, 3].map((i) => (
          <span
            key={i}
            className={cn(
              'h-1.5 w-1.5 rounded-full bg-current',
              i < filled ? '' : 'opacity-25',
            )}
          />
        ))}
      </span>
      <span className="tabular-nums">{(pct * 100).toFixed(0)}%</span>
    </Badge>
  );
}
