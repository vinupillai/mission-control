import { useMemo } from 'react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { ArrowUpRight, CheckCircle2, Clock, History } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useActionsLog } from '@/hooks/useApi';
import { formatCount, formatRelativeTime, shortCwd } from '@/lib/format';
import type { ActionKind } from '@/lib/api';

/**
 * The closing-loop pulse — a compact feed of actions applied IN RESPONSE
 * to detected patterns. Filters to rows where pattern_id is non-null and
 * status is "applied", so the user sees the system mutating itself off
 * the back of the briefing above.
 */

const KIND_LABEL: Record<ActionKind, string> = {
  skill:     'skill',
  hook:      'hook',
  agent:     'agent',
  memory:    'memory',
  claude_md: 'CLAUDE.md',
  command:   'command',
};

export function AuditPulse() {
  const { data, isLoading } = useActionsLog(50);
  const drillNav = useDrillNav();

  const patternMutations = useMemo(() => {
    return (data?.items ?? [])
      .filter((r) => r.pattern_id && r.status === 'applied')
      .slice(0, 8);
  }, [data]);

  const week = data?.summary.applied_week ?? 0;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 px-4 pb-2 pt-4">
        <CardTitle className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
          <History className="h-3.5 w-3.5 text-chart-2" />
          Closing-loop pulse
        </CardTitle>
        <Button
          type="button"
          variant="link"
          size="sm"
          data-anchor-id="audit-pulse-open-log"
          onClick={() => drillNav('/actions', 'Audit log')}
          className="h-auto gap-1 p-0 text-[10px] font-normal text-muted-foreground hover:text-chart-1 [&_svg]:size-3"
        >
          full audit log
          <ArrowUpRight />
        </Button>
      </CardHeader>
      <CardContent className="space-y-3 px-4 pb-4">
        <p className="text-xs leading-relaxed text-foreground/75">
          You've applied <span className="num font-semibold text-chart-2">{formatCount(week)}</span>{' '}
          mutation{week === 1 ? '' : 's'} this week.
          {patternMutations.length > 0 && (
            <> The most recent ones are scoped to patterns surfaced above.</>
          )}
        </p>

        {isLoading ? (
          // Matches the rendered <li> shape below (grid-cols-[16px_70px_1fr_auto_auto]
          // with py-1.5) so nothing reflows when data lands.
          <ul className="space-y-1">
            {Array.from({ length: 3 }).map((_, i) => (
              <li
                key={i}
                className="grid grid-cols-[16px_70px_1fr_auto_auto] items-center gap-2 rounded-md border bg-background px-2.5 py-1.5"
              >
                <Skeleton className="h-3 w-3 rounded-full" />
                <Skeleton className="h-3 w-12" />
                <Skeleton className="h-3 w-3/4" />
                <Skeleton className="h-3 w-16" />
                <Skeleton className="h-3 w-12" />
              </li>
            ))}
          </ul>
        ) : patternMutations.length === 0 ? (
          <div className="rounded-md border border-dashed bg-muted/20 px-3 py-3 text-center text-[11px] text-muted-foreground">
            <Clock className="mx-auto mb-1 h-3.5 w-3.5 opacity-60" />
            No pattern-driven mutations yet. Apply any case file above to start the loop.
          </div>
        ) : (
          <ul className="space-y-1">
            {patternMutations.map((row) => (
              <li key={row.id}>
                <button
                  type="button"
                  data-anchor-id={`audit-pulse-row-${row.id}`}
                  onClick={() => row.pattern_id && drillNav(
                    `/patterns/${row.pattern_id}`,
                    `Pattern · ${row.pattern_id.slice(0, 8)}`,
                  )}
                  className="grid w-full grid-cols-[16px_70px_1fr_auto_auto] items-center gap-2 rounded-md border bg-background px-2.5 py-1.5 text-left text-[11px] transition-colors hover:border-chart-1/40 hover:bg-accent/40 focus-visible:border-chart-1/40 focus-visible:outline-none"
                  aria-label={`Open pattern ${row.pattern_id?.slice(0, 8)}`}
                >
                  <CheckCircle2 className="h-3 w-3 text-chart-2" />
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {KIND_LABEL[row.kind]}
                  </span>
                  <span className="truncate font-mono text-[10px]">
                    {shortCwd(row.target_path)}
                  </span>
                  <span className="num font-mono text-[9px] text-chart-1">
                    pat {row.pattern_id?.slice(0, 8)}
                  </span>
                  <span className="num text-[9px] text-muted-foreground">
                    {formatRelativeTime(row.applied_at ?? row.created_at)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
