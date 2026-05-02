import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import type { CharterPrimitive } from '@/lib/api';

/**
 * Shared row for component-tab primitive lists. Loop, Tools, and the rest of
 * the harness component tabs all render the doctrine-mapped primitives this
 * way: tier-tinted card, tier badge, title + description, axiom + control/tier
 * chips, and an Install affordance for un-deployed primitives.
 */
export function PrimitiveRow({
  primitive,
  onApply,
}: {
  primitive: CharterPrimitive;
  onApply: () => void;
}) {
  const tone =
    primitive.tier === 'priority'  ? 'border-chart-5/40 bg-chart-5/[0.05]' :
    primitive.tier === 'candidate' ? 'border-chart-1/40 bg-chart-1/[0.04]' :
    primitive.tier === 'deployed'  ? 'border-chart-2/30 bg-chart-2/[0.03]' :
    'border-border';

  return (
    <li className={cn('rounded-md border p-3 transition-colors hover:bg-muted/30', tone)}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-1 items-center gap-3">
          <Badge variant="outline" className="text-[10px] capitalize">{primitive.tier}</Badge>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{primitive.title}</div>
            <div className="line-clamp-1 text-[11px] text-muted-foreground">{primitive.description}</div>
          </div>
          <div className="flex flex-shrink-0 gap-1">
            {primitive.charter.axiom != null && (
              <Badge variant="outline" className="text-[10px]">Ax {primitive.charter.axiom}</Badge>
            )}
            <Badge variant="outline" className="text-[10px]">
              {primitive.control_type} · {primitive.extension_tier}
            </Badge>
          </div>
        </div>
        {!primitive.deployed && (
          <button
            type="button"
            onClick={onApply}
            className="flex-shrink-0 rounded border border-foreground/30 bg-foreground px-3 py-1 text-[11px] font-medium text-background transition-colors hover:bg-foreground/90"
          >
            Install →
          </button>
        )}
      </div>
    </li>
  );
}
