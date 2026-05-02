import { Lightbulb } from 'lucide-react';
import { useSummary, useByTool, useBaseline } from '@/hooks/useApi';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { formatPercent, formatCount, formatCountUnit } from '@/lib/format';

type Insight = {
  tone: 'good' | 'warn' | 'note';
  text: string;
  detail?: string;
};

/** Mechanical patterns from today's data. Phase 2.5 swaps in LLM-derived
 *  insights; for now these are deterministic rules over /api/summary,
 *  /api/tools/by-count, and /api/usage/baseline. */
export function PatternsCard({ className }: { className?: string }) {
  const today = useSummary('today');
  const tools = useByTool('today', 8);
  const baseline = useBaseline();

  const loading = today.isLoading || tools.isLoading || baseline.isLoading;
  const insights: Insight[] = loading ? [] : derive({
    cacheHit: today.data?.cache_hit_rate ?? 0,
    errors: today.data?.errors ?? 0,
    tools: tools.data?.items ?? [],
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
              Auto-derived · LLM-extracted patterns land in Phase 2.5
            </CardDescription>
          </div>
          <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
            <span className="num text-2xl font-semibold tracking-tight">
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
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-3/4" />
          </div>
        ) : insights.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing notable today — keep going.
          </p>
        ) : (
          <ul className="space-y-2">
            {insights.map((i, idx) => (
              <li key={idx} className="flex items-start gap-3">
                <Badge variant="outline" className={badgeClass(i.tone)}>
                  {toneLabel(i.tone)}
                </Badge>
                <div className="min-w-0 flex-1">
                  <p className="text-sm">{i.text}</p>
                  {i.detail && (
                    <p className="num text-xs text-muted-foreground">{i.detail}</p>
                  )}
                </div>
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
  pctOfWeekday: number | null | undefined;
}): Insight[] {
  const out: Insight[] = [];
  const total = args.tools.reduce((s, t) => s + t.calls, 0);

  if (args.cacheHit >= 0.95) {
    out.push({ tone: 'good', text: `Cache is excellent at ${formatPercent(args.cacheHit)}.`, detail: 'Prompt-cache structure is paying off.' });
  } else if (args.cacheHit > 0 && args.cacheHit < 0.7) {
    out.push({ tone: 'warn', text: `Cache hit at ${formatPercent(args.cacheHit)} — below 70% target.`, detail: 'Open Context · Cache for the breakpoint advisor.' });
  }

  const top = args.tools[0];
  if (top && top.share >= 0.4) {
    out.push({
      tone: 'note',
      text: `${top.tool_name} dominates today (${formatPercent(top.share)} of ${formatCountUnit(total, 'call')}).`,
      detail: `${formatCountUnit(top.calls, 'call')}${top.errors > 0 ? ` · ${formatCountUnit(top.errors, 'error')}` : ''}.`,
    });
  }

  const errored = args.tools.filter((t) => t.errors > 0);
  if (errored.length === 1 && args.errors >= 3) {
    out.push({
      tone: 'warn',
      text: `All errors today are from ${errored[0].tool_name}.`,
      detail: `Investigate this tool's failure mode first.`,
    });
  }

  if (args.pctOfWeekday != null) {
    if (args.pctOfWeekday >= 130) {
      out.push({
        tone: 'warn',
        text: `Today is ${args.pctOfWeekday.toFixed(0)}% of your weekday average.`,
        detail: 'Heavier than usual — consider why.',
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
