import { useState, useEffect, useMemo } from 'react';
import { AlertTriangle, ArrowUpRight, Flame, Pin, Sparkles } from 'lucide-react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { usePreference } from '@/lib/preferences';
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

/** Owl's-lens redesign — answers "what's the highest-leverage thing to do
 *  right now?" Combines an editable intent line (kept) with one or two
 *  data-grounded action chips that point to the specific item that needs
 *  attention today. */
export function TodaysIntent() {
  const drillNav = useDrillNav();
  const [today, setToday] = usePreference('today');
  const [draft, setDraft] = useState(today.intent);
  const summary = useSummary('today');
  const projects = useByProject('today', 5);
  const tools = useByTool('today', 8);

  // Push prefs only when user pauses typing.
  useEffect(() => {
    if (draft === today.intent) return;
    const id = window.setTimeout(() => setToday({ intent: draft }), 400);
    return () => window.clearTimeout(id);
  }, [draft, today.intent, setToday]);

  // Compute the top 1-2 highest-leverage suggestions for *today* — grounded
  // in real numbers, with a destination drill that matches the named entity.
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
    if (out.length === 0 && topProject && topProject.share >= 0.6) {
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

  return (
    <Card>
      <CardContent className="flex flex-col gap-3 p-4 md:flex-row md:items-center">
        <div className="flex flex-1 items-center gap-3">
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="flex h-5 w-5 cursor-help items-center justify-center">
                <Pin className="h-3.5 w-3.5 text-chart-1" />
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-xs text-[11px]">
              Pinned for today only. Reset at local midnight. Use it as a
              one-line objective the dashboard can hold you to.
            </TooltipContent>
          </Tooltip>
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value.slice(0, 240))}
            placeholder="What are you trying to do today?"
            className="border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
          />
          <span className="num text-[10px] text-muted-foreground tabular-nums">
            {draft.length}/240
          </span>
        </div>

        {suggestions.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 md:border-l md:pl-3">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Suggested
            </span>
            {suggestions.map((s, i) => {
              const Icon = s.icon;
              return (
                <Tooltip key={i}>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => drillNav(s.to, s.drillLabel)}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors hover:bg-accent/40',
                        s.tone === 'warn' && 'border-chart-5/40 text-chart-5',
                        s.tone === 'good' && 'border-chart-2/40 text-chart-2',
                        s.tone === 'info' && 'border-chart-1/40 text-chart-1',
                      )}
                    >
                      <Icon className="h-3 w-3" />
                      {s.label}
                      <ArrowUpRight className="h-3 w-3" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top" className="text-[11px]">
                    {s.detail}
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
