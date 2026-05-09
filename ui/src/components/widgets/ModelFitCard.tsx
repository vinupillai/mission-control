import { useMemo, useState } from 'react';
import { Activity, ArrowRight, ChevronDown, Layers, TrendingDown } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useModelFit } from '@/hooks/useApi';
import { useDrillNav } from '@/lib/use-drill-nav';
import { formatCost, formatPercentRaw } from '@/lib/format';
import { cn } from '@/lib/utils';
import { motion, AnimatePresence } from 'framer-motion';
import type { ModelFitItem, ModelTier, Range } from '@/lib/api';

type CalibrationMode = 'percentile' | 'static';

type Props = {
  /** Initial range. The card has its own range selector — this just
   *  seeds the first render. Default 30d so a typical user lands on a
   *  meaningful sample (a 7d default returns ≤10 sessions for most
   *  users, which collapses the percentile classifier to static). */
  range?: Range;
};

const RANGES: { value: Range; label: string }[] = [
  { value: '7d',  label: '7d'  },
  { value: '30d', label: '30d' },
  { value: 'all', label: 'All' },
];

/**
 * Per-session model-tier recommendation summary + top retro-savings
 * opportunities. The classifier is heuristic — the dashboard surfaces
 * the *reasons* behind each recommendation (output tokens, distinct
 * tools, errors) so the user can read the logic, not just the verdict.
 *
 * Display rules:
 *   * Header value is the potential savings, tone-coded green when > 0.
 *   * The recommendation distribution renders as a stacked bar (haiku,
 *     sonnet, opus) so the user sees at a glance "most of my sessions
 *     are over-served by Opus" or "I'm well-routed already."
 *   * Top opportunities are listed with their `current → recommended`
 *     transition, the savings, and the dominant blocking reason. Each
 *     row is a button that drills to /session/{id}.
 *   * The disclaimer (pricing-only, no quality / latency simulation)
 *     is the always-visible footer.
 */
