import { ExternalLink } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { formatCount } from '@/lib/format';

/**
 * Narrative dimension card for the Practice scoreboard. Each card answers a
 * specific question (Am I keeping current? Am I systematizing?) by leading
 * with the most recent entry's headline + a chosen visualisation paradigm.
 *
 * Visual variety is intentional (DNA 20d) — each instance uses a different
 * `viz` so the row reads as 5 answers instead of 5 identical sparkline tiles.
 *
 * Anatomy:
 *   ┌────────────────────────────────────────┐
 *   │ KICKER · question                      │
 *   │                                        │
 *   │ Last: <headline>                ⌖ Nd   │   ← hero row, hover for full detail
 *   │ ┌──────────────────────────────────┐   │
 *   │ │           viz (paradigm)         │   │   ← body
 *   │ └──────────────────────────────────┘   │
 *   │ N entries · click to view all          │   ← footer
 *   └────────────────────────────────────────┘
 *
 * Empty state replaces hero+body with a starter prompt (concrete, not
 * "go log something"). Footer hides. Clicking the card body still opens the
 * entries sheet — useful when the user has stale logs that recently went 0.
 */

export type DimensionEntry = Record<string, unknown>;

type Props = {
  kicker: string;
  question: string;
  /** Entries shape varies per dimension; cards extract their headline + secondary via these. */
  entries: DimensionEntry[];
  count: number;
  daysAgo: number | null;
  /** What to render as the "Last:" headline text for the most recent entry. */
  headline?: (e: DimensionEntry) => string | null;
  /** Optional extra detail line under the headline (URL, note, mentee, …). */
  secondary?: (e: DimensionEntry) => string | null;
  /** External URL for the most recent entry — shows an "open" affordance. */
  externalUrl?: (e: DimensionEntry) => string | null;
  /** Visualisation slot (sparkline / segmented bar / chips / …). DNA 20d demands variety. */
  viz: React.ReactNode;
  /** When `entries` is empty, show this onboarding hint instead of the hero+viz. */
  emptyHint: React.ReactNode;
  /** Override the empty check (e.g. techniques uses count-based emptiness). */
  empty?: boolean;
  /** Override the hero — used by techniques where entries aren't exposed. */
  customHero?: React.ReactNode;
  onOpenSheet?: () => void;
};

export function DimensionNarrativeCard({
  kicker,
  question,
  entries,
  count,
  daysAgo,
  headline,
  secondary,
  externalUrl,
  viz,
  emptyHint,
  empty,
  customHero,
  onOpenSheet,
}: Props) {
  const isEmpty = empty ?? entries.length === 0;
  const last = entries.length > 0 ? entries[entries.length - 1] : null;
  const headlineText = !isEmpty && last && headline ? headline(last) : null;
  const secondaryText = !isEmpty && last && secondary ? secondary(last) : null;
  const externalHref = !isEmpty && last && externalUrl ? externalUrl(last) : null;
  const interactive = !!onOpenSheet;

  return (
    <div
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      onClick={interactive ? onOpenSheet : undefined}
      onKeyDown={
        interactive
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onOpenSheet?.();
              }
            }
          : undefined
      }
      className={cn(
        'flex h-full flex-col gap-2 rounded-md border bg-muted/20 p-3 text-left transition',
        interactive && 'cursor-pointer hover:border-primary/40 hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      )}
    >
      {/* Header */}
      <div className="flex flex-col gap-0.5">
        <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{kicker}</p>
        <p className="text-[10px] italic text-muted-foreground/80">{question}</p>
      </div>

      {/* Hero row — last entry headline + days ago */}
      <div className="min-h-[28px]">
        {customHero ? (
          customHero
        ) : isEmpty ? (
          <div className="text-[11px] leading-snug text-muted-foreground">{emptyHint}</div>
        ) : headlineText ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="flex items-baseline gap-1.5 text-[11px]">
                <span className="text-muted-foreground/80 shrink-0">Last:</span>
                <span className="line-clamp-1 text-foreground/90">{headlineText}</span>
                {externalHref ? (
                  <ExternalLink className="h-2.5 w-2.5 shrink-0 text-muted-foreground/60" aria-hidden />
                ) : null}
                <span className="num ml-auto shrink-0 text-[10px] text-muted-foreground">
                  {relativeFromDays(daysAgo)}
                </span>
              </div>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-[320px]">
              <div className="space-y-1 text-[11px] leading-snug">
                <p className="font-medium text-foreground">{headlineText}</p>
                {secondaryText ? <p className="text-muted-foreground break-all">{secondaryText}</p> : null}
                {externalHref ? <p className="text-muted-foreground/80 break-all">{externalHref}</p> : null}
              </div>
            </TooltipContent>
          </Tooltip>
        ) : null}
      </div>

      {/* Body — visualisation slot (or empty hint continued) */}
      <div className={cn('flex flex-1 items-center justify-center', !isEmpty && 'min-h-[48px]')}>
        {isEmpty ? null : viz}
      </div>

      {/* Footer */}
      <div className="mt-auto text-[10px] text-muted-foreground">
        {isEmpty ? (
          <span>—</span>
        ) : (
          <span>
            {formatCount(count)} {count === 1 ? 'entry' : 'entries'}
            {interactive ? ' · click to view all' : ''}
          </span>
        )}
      </div>
    </div>
  );
}

function relativeFromDays(daysAgo: number | null): string {
  if (daysAgo === null) return '—';
  if (daysAgo === 0) return 'today';
  if (daysAgo === 1) return '1d ago';
  return `${daysAgo}d ago`;
}
