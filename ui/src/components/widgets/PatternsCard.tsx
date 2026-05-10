import { ArrowUpRight, Lightbulb } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import { useSummary, useByTool, useBaseline, useByProject } from '@/hooks/useApi';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { LoadingRow } from './charter/loading-states';
import { cn } from '@/lib/utils';
import { formatPercent, formatCount, formatCountUnit } from '@/lib/format';

type Insight = {
  tone: 'good' | 'warn' | 'note';
  text: string;
  detail?: string;
  /** Optional CTA — drill destination + label. */
  cta?: { label: string; to: string; isHubSwitch?: boolean };
};

/** Mechanical patterns from today's data. Owl's-lens upgrade — every
 *  pattern now points at a specific drill destination so the user can act
 *  on the named entity without hunting for it. Phase 2.5 swaps in
 *  LLM-derived insights; the surface contract stays the same. */
export function PatternsCard({ className }: { className?: string }) {
  const today = useSummary('today');
  const tools = useByTool('today', 8);
  const projects = useByProject('today', 5);
  const baseline = useBaseline();
  const navigate = useNavigate();
  const drillNav = useDrillNav();

  const loading = today.isLoading || tools.isLoading || baseline.isLoading;
  const insights: Insight[] = loading ? [] : derive({
    cacheHit: today.data?.cache_hit_rate ?? 0,
    errors: today.data?.errors ?? 0,
    tools: tools.data?.items ?? [],
    projects: projects.data?.items ?? [],
    pctOfWeekday: baseline.data?.pct_of_weekday_avg,
  });

  return (
    <Card className={cn('flex h-full flex-col', className)}>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Lightbulb className="h-3.5 w-3.5 text-chart-4" />
              Patterns from today
            </CardTitle>
            <CardDescription className="text-xs">
              Auto-derived · click any pattern to drill into the source
            </CardDescription>
          </div>
          <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
            <span className="num text-xl sm:text-2xl font-semibold tracking-tight">
              {formatCount(insights.length)}
            </span>
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              {insights.length === 1 ? 'pattern' : 'patterns'}
            </span>
          </span>
        </div>
      </CardHeader>
      <CardContent className="flex-1">
        {loading ? (
          <div className="space-y-2">
            <LoadingRow />
            <LoadingRow />
          </div>
        ) : insights.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing notable today — keep going.
          </p>
        ) : (
          <ul className="space-y-2">
            {insights.map((i, idx) => (
              <li key={idx}>
                <button
                  type="button"
                  disabled={!i.cta}
                  data-anchor-id={i.cta ? `pattern-insight-${idx}` : undefined}
                  onClick={() => {
                    if (!i.cta) return;
                    if (i.cta.isHubSwitch) navigate({ to: i.cta.to as never });
                    else drillNav(i.cta.to, `Pattern · ${i.cta.label}`);
                  }}
                  className={cn(
                    'flex w-full items-start gap-3 rounded-md px-1.5 py-1.5 text-left transition-colors',
                    i.cta && 'cursor-pointer hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none',
                    !i.cta && 'cursor-default',
                  )}
                >
                  <Badge variant="outline" className={badgeClass(i.tone)}>
                    {toneLabel(i.tone)}
                  </Badge>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm">{i.text}</p>
                    {i.detail && (
                      <p className="num text-xs text-muted-foreground">{i.detail}</p>
                    )}
                  </div>
                  {i.cta && (
                    <ArrowUpRight className="mt-1 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function derive(args: {
  cacheHit: number;
  errors: number;
  tools: { tool_name: string; calls: number; share: number; errors: number }[];
  projects: { project: string; share: number }[];
  pctOfWeekday: number | null | undefined;
}): Insight[] {
  const out: Insight[] = [];
  const total = args.tools.reduce((s, t) => s + t.calls, 0);

  if (args.cacheHit >= 0.95) {
    out.push({
      tone: 'good',
      text: `Cache is excellent at ${formatPercent(args.cacheHit)}.`,
      detail: 'Prompt-cache structure is paying off.',
      cta: { label: 'Cache strategy', to: '/context?tab=cache', isHubSwitch: true },
    });
  } else if (args.cacheHit > 0 && args.cacheHit < 0.7) {
    out.push({
      tone: 'warn',
      text: `Cache hit at ${formatPercent(args.cacheHit)} — below 70% target.`,
      detail: 'Open Context · Cache for the breakpoint advisor.',
      cta: { label: 'Cache advisor', to: '/context?tab=cache', isHubSwitch: true },
    });
  }

  const top = args.tools[0];
  if (top && top.share >= 0.4) {
    out.push({
      tone: 'note',
      text: `${top.tool_name} dominates today (${formatPercent(top.share)} of ${formatCountUnit(total, 'call')}).`,
      detail: `${formatCountUnit(top.calls, 'call')}${top.errors > 0 ? ` · ${formatCountUnit(top.errors, 'error')}` : ''}.`,
      cta: { label: top.tool_name, to: `/tool-detail/${encodeURIComponent(top.tool_name)}` },
    });
  }

  const errored = args.tools.filter((t) => t.errors > 0);
  if (errored.length === 1 && args.errors >= 3) {
    out.push({
      tone: 'warn',
      text: `All errors today are from ${errored[0].tool_name}.`,
      detail: `Investigate this tool's failure mode first.`,
      cta: { label: errored[0].tool_name, to: `/tool-detail/${encodeURIComponent(errored[0].tool_name)}` },
    });
  }

  // Project dominance — drill to the heavy project view.
  const topProject = args.projects[0];
  if (topProject && topProject.share >= 0.7 && args.projects.length > 1) {
    out.push({
      tone: 'note',
      text: `${topProject.project} carries ${formatPercent(topProject.share)} of today's work.`,
      detail: 'Single-project day — context-switch overhead is low.',
      cta: { label: topProject.project, to: `/project/${topProject.project}` },
    });
  }

  if (args.pctOfWeekday != null) {
    if (args.pctOfWeekday >= 130) {
      out.push({
        tone: 'warn',
        text: `Today is ${args.pctOfWeekday.toFixed(0)}% of your weekday average.`,
        detail: 'Heavier than usual — consider why.',
        cta: { label: 'Cost detail', to: '/cost-detail' },
      });
    } else if (args.pctOfWeekday <= 50) {
      out.push({
        tone: 'note',
        text: `Today is ${args.pctOfWeekday.toFixed(0)}% of your weekday average.`,
        detail: 'Quieter than usual.',
      });
    }
  }

  return out;
}

function toneLabel(t: Insight['tone']): string {
  return t === 'good' ? 'good' : t === 'warn' ? 'watch' : 'note';
}

function badgeClass(t: Insight['tone']): string {
  if (t === 'good') return 'border-chart-2/50 text-chart-2';
  if (t === 'warn') return 'border-destructive/50 text-destructive';
  return 'border-border text-muted-foreground';
}
