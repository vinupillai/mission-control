import { useMemo } from 'react';
import { AlertTriangle, ArrowUpRight, Flame, Sparkles } from 'lucide-react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { Card, CardContent } from '@/components/ui/card';
import { useByProject, useByTool, useSummary } from '@/hooks/useApi';
import { cn } from '@/lib/utils';
import { formatPercent, formatCount, formatCountUnit } from '@/lib/format';

type Suggestion = {
  icon: typeof Sparkles;
  tone: 'good' | 'warn' | 'info';
  label: string;
  detail: string;
  to: string;
  drillLabel: string;
};

/**
 * Today's suggested actions — promoted to primary content. The previous
 * "What are you trying to do today?" scratch-pad was a write-only field
 * (no analysis ever read it back), so it got dropped in favour of these
 * data-grounded suggestion cards: highest-leverage thing to do *right
 * now*, computed from real numbers.
 *
 * Each suggestion is a card with an icon, a one-line label, a one-line
 * detail (numbers + threshold), and a drill destination that opens the
 * specific entity it names.
 *
 * When no suggestions fire (clean run, healthy cache, balanced project
 * mix), the component renders nothing — it's a signal-only surface, not
 * a perpetual placeholder.
 */
export function TodaysIntent() {
  const drillNav = useDrillNav();
  const summary = useSummary('today');
  const projects = useByProject('today', 5);
  const tools = useByTool('today', 8);

  const suggestions: Suggestion[] = useMemo(() => {
    const out: Suggestion[] = [];
    const cacheRate = summary.data?.cache_hit_rate ?? 0;
    const billable =
      (summary.data?.input_tokens ?? 0) +
      (summary.data?.cache_read_tokens ?? 0) +
      (summary.data?.cache_create_tokens ?? 0);

    // Worst-offending tool by errors — the single biggest win today.
    const errTool = (tools.data?.items ?? [])
      .filter((t) => t.errors > 0)
      .sort((a, b) => b.errors - a.errors)[0];
    if (errTool && errTool.errors >= 2) {
      out.push({
        icon: AlertTriangle,
        tone: 'warn',
        label: `Investigate ${errTool.tool_name}`,
        detail: `${formatCountUnit(errTool.errors, 'error')} across ${formatCount(errTool.calls)} calls`,
        to: `/tool-detail/${encodeURIComponent(errTool.tool_name)}`,
        drillLabel: `Tool · ${errTool.tool_name}`,
      });
    }

    // Cache regression — actionable when sample size is meaningful.
    if (billable >= 10_000 && cacheRate < 0.7) {
      out.push({
        icon: Sparkles,
        tone: 'warn',
        label: 'Lift cache hit rate',
        detail: `${formatPercent(cacheRate)} today · target 70%`,
        to: '/context?tab=cache',
        drillLabel: 'Context · Cache strategy',
      });
    }

    // Project dominance — drill to the heavy project.
    const topProject = projects.data?.items[0];
    if (out.length < 2 && topProject && topProject.share >= 0.6) {
      out.push({
        icon: Flame,
        tone: 'info',
        label: `Focus ${topProject.project}`,
        detail: `${formatPercent(topProject.share)} of today's tokens`,
        to: `/project/${topProject.project}`,
        drillLabel: `Project · ${topProject.project}`,
      });
    }

    return out.slice(0, 2);
  }, [summary.data, projects.data, tools.data]);

  if (suggestions.length === 0) return null;

  return (
    <Card>
      <CardContent className="p-4">
        <div className="mb-3 flex items-baseline gap-2">
          <Sparkles className="h-4 w-4 self-center text-chart-1" />
          <h3 className="text-sm font-semibold tracking-tight">
            Suggested for today
          </h3>
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
            data-grounded
          </span>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {suggestions.map((s, i) => {
            const Icon = s.icon;
            return (
              <button
                key={i}
                type="button"
                data-anchor-id={`today-intent-${i}`}
                onClick={() => drillNav(s.to, s.drillLabel)}
                className={cn(
                  'group flex items-start gap-3 rounded-md border bg-muted/20 px-3 py-2.5 text-left transition-colors hover:bg-accent/40',
                  s.tone === 'warn' && 'border-chart-5/30',
                  s.tone === 'good' && 'border-chart-2/30',
                  s.tone === 'info' && 'border-chart-1/30',
                )}
              >
                <span
                  className={cn(
                    'mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md',
                    s.tone === 'warn' && 'bg-chart-5/15 text-chart-5',
                    s.tone === 'good' && 'bg-chart-2/15 text-chart-2',
                    s.tone === 'info' && 'bg-chart-1/15 text-chart-1',
                  )}
                >
                  <Icon className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">{s.label}</div>
                  <div className="num mt-0.5 text-[11px] text-muted-foreground">
                    {s.detail}
                  </div>
                </div>
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-foreground" />
              </button>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
