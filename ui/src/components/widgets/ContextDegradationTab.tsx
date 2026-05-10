import { useMemo, useRef, useState } from 'react';
import { ArrowRight, TrendingDown, TrendingUp, AlertTriangle, Sparkles } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { useContextDegradation } from '@/hooks/useApi';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { StatBox } from './StatBox';
import { Takeaway } from './charter/Takeaway';
import { LoadingState } from './charter/loading-states';
import { cn } from '@/lib/utils';
import {
  formatPercent, formatPercentRaw, formatDuration, formatCount,
} from '@/lib/format';
import { usePreference } from '@/lib/preferences';
import type { ContextDegradation, Range } from '@/lib/api';
import { LiveChip } from './LiveChip';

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
          <Recommendations data={data} />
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
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold">Long-context degradation</h2>
          <LiveChip watchAny />
        </div>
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
      <CardContent className="grid gap-6 p-6 lg:grid-cols-[280px_1fr]">
        <div className="flex flex-col gap-2">
          <span className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
            {tone === 'destructive' || tone === 'peak'
              ? <TrendingDown className="h-3 w-3" />
              : ratio != null && ratio < 0.85
                ? <TrendingUp className="h-3 w-3" />
                : <Sparkles className="h-3 w-3" />}
            Degradation ratio
          </span>
          <span className={cn(
            'num text-3xl sm:text-4xl md:text-5xl font-semibold tracking-tight',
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

type SeriesKey = 'error' | 'retry' | 'latency';
const SERIES_META: Record<SeriesKey, { label: string; color: string; axis: 'left' | 'right' }> = {
  error:   { label: 'error rate',  color: 'hsl(var(--chart-5))', axis: 'left'  },
  retry:   { label: 'retry rate',  color: 'hsl(var(--chart-2))', axis: 'left'  },
  latency: { label: 'avg latency', color: 'hsl(var(--chart-1))', axis: 'right' },
};
// Confidence threshold — bins below this sample count render with reduced
// dot opacity so low-evidence points read as quiet. (Sample count is still
// disclosed in the chip / hover; we just don't dedicate a strip to it.)
const SAMPLE_THRESHOLD = 20;

function CurveCard({ data }: { data: ContextDegradation }) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  // hoverX  — raw cursor X (viewBox space), drives the crosshair line so
  //           it tracks the pointer pixel-perfect rather than stepping
  //           bin-to-bin.
  // hoverIdx — nearest-bin index, drives chip live values + intersection
  //           rings (those need to land on the actual data point).
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [visible, setVisible] = useState<Set<SeriesKey>>(
    new Set(['error', 'retry', 'latency']),
  );

  const built = useMemo(() => {
    const innerW = W - PAD_L - PAD_R;
    const innerH = H - PAD_T - PAD_B;
    const stepX  = data.bins.length > 1 ? innerW / (data.bins.length - 1) : 0;
    const xAt    = (i: number) => PAD_L + i * stepX;
    // Left axis: error & retry rate, 0..max(error_rate, retry_rate, baseline, 0.10).
    const baselineErr = data.summary.early_fill_error_rate ?? 0;
    const maxErr = Math.max(0.1, baselineErr * 1.2, ...data.bins.map((b) => b.error_rate), ...data.bins.map((b) => b.retry_rate));
    const yErr   = (v: number) => PAD_T + (1 - v / maxErr) * innerH;
    // Right axis: latency in ms, 0..max(avg_duration_ms, 1).
    const maxLat = Math.max(1, ...data.bins.map((b) => b.avg_duration_ms));
    const yLat   = (v: number) => PAD_T + (1 - v / maxLat) * innerH;

    const errPath = pathFor(data.bins.map((b, i) => ({ x: xAt(i), y: yErr(b.error_rate) })));
    const retPath = pathFor(data.bins.map((b, i) => ({ x: xAt(i), y: yErr(b.retry_rate) })));
    const latPath = pathFor(data.bins.map((b, i) => ({ x: xAt(i), y: yLat(b.avg_duration_ms) })));

    // Degradation zone — closed polygon between the error_rate curve and the
    // baseline, restricted to bins where the curve is at or above baseline.
    // Bins below baseline (recovery / outliers) fall back to a flat segment
    // along the baseline so the polygon stays closed without claiming
    // degradation that isn't there.
    const degradePath = (() => {
      if (data.bins.length === 0 || baselineErr <= 0) return null;
      const top: string[] = [];
      const bot: string[] = [];
      data.bins.forEach((b, i) => {
        const x = xAt(i);
        const yC = yErr(Math.max(b.error_rate, baselineErr));  // never below baseline
        const yB = yErr(baselineErr);
        top.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${yC.toFixed(1)}`);
        bot.unshift(`L${x.toFixed(1)},${yB.toFixed(1)}`);
      });
      return `${top.join(' ')} ${bot.join(' ')} Z`;
    })();

    return { xAt, yErr, yLat, baselineErr, maxErr, maxLat, errPath, retPath, latPath, degradePath, innerH };
  }, [data]);

  const baseline = PAD_T + built.innerH;
  const yTicksErr = [0, 0.25, 0.5, 0.75, 1].map((f) => f * built.maxErr);
  const yTicksLat = [0, 0.25, 0.5, 0.75, 1].map((f) => f * built.maxLat);

  // Bin under cursor (or null when not hovering). Drives chip live values
  // and per-series intersection dots.
  const hoveredBin = hoverIdx != null ? data.bins[hoverIdx] : null;
  const peakErrorIdx = useMemo(() => {
    let best = -1; let v = -1;
    for (let i = 0; i < data.bins.length; i++) {
      if (data.bins[i].samples >= SAMPLE_THRESHOLD && data.bins[i].error_rate > v) {
        v = data.bins[i].error_rate; best = i;
      }
    }
    return best;
  }, [data.bins]);

  function svgHoverFromEvent(e: React.MouseEvent<SVGSVGElement>): { x: number; idx: number } | null {
    const svg = svgRef.current;
    if (!svg || data.bins.length === 0) return null;
    const rect = svg.getBoundingClientRect();
    const ratio = W / rect.width;
    const vbX = (e.clientX - rect.left) * ratio;
    if (vbX < PAD_L || vbX > W - PAD_R) return null;
    const innerW = W - PAD_L - PAD_R;
    const stepX = data.bins.length > 1 ? innerW / (data.bins.length - 1) : 0;
    const idx = stepX === 0
      ? 0
      : Math.max(0, Math.min(data.bins.length - 1, Math.round((vbX - PAD_L) / stepX)));
    return { x: vbX, idx };
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="text-sm">Error rate · latency · retry rate vs. context fill</CardTitle>
            <CardDescription className="text-xs">
              Each point is one fill bin (10% wide) · hover any column to read all four series at that bin · click a chip to hide its series
            </CardDescription>
          </div>
          {data.summary.total_samples === 0 && (
            <span className="text-xs text-muted-foreground">No assistant turns with tool_use in range.</span>
          )}
        </div>
        {/* Series chips with live values — same visual rhythm as the FillChart
            on /replay. Each chip toggles its series' visibility on click; the
            sub-line shows the value at the hover position so the user reads
            the chart by eye + by number simultaneously.

            The "vs baseline" pill is a non-toggle that surfaces the gap
            between the hovered bin's error rate and the user's personal
            low-fill baseline — the screen-specific signal that answers "is
            this real degradation or just my agent being noisy?". */}
        <div className="mt-2 flex flex-wrap gap-x-2 gap-y-2">
          <SeriesChip
            seriesKey="error" visible={visible}
            onToggle={() => toggle(setVisible, 'error')}
            value={hoveredBin ? formatPercent(hoveredBin.error_rate) : '—'}
          />
          <SeriesChip
            seriesKey="retry" visible={visible}
            onToggle={() => toggle(setVisible, 'retry')}
            value={hoveredBin ? formatPercent(hoveredBin.retry_rate) : '—'}
          />
          <SeriesChip
            seriesKey="latency" visible={visible}
            onToggle={() => toggle(setVisible, 'latency')}
            value={hoveredBin ? formatDuration(hoveredBin.avg_duration_ms) : '—'}
          />
          {/* Baseline-delta pill — read-only. Shows the personal-baseline
              error rate (early-fill) and, when hovering, the gap between
              the hovered bin and that baseline in absolute percentage points. */}
          {data.summary.early_fill_error_rate != null && (
            <BaselineChip
              baseline={data.summary.early_fill_error_rate}
              hoveredBin={hoveredBin}
            />
          )}
          <div className="num ml-auto text-[10px] text-muted-foreground">
            {hoveredBin
              ? <>fill <span className="text-foreground">{hoveredBin.fill_lo}–{hoveredBin.fill_hi}%</span> · {formatCount(hoveredBin.samples)} samples</>
              : <>hover for live values</>}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <div className="relative h-72">
          {/* Left-axis labels (HTML overlay — SVG with preserveAspectRatio='none'
              warps text). Range: 0 → maxErr in 0/25/50/75/100% steps. */}
          <div
            className="pointer-events-none absolute z-10 select-none"
            style={{
              top: `${(PAD_T / H) * 100}%`,
              bottom: `${(PAD_B / H) * 100}%`,
              left: 0,
              width: `${(PAD_L / W) * 100}%`,
            }}
          >
            {yTicksErr.map((v, i) => (
              <div
                key={i}
                className="num absolute -translate-y-1/2 whitespace-nowrap pr-1.5 text-right text-[10px] text-muted-foreground"
                style={{ top: `${(1 - v / built.maxErr) * 100}%`, right: 0 }}
              >
                {(v * 100).toFixed(0)}%
              </div>
            ))}
          </div>

          {/* Right-axis labels — same overlay treatment, latency in ms. */}
          <div
            className="pointer-events-none absolute z-10 select-none"
            style={{
              top: `${(PAD_T / H) * 100}%`,
              bottom: `${(PAD_B / H) * 100}%`,
              right: 0,
              width: `${(PAD_R / W) * 100}%`,
            }}
          >
            {yTicksLat.map((v, i) => (
              <div
                key={i}
                className="num absolute -translate-y-1/2 whitespace-nowrap pl-1.5 text-left text-[10px] text-muted-foreground"
                style={{ top: `${(1 - v / built.maxLat) * 100}%`, left: 0 }}
              >
                {formatDuration(v)}
              </div>
            ))}
          </div>

          {/* X-axis bin labels — every bin's fill range. HTML so it doesn't
              warp with preserveAspectRatio. */}
          <div
            className="pointer-events-none absolute z-10 flex select-none justify-between"
            style={{
              top: `${((PAD_T + built.innerH + 4) / H) * 100}%`,
              left: `${(PAD_L / W) * 100}%`,
              right: `${(PAD_R / W) * 100}%`,
            }}
          >
            {data.bins.map((b, i) => (
              <span
                key={i}
                className={cn(
                  'num text-[9px] text-muted-foreground',
                  hoverIdx === i && 'font-medium text-foreground',
                )}
              >
                {b.fill_lo}-{b.fill_hi}
              </span>
            ))}
          </div>

          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            className="h-full w-full overflow-visible"
            style={{ cursor: 'crosshair' }}
            role="img"
            aria-label="Long-context degradation curve"
            onMouseMove={(e) => {
              const h = svgHoverFromEvent(e);
              if (!h) {
                if (hoverX !== null) setHoverX(null);
                if (hoverIdx !== null) setHoverIdx(null);
                return;
              }
              if (h.x !== hoverX) setHoverX(h.x);
              if (h.idx !== hoverIdx) setHoverIdx(h.idx);
            }}
            onMouseLeave={() => { setHoverX(null); setHoverIdx(null); }}
          >
            {/* Left axis spine */}
            <line x1={PAD_L} x2={PAD_L} y1={PAD_T} y2={baseline} stroke="hsl(var(--border))" vectorEffect="non-scaling-stroke" />
            {/* Y gridlines */}
            {yTicksErr.map((v, i) => (
              <line key={`gl${i}`}
                x1={PAD_L} x2={W - PAD_R}
                y1={built.yErr(v)} y2={built.yErr(v)}
                stroke="hsl(var(--border))" strokeWidth={1} strokeDasharray="2 4" opacity={0.3}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {/* Right axis spine */}
            <line x1={W - PAD_R} x2={W - PAD_R} y1={PAD_T} y2={baseline} stroke="hsl(var(--border))" vectorEffect="non-scaling-stroke" />

            {/* Personal baseline — the user's early-fill error rate. Every
                point on the curve above this line IS the degradation. Below =
                better than baseline. The shaded zone immediately after this
                emphasises the gap. */}
            {visible.has('error') && built.baselineErr > 0 && (
              <g>
                {/* Shaded degradation zone — fill between curve and baseline,
                    only where curve > baseline. Sits behind the curve so the
                    line stays prominent. */}
                {built.degradePath && (
                  <path
                    d={built.degradePath}
                    fill={SERIES_META.error.color}
                    fillOpacity={0.08}
                    vectorEffect="non-scaling-stroke"
                  />
                )}
                {/* Baseline line itself — chart-3 (distinct from chart-2
                    used by retry rate, and chart-5 used by error). Reads
                    as "reference state, neutral hue". Dotted to distinguish
                    from the curves. */}
                <line
                  x1={PAD_L} x2={W - PAD_R}
                  y1={built.yErr(built.baselineErr)} y2={built.yErr(built.baselineErr)}
                  stroke="hsl(var(--chart-3))"
                  strokeWidth={1.25}
                  strokeDasharray="3 4"
                  opacity={0.85}
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            )}

            {/* X-axis spine */}
            <line x1={PAD_L} x2={W - PAD_R} y1={baseline} y2={baseline} stroke="hsl(var(--border))" vectorEffect="non-scaling-stroke" />

            {/* Curves — render in reverse stacking order so error (most-load-bearing)
                paints on top. Each gated by visibility chip state. */}
            {visible.has('latency') && (
              <path d={built.latPath} stroke={SERIES_META.latency.color} strokeWidth={1.6} fill="none" strokeLinecap="round" opacity={0.85} vectorEffect="non-scaling-stroke" />
            )}
            {visible.has('retry') && (
              <path d={built.retPath} stroke={SERIES_META.retry.color} strokeWidth={1.4} fill="none" strokeLinecap="round" strokeDasharray="4 3" opacity={0.85} vectorEffect="non-scaling-stroke" />
            )}
            {visible.has('error') && (
              <path d={built.errPath} stroke={SERIES_META.error.color} strokeWidth={2} fill="none" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            )}

            {/* Per-bin marker dots — opacity proportional to sample count
                so visually thin bins read as low-confidence without needing
                the dashed-outline trick. */}
            {data.bins.map((b, i) => {
              if (b.samples === 0) return null;
              const x = built.xAt(i);
              const conf = Math.min(1, b.samples / SAMPLE_THRESHOLD);
              const opacity = 0.35 + conf * 0.65;
              return (
                <g key={`m${i}`}>
                  {visible.has('error') && (
                    <circle cx={x} cy={built.yErr(b.error_rate)} r={3.2}
                      fill={SERIES_META.error.color} opacity={opacity}
                      vectorEffect="non-scaling-stroke" />
                  )}
                  {visible.has('latency') && (
                    <circle cx={x} cy={built.yLat(b.avg_duration_ms)} r={2.6}
                      fill={SERIES_META.latency.color} opacity={opacity}
                      vectorEffect="non-scaling-stroke" />
                  )}
                  {visible.has('retry') && (
                    <circle cx={x} cy={built.yErr(b.retry_rate)} r={2.2}
                      fill={SERIES_META.retry.color} opacity={opacity * 0.85}
                      vectorEffect="non-scaling-stroke" />
                  )}
                </g>
              );
            })}

            {/* Peak-error annotation — points the eye at the worst-error bin
                with full confidence (≥20 samples). Renders only when there
                is one such bin and the error series is visible. */}
            {visible.has('error') && peakErrorIdx >= 0 && (() => {
              const b = data.bins[peakErrorIdx];
              const x = built.xAt(peakErrorIdx);
              const yE = built.yErr(b.error_rate);
              return (
                <g>
                  <circle cx={x} cy={yE} r={6} fill="none"
                    stroke={SERIES_META.error.color} strokeWidth={1}
                    strokeDasharray="2 2" opacity={0.7}
                    vectorEffect="non-scaling-stroke" />
                </g>
              );
            })()}

            {/* Hover crosshair — tracks the cursor's raw X, no day/bin
                stepping. Intersection rings below still snap to the
                nearest bin so they land on real data. */}
            {hoverX != null && (
              <line
                x1={hoverX} x2={hoverX}
                y1={PAD_T} y2={baseline}
                stroke="hsl(var(--foreground))"
                strokeWidth={1}
                strokeDasharray="3 3"
                opacity={0.55}
                vectorEffect="non-scaling-stroke"
              />
            )}

            {/* Per-series intersection rings at the hover position — a small
                ring above each visible series's value at that bin. */}
            {hoverIdx != null && hoveredBin && hoveredBin.samples > 0 && (() => {
              const x = built.xAt(hoverIdx);
              return (
                <g>
                  {visible.has('error') && (
                    <circle cx={x} cy={built.yErr(hoveredBin.error_rate)} r={5}
                      fill="none" stroke={SERIES_META.error.color}
                      strokeWidth={1.5}
                      vectorEffect="non-scaling-stroke" />
                  )}
                  {visible.has('retry') && (
                    <circle cx={x} cy={built.yErr(hoveredBin.retry_rate)} r={4}
                      fill="none" stroke={SERIES_META.retry.color}
                      strokeWidth={1.5}
                      vectorEffect="non-scaling-stroke" />
                  )}
                  {visible.has('latency') && (
                    <circle cx={x} cy={built.yLat(hoveredBin.avg_duration_ms)} r={4.5}
                      fill="none" stroke={SERIES_META.latency.color}
                      strokeWidth={1.5}
                      vectorEffect="non-scaling-stroke" />
                  )}
                </g>
              );
            })()}
          </svg>
        </div>

        {/* Below-chart hint — surfaces the peak-error bin in plain language so
            users who just glance at the chart still get the actionable read.
            Only renders when there's a real peak with ≥20 samples (so we
            don't promote noise). */}
        {peakErrorIdx >= 0 && (() => {
          const b = data.bins[peakErrorIdx];
          return (
            <div className="num mt-2 text-[10px] text-muted-foreground">
              Peak error rate at fill <span className="text-foreground">{b.fill_lo}–{b.fill_hi}%</span> ·{' '}
              <span className="text-foreground">{formatPercent(b.error_rate)}</span> ({formatCount(b.samples)} samples)
            </div>
          );
        })()}

        <CurveTakeaway data={data} />
      </CardContent>
    </Card>
  );
}

/**
 * Baseline-delta chip. Shows the personal baseline (early-fill error rate)
 * and, on hover, the absolute percentage-point gap between the hovered bin
 * and that baseline. The screen-specific signal: degradation = how much
 * worse this bin is than the user's own low-fill baseline. Tone shifts to
 * destructive when the gap exceeds 5pp so the eye catches real regressions.
 */
function BaselineChip({
  baseline, hoveredBin,
}: {
  baseline: number;
  hoveredBin: { error_rate: number } | null;
}) {
  const gap = hoveredBin ? hoveredBin.error_rate - baseline : null;
  const gapPp = gap != null ? gap * 100 : null;
  const tone =
    gapPp == null              ? 'muted' :
    gapPp >= 5                 ? 'destructive' :
    gapPp >= 1                 ? 'warn' :
    gapPp <= -1                ? 'positive' :
                                 'muted';
  const toneClass = {
    muted:       'text-muted-foreground',
    warn:        'text-chart-1',
    destructive: 'text-destructive',
    positive:    'text-chart-2',
  }[tone];
  return (
    <div className="flex flex-col items-stretch gap-0.5">
      <div className="inline-flex items-center gap-1.5 rounded-md border border-chart-3/40 bg-chart-3/5 px-2 py-1 text-[10px]">
        <span className="h-2 w-2 rounded-sm bg-chart-3/70" />
        <span className="capitalize text-muted-foreground">baseline</span>
        <span className="num text-chart-3">{formatPercent(baseline)}</span>
      </div>
      <div className={cn('num pl-2.5 text-[9px] tabular-nums', toneClass)}>
        {gapPp == null
          ? <span className="text-muted-foreground">vs hover bin</span>
          : <>{gapPp >= 0 ? '+' : ''}{gapPp.toFixed(1)}pp vs baseline</>}
      </div>
    </div>
  );
}

function SeriesChip({
  seriesKey, visible, onToggle, value,
}: {
  seriesKey: SeriesKey;
  visible: Set<SeriesKey>;
  onToggle: () => void;
  value: string;
}) {
  const meta = SERIES_META[seriesKey];
  const active = visible.has(seriesKey);
  // Fixed-width column so chip + sub-line stay put as the live value
  // changes length on hover.
  return (
    <div className="flex w-[120px] shrink-0 flex-col items-stretch gap-0.5">
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={active}
        className={cn(
          'inline-flex w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] transition-colors',
          active
            ? 'border-foreground/20 bg-card hover:bg-accent/40'
            : 'border-dashed opacity-50 hover:opacity-100',
        )}
      >
        <span className="h-2 w-2 shrink-0 rounded-sm" style={{ background: meta.color }} />
        <span className="capitalize">{meta.label}</span>
      </button>
      <div className="num truncate pl-2.5 text-[9px] tabular-nums text-foreground">
        {value}
      </div>
    </div>
  );
}

function toggle<T>(setter: (fn: (s: Set<T>) => Set<T>) => void, value: T): void {
  setter((cur) => {
    const next = new Set(cur);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  });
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

