import type { ReactNode } from 'react';
import { Progress } from '@/components/ui/progress';
import { cn } from '@/lib/utils';

export type RankItem = {
  label: string;
  /** Right-aligned mono value, formatted by caller (e.g. "1.2k", "$24"). */
  value: string;
  share: number;        // 0..1
  /** Small monospace tag — string for the simple "X err" / "Y min" cases,
   *  or a ReactNode (e.g. <ErrorBadge>) when the badge needs to be a
   *  drill affordance. Backward-compatible: string is a ReactNode. */
  badge?: ReactNode;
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
      {items.map((it, i) => {
        // String badges render with legacy tone styling; ReactNode badges
        // render as-is (so callers can pass <ErrorBadge> etc.). The row
        // is a div with role=button rather than a real <button>, so
        // interactive badge children don't violate the
        // no-button-inside-button rule.
        const isStringBadge = typeof it.badge === 'string';
        const interactive = !!it.onClick;
        return (
          <li key={i}>
            <div
              role={interactive ? 'button' : undefined}
              tabIndex={interactive ? 0 : undefined}
              data-anchor-id={it.anchorId}
              onClick={interactive ? it.onClick : undefined}
              onKeyDown={interactive
                ? (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      it.onClick?.();
                    }
                  }
                : undefined}
              className={cn(
                'group flex w-full flex-col gap-1 text-left',
                interactive ? 'cursor-pointer focus-visible:outline-none' : 'cursor-default',
              )}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate text-sm">{it.label}</span>
                <span className="num text-xs font-medium tabular-nums">{it.value}</span>
              </div>
              <div className="flex items-center gap-2">
                <Progress value={it.share * 100} className="h-1 flex-1 opacity-60" />
                {it.badge != null ? (
                  isStringBadge ? (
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
                  ) : (
                    // Match the legacy string-badge font size so swapping
                    // a ReactNode in (e.g. ErrorBadge) keeps the same
                    // typographic rhythm as a plain-text "5 err" badge.
                    <span className="text-[10px]" onClick={(e) => e.stopPropagation()}>
                      {it.badge}
                    </span>
                  )
                ) : null}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
