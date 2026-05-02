import { useMemo, useState } from 'react';
import { ArrowRight, TrendingDown, TrendingUp, AlertTriangle, Sparkles } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { useContextDegradation } from '@/hooks/useApi';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ChartLegend, type LegendItem } from '@/components/charts/ChartLegend';
import { StatBox } from './StatBox';
import { Takeaway } from './charter/Takeaway';
import { LoadingState } from './charter/loading-states';
import { cn } from '@/lib/utils';
import {
  formatPercent, formatPercentRaw, formatDuration, formatCount,
} from '@/lib/format';
import { usePreference } from '@/lib/preferences';
import type { ContextDegradation, Range } from '@/lib/api';

const RANGES: { value: Range; label: string }[] = [
  { value: '7d',  label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'all', label: 'all' },
];

/**
 * Pillar 1 advisor — does accuracy actually drop as context fills? We bin
 * every assistant turn that emitted tool_use by its input-token fill % and
 * average error rate / retry rate / avg latency per bin. Two orthogonal
 * curves on the same x-axis (fill %) — error rate (left axis), avg
 * latency (right axis). Tooltips on every bin disclose sample counts so
 * the user can spot under-powered bins.
 */
export function ContextDegradationTab() {
  const [{ value: range }, setRange] = usePreference('range.context');
  const { data, isLoading } = useContextDegradation(range);

  // Progressive render — header + range selector are visible while the heavy
  // bin-aggregate query resolves so the user can change scope mid-flight.
  return (
    <div className="space-y-6">
      <Header range={range} onRange={(v) => setRange({ value: v })} />
      {isLoading || !data ? (
        <LoadingState label="Binning input fills · computing degradation curve…" height="h-44" />
      ) : (
        <>
          <Hero data={data} />
          <CurveCard data={data} />
          <div className="grid gap-6 lg:grid-cols-2">
            <BinTable data={data} />
            <Recommendations data={data} />
          </div>
        </>
      )}
    </div>
  );
}

// ─── Header ─────────────────────────────────────────────────────────────────

