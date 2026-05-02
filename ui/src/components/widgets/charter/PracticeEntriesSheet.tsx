import { ExternalLink } from 'lucide-react';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { ScrollArea } from '@/components/ui/scroll-area';
import { formatCount } from '@/lib/format';
import type { PracticeDimensionState } from '@/lib/api';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Dimension label — shown in the sheet title (e.g. "Reading"). */
  title: string;
  /** What this dimension measures — shown as the description. */
  description: string;
  state: PracticeDimensionState | null;
  /** Per-dimension entry renderer. Cards pass a function that pulls fields out
   *  of the row (`title`, `cited_by`, `mentee`, …). Returns the bits the sheet
   *  needs; the layout is fixed. */
  renderEntry: (entry: Record<string, unknown>) => {
    headline: string | null;
    secondary: string | null;
    href: string | null;
    /** Trailing badge (e.g. "18 min", "verified", "blog"). */
    badge?: string | null;
  };
};

/**
 * Drill sheet for a Practice dimension — full reverse-chronological list of
 * entries with title, secondary detail (URL / note / topic), and a click-out
 * affordance when the entry has an external link.
 *
 * Uses ScrollArea + the standard right-side sheet pattern from `<CellSheet>`.
 */
export function PracticeEntriesSheet({
  open,
  onOpenChange,
  title,
  description,
  state,
  renderEntry,
}: Props) {
  const entries = state?.entries ?? [];
  // Backend returns last-20 in chronological order. Reverse for "newest first".
  const reversed = entries.slice().reverse();

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-[560px] sm:max-w-[560px]">
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription className="text-xs">
            {description} · {formatCount(state?.count ?? 0)}{' '}
            {(state?.count ?? 0) === 1 ? 'entry' : 'entries'}
            {entries.length < (state?.count ?? 0) ? ` (showing latest ${entries.length})` : ''}
          </SheetDescription>
        </SheetHeader>

        <ScrollArea className="mt-4 h-[calc(100vh-140px)] pr-3">
          {reversed.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">No entries yet.</p>
          ) : (
            <ul className="space-y-2">
              {reversed.map((entry, i) => {
                const { headline, secondary, href, badge } = renderEntry(entry);
                const ts = (entry as { ts?: string }).ts;
                const Wrapper: 'a' | 'div' = href ? 'a' : 'div';
                const wrapperProps = href
                  ? { href, target: '_blank', rel: 'noreferrer' as const }
                  : {};
                return (
                  <li key={i}>
                    <Wrapper
                      {...wrapperProps}
                      className={
                        'block rounded-md border bg-muted/10 p-3 transition ' +
                        (href ? 'hover:border-primary/40 hover:bg-muted/20' : '')
                      }
                    >
                      <div className="flex items-baseline gap-2">
                        <span className="line-clamp-2 flex-1 text-[12px] font-medium text-foreground">
                          {headline ?? '(untitled)'}
                        </span>
                        {href ? (
                          <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground/70" aria-hidden />
                        ) : null}
                      </div>
                      <div className="mt-1 flex items-baseline justify-between gap-2 text-[10px] text-muted-foreground">
                        <span className="num shrink-0">{ts ? formatDate(ts) : '—'}</span>
                        {badge ? <span className="shrink-0 text-foreground/70">{badge}</span> : null}
                      </div>
                      {secondary ? (
                        <p className="mt-1 line-clamp-2 break-all text-[10px] text-muted-foreground/80">
                          {secondary}
                        </p>
                      ) : null}
                    </Wrapper>
                  </li>
                );
              })}
            </ul>
          )}
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}

function formatDate(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '—';
  const d = new Date(t);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
