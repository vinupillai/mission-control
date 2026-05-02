// NOTE: surfaced under /library/cohorts as of Dispatch 5 — file name kept
// for git history; rename in a future polish pass.
import { useEffect, useMemo, useState } from 'react';
import { Plus, Save, ArrowLeftRight, Check } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { StatBox } from '@/components/widgets/StatBox';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import { useHarnessCohort, useSessionFacets } from '@/hooks/useApi';
import { formatCount, formatCost, formatTokens, formatPercent, formatPercentRaw, formatDuration } from '@/lib/format';
import { cn } from '@/lib/utils';
import { usePreference, type CohortSpec } from '@/lib/preferences';
import type { HarnessCohortPreview } from '@/lib/api';

/**
 * Cohorts tab — define two cohorts via the local filter grammar
 * (`key:op:value & key:op:value`). Compare them on a single horizontal axis
 * with diverging bars (cohort A left, cohort B right). Definitions live in
 * preferences (mc:prefs:v1) so they survive reloads and stay cross-tab consistent.
 *
 * Visual paradigm: diverging bar chart. Distinct from the other harness tabs.
 */

const SUGGESTIONS: CohortSpec[] = [
  { id: 'all',           name: 'All sessions',         filter: '' },
  { id: 'errors-gt-5',   name: 'Sessions with errors > 5',  filter: 'errors:gt:5' },
  { id: 'expensive',     name: 'Sessions cost > $1',        filter: 'cost:gt:1' },
  { id: 'tool-heavy',    name: 'Tool calls > 30',           filter: 'tools:gt:30' },
  { id: 'long',          name: 'Duration > 10 min',         filter: 'duration_ms:gt:600000' },
];

export function HarnessCohortsTab() {
  const [{ spec: cohortA }, setCohortA] = usePreference('cohorts.A');
  const [{ spec: cohortB }, setCohortB] = usePreference('cohorts.B');

  const a = useHarnessCohort(cohortA.filter);
  const b = useHarnessCohort(cohortB.filter);

  return (
    <div className="space-y-6">
      <Header />
      <div className="grid gap-4 md:grid-cols-2">
        <CohortBuilder side="A" value={cohortA} onChange={(spec) => setCohortA({ spec })} loading={a.isLoading} preview={a.data} />
        <CohortBuilder side="B" value={cohortB} onChange={(spec) => setCohortB({ spec })} loading={b.isLoading} preview={b.data} />
      </div>

      {a.data && b.data ? (
        <DivergingComparison
          aName={cohortA.name} bName={cohortB.name}
          a={a.data} b={b.data}
        />
      ) : (
        <Skeleton className="h-[420px] w-full rounded-lg" />
      )}
    </div>
  );
}

function Header() {
  return (
    <div className="flex items-center justify-between">
      <div>
        <div className="flex items-center">
          <h2 className="text-base font-semibold">Cohort comparison</h2>
          <Badge variant="outline" className="ml-2 text-[10px]">Analytics</Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          Define two cohorts · diverging bars place A on the left, B on the right
        </p>
      </div>
      <ArrowLeftRight className="h-4 w-4 text-muted-foreground" />
    </div>
  );
}

// ─── Builder + preview card ─────────────────────────────────────────────────

