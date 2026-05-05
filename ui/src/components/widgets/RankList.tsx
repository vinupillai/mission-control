import { Progress } from '@/components/ui/progress';
import { cn } from '@/lib/utils';

export type RankItem = {
  label: string;
  /** Right-aligned mono value, formatted by caller (e.g. "1.2k", "$24"). */
  value: string;
  share: number;        // 0..1
  badge?: string;       // small monospace tag (e.g. error count)
  badgeTone?: 'muted' | 'destructive';
  onClick?: () => void;
  /** Stable id for back-anchor return — set on the rendered button as
   *  `data-anchor-id`. Must be unique per item across the page; convention
   *  `${kind}-${id}` (e.g. `rank-tool-Bash`, `rank-project-mission-control`). */
  anchorId?: string;
};

type Props = {
  items: RankItem[];
  empty?: string;
};

/** Compact ranked list — label, share-bar, value. Reused by Top Projects /
 *  Top Tools / future Top-N widgets. */
export function RankList({ items, empty = 'No data yet.' }: Props) {
  if (items.length === 0) {
    return <div className="text-sm text-muted-foreground">{empty}</div>;
  }
  return (
    <ul className="space-y-3">
      {items.map((it, i) => (
        <li key={i} className={cn(it.onClick && 'cursor-pointer')}>
          <button
            type="button"
            data-anchor-id={it.anchorId}
            onClick={it.onClick}
            disabled={!it.onClick}
            className={cn(
              'group flex w-full flex-col gap-1 text-left',
              !it.onClick && 'cursor-default',
            )}
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-sm">{it.label}</span>
              <span className="num text-xs font-medium tabular-nums">{it.value}</span>
            </div>
            <div className="flex items-center gap-2">
              <Progress value={it.share * 100} className="h-1 flex-1 opacity-60" />
              {it.badge && (
                <span
                  className={cn(
                    'num text-[10px]',
                    it.badgeTone === 'destructive'
                      ? 'text-destructive'
                      : 'text-muted-foreground',
                  )}
                >
                  {it.badge}
                </span>
              )}
            </div>
          </button>
        </li>
      ))}
    </ul>
  );
}
