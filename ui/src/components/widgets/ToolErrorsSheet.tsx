import { AlertTriangle, ArrowUpRight, Wrench } from 'lucide-react';
import {
  Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle,
} from '@/components/ui/sheet';
import { Badge } from '@/components/ui/badge';
import { useDrillNav } from '@/lib/use-drill-nav';
import { formatCount, formatCountUnit, formatPercentRaw } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { ToolRow } from '@/lib/api';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tools: ToolRow[];
  /** Used in the sheet's header copy ("today" / "30 days" / etc.). */
  rangeLabel?: string;
};

/**
 * Launchpad sheet listing every tool with errors in scope. Opens from any
 * "Tool errors" tile whose subtitle says "across N tools" — drilling
 * directly to one tool would hide the others, breaking the subtitle's
 * promise. Each row is clickable to that tool's detail page.
 */
export function ToolErrorsSheet({ open, onOpenChange, tools, rangeLabel = 'today' }: Props) {
  const drillNav = useDrillNav();
  const sorted = [...tools]
    .filter((t) => t.errors > 0)
    .sort((a, b) => b.errors - a.errors);
  const totalErrors = sorted.reduce((s, t) => s + t.errors, 0);
  const totalCalls = sorted.reduce((s, t) => s + t.calls, 0);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full max-w-[520px] flex-col gap-0 overflow-hidden"
        style={{ maxWidth: 520 }}
      >
        <SheetHeader className="shrink-0 space-y-1.5 pb-3">
          <SheetTitle className="flex items-center gap-2 text-base">
            <AlertTriangle className="h-4 w-4 text-destructive" />
            Tools with errors {rangeLabel}
            <Badge variant="outline" className="num text-[10px]">
              {formatCount(totalErrors)}
            </Badge>
          </SheetTitle>
          <SheetDescription className="num text-xs">
            {sorted.length === 0 ? (
              'No tool errors recorded.'
            ) : (
              <>
                {formatCountUnit(totalErrors, 'error')} across{' '}
                {formatCountUnit(sorted.length, 'tool')} ·{' '}
                {totalCalls > 0 && (
                  <>{formatPercentRaw((totalErrors / totalCalls) * 100)} of {formatCountUnit(totalCalls, 'call')}</>
                )}
              </>
            )}
          </SheetDescription>
        </SheetHeader>

        {sorted.length === 0 ? (
          <div className="mt-10 flex flex-col items-center gap-2 text-center">
            <AlertTriangle className="h-6 w-6 text-muted-foreground/40" />
            <p className="text-sm font-medium">No tool errors recorded.</p>
          </div>
        ) : (
          <ul className="flex flex-1 flex-col gap-2 overflow-y-auto pr-1">
            {sorted.map((t) => {
              const errPct = t.calls > 0 ? (t.errors / t.calls) * 100 : 0;
              const tone =
                errPct >= 5 ? 'border-destructive/50 bg-destructive/10' :
                errPct >= 1 ? 'border-chart-1/40 bg-chart-1/5' :
                              'border-border bg-muted/15';
              return (
                <li key={t.tool_name}>
                  <button
                    type="button"
                    data-anchor-id={`tool-errors-row-${t.tool_name}`}
                    onClick={() => {
                      onOpenChange(false);
                      drillNav(
                        `/tool-detail/${encodeURIComponent(t.tool_name)}`,
                        `Tool · ${t.tool_name}`,
                        // Drill state — when the user clicks the return
                        // banner from /tool-detail, the source surface
                        // (Today / Live Signals / wherever) re-opens this
                        // sheet so they can pick another tool without
                        // having to click the StatTile again.
                        { kind: 'tool-errors', id: 'all' },
                      );
                    }}
                    className={cn(
                      'group flex w-full min-w-0 items-center gap-3 rounded-md border px-3 py-2.5 text-left transition-colors hover:bg-muted/30',
                      tone,
                    )}
                  >
                    <Wrench className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className="truncate text-xs font-medium">{t.tool_name}</span>
                        <span className="num shrink-0 text-[10px] text-muted-foreground">
                          {formatCount(t.calls)} calls · {formatPercentRaw(errPct)} err
                        </span>
                      </div>
                    </div>
                    <span className="num shrink-0 text-sm font-semibold text-destructive">
                      {formatCount(t.errors)}
                    </span>
                    <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/0 transition-colors group-hover:text-foreground" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </SheetContent>
    </Sheet>
  );
}