export function ModelFitCard({ range: initialRange = '30d' }: Props) {
  const drillNav = useDrillNav();
  const [range, setRange] = useState<Range>(initialRange);
  const [calibration, setCalibration] = useState<CalibrationMode>('percentile');
  const { data, isLoading } = useModelFit(range, calibration);
  const [expandedAll, setExpandedAll] = useState(false);

  const opportunities = useMemo(() => {
    const items = data?.items ?? [];
    return [...items]
      .filter((it) => it.savings > 0)
      .sort((a, b) => b.savings - a.savings);
  }, [data]);

  if (isLoading || !data) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <Skeleton className="h-5 w-1/3" />
        </CardHeader>
        <CardContent>
          <Skeleton className="h-32 w-full" />
        </CardContent>
      </Card>
    );
  }

  const summary = data.summary;
  const hasSpend = summary.total_actual_cost > 0;
  const hasSavings = summary.potential_savings > 0;
  const visible = expandedAll ? opportunities : opportunities.slice(0, 5);
  const hidden = Math.max(0, opportunities.length - 5);

  return (
    <Card className={cn(hasSavings && 'border-chart-2/30')}>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-sm">
              <Activity className="h-3.5 w-3.5 text-chart-2" />
              Model fit · last {range}
            </CardTitle>
            <CardDescription className="text-xs">
              Heuristic recommendation per session based on{' '}
              <strong className="text-foreground/80">output tokens</strong>,{' '}
              <strong className="text-foreground/80">distinct tools</strong>, and{' '}
              <strong className="text-foreground/80">errors</strong>. Pricing-only —
              no quality or retry simulation; cache reuse held constant. Treat
              the savings figure as an upper-bound estimate.
            </CardDescription>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {/* Range selector — widens the analysis window. Default 30d
                gives the percentile classifier enough sample to be honest;
                7d collapses to static for typical users. */}
            <Tabs value={range} onValueChange={(v) => setRange(v as Range)}>
              <TabsList className="h-8">
                {RANGES.map((r) => (
                  <TabsTrigger key={r.value} value={r.value} className="h-6 px-3 text-xs">
                    {r.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            {/* Calibration toggle — flip between per-user percentile and
                fixed static thresholds. The third state (auto-static when
                sample is too small) appears as a passive label. */}
            <CalibrationToggle
              value={calibration}
              onChange={setCalibration}
              autoFallback={data.calibration.startsWith('static') && calibration === 'percentile'}
            />
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Stat strip — the three numbers that matter at a glance. */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <StatBox
            kicker="Could save"
            value={formatCost(summary.potential_savings)}
            sub={
              hasSpend
                ? `${formatPercentRaw(summary.savings_pct)} of ${formatCost(summary.total_actual_cost)}`
                : 'no spend in window'
            }
            tone={hasSavings ? 'positive' : 'neutral'}
          />
          <StatBox
            kicker="Sessions analysed"
            value={summary.sessions.toString()}
            sub={`${opportunities.length} downgrade candidate${opportunities.length === 1 ? '' : 's'}`}
          />
          <StatBox
            kicker="Where sessions land"
            value={
              <TierBreakdown
                haiku={summary.by_recommended_tier.haiku}
                sonnet={summary.by_recommended_tier.sonnet}
                opus={summary.by_recommended_tier.opus}
              />
            }
            sub="recommended tier per session"
          />
        </div>

        {/* Top opportunities */}
        {opportunities.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No downgrade opportunities found. Every session in the window had a
            complexity profile that justifies its current tier.
          </p>
        ) : (
          <div className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-xs font-medium text-foreground/80">
                Top opportunities ({opportunities.length})
              </h3>
              {hidden > 0 && (
                <button
                  type="button"
                  onClick={() => setExpandedAll((v) => !v)}
                  className="num inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                >
                  {expandedAll ? 'Show top 5' : `Show all ${opportunities.length}`}
                  <ChevronDown
                    className={cn(
                      'h-3 w-3 transition-transform',
                      expandedAll && 'rotate-180',
                    )}
                  />
                </button>
              )}
            </div>
            <AnimatePresence initial={false}>
              <motion.div
                key={expandedAll ? 'all' : 'top5'}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="space-y-1"
              >
                {visible.map((it) => (
                  <OpportunityRow
                    key={it.session_id}
                    item={it}
                    onClick={() =>
                      drillNav(
                        `/session/${it.session_id}`,
                        `Session · ${it.project ?? it.session_id.slice(0, 6)}`,
                      )
                    }
                  />
                ))}
              </motion.div>
            </AnimatePresence>
          </div>
        )}

        <p className="text-[11px] text-muted-foreground">
          {data.disclaimer}
        </p>
      </CardContent>
    </Card>
  );
}

function CalibrationToggle({
  value,
  onChange,
  autoFallback,
}: {
  value: CalibrationMode;
  onChange: (m: CalibrationMode) => void;
  autoFallback: boolean;
}) {
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="inline-flex overflow-hidden rounded-md border border-border/60 text-[10px] uppercase tracking-wider">
        <button
          type="button"
          onClick={() => onChange('percentile')}
          className={cn(
            'px-2 py-1 transition-colors',
            value === 'percentile'
              ? 'bg-chart-2/15 text-chart-2'
              : 'text-muted-foreground hover:bg-muted/40 hover:text-foreground',
          )}
          title="Cutoffs derived from your own session distribution (bottom 30% by output tokens → Haiku candidates, etc.)"
        >
          your sessions
        </button>
        <button
          type="button"
          onClick={() => onChange('static')}
          className={cn(
            'border-l border-border/60 px-2 py-1 transition-colors',
            value === 'static'
              ? 'bg-chart-2/15 text-chart-2'
              : 'text-muted-foreground hover:bg-muted/40 hover:text-foreground',
          )}
          title="Fixed cutoffs anchored to typical Claude Code session profiles (output < 100K → Haiku, < 2M → Sonnet)"
        >
          static
        </button>
      </div>
      {autoFallback && (
        <span className="text-[9px] italic text-muted-foreground">
          sample too small — using static
        </span>
      )}
    </div>
  );
}

function OpportunityRow({
  item,
  onClick,
}: {
  item: ModelFitItem;
  onClick: () => void;
}) {
  const project = (item.project ?? item.session_id.slice(0, 8)) as string;
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex w-full items-center gap-3 rounded-md border border-border/40 bg-card/40 px-3 py-2 text-left transition-colors hover:bg-muted/40"
    >
      <Layers className="h-3.5 w-3.5 shrink-0 text-chart-2" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-xs">
          <span className="truncate font-medium">{project}</span>
          <TierTransition from={item.current_tier} to={item.recommended_tier} />
        </div>
        <div className="num truncate text-[11px] text-muted-foreground">
          {item.reasons.slice(0, 2).join(' · ')}
        </div>
      </div>
      <div className="num shrink-0 text-right">
        <div className="text-xs font-semibold text-chart-2">
          −{formatCost(item.savings)}
        </div>
        <div className="text-[10px] text-muted-foreground">
          {formatCost(item.current_cost)} → {formatCost(item.recommended_cost)}
        </div>
      </div>
      <ArrowRight className="h-3 w-3 shrink-0 text-muted-foreground/40 transition-colors group-hover:text-foreground" />
    </button>
  );
}

