import { Lightbulb, ArrowRight } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

/**
 * Per-tab insight cards. Every component-tab renders one of these between the
 * header and the first chart so the user reads a plain-English observation +
 * one-click action *before* drilling into the data.
 *
 * Severity drives the lightbulb tint and ring colour — critical (chart-5) for
 * threshold breaches, warn (chart-1) for trend rises, opportunity (chart-2)
 * for un-deployed leverage, info (border) for context-only callouts.
 */
export type Insight = {
  /** A short, plain-English observation derived from real data. */
  observation: string;
  /** One-line recommended action. */
  recommendation: string;
  /** Severity — drives the colour of the lightbulb + ring. */
  severity: 'critical' | 'warn' | 'opportunity' | 'info';
  /**
   * Primary CTA label, e.g. 'View Skill detail'. Optional — when an insight
   * has no actionable target (informational only), drop the CTA entirely
   * rather than fall back to a generic 'Browse charter' destination.
   */
  ctaLabel?: string;
  /** Click handler — opens DrillSheet, navigates to detail route, etc. */
  onCta?: () => void;
  /**
   * Secondary CTA — typically 'Install <primitive>' when a matching primitive
   * exists alongside a primary drill action.
   */
  secondaryCtaLabel?: string;
  onSecondaryCta?: () => void;
};

export function InsightStrip({
  insights,
  loading = false,
  emptyMessage = 'No insights right now — your harness reads quiet on this dimension.',
}: {
  insights: Insight[];
  loading?: boolean;
  emptyMessage?: string;
}) {
  if (loading) {
    return <Skeleton className="h-24 w-full" />;
  }
  if (insights.length === 0) {
    return (
      <Card className="border-dashed bg-muted/10">
        <CardContent className="px-4 py-3 text-center text-[12px] italic text-muted-foreground">
          {emptyMessage}
        </CardContent>
      </Card>
    );
  }

  // Adaptive column count — match the HeroStrip pattern. A single insight
  // takes the full width (no orphan slot at 1/3 width); two insights split
  // the row evenly; three+ wrap into a 3-column grid.
  const visible = insights.slice(0, 3);
  const cols = visible.length === 1 ? 'md:grid-cols-1'
             : visible.length === 2 ? 'md:grid-cols-2'
             :                        'md:grid-cols-3';
  return (
    <div className={cn('grid grid-cols-1 gap-3', cols)}>
      {visible.map((insight, i) => (
        <InsightCard key={i} insight={insight} />
      ))}
    </div>
  );
}

function InsightCard({ insight }: { insight: Insight }) {
  const tone =
    insight.severity === 'critical'    ? { ring: 'border-chart-5/50 bg-chart-5/[0.04]', icon: 'text-chart-5' } :
    insight.severity === 'warn'        ? { ring: 'border-chart-1/50 bg-chart-1/[0.04]', icon: 'text-chart-1' } :
    insight.severity === 'opportunity' ? { ring: 'border-chart-2/40 bg-chart-2/[0.04]', icon: 'text-chart-2' } :
                                         { ring: 'border-border',                       icon: 'text-muted-foreground' };

  return (
    <Card className={cn('flex h-full flex-col border', tone.ring)}>
      <CardContent className="flex flex-1 flex-col gap-2 px-3 py-3">
        <div className="flex items-start gap-2">
          <Lightbulb className={cn('mt-0.5 h-3.5 w-3.5 flex-shrink-0', tone.icon)} />
          <p className="text-[12px] font-medium leading-snug">{insight.observation}</p>
        </div>
        <p className="ml-5 flex-1 text-[11px] text-muted-foreground">{insight.recommendation}</p>
        {(insight.ctaLabel && insight.onCta) || (insight.secondaryCtaLabel && insight.onSecondaryCta) ? (
          <div className="ml-5 mt-auto flex flex-wrap gap-1.5">
            {insight.ctaLabel && insight.onCta && (
              <Button size="sm" className="h-6 px-2 text-[11px]" onClick={insight.onCta}>
                {insight.ctaLabel} <ArrowRight className="ml-1 h-2.5 w-2.5" />
              </Button>
            )}
            {insight.secondaryCtaLabel && insight.onSecondaryCta && (
              <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" onClick={insight.onSecondaryCta}>
                {insight.secondaryCtaLabel}
              </Button>
            )}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