function CohortBuilder({
  side, value, onChange, loading, preview,
}: {
  side: 'A' | 'B';
  value: CohortSpec;
  onChange: (next: CohortSpec) => void;
  loading: boolean;
  preview: HarnessCohortPreview | undefined;
}) {
  const facets = useSessionFacets('30d');
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  const dirty = draft.filter !== value.filter || draft.name !== value.name;
  const sideClass = side === 'A' ? 'border-chart-1/40 bg-chart-1/[0.04]' : 'border-chart-2/40 bg-chart-2/[0.04]';
  const sideTone = side === 'A' ? 'text-chart-1' : 'text-chart-2';

  return (
    <Card className={cn('overflow-hidden', sideClass)}>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <span className={cn('text-[10px] uppercase tracking-wider', sideTone)}>Cohort {side}</span>
            <CardTitle className="truncate text-sm">{value.name || '(unnamed)'}</CardTitle>
          </div>
          {dirty && (
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1 text-[11px]"
              onClick={() => onChange(draft)}
            >
              <Save className="h-3 w-3" /> save
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2">
          <Input
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            placeholder="Cohort name"
            className="h-8 text-xs"
          />
          <Input
            value={draft.filter}
            onChange={(e) => setDraft({ ...draft, filter: e.target.value })}
            placeholder="errors:gt:5 & model:eq:claude-opus-4-7"
            className="h-8 font-mono text-xs"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">try</span>
          {SUGGESTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => onChange(s)}
              className="inline-flex items-center gap-1 rounded-full border bg-background px-2 py-0.5 text-[10px] text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
            >
              <Plus className="h-2.5 w-2.5" /> {s.name}
            </button>
          ))}
          {facets.data && facets.data.models.length > 0 && (
            <>
              <span className="ml-1 text-[10px] uppercase tracking-wider text-muted-foreground">models</span>
              {facets.data.models.slice(0, 3).map((m) => (
                <button
                  key={m.model}
                  type="button"
                  onClick={() =>
                    onChange({
                      id: `model-${m.model}`,
                      name: m.model.replace('claude-', ''),
                      filter: `model:eq:${m.model}`,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-full border bg-background px-2 py-0.5 font-mono text-[10px] text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
                >
                  {m.model.replace('claude-', '')}
                </button>
              ))}
            </>
          )}
        </div>

        <div className="grid grid-cols-3 gap-2">
          <StatBox
            kicker="Sessions"
            value={loading ? '—' : formatCount(preview?.summary.sessions ?? 0)}
            tone="default"
          />
          <StatBox
            kicker="Tokens"
            value={loading ? '—' : formatTokens(preview?.summary.tokens ?? 0)}
            tone="default"
          />
          <StatBox
            kicker="Cost"
            value={loading ? '—' : formatCost(preview?.summary.cost_usd ?? 0)}
            tone="default"
          />
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Diverging comparison ──────────────────────────────────────────────────
//
// One horizontal axis per metric. A bar on the left shows cohort A's value;
// a bar on the right shows cohort B's. Width is normalised to the larger of
// the two (so the longer side always reaches the edge), with a delta arrow
// on the dominant side. Numeric labels live on the dominant edge.

type Metric = {
  id: string;
  label: string;
  format: (v: number) => string;
  /** Lower is better — flips arrow tone. */
  lowerIsBetter?: boolean;
  /** Picks the value off the cohort summary. */
  pick: (s: HarnessCohortPreview['summary']) => number;
};

const METRICS: Metric[] = [
  { id: 'sessions',     label: 'Sessions',         format: formatCount,           pick: (s) => s.sessions },
  { id: 'tokens',       label: 'Tokens',           format: formatTokens,          pick: (s) => s.tokens },
  { id: 'cost',         label: 'Total cost',       format: formatCost,            pick: (s) => s.cost_usd },
  { id: 'avg-cost',     label: 'Avg cost / sess',  format: formatCost, lowerIsBetter: true, pick: (s) => s.avg_cost },
  { id: 'avg-tokens',   label: 'Avg tokens / sess',format: formatTokens,          pick: (s) => s.avg_tokens },
  { id: 'tool-calls',   label: 'Tool calls',       format: formatCount,           pick: (s) => s.tool_calls },
  { id: 'errors',       label: 'Errors',           format: formatCount, lowerIsBetter: true, pick: (s) => s.errors },
  { id: 'avg-duration', label: 'Avg session duration', format: (v) => formatDuration(v), pick: (s) => s.avg_duration_ms },
  { id: 'cache-hit',    label: 'Cache hit rate',   format: formatPercent,         pick: (s) => s.cache_hit_rate },
];

function DivergingComparison({
  aName, bName, a, b,
}: {
  aName: string; bName: string;
  a: HarnessCohortPreview; b: HarnessCohortPreview;
}) {
  // Find the biggest-divergence metric — names a specific behaviour rather
  // than handwaving "they differ". Skip metrics where both sides are zero so
  // we don't surface noise on the empty-cohort case.
  const widest = useMemo(() => {
    let best: { metric: typeof METRICS[number]; aV: number; bV: number; ratio: number } | null = null;
    for (const m of METRICS) {
      const av = m.pick(a.summary);
      const bv = m.pick(b.summary);
      if (av === 0 && bv === 0) continue;
      const ratio = Math.abs(av - bv) / Math.max(Math.abs(av), Math.abs(bv), 1e-6);
      if (!best || ratio > best.ratio) best = { metric: m, aV: av, bV: bv, ratio };
    }
    return best;
  }, [a, b]);

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <CardTitle className="text-sm">A vs B</CardTitle>
            <CardDescription className="text-xs">
              Each bar is normalised to the larger of the two cohort values · arrow points to the larger side
            </CardDescription>
          </div>
          <div className="flex items-center gap-3 text-[10px] uppercase tracking-wider text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-2 w-3 rounded-sm bg-chart-1" /> {aName || 'A'}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-2 w-3 rounded-sm bg-chart-2" /> {bName || 'B'}
            </span>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        {METRICS.map((m) => (
          <DivergingRow
            key={m.id}
            metric={m}
            aValue={m.pick(a.summary)}
            bValue={m.pick(b.summary)}
          />
        ))}
        {widest && (
          <Takeaway>
            Biggest gap:{' '}
            <span className="font-semibold not-italic text-foreground">{widest.metric.label}</span>
            {' '}— {aName || 'A'} {widest.metric.format(widest.aV)} vs {bName || 'B'}{' '}
            {widest.metric.format(widest.bV)}{' '}
            ({formatPercentRaw(widest.ratio * 100)} apart).
            {widest.metric.lowerIsBetter
              ? ' Lower is better.'
              : ' Higher is better.'}
          </Takeaway>
        )}
      </CardContent>
    </Card>
  );
}

function DivergingRow({
  metric, aValue, bValue,
}: {
  metric: Metric; aValue: number; bValue: number;
}) {
  const max = Math.max(aValue, bValue, 1e-6);
  const aPct = (aValue / max) * 100;
  const bPct = (bValue / max) * 100;

  // Identity (chart-1 = A, chart-2 = B) is FIXED — the bar colour never
  // flips. Conflating identity with quality (the previous implementation)
  // made the legend lie. Quality is signalled separately by a check-mark
  // icon and a stronger ring on the dominant side.
  const aWins = aValue > bValue;
  const tie = Math.abs(aValue - bValue) < 1e-6;
  const aIsBetter = !tie && (metric.lowerIsBetter ? !aWins : aWins);
  const bIsBetter = !tie && (metric.lowerIsBetter ? aWins : !aWins);

  const delta = bValue === 0 && aValue === 0
    ? null
    : aValue === 0 ? '+∞'
    : bValue === 0 ? '−100%'
    : formatPercentRaw(((aValue - bValue) / bValue) * 100);

  return (
    <div className="grid grid-cols-[170px_1fr_1fr] items-center gap-2">
      <div className="flex flex-col leading-none">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{metric.label}</span>
        {delta != null && (
          <span className={cn('num text-[10px]', tie ? 'text-muted-foreground' : (aWins ? 'text-chart-1' : 'text-chart-2'))}>
            A vs B {delta}
          </span>
        )}
      </div>
      <Tooltip>
        <TooltipTrigger asChild>
          <div className={cn(
            'relative flex h-7 cursor-default items-center justify-end overflow-hidden rounded-md bg-muted/15 ring-1 hover:ring-foreground/20',
            aIsBetter ? 'ring-chart-1/80' : 'ring-border/60',
          )}>
            <span
              aria-hidden
              className="absolute inset-y-0 right-0 rounded-l-md bg-chart-1 transition-[width]"
              style={{ width: `${aPct}%` }}
            />
            {aIsBetter && (
              <Check
                aria-hidden
                className="absolute left-1 top-1/2 z-10 h-3 w-3 -translate-y-1/2 text-chart-1"
              />
            )}
            <span className="relative z-10 px-2 text-[11px] font-medium tabular-nums">
              {metric.format(aValue)}
            </span>
          </div>
        </TooltipTrigger>
        <TooltipContent side="top" className="text-[11px]">
          A · {metric.label}: {metric.format(aValue)}
          {aIsBetter && <span className="ml-1 text-chart-1">· winner</span>}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <div className={cn(
            'relative flex h-7 cursor-default items-center overflow-hidden rounded-md bg-muted/15 ring-1 hover:ring-foreground/20',
            bIsBetter ? 'ring-chart-2/80' : 'ring-border/60',
          )}>
            <span
              aria-hidden
              className="absolute inset-y-0 left-0 rounded-r-md bg-chart-2 transition-[width]"
              style={{ width: `${bPct}%` }}
            />
            {bIsBetter && (
              <Check
                aria-hidden
                className="absolute right-1 top-1/2 z-10 h-3 w-3 -translate-y-1/2 text-chart-2"
              />
            )}
            <span className="relative z-10 px-2 text-[11px] font-medium tabular-nums">
              {metric.format(bValue)}
            </span>
          </div>
        </TooltipTrigger>
        <TooltipContent side="top" className="text-[11px]">
          B · {metric.label}: {metric.format(bValue)}
          {bIsBetter && <span className="ml-1 text-chart-2">· winner</span>}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}


