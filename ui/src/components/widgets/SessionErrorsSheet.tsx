import { useState } from 'react';
import { AlertTriangle, ArrowUpRight, ChevronDown, Wrench } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useSessionErrors } from '@/hooks/useApi';
import { useDrillNav } from '@/lib/use-drill-nav';
import { formatCount, formatCountUnit, formatDuration, formatPercentRaw, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { SessionErrorRow, SessionErrorsResponse } from '@/lib/api';

type Props = {
  /** Session whose errors to load. `null` = closed. */
  sessionId: string | null;
  /** Pre-filtered tool name (from the badge that opened the sheet). When set,
   *  the headline highlights this tool; the full filter UI lives on the
   *  destination /session/$id page, not here. */
  toolFilter?: string | null;
  onOpenChange: (open: boolean) => void;
};

/**
 * Launchpad sheet for session errors. Shows a tight headline + the 3
 * most-recent errors expandable inline, then drills to the full session
 * page for everything else. Replaces the prior 4-StatBox summary +
 * tool-filter dropdown + paginated 25-row list — that's a detail page,
 * not a launchpad.
 */
export function SessionErrorsSheet({ sessionId, toolFilter, onOpenChange }: Props) {
  const open = sessionId != null;
  const { data, isLoading } = useSessionErrors(sessionId);
  const drillNav = useDrillNav();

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
            Session errors
            {data?.summary.total ? (
              <Badge variant="outline" className="num text-[10px]">
                {formatCount(data.summary.total)}
              </Badge>
            ) : null}
          </SheetTitle>
          <SheetDescription className="text-xs">
            {data
              ? <Subtitle summary={data.summary} project={data.project} toolFilter={toolFilter ?? null} />
              : isLoading ? 'Loading…' : '—'}
          </SheetDescription>
        </SheetHeader>

        {isLoading || !data ? (
          <div className="space-y-3 pt-2">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ) : data.summary.total === 0 ? (
          <EmptyState />
        ) : (
          <div className="flex flex-1 flex-col gap-3 overflow-y-auto pr-1">
            {(toolFilter
              ? data.errors.filter((e) => e.tool_name === toolFilter)
              : data.errors
            ).slice(0, 3).map((e) => (
              <ErrorRow key={e.tool_use_id} err={e} />
            ))}

            <div className="mt-auto pt-2">
              <Button
                variant="default"
                size="sm"
                className="w-full justify-between gap-2 text-xs"
                onClick={() => {
                  if (!sessionId) return;
                  onOpenChange(false);
                  // Drill state — the sessionId IS the id, so a future
                  // consumer can re-open this sheet for the same session
                  // by wiring `useRestoreDrill((d) => d.kind ===
                  // 'session-errors' && setOpenFor(d.id))`. Optional
                  // toolFilter rides along under a meta key so the
                  // restored sheet keeps its filter context.
                  drillNav(
                    `/session/${sessionId}`,
                    'Session detail',
                    { kind: 'session-errors', id: sessionId, toolFilter: toolFilter ?? null },
                  );
                }}
              >
                <span>
                  Open session detail
                  {data.summary.total > 3 && (
                    <span className="ml-1.5 text-[10px] opacity-80">
                      · {formatCount(data.summary.total - 3)} more {data.summary.total - 3 === 1 ? 'error' : 'errors'}
                    </span>
                  )}
                </span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Subtitle({
  summary, project, toolFilter,
}: {
  summary: SessionErrorsResponse['summary'];
  project: string | null;
  toolFilter: string | null;
}) {
  const span = summary.span_ms != null && summary.span_ms > 0
    ? ` over ${formatDuration(summary.span_ms)}`
    : '';
  const rate = summary.tool_calls > 0
    ? ` · ${formatPercentRaw(summary.error_rate * 100)} of ${formatCountUnit(summary.tool_calls, 'call')}`
    : '';
  const top = summary.by_tool[0];
  const headline = toolFilter
    ? `${toolFilter} errors`
    : top
      ? `Top: ${top.tool_name} (${formatCount(top.count)})`
      : '';
  return (
    <span className="num">
      {project ? `${project} · ` : ''}
      {formatCountUnit(summary.total, 'error')}{span}{rate}
      {headline && <> · {headline}</>}
    </span>
  );
}

function ErrorRow({ err }: { err: SessionErrorRow }) {
  const [open, setOpen] = useState(false);
  const hasText = !!err.error_text;
  return (
    <div className="rounded-md border bg-muted/15">
      <button
        type="button"
        onClick={() => hasText && setOpen((v) => !v)}
        className={cn(
          'flex w-full min-w-0 items-center gap-2.5 px-3 py-2 text-left',
          hasText && 'group cursor-pointer hover:bg-muted/30',
        )}
      >
        <Wrench className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0 text-xs font-medium">{err.tool_name}</span>
        <span className="num shrink-0 text-[11px] text-muted-foreground">
          {formatRelativeTime(err.ts)}
        </span>
        {err.duration_ms != null && (
          <span className="num shrink-0 text-[11px] text-muted-foreground">
            · {formatDuration(err.duration_ms)}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
          {hasText ? firstLine(err.error_text!) : 'no error text captured'}
        </span>
        {hasText && (
          <ChevronDown
            className={cn(
              'h-3.5 w-3.5 shrink-0 text-muted-foreground/70 transition-transform group-hover:text-foreground',
              open && 'rotate-180',
            )}
          />
        )}
      </button>
      <AnimatePresence initial={false}>
        {open && hasText && (
          <motion.div
            key="body"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="overflow-hidden"
          >
            <pre className="num m-0 max-h-72 overflow-auto whitespace-pre-wrap border-t px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
              {err.error_text}
            </pre>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function EmptyState() {
  return (
    <div className="mt-10 flex flex-col items-center gap-2 text-center">
      <AlertTriangle className="h-6 w-6 text-muted-foreground/40" />
      <p className="text-sm font-medium">No errors in this session.</p>
      <p className="text-xs text-muted-foreground">
        Every tool call returned cleanly.
      </p>
    </div>
  );
}

function firstLine(s: string): string {
  const i = s.indexOf('\n');
  return i === -1 ? s : s.slice(0, i);
}
