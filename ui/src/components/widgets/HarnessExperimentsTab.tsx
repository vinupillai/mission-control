import { useMemo, useState } from 'react';
import { FlaskConical, Activity, Pause, CheckCircle2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadingState, LoadingStrip } from '@/components/widgets/charter/loading-states';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { StatBox } from '@/components/widgets/StatBox';
import { PrimitiveRow } from '@/components/widgets/charter/PrimitiveRow';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { InsightStrip, type Insight } from '@/components/widgets/charter/InsightStrip';
import { DrillSheet } from '@/components/widgets/charter/DrillSheet';
import { useHarnessCharter, useHarnessExperiments } from '@/hooks/useApi';
import { pushReturnContext } from '@/lib/return-context';
import { formatCount, formatCost, formatPercent, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import type { CharterPrimitive, HarnessExperiment } from '@/lib/api';

// ─── Bullet chart geometry ──────────────────────────────────────────────────
//
// Range band (gray) = expected outcome window — ±RANGE_PCT around the target.
// Target line       = baseline variant's metric value (the experiment's null
//                     hypothesis — "no change vs control").
// Actual bar        = each variant's observed metric, anchored at zero.
// Colour            = chart-2 if winning relative to direction, chart-5 if
//                     regressing, chart-1 if neutral / inside range band.
//
// TODO: real CI bands when /api/harness/experiments emits per-variant
// confidence intervals — until then, the band is a synthetic ±20% guard.
const RANGE_PCT = 0.2;

export function HarnessExperimentsTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: charter, isLoading: loadingCharter } = useHarnessCharter();
  const { data: experimentsData, isLoading: loadingExperiments } = useHarnessExperiments();
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);
  const [stalledDrillOpen, setStalledDrillOpen] = useState(false);

  // Charter linkage — Experiments is cross-cutting, so we filter primitives
  // by the presence of a charter Improvement number rather than a single
  // component slug. These are the primitives backing each Improvement test.
  const primitives = useMemo(
    () => (charter?.primitives ?? []).filter((p) => p.charter.improvement != null),
    [charter],
  );

  const experiments = experimentsData?.experiments ?? [];

  // Stalled experiments — recomputed for the drill sheet body too.
  const stalledExperiments = useMemo(() => {
    const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;
    const now = Date.now();
    return experiments.filter((e) => {
      if (e.status !== 'running' && e.status !== 'paused') return false;
      const startedAt = new Date(e.started_at).getTime();
      return Number.isFinite(startedAt) && (now - startedAt) > FOURTEEN_DAYS_MS;
    });
  }, [experiments]);

  const experimentsInsights = useMemo<Insight[]>(() => {
    const out: Insight[] = [];

    // A — stalled experiments (no movement in 14+ days). Aggregate insight —
    // open a drill listing them in place so the user can decide ship-or-close.
    if (stalledExperiments.length > 0) {
      out.push({
        observation: `${formatCount(stalledExperiments.length)} experiment${stalledExperiments.length === 1 ? '' : 's'} haven't moved in 14+ days.`,
        recommendation: 'Either ship them as charter improvements or close them out — stale experiments cost mental overhead.',
        severity: 'warn',
        ctaLabel: 'Review stalled experiments',
        onCta: () => setStalledDrillOpen(true),
      });
    }

    // B — charter coverage (improvements without an experiment). Informational
    // — the action is "go define an experiment" which lives in experiments.yml,
    // not the dashboard. Observation alone makes the user check their YAML.
    const totalImprovements = (charter?.primitives ?? []).filter((p) => p.charter.improvement != null).length;
    const testedImprovements = experiments.length;
    if (totalImprovements > 0 && testedImprovements / totalImprovements < 0.3) {
      out.push({
        observation: `Only ${formatCount(testedImprovements)} of ${formatCount(totalImprovements)} charter improvements have an experiment running.`,
        recommendation: 'Charter improvements without an experiment never get validated.',
        severity: 'opportunity',
      });
    }

    // C — no experiments at all → the user genuinely has to start from charter
    // improvements (the source of hypotheses). Push a return-context key so
    // they land back on the Experiments tab when they back out.
    if (experiments.length === 0 && totalImprovements > 0) {
      out.push({
        observation: 'No experiments registered — charter improvements are flying blind.',
        recommendation: `You have ${formatCount(totalImprovements)} charter improvement${totalImprovements === 1 ? '' : 's'} that could anchor a hypothesis.`,
        severity: 'info',
        ctaLabel: 'Browse charter improvements',
        onCta: () => {
          const key = pushReturnContext({
            label: 'Experiments · seeking hypothesis',
            to: '/harness?tab=experiments',
          });
          navigate({ to: `/harness?tab=charter&return=${key}` as never });
        },
      });
    }
    return out;
  }, [experiments, charter, navigate, stalledExperiments]);


  const running = experiments.filter((e) => e.status === 'running').length;
  const paused = experiments.filter((e) => e.status === 'paused').length;
  const done = experiments.filter((e) => e.status === 'completed').length;
  const totalSamples = experiments.reduce(
    (s, e) => s + e.variants.reduce((vs, v) => vs + v.samples, 0), 0,
  );

  const onApplied = () => {
    if (applyTarget) toast.success(`Installed ${applyTarget.title}`);
    setApplyTarget(null);
    qc.invalidateQueries({ queryKey: ['harness-charter'] });
    qc.invalidateQueries({ queryKey: ['actions-log'] });
  };
  const action = applyTarget ? primitiveToActionRequest(applyTarget) : null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <FlaskConical className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Experiments</h2>
            <Badge variant="outline" className="text-[10px]">Cross-cutting · Charter improvements</Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            A/B harness experiments · charter Improvement coverage · range / target / actual per variant
          </p>
        </div>
        {(loadingExperiments || loadingCharter) ? (
          <div className="ml-auto">
            <LoadingStrip label="Loading experiments…" />
          </div>
        ) : null}
      </div>

      {/* Insight strip — observations + one-click actions */}
      <InsightStrip insights={experimentsInsights} loading={loadingExperiments || loadingCharter} />

      {/* Primary viz — bullet chart per experiment */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Variant outcomes · bullet view</CardTitle>
          <CardDescription className="text-xs">
            Range band = ±20% of baseline · target line = baseline value · bar = observed metric · colour =
            winning / regressing / inside range
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingExperiments ? (
            <LoadingState label="Loading variant outcomes…" height="h-64" />
          ) : experiments.length === 0 ? (
            <p className="py-8 text-center text-[11px] italic text-muted-foreground">
              No experiments registered. Define one in <code>experiments.yml</code> to start tracking.
            </p>
          ) : (
            <div className="space-y-5">
              {experiments.map((ex) => (
                <ExperimentBullet key={ex.id} ex={ex} />
              ))}
            </div>
          )}
          <ChartLegend
            className="mt-4"
            items={[
              { kind: 'low',    label: 'expected range (±20% of baseline)' },
              { kind: 'target', label: 'baseline / target line' },
              { kind: 'mid',    label: 'winning' },
              { kind: 'high',   label: 'inside band' },
              { kind: 'peak',   label: 'regressing' },
            ]}
          />
        </CardContent>
      </Card>

      {/* Stat strip */}
      <div className="grid gap-3 md:grid-cols-4">
        <StatBox kicker="Running"   value={formatCount(running)} tone="positive" sub="active experiments" />
        <StatBox kicker="Paused"    value={formatCount(paused)}  tone="warn"     sub="awaiting review" />
        <StatBox kicker="Completed" value={formatCount(done)}    sub="historical archive" />
        <StatBox kicker="Total samples" value={formatCount(totalSamples)} tone="muted" sub="across all variants" />
      </div>

      {/* Improvement primitives ranked */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Improvement primitives</CardTitle>
          <CardDescription className="text-xs">
            Primitives backing charter Improvements being tested · sorted by leverage
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loadingCharter ? (
            <LoadingState label="Loading improvement primitives…" height="h-32" />
          ) : primitives.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">
              No primitives carry a charter <code>improvement</code> mapping yet.
            </p>
          ) : (
            <ul className="space-y-2">
              {[...primitives]
                .sort((a, b) => b.leverage - a.leverage)
                .map((p) => (
                  <PrimitiveRow key={p.id} primitive={p} onApply={() => setApplyTarget(p)} />
                ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {action && applyTarget ? (
        <ActionConfirmSheet
          open={!!applyTarget}
          onOpenChange={(o) => !o && setApplyTarget(null)}
          action={action}
          kind={action.kind}
          onApplied={onApplied}
        />
      ) : null}

      <DrillSheet
        open={stalledDrillOpen}
        onOpenChange={(o) => setStalledDrillOpen(o)}
        kicker="Stalled experiments"
        title={`${formatCount(stalledExperiments.length)} experiment${stalledExperiments.length === 1 ? '' : 's'} stuck for 14+ days`}
        description="Either ship them as charter improvements or close them out — every stale experiment is mental overhead."
        sections={[
          {
            title: 'Stalled list',
            body: stalledExperiments.length === 0 ? (
              <p className="text-[11px] italic text-muted-foreground">No stalled experiments — your queue is fresh.</p>
            ) : (
              <ul className="divide-y rounded-md border">
                {stalledExperiments.map((ex) => (
                  <li key={ex.id} className="flex items-start justify-between gap-3 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{ex.name}</div>
                      <div className="truncate text-[10px] italic text-muted-foreground">{ex.hypothesis}</div>
                    </div>
                    <div className="num shrink-0 text-right text-[10px] text-muted-foreground">
                      <div>{ex.status}</div>
                      <div>started {formatRelativeTime(ex.started_at)}</div>
                    </div>
                  </li>
                ))}
              </ul>
            ),
          },
        ]}
        returnLabel={'Experiments · stalled'}
        returnTo={'/harness?tab=experiments'}
      />
    </div>
  );
}

// ─── Per-experiment bullet block ───────────────────────────────────────────

function ExperimentBullet({ ex }: { ex: HarnessExperiment }) {
  // Baseline = first variant. The remaining variants are the treatments,
  // each rendered as a bullet bar relative to baseline.
  const baseline = ex.variants[0];
  if (!baseline) return null;

  const target = baseline.metric_value;
  // Domain spans 0..max(actual, target) padded by RANGE_PCT.
  const maxActual = Math.max(...ex.variants.map((v) => v.metric_value), target);
  const domainMax = Math.max(target * (1 + RANGE_PCT * 1.5), maxActual * 1.05, 1e-9);
  const x = (v: number) => (v / domainMax) * 100;

  const totalSamples = ex.variants.reduce((s, v) => s + v.samples, 0);

  return (
    <div className="space-y-2 rounded-md border bg-muted/10 p-3">
      <div className="flex items-baseline justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium">{ex.name}</span>
            <StatusBadge status={ex.status} />
          </div>
          <p className="line-clamp-1 text-[11px] italic text-muted-foreground">{ex.hypothesis}</p>
        </div>
        <div className="num shrink-0 text-[10px] text-muted-foreground">
          started {formatRelativeTime(ex.started_at)} · {formatCount(totalSamples)} samples ·{' '}
          {ex.metric_label} ({ex.direction === 'min' ? 'lower wins' : 'higher wins'})
        </div>
      </div>

      <div className="space-y-1.5">
        {ex.variants.map((v, i) => {
          const isBaseline = i === 0;
          const delta = v.metric_value - target;
          const insideBand = Math.abs(delta) <= target * RANGE_PCT;
          const wins = ex.direction === 'min' ? delta < 0 : delta > 0;
          const tone =
            isBaseline   ? 'baseline' :
            insideBand   ? 'inside'   :
            wins         ? 'winning'  :
                           'regressing';
          return (
            <BulletRow
              key={v.name}
              variantName={v.name}
              actual={v.metric_value}
              target={target}
              rangeLo={target * (1 - RANGE_PCT)}
              rangeHi={target * (1 + RANGE_PCT)}
              actualPct={x(v.metric_value)}
              targetPct={x(target)}
              rangeLoPct={x(target * (1 - RANGE_PCT))}
              rangeHiPct={x(target * (1 + RANGE_PCT))}
              tone={tone}
              metricLabel={ex.metric_label}
              metricUnit={ex.metric_unit}
              traffic={v.traffic}
              samples={v.samples}
            />
          );
        })}
      </div>
    </div>
  );
}

type BulletTone = 'baseline' | 'inside' | 'winning' | 'regressing';

function BulletRow({
  variantName, actual, target, rangeLo, rangeHi,
  actualPct, targetPct, rangeLoPct, rangeHiPct,
  tone, metricLabel, metricUnit, traffic, samples,
}: {
  variantName: string;
  actual: number; target: number; rangeLo: number; rangeHi: number;
  actualPct: number; targetPct: number; rangeLoPct: number; rangeHiPct: number;
  tone: BulletTone;
  metricLabel: string; metricUnit: HarnessExperiment['metric_unit'];
  traffic: number; samples: number;
}) {
  const barColour =
    tone === 'baseline'   ? 'bg-muted-foreground/60' :
    tone === 'winning'    ? 'bg-chart-2'             :
    tone === 'inside'     ? 'bg-chart-1'             :
                            'bg-chart-5';
  return (
    <div className="grid grid-cols-[120px_1fr_120px] items-center gap-2">
      <span className="truncate font-mono text-[11px]">{variantName}</span>
      <Tooltip>
        <TooltipTrigger asChild>
          <div className="relative h-5 w-full overflow-hidden rounded-sm bg-muted/20 ring-1 ring-border/60">
            {/* Range band */}
            <span
              aria-hidden
              className="absolute inset-y-0 bg-chart-2/10"
              style={{
                left: `${rangeLoPct}%`,
                width: `${Math.max(0, rangeHiPct - rangeLoPct)}%`,
              }}
            />
            {/* Actual bar */}
            <span
              aria-hidden
              className={cn('absolute inset-y-1 rounded-sm transition-[width]', barColour)}
              style={{ left: 0, width: `${actualPct}%` }}
            />
            {/* Target tick */}
            <span
              aria-hidden
              className="absolute inset-y-0 w-0.5 bg-chart-1"
              style={{ left: `${targetPct}%` }}
            />
          </div>
        </TooltipTrigger>
        <TooltipContent side="top" className="space-y-0.5 text-[11px]">
          <div className="font-medium">{variantName}</div>
          <div className="num text-muted-foreground">
            {metricLabel}: {formatMetric(actual, metricUnit)} ·{' '}
            target {formatMetric(target, metricUnit)} ·{' '}
            band [{formatMetric(rangeLo, metricUnit)}, {formatMetric(rangeHi, metricUnit)}]
          </div>
          <div className="num text-muted-foreground">
            {formatPercent(traffic)} traffic · {formatCount(samples)} samples
          </div>
        </TooltipContent>
      </Tooltip>
      <span className="num text-right text-[11px] tabular-nums">
        {formatMetric(actual, metricUnit)}
      </span>
    </div>
  );
}

function StatusBadge({ status }: { status: HarnessExperiment['status'] }) {
  if (status === 'running') {
    return (
      <Badge className="gap-1 border-chart-2/40 bg-chart-2/10 text-chart-2">
        <Activity className="h-3 w-3" /> running
      </Badge>
    );
  }
  if (status === 'paused') {
    return (
      <Badge className="gap-1 border-chart-1/40 bg-chart-1/10 text-chart-1">
        <Pause className="h-3 w-3" /> paused
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="gap-1 text-muted-foreground">
      <CheckCircle2 className="h-3 w-3" /> completed
    </Badge>
  );
}

function formatMetric(v: number, unit: HarnessExperiment['metric_unit']): string {
  if (unit === 'pct') return formatPercent(v);
  if (unit === 'usd') return formatCost(v);
  return formatCount(Math.round(v));
}
