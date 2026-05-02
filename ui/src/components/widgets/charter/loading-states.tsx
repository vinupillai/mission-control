import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Quiet, labeled loading primitives for progressively-rendered surfaces.
 *
 * Default-shape Skeletons say nothing — these say "this slot is loading,
 * here's a spinner + a hint of what's coming." Use these everywhere a widget
 * is waiting on its own hook so the page reads as filling in, not stalled.
 *
 * - `<LoadingState>`     full-body card slot
 * - `<LoadingStatBox>`   drop-in for a `<StatBox>` while its data resolves
 * - `<LoadingRow>`       drop-in for a list row — render N for a list
 * - `<LoadingStrip>`     thin "Updating…" hint under a page header
 */

export function LoadingState({
  label = 'Fetching…',
  height = 'h-32',
  className,
}: {
  label?: string;
  height?: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex items-center justify-center rounded-md border border-dashed bg-muted/10 text-muted-foreground',
        height,
        className,
      )}
      role="status"
      aria-live="polite"
    >
      <Loader2 className="h-3.5 w-3.5 animate-spin" />
      <span className="ml-2 text-[11px]">{label}</span>
    </div>
  );
}

export function LoadingStatBox({
  kicker,
  label = 'fetching',
}: {
  kicker?: string;
  label?: string;
}) {
  return (
    <div
      className="flex flex-col gap-1.5 rounded-md border bg-muted/20 px-3 py-2"
      role="status"
      aria-live="polite"
    >
      {kicker ? (
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
          {kicker}
        </span>
      ) : null}
      <span className="flex items-center gap-1.5 text-sm text-muted-foreground/60">
        <Loader2 className="h-3 w-3 animate-spin" />
        <span className="text-[11px]">{label}</span>
      </span>
    </div>
  );
}

export function LoadingRow({ height = 'h-10' }: { height?: string }) {
  return (
    <div
      className={cn(
        'flex items-center justify-center rounded-md border bg-muted/10 px-3',
        height,
      )}
      role="status"
      aria-live="polite"
    >
      <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
    </div>
  );
}

export function LoadingStrip({ label = 'Loading' }: { label?: string }) {
  return (
    <div
      className="flex items-center gap-2 text-[10px] text-muted-foreground"
      role="status"
      aria-live="polite"
    >
      <Loader2 className="h-2.5 w-2.5 animate-spin" />
      <span>{label}</span>
    </div>
  );
}
