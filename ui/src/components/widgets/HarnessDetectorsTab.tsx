import { useNavigate } from '@tanstack/react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Badge } from '@/components/ui/badge';
import { StatBox } from '@/components/widgets/StatBox';
import { useHarnessDetectors } from '@/hooks/useApi';
import { formatCount, formatPercent, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { HarnessDetector, HarnessDetectorTool } from '@/lib/api';

/**
 * Detectors tab — top: tool-selection accuracy ribbon.
 * Below: a 2-up grid of detector cards, each a 2x2 confusion matrix
 * heatmap (TP / FP / FN / TN) sized + tinted by count, with a side
 * accuracy gauge and trace-out chips for FP/FN rate.
 *
 * Visual paradigm: heatmap grid. Distinct from the other harness tabs.
 */
export function HarnessDetectorsTab() {
  const { data, isLoading } = useHarnessDetectors();
  if (isLoading || !data) return <Loading />;

  return (
    <div className="space-y-6">
      <Header
        accuracy={data.tool_selection.overall_accuracy}
        calls={data.tool_selection.total_calls}
        errors={data.tool_selection.total_errors}
        detectors={data.detectors.length}
      />
      <ToolSelectionRibbon tools={data.tool_selection.tools} />
      <div className="grid gap-4 md:grid-cols-2">
        {data.detectors.map((d) => (
          <DetectorCard key={d.id} d={d} />
        ))}
      </div>
    </div>
  );
}

function Header({
  accuracy, calls, errors, detectors,
}: {
  accuracy: number; calls: number; errors: number; detectors: number;
}) {
  return (
    <div className="flex items-end justify-between">
      <div>
        <div className="flex items-center">
          <h2 className="text-base font-semibold">Detector quality</h2>
          <Badge variant="outline" className="ml-2 text-[10px]">Cross-cutting · Sensor</Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          Confusion matrix per detector · tool-selection accuracy across the live tool surface
        </p>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <StatBox kicker="Tool accuracy" value={formatPercent(accuracy)} tone="positive" />
        <StatBox kicker="Calls / 30d"   value={formatCount(calls)} tone="default" />
        <StatBox kicker="Detectors"     value={formatCount(detectors)} sub={`${formatCount(errors)} call errors`} tone="default" />
      </div>
    </div>
  );
}

// ─── Tool-selection accuracy ribbon ─────────────────────────────────────────
//
// One row per top tool · width = call share · fill colour = accuracy band
// (chart-2 high → chart-1 mid → chart-5 low). Hover for the detail card.

function ToolSelectionRibbon({ tools }: { tools: HarnessDetectorTool[] }) {
  const navigate = useNavigate();
  const total = tools.reduce((s, t) => s + t.calls, 0) || 1;
  if (tools.length === 0) {
    return (
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Tool-selection accuracy</CardTitle>
          <CardDescription className="text-xs">No tool-call activity in the last 30 days.</CardDescription>
        </CardHeader>
      </Card>
    );
  }
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <CardTitle className="text-sm">Tool-selection accuracy</CardTitle>
            <CardDescription className="text-xs">
              Per-tool accuracy = 1 − error / call · width = call share
            </CardDescription>
          </div>
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
            top {tools.length} tools · last 30 d
          </span>
        </div>
      </CardHeader>
      <CardContent>
        <div className="flex h-9 w-full overflow-hidden rounded-md ring-1 ring-border">
          {tools.map((t) => {
            const widthPct = (t.calls / total) * 100;
            return (
              <Tooltip key={t.tool_name}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => navigate({ to: `/tool-detail/${encodeURIComponent(t.tool_name)}` as never })}
                    className={cn(
                      'h-full transition-opacity hover:opacity-75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/40',
                      accuracyTier(t.accuracy),
                    )}
                    style={{ width: `${widthPct}%` }}
                    aria-label={`${t.tool_name} ${formatPercent(t.accuracy)} accuracy`}
                  />
                </TooltipTrigger>
                <TooltipContent side="top" className="space-y-0.5 text-[11px]">
                  <div className="font-medium">{t.tool_name}</div>
                  <div className="num text-muted-foreground">
                    {formatCount(t.calls)} calls · {formatCount(t.errors)} errors
                  </div>
                  <div className={cn('num font-medium', accuracyTextTier(t.accuracy))}>
                    {formatPercent(t.accuracy)} accuracy
                  </div>
                  <div className="text-[10px] text-muted-foreground">click → tool detail</div>
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted-foreground">
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-2 w-3 rounded-sm bg-chart-2" /> ≥ 95%
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-2 w-3 rounded-sm bg-chart-1" /> 85–95%
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-2 w-3 rounded-sm bg-chart-5" /> &lt; 85%
            </span>
          </div>
          <span className="num">total {formatCount(total)} calls</span>
        </div>
      </CardContent>
    </Card>
  );
}

function accuracyTier(acc: number): string {
  if (acc >= 0.95) return 'bg-chart-2';
  if (acc >= 0.85) return 'bg-chart-1';
  return 'bg-chart-5';
}

function accuracyTextTier(acc: number): string {
  if (acc >= 0.95) return 'text-chart-2';
  if (acc >= 0.85) return 'text-chart-1';
  return 'text-chart-5';
}

// ─── Confusion matrix card ──────────────────────────────────────────────────
//
// 2x2 grid: TP (top-left, positive) | FP (top-right, warn) /
//           FN (bot-left, peak)     | TN (bot-right, muted).
// Cells size and tint scale with relative count within the card so the
// shape of the matrix communicates quickly.

function DetectorCard({ d }: { d: HarnessDetector }) {
  const total = d.tp_count + d.fp_count + d.fn_count + d.tn_count || 1;
  const pos = d.tp_count + d.fn_count;
  const neg = d.fp_count + d.tn_count;
  const precision = d.tp_count / Math.max(d.tp_count + d.fp_count, 1);
  const recall    = d.tp_count / Math.max(d.tp_count + d.fn_count, 1);
  const f1 = (2 * precision * recall) / Math.max(precision + recall, 1e-9);

  return (
    <Card className="overflow-hidden">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm">{d.name}</CardTitle>
              <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
                {d.kind}
              </Badge>
            </div>
            <CardDescription className="text-xs">
              {formatCount(total)} classifications · last run {formatRelativeTime(d.last_run)}
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* Confusion matrix carries the visual weight; the gauge previously
            here duplicated what TP/TN already encode (DNA 20d — one paradigm
            per panel). Accuracy now sits as a thin inline bar next to the
            quality numerics. */}
        <ConfusionMatrix d={d} total={total} />
        <AccuracyBar value={d.accuracy} target={0.9} />
        <div className="grid grid-cols-4 gap-2">
          <StatBox kicker="Precision" value={formatPercent(precision)} tone="default" />
          <StatBox kicker="Recall"    value={formatPercent(recall)}    tone="default" />
          <StatBox kicker="F1"        value={formatPercent(f1)}        tone="default" />
          <StatBox
            kicker="FP / FN"
            value={`${formatPercent(d.fp_rate)} / ${formatPercent(d.fn_rate)}`}
            tone={d.fp_rate > d.fn_rate ? 'warn' : 'peak'}
          />
        </div>
        <div className="flex items-center justify-between text-[10px] text-muted-foreground">
          <span>{formatCount(pos)} actual positives · {formatCount(neg)} actual negatives</span>
          <span className="num">P {formatPercent(pos / total)} · N {formatPercent(neg / total)}</span>
        </div>
      </CardContent>
    </Card>
  );
}

// Thin horizontal accuracy bar — replaces the per-card Gauge so each detector
// surface stays on a single visual paradigm (the confusion-matrix heatmap).
function AccuracyBar({ value, target }: { value: number; target: number }) {
  const widthPct = Math.max(0, Math.min(100, value * 100));
  const targetPct = Math.max(0, Math.min(100, target * 100));
  const tone = value >= 0.95 ? 'bg-chart-2'
              : value >= 0.85 ? 'bg-chart-1'
              :                  'bg-chart-5';
  const textTone = value >= 0.95 ? 'text-chart-2'
                  : value >= 0.85 ? 'text-chart-1'
                  :                   'text-chart-5';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="grid grid-cols-[60px_minmax(0,1fr)_auto] items-center gap-2 rounded-md border bg-muted/15 px-2 py-1.5">
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Accuracy</span>
          <div className="relative h-2 w-full overflow-hidden rounded-full bg-muted/40">
            <div className={cn('h-full transition-all', tone)} style={{ width: `${widthPct}%` }} />
            <span
              aria-hidden
              className="absolute inset-y-0 w-px bg-foreground/40"
              style={{ left: `${targetPct}%` }}
            />
          </div>
          <span className={cn('num text-[11px] font-semibold tabular-nums', textTone)}>
            {formatPercent(value)}
          </span>
        </div>
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        <div className="num">accuracy {formatPercent(value)} · target {formatPercent(target)}</div>
      </TooltipContent>
    </Tooltip>
  );
}

function ConfusionMatrix({ d, total }: { d: HarnessDetector; total: number }) {
  // Heat intensity scales each cell against the matrix max, capped so even
  // a tiny FP cell still has a visible tint when others dominate.
  const max = Math.max(d.tp_count, d.fp_count, d.fn_count, d.tn_count, 1);
  const cells = [
    { id: 'tp', label: 'True positive',  pos: 'top-left',     count: d.tp_count, base: 'chart-2' },
    { id: 'fp', label: 'False positive', pos: 'top-right',    count: d.fp_count, base: 'chart-1' },
    { id: 'fn', label: 'False negative', pos: 'bottom-left',  count: d.fn_count, base: 'chart-5' },
    { id: 'tn', label: 'True negative',  pos: 'bottom-right', count: d.tn_count, base: 'muted' },
  ];

  const rowLabel: React.CSSProperties = {
    writingMode: 'vertical-rl',
    transform: 'rotate(180deg)',
  };
  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-[24px_1fr_1fr] gap-1 text-[9px] uppercase tracking-wider text-muted-foreground">
        <span />
        <span className="text-center">predicted +</span>
        <span className="text-center">predicted −</span>
      </div>
      <div className="grid grid-cols-[24px_1fr_1fr] gap-1">
        <span style={rowLabel} className="self-center justify-self-center text-[9px] uppercase tracking-wider text-muted-foreground">actual +</span>
        <MatrixCell cell={cells[0]} max={max} total={total} />
        <MatrixCell cell={cells[1]} max={max} total={total} />
        <span style={rowLabel} className="self-center justify-self-center text-[9px] uppercase tracking-wider text-muted-foreground">actual −</span>
        <MatrixCell cell={cells[2]} max={max} total={total} />
        <MatrixCell cell={cells[3]} max={max} total={total} />
      </div>
    </div>
  );
}