function Header({ range, onRange }: { range: Range; onRange: (r: Range) => void }) {
  return (
    <div className="flex items-center justify-between">
      <div>
        <h2 className="text-base font-semibold">Long-context degradation</h2>
        <p className="text-xs text-muted-foreground">
          Tool-call accuracy as input fills · binned 0-100% of model context
        </p>
      </div>
      <Tabs value={range} onValueChange={(v) => onRange(v as Range)}>
        <TabsList className="h-8">
          {RANGES.map((r) => (
            <TabsTrigger key={r.value} value={r.value} className="h-6 px-3 text-xs">
              {r.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </div>
  );
}

// ─── Hero — the headline number is the degradation ratio ───────────────────

function Hero({ data }: { data: ContextDegradation }) {
  const s = data.summary;
  const ratio = s.degradation_ratio;
  const pct = ratio != null ? (ratio - 1) * 100 : null;
  // Three tone branches: improvement (<0.85), stable band (0.85-1.15), degradation (≥1.15+).
  // "Stable" is reserved for the genuine middle band so we don't headline a
  // ratio that materially favours one direction with the wrong copy.
  const tone =
    ratio == null              ? 'muted' :
    ratio >= 1.5               ? 'destructive' :
    ratio >= 1.15              ? 'peak' :
    ratio < 0.85               ? 'positive' :
    'positive';
  const headline =
    ratio == null  ? 'Not enough samples' :
    ratio >= 1.15  ? 'Accuracy degrades as context fills' :
    ratio < 0.85   ? 'Accuracy improves with fill — context isn’t the bottleneck' :
    'Accuracy is stable across fill levels';

  return (
    <Card className={cn(
      'overflow-hidden bg-gradient-to-br via-card to-card',
      tone === 'destructive' && 'border-destructive/40 from-destructive/[0.06]',
      tone === 'peak' && 'border-chart-5/40 from-chart-5/[0.06]',
      tone === 'positive' && 'border-chart-2/40 from-chart-2/[0.06]',
    )}>
      <CardContent className="grid gap-6 p-6 lg:grid-cols-[auto_1fr]">
        <div className="flex flex-col gap-2 lg:min-w-[260px]">
          <span className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
            {tone === 'destructive' || tone === 'peak'
              ? <TrendingDown className="h-3 w-3" />
              : ratio != null && ratio < 0.85
                ? <TrendingUp className="h-3 w-3" />
                : <Sparkles className="h-3 w-3" />}
            Degradation ratio
          </span>
          <span className={cn(
            'num text-5xl font-semibold tracking-tight',
            tone === 'destructive' && 'text-destructive',
            tone === 'peak' && 'text-chart-5',
            tone === 'positive' && 'text-chart-2',
            tone === 'muted' && 'text-muted-foreground',
          )}>
            {ratio != null ? `${ratio.toFixed(2)}×` : '—'}
          </span>
          <span className="text-sm text-muted-foreground">
            {headline}
            {pct != null && Math.abs(pct) >= 5 && (
              <> · errors {pct >= 0 ? 'rise' : 'fall'} {Math.abs(pct).toFixed(0)}% from low to high fill</>
            )}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-3 self-center sm:grid-cols-4">
          <StatBox
            kicker="Low-fill errors"
            value={formatPercent(s.early_fill_error_rate)}
            sub="below 30% context"
            tone="positive"
          />
          <StatBox
            kicker="High-fill errors"
            value={formatPercent(s.late_fill_error_rate)}
            sub="at 70-100% context"
            tone={s.late_fill_error_rate > s.early_fill_error_rate * 1.5 ? 'destructive' : 'peak'}
          />
          <StatBox
            kicker="Overall retry rate"
            value={formatPercent(s.overall_retry_rate)}
            sub="same tool, after error"
          />
          <StatBox
            kicker="Sample size"
            value={formatCount(s.total_samples)}
            sub={`${s.sessions_used} sessions parsed`}
            tone="muted"
          />
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Curve — dual-axis line chart ─────────────────────────────────────────

const W = 880;
const H = 280;
const PAD_L = 56;
const PAD_R = 56;
const PAD_T = 24;
const PAD_B = 36;

type Hover = { idx: number; x: number; topY: number };

const LEGEND: LegendItem[] = [
  { kind: 'peak',   label: 'error rate (left axis)' },
  { kind: 'high',   label: 'avg tool latency (right axis)' },
  { kind: 'mid',    label: 'retry rate (left axis)' },
  { kind: 'errors', label: 'sample-light bin (<20)' },
];

function CurveCard({ data }: { data: ContextDegradation }) {
  const [hover, setHover] = useState<Hover | null>(null);

  const built = useMemo(() => {
    const innerW = W - PAD_L - PAD_R;
    const innerH = H - PAD_T - PAD_B;
    const stepX  = data.bins.length > 1 ? innerW / (data.bins.length - 1) : 0;
    const xAt    = (i: number) => PAD_L + i * stepX;

    // Left axis: error & retry rate, 0..max(error_rate, 0.10).
    const maxErr = Math.max(0.1, ...data.bins.map((b) => b.error_rate), ...data.bins.map((b) => b.retry_rate));
    const yErr   = (v: number) => PAD_T + (1 - v / maxErr) * innerH;

    // Right axis: latency in ms, 0..max(avg_duration_ms, 1).
    const maxLat = Math.max(1, ...data.bins.map((b) => b.avg_duration_ms));
    const yLat   = (v: number) => PAD_T + (1 - v / maxLat) * innerH;

    const errPath = pathFor(data.bins.map((b, i) => ({ x: xAt(i), y: yErr(b.error_rate) })));
    const retPath = pathFor(data.bins.map((b, i) => ({ x: xAt(i), y: yErr(b.retry_rate) })));
    const latPath = pathFor(data.bins.map((b, i) => ({ x: xAt(i), y: yLat(b.avg_duration_ms) })));

    return { xAt, yErr, yLat, maxErr, maxLat, errPath, retPath, latPath, innerH };
  }, [data]);

  const baseline = PAD_T + built.innerH;
  const yTicksErr = [0, 0.25, 0.5, 0.75, 1].map((f) => f * built.maxErr);
  const yTicksLat = [0, 0.25, 0.5, 0.75, 1].map((f) => f * built.maxLat);

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <CardTitle className="text-sm">Error rate · latency · retry rate vs. context fill</CardTitle>
            <CardDescription className="text-xs">
              Each point is one fill bin (10% wide); hover any column for the full bin breakdown
            </CardDescription>
          </div>
          {data.summary.total_samples === 0 && (
            <span className="text-xs text-muted-foreground">No assistant turns with tool_use in range.</span>
          )}
        </div>
      </CardHeader>
      <CardContent>
        <div className="relative">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            className="h-72 w-full overflow-visible"
            role="img"
            aria-label="Long-context degradation curve"
          >
            {/* Left axis — error rate */}
            <line x1={PAD_L} x2={PAD_L} y1={PAD_T} y2={baseline} stroke="hsl(var(--border))" />
            {yTicksErr.map((v, i) => (
              <g key={`l${i}`}>
                <line
                  x1={PAD_L} x2={W - PAD_R}
                  y1={built.yErr(v)} y2={built.yErr(v)}
                  stroke="hsl(var(--border))" strokeWidth={1} strokeDasharray="2 4" opacity={0.3}
                />
                <text x={PAD_L - 6} y={built.yErr(v) + 3} textAnchor="end" className="fill-muted-foreground num text-[9px]">
                  {(v * 100).toFixed(0)}%
                </text>
              </g>
            ))}

            {/* Right axis — latency */}
            <line x1={W - PAD_R} x2={W - PAD_R} y1={PAD_T} y2={baseline} stroke="hsl(var(--border))" />
            {yTicksLat.map((v, i) => (
              <text
                key={`r${i}`}
                x={W - PAD_R + 6} y={built.yLat(v) + 3}
                className="fill-muted-foreground num text-[9px]"
              >
                {formatDuration(v)}
              </text>
            ))}

            {/* X-axis labels */}
            <line x1={PAD_L} x2={W - PAD_R} y1={baseline} y2={baseline} stroke="hsl(var(--border))" />
            {data.bins.map((b, i) => (
              <text
                key={`x${i}`}
                x={built.xAt(i)} y={baseline + 14}
                textAnchor="middle"
                className="fill-muted-foreground num text-[9px]"
              >
                {b.fill_lo}-{b.fill_hi}
              </text>
            ))}
            <text x={(PAD_L + W - PAD_R) / 2} y={H - 4} textAnchor="middle" className="fill-muted-foreground text-[10px]">
              context fill (% of model max)
            </text>

            {/* Curves */}
            <path d={built.latPath} stroke="hsl(var(--chart-1))" strokeWidth={1.6} fill="none" strokeLinecap="round" opacity={0.85} />
            <path d={built.retPath} stroke="hsl(var(--chart-2))" strokeWidth={1.4} fill="none" strokeLinecap="round" strokeDasharray="4 3" opacity={0.85} />
            <path d={built.errPath} stroke="hsl(var(--chart-5))" strokeWidth={2} fill="none" strokeLinecap="round" />

            {/* Markers */}
            {data.bins.map((b, i) => {
              const x = built.xAt(i);
              const yE = built.yErr(b.error_rate);
              const yL = built.yLat(b.avg_duration_ms);
              const lite = b.samples > 0 && b.samples < 20;
              return (
                <g key={`m${i}`}>
                  {b.samples > 0 && (
                    <>
                      <circle cx={x} cy={yE} r={3.2} fill={lite ? 'hsl(var(--background))' : 'hsl(var(--chart-5))'} stroke="hsl(var(--chart-5))" strokeWidth={lite ? 1.6 : 0} />
                      <circle cx={x} cy={yL} r={2.6} fill="hsl(var(--chart-1))" />
                    </>
                  )}
                </g>
              );
            })}

            {/* Hover crosshair + invisible hit targets */}
            {hover && (
              <line
                x1={hover.x} x2={hover.x}
                y1={PAD_T} y2={baseline}
                stroke="hsl(var(--foreground))"
                strokeWidth={1}
                strokeDasharray="2 3"
                opacity={0.4}
              />
            )}
            {data.bins.map((b, i) => {
              const x = built.xAt(i);
              const halfW = (W - PAD_L - PAD_R) / Math.max(data.bins.length - 1, 1) / 2;
              const yE = built.yErr(b.error_rate);
              return (
                <Tooltip key={`hit${i}`}>
                  <TooltipTrigger asChild>
                    <rect
                      x={x - halfW} y={PAD_T}
                      width={halfW * 2} height={built.innerH}
                      fill="transparent"
                      onMouseEnter={() => setHover({ idx: i, x, topY: yE })}
                      onMouseLeave={() => setHover(null)}
                    />
                  </TooltipTrigger>
                  <TooltipContent side="top" className="text-[11px]">
                    <div className="font-medium">Fill {b.fill_lo}-{b.fill_hi}%</div>
                    <div className="num text-muted-foreground">
                      error {formatPercent(b.error_rate)} · retry {formatPercent(b.retry_rate)}
                    </div>
                    <div className="num text-muted-foreground">
                      avg latency {formatDuration(b.avg_duration_ms)}
                    </div>
                    <div className="num text-muted-foreground">
                      {formatCount(b.samples)} sample{b.samples === 1 ? '' : 's'}
                    </div>
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </svg>
        </div>
        <ChartLegend items={LEGEND} className="mt-2 justify-end" />
        <CurveTakeaway data={data} />
      </CardContent>
    </Card>
  );
}

function CurveTakeaway({ data }: { data: ContextDegradation }) {
  const eligible = data.bins.filter((b) => b.samples >= 20);
  if (eligible.length === 0) {
    return (
      <Takeaway>
        Curve is sample-thin — bins with &lt; 20 calls show as hollow markers and shouldn't be read as trends yet.
      </Takeaway>
    );
  }
  const peak = [...eligible].sort((a, b) => b.error_rate - a.error_rate)[0];
  const slowest = [...eligible].sort((a, b) => b.avg_duration_ms - a.avg_duration_ms)[0];
  const ratio = data.summary.degradation_ratio;
  if (ratio != null && ratio >= 1.15) {
    return (
      <Takeaway>
        Inflection at <span className="num">{peak.fill_lo}-{peak.fill_hi}%</span> fill — error rate{' '}
        <span className="num">{formatPercent(peak.error_rate)}</span> · avg latency{' '}
        <span className="num">{formatDuration(slowest.avg_duration_ms)}</span> in the slowest bin. Compact context before that fill ceiling.
      </Takeaway>
    );
  }
  return (
    <Takeaway>
      Error rate stays flat across fill — context length isn't the bottleneck in this range. Slowest bin:{' '}
      <span className="num">{slowest.fill_lo}-{slowest.fill_hi}%</span> at{' '}
      <span className="num">{formatDuration(slowest.avg_duration_ms)}</span>.
    </Takeaway>
  );
}

// ─── Bin table — supporting detail ────────────────────────────────────────

function BinTable({ data }: { data: ContextDegradation }) {
  const peak = [...data.bins].sort((a, b) => b.error_rate - a.error_rate)[0];
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Per-bin breakdown</CardTitle>
        <CardDescription className="text-xs">
          Worst bin: {peak ? `${peak.fill_lo}-${peak.fill_hi}%` : '—'} at {formatPercent(peak?.error_rate ?? 0)} error rate
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-border/60">
          {data.bins.map((b) => {
            const heat = Math.min(1, b.error_rate / Math.max(0.1, data.summary.late_fill_error_rate * 1.5 || 0.1));
            return (
              <li key={b.fill_pct} className="grid grid-cols-[60px_1fr_auto] items-center gap-3 py-1.5 text-[12px]">
                <span className="num text-muted-foreground">{b.fill_lo}-{b.fill_hi}%</span>
                <div className="flex h-3 w-full overflow-hidden rounded-sm bg-muted/30 ring-1 ring-border">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <div
                        className="h-full bg-chart-5"
                        style={{ width: `${heat * 100}%`, opacity: 0.35 + heat * 0.5 }}
                      />
                    </TooltipTrigger>
                    <TooltipContent side="top" className="text-[11px]">
                      <div className="num">
                        error {formatPercent(b.error_rate)} · retry {formatPercent(b.retry_rate)} · {formatDuration(b.avg_duration_ms)}
                      </div>
                    </TooltipContent>
                  </Tooltip>
                </div>
                <span className="num text-right text-muted-foreground tabular-nums">
                  {b.samples ? formatCount(b.samples) : '—'}
                </span>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

// ─── Recommendations — what to do about it ────────────────────────────────

type RecCta = { label: string; to: string } | null;
type RecItem = { tone: 'warn' | 'note' | 'good'; text: string; sub?: string; cta?: RecCta };

function Recommendations({ data }: { data: ContextDegradation }) {
  const navigate = useNavigate();
  const s = data.summary;
  const hasDegradation = s.degradation_ratio != null && s.degradation_ratio >= 1.15;
  const hasLatency = data.bins.some((b) => b.avg_duration_ms > 20_000);
  const slowestBin = useMemo(
    () => [...data.bins].sort((a, b) => b.avg_duration_ms - a.avg_duration_ms)[0],
    [data.bins],
  );

  const items: RecItem[] = [];
  if (s.total_samples < 200) {
    items.push({
      tone: 'note',
      text: `Only ${formatCount(s.total_samples)} tool calls in range`,
      sub: 'Curve will firm up once 500+ samples accumulate.',
    });
  }
  if (hasDegradation) {
    items.push({
      tone: 'warn',
      text: `Errors are ${formatPercentRaw((s.degradation_ratio! - 1) * 100)} higher in high-fill bins`,
      sub: 'Compact context earlier — keep the working set under 70% of model max.',
      cta: { label: 'Inspect failure modes', to: '/context?tab=patterns' },
    });
  } else if (s.total_samples >= 200) {
    items.push({
      tone: 'good',
      text: 'Accuracy is stable across the fill spectrum',
      sub: 'No need to compact aggressively at this fill profile.',
    });
  }
  if (hasLatency && slowestBin) {
    items.push({
      tone: 'note',
      text: `Slowest bin: ${slowestBin.fill_lo}-${slowestBin.fill_hi}% fill at ${formatDuration(slowestBin.avg_duration_ms)} avg`,
      sub: 'Slow tools may be bottlenecking these turns — inspect tool latency directly.',
      cta: { label: 'Open Tools detail', to: '/harness?tab=tools' },
    });
  }
  if (s.overall_retry_rate > 0.05) {
    items.push({
      tone: 'warn',
      text: `Retry rate ${formatPercent(s.overall_retry_rate)} — non-trivial loop pressure`,
      sub: 'Same tool repeated after an error indicates the harness is grinding rather than recovering.',
      cta: { label: 'Open Loop detail', to: '/harness?tab=loop' },
    });
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Recommendations</CardTitle>
        <CardDescription className="text-xs">
          Mechanical reads · click to drill the supporting surface
        </CardDescription>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing to flag yet.</p>
        ) : (
          <ul className="space-y-3">
            {items.map((it, i) => (
              <li key={i} className="flex items-start gap-2.5">
                {it.tone === 'warn' && <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />}
                {it.tone === 'good' && <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-chart-2" />}
                {it.tone === 'note' && <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                <div className="min-w-0 flex-1">
                  <p className="text-sm">{it.text}</p>
                  {it.sub && <p className="text-xs text-muted-foreground">{it.sub}</p>}
                  {it.cta && (
                    <button
                      type="button"
                      onClick={() => navigate({ to: it.cta!.to as never })}
                      className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-chart-1 hover:underline focus:outline-none focus:underline"
                    >
                      {it.cta.label}
                      <ArrowRight className="h-3 w-3" />
                    </button>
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

// ─── Helpers ───────────────────────────────────────────────────────────────

function pathFor(points: { x: number; y: number }[]): string {
  if (points.length === 0) return '';
  const filtered = points.filter(
    (p) => Number.isFinite(p.x) && Number.isFinite(p.y),
  );
  if (filtered.length === 0) return '';
  let path = `M${filtered[0].x.toFixed(1)},${filtered[0].y.toFixed(1)}`;
  for (let i = 0; i < filtered.length - 1; i++) {
    const a = filtered[i], b = filtered[i + 1];
    const cx = (a.x + b.x) / 2;
    path += ` C${cx.toFixed(1)},${a.y.toFixed(1)} ${cx.toFixed(1)},${b.y.toFixed(1)} ${b.x.toFixed(1)},${b.y.toFixed(1)}`;
  }
  return path;
}

