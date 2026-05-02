import { Coins, Clock, AlertCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { formatCost, formatDuration, formatCount } from '@/lib/format';
import type { PatternImpact } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * Inline impact summary — currency for cache-bust, duration for stuck-loop
 * and skill-emergence, count for error patterns. Always uses lib/format.ts
 * so the dashboard never inlines toFixed.
 *
 * The non-compact variant composes a shadcn `<Badge variant="outline">` so
 * the pill shape is canonical (only the icon-and-tone is bespoke).
 *
 * `compact` is a bare numeric span — used in the master rail where impact
 * is the only number on the row and a badge would over-decorate it.
 */
export function ImpactPill({
  impact,
  compact = false,
}: {
  impact: PatternImpact;
  compact?: boolean;
}) {
  const { kind, estimate } = impact;
  const Icon = kind === 'cost' ? Coins : kind === 'time' ? Clock : AlertCircle;
  const tone =
    kind === 'cost'   ? 'text-chart-5' :
    kind === 'time'   ? 'text-chart-1' :
                        'text-destructive';
  const label =
    kind === 'cost'   ? formatCost(estimate) :
    kind === 'time'   ? formatDuration(estimate * 60_000) :
                        formatCount(estimate);

  if (compact) {
    return (
      <span className={cn('num text-xs font-semibold tabular-nums', tone)}>
        {label}
      </span>
    );
  }

  return (
    <Badge variant="outline" className={cn('num gap-1 px-2 py-0.5 font-medium', tone)}>
      <Icon className="h-3 w-3" />
      <span className="tabular-nums">{label}</span>
    </Badge>
  );
}