function MatrixCell({
  cell, max, total,
}: {
  cell: { id: string; label: string; count: number; base: string };
  max: number;
  total: number;
}) {
  const intensity = Math.max(0.12, cell.count / max);
  // The base colour lookup — text-* drives currentColor for the bar fill.
  const tint = baseTintClass(cell.base);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={cn(
            'group relative flex h-20 flex-col justify-between rounded-md border p-2 text-left transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/40',
            tint.border,
          )}
          aria-label={`${cell.label} ${formatCount(cell.count)}`}
        >
          {/* Heat fill — opacity scales with cell count */}
          <span
            aria-hidden
            className={cn('absolute inset-0 rounded-md transition-opacity', tint.bg)}
            style={{ opacity: intensity }}
          />
          <span className="relative flex items-center justify-between text-[10px] uppercase tracking-wider">
            <span className={tint.text}>{labelOf(cell.id)}</span>
            <span className="text-muted-foreground/70 num">{formatPercent(cell.count / total)}</span>
          </span>
          <span className={cn('relative num text-2xl font-semibold tracking-tight', tint.text)}>
            {formatCount(cell.count)}
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        <div className="font-medium">{cell.label}</div>
        <div className="num text-muted-foreground">
          {formatCount(cell.count)} of {formatCount(total)} · {formatPercent(cell.count / total)}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function labelOf(id: string): string {
  return ({ tp: 'TP', fp: 'FP', fn: 'FN', tn: 'TN' } as const)[id as 'tp' | 'fp' | 'fn' | 'tn'];
}

function baseTintClass(base: string): { border: string; bg: string; text: string } {
  switch (base) {
    case 'chart-2': return { border: 'border-chart-2/30', bg: 'bg-chart-2/30', text: 'text-chart-2' };
    case 'chart-1': return { border: 'border-chart-1/30', bg: 'bg-chart-1/30', text: 'text-chart-1' };
    case 'chart-5': return { border: 'border-chart-5/30', bg: 'bg-chart-5/30', text: 'text-chart-5' };
    default:        return { border: 'border-border',      bg: 'bg-muted/40',   text: 'text-muted-foreground' };
  }
}

function Loading() {
  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between">
        <div className="space-y-2">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-3 w-72" />
        </div>
        <Skeleton className="h-12 w-72" />
      </div>
      <Skeleton className="h-32 w-full rounded-lg" />
      <div className="grid gap-4 md:grid-cols-2">
        {Array.from({ length: 6 }).map((_, i) => (
          <Skeleton key={i} className="h-72 rounded-lg" />
        ))}
      </div>
    </div>
  );
}