function TierTransition({
  from,
  to,
}: {
  from: ModelTier | null;
  to: ModelTier;
}) {
  if (!from || from === to) {
    return <TierBadge tier={to} />;
  }
  return (
    <span className="inline-flex items-center gap-1">
      <TierBadge tier={from} muted />
      <ArrowRight className="h-2.5 w-2.5 text-muted-foreground" />
      <TierBadge tier={to} />
    </span>
  );
}

function TierBadge({ tier, muted = false }: { tier: ModelTier; muted?: boolean }) {
  const tone =
    muted
      ? 'border-border text-muted-foreground'
      : tier === 'haiku'
        ? 'border-chart-2/40 text-chart-2'
        : tier === 'sonnet'
          ? 'border-chart-1/40 text-chart-1'
          : 'border-chart-5/40 text-chart-5';
  return (
    <Badge variant="outline" className={cn('text-[9px] uppercase tracking-wider', tone)}>
      {tier}
    </Badge>
  );
}

function TierBreakdown({
  haiku,
  sonnet,
  opus,
}: {
  haiku: number;
  sonnet: number;
  opus: number;
}) {
  const total = haiku + sonnet + opus || 1;
  // Three explicit rows — count, label, share. The previous tiny stacked
  // bar had cryptic colors and no inline numbers; this is wide enough to
  // be self-explanatory without a tooltip.
  const rows: { tier: 'haiku' | 'sonnet' | 'opus'; count: number; tone: string }[] = [
    { tier: 'haiku',  count: haiku,  tone: 'bg-chart-2' },
    { tier: 'sonnet', count: sonnet, tone: 'bg-chart-1' },
    { tier: 'opus',   count: opus,   tone: 'bg-chart-5' },
  ];
  return (
    <div className="mt-1 space-y-0.5">
      {rows.map((r) => (
        <div key={r.tier} className="flex items-center gap-2 text-[11px]">
          <span className={cn('inline-block h-1.5 w-1.5 shrink-0 rounded-full', r.tone)} />
          <span className="num w-3 shrink-0 text-right tabular-nums text-foreground/80">{r.count}</span>
          <span className="capitalize text-muted-foreground">{r.tier}</span>
          <span className="ml-auto text-[10px] text-muted-foreground tabular-nums">
            {Math.round((r.count / total) * 100)}%
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * Lightweight stat box for the top-of-card summary strip. Keeps the same
 * shape across all three columns so the eye scans them as a row, not a
 * grid of mismatched tiles. Tone-coded variant when the value carries
 * meaning ("could save $X" → green when > 0).
 */
function StatBox({
  kicker,
  value,
  sub,
  tone,
}: {
  kicker: string;
  value: React.ReactNode;
  sub: React.ReactNode;
  tone?: 'positive' | 'destructive' | 'neutral';
}) {
  const tonePill =
    tone === 'positive'
      ? 'text-chart-2'
      : tone === 'destructive'
        ? 'text-destructive'
        : '';
  const Icon =
    tone === 'positive' ? TrendingDown : null;
  return (
    <div className="rounded-md border border-border/50 bg-card/40 px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
        {Icon && <Icon className={cn('h-3 w-3', tonePill)} />}
        <span className="truncate">{kicker}</span>
      </div>
      <div className={cn('num mt-1 text-base font-semibold', tonePill)}>{value}</div>
      <div className="num text-[11px] text-muted-foreground">{sub}</div>
    </div>
  );
}
