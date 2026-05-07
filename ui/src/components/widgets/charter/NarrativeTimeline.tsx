import { useMemo, useRef, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { LoadingState } from '@/components/widgets/charter/loading-states';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import { useUsage, useActionsLog } from '@/hooks/useApi';
import { useDrillNav } from '@/lib/use-drill-nav';
import { formatCost, formatCount, formatPercentRaw } from '@/lib/format';
import { cn } from '@/lib/utils';
import { extent, max as d3max } from 'd3-array';
import { scaleLinear, scaleTime } from 'd3-scale';
import { area as d3area, line as d3line, curveMonotoneX } from 'd3-shape';

/**
 * "Did my installs move the needle?" — a daily cost area paired with a
 * sessions overlay line, with vertical markers at every applied/uninstalled
 * action from the actions_log. Hovering a marker surfaces the install details
 * in a tooltip.
 *
 * The marker icon shape encodes intent: install = circle, uninstall = ring.
 */

const VIEW_W = 720;
const VIEW_H = 240;
const MARGIN = { top: 12, right: 56, bottom: 28, left: 56 };
const PLOT_W = VIEW_W - MARGIN.left - MARGIN.right;
const PLOT_H = VIEW_H - MARGIN.top - MARGIN.bottom;

type DayPoint = { date: Date; cost: number; sessions: number };

type SeriesKey = 'cost' | 'sessions' | 'installs';
const SERIES_META: Record<SeriesKey, { label: string; color: string }> = {
  cost:     { label: 'cost',     color: 'hsl(var(--chart-2))' },
  sessions: { label: 'sessions', color: 'hsl(var(--chart-1))' },
  installs: { label: 'installs', color: 'hsl(var(--chart-5))' },
};

export function NarrativeTimeline() {
  const { data: usage,   isLoading: l1 } = useUsage('30d');
  const { data: actions, isLoading: l2 } = useActionsLog(100);
  const drillNav = useDrillNav();
  const svgRef = useRef<SVGSVGElement | null>(null);
  // Two hover states intentionally:
  //   hoverX  — raw cursor X in viewBox space, drives the crosshair line so
  //             it tracks the pointer pixel-perfect (no day-step jumping).
  //   hoverIdx — nearest-day index, drives intersection rings + chip live
  //             values (those must land on real data points).
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [hoveredMarkerId, setHoveredMarkerId] = useState<number | null>(null);
  const [visible, setVisible] = useState<Set<SeriesKey>>(
    new Set(['cost', 'sessions', 'installs']),
  );

  const days = useMemo<DayPoint[]>(() =>
    (usage?.days ?? []).map((d) => ({
      date: new Date(d.date + 'T12:00:00'),
      cost: d.cost_usd,
      sessions: d.sessions,
    })),
    [usage],
  );

  const { xScale, yCost, ySess, costPath, sessPath, xTicks, yCostTicks } = useMemo(() => {
    if (days.length === 0) {
      const x = scaleTime().range([0, PLOT_W]);
      return {
        xScale: x,
        yCost: scaleLinear().range([PLOT_H, 0]),
        ySess: scaleLinear().range([PLOT_H, 0]),
        costPath: '',
        sessPath: '',
        xTicks: [] as Date[],
        yCostTicks: [0],
      };
    }
    const x = scaleTime().domain(extent(days, (d) => d.date) as [Date, Date]).range([0, PLOT_W]);
    const yC = scaleLinear().domain([0, d3max(days, (d) => d.cost) ?? 1]).range([PLOT_H, 0]).nice();
    const yS = scaleLinear().domain([0, d3max(days, (d) => d.sessions) ?? 1]).range([PLOT_H, 0]).nice();
    // Monotone-X spline: data-faithful smoothing for time series. Won't
    // overshoot a value, won't ring like a cardinal — peaks stay at their
    // real height. Better than linear segments for an at-a-glance read of
    // a sparse 30-day series.
    const areaGen = d3area<DayPoint>().x((d) => x(d.date)).y0(PLOT_H).y1((d) => yC(d.cost)).curve(curveMonotoneX);
    const lineGen = d3line<DayPoint>().x((d) => x(d.date)).y((d) => yS(d.sessions)).curve(curveMonotoneX);
    return {
      xScale: x,
      yCost: yC,
      ySess: yS,
      costPath: areaGen(days) ?? '',
      sessPath: lineGen(days) ?? '',
      xTicks: x.ticks(6),
      yCostTicks: yC.ticks(4),
    };
  }, [days]);

  // Filter the actions to those whose timestamp falls inside the visible
  // window; avoid plotting markers off-canvas.
  const visibleStart = days[0]?.date.getTime() ?? 0;
  const visibleEnd   = days[days.length - 1]?.date.getTime() ?? 0;

  type Marker = {
    id: number;
    ts: Date;
    kind: string;
    target: string;
    type: 'install' | 'uninstall';
  };

  const markers = useMemo<Marker[]>(() => {
    if (days.length === 0) return [];
    const items = actions?.items ?? [];
    const out: Marker[] = [];
    for (const a of items) {
      if (a.applied_at) {
        const t = new Date(a.applied_at).getTime();
        if (t >= visibleStart && t <= visibleEnd && a.status === 'applied') {
          out.push({
            id: a.id,
            ts: new Date(a.applied_at),
            kind: a.kind,
            target: a.target_path,
            type: 'install',
          });
        }
      }
      // ActionLogRow has no uninstalled_at field on the typed shape; the
      // CharterCellDeep version does. Skip uninstall markers until that
      // shape is exposed on /api/actions/log — coverage already shows the
      // installs that mattered.
    }
    return out;
  }, [actions, days, visibleStart, visibleEnd]);

  const installs   = markers.filter((m) => m.type === 'install').length;
  const totalCost  = days.reduce((a, d) => a + d.cost, 0);
  const totalSess  = days.reduce((a, d) => a + d.sessions, 0);

  // Per-install pre/post delta — for every marker, compute the 7d-before
  // vs 7d-after average cost. Returned as a Map<id, {pct, before, after}>.
  // Surface-unique signal: "did each install pay off?", not just the
  // latest. Drives the per-marker delta badge AND the hover-window
  // shading.
  const perInstallDelta = useMemo(() => {
    const out = new Map<number, { pct: number; before: number; after: number }>();
    if (markers.length === 0 || days.length < 4) return out;
    for (const m of markers) {
      if (m.type !== 'install') continue;
      const t = m.ts.getTime();
      const before = days.filter((d) => {
        const dt = d.date.getTime();
        return dt < t && dt >= t - 7 * 86_400_000;
      });
      const after = days.filter((d) => {
        const dt = d.date.getTime();
        return dt >= t && dt <= t + 7 * 86_400_000;
      });
      if (before.length < 2 || after.length < 2) continue;
      const avgBefore = before.reduce((a, d) => a + d.cost, 0) / before.length;
      const avgAfter  = after.reduce((a, d) => a + d.cost, 0) / after.length;
      if (avgBefore <= 0) continue;
      out.set(m.id, { pct: (avgAfter - avgBefore) / avgBefore, before: avgBefore, after: avgAfter });
    }
    return out;
  }, [markers, days]);

  // Cumulative install effect — sum of pre/post deltas in the trailing 30d.
  // Negative total means installs net-reduced spend; positive means net-up.
  const cumulativeEffect = useMemo(() => {
    let net = 0;
    let countedInstalls = 0;
    for (const [, d] of perInstallDelta) {
      net += d.after - d.before;
      countedInstalls += 1;
    }
    return { net, countedInstalls };
  }, [perInstallDelta]);

  const loading = l1 || l2;

  // Day under cursor — drives crosshair + chip live values.
  const hoveredDay = hoverIdx != null ? days[hoverIdx] : null;
  const hoveredMarker = hoveredMarkerId != null ? markers.find((m) => m.id === hoveredMarkerId) ?? null : null;

  function svgHoverFromEvent(e: React.MouseEvent<SVGSVGElement>): { x: number; idx: number } | null {
    const svg = svgRef.current;
    if (!svg || days.length === 0) return null;
    const rect = svg.getBoundingClientRect();
    const ratio = VIEW_W / rect.width;
    const vbX = (e.clientX - rect.left) * ratio - MARGIN.left;
    if (vbX < 0 || vbX > PLOT_W) return null;
    // Map vbX back to a date and find nearest day index for ring snap.
    const t = (xScale.invert(vbX) as Date).getTime();
    let best = 0; let bestDist = Infinity;
    for (let i = 0; i < days.length; i++) {
      const d = Math.abs(days[i].date.getTime() - t);
      if (d < bestDist) { bestDist = d; best = i; }
    }
    return { x: vbX, idx: best };
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Harness narrative · 30d</CardTitle>
        <CardDescription className="text-xs">
          Daily cost · sessions · install markers · per-install pre/post deltas — does the curve bend after each install?
        </CardDescription>
        {/* Toggleable chips with live values at hover */}
        <div className="mt-2 flex flex-wrap gap-x-2 gap-y-2">
          <SeriesChip seriesKey="cost"     visible={visible} onToggle={() => toggle(setVisible, 'cost')}
            value={hoveredDay ? formatCost(hoveredDay.cost) : `${formatCost(totalCost)} · 30d`} />
          <SeriesChip seriesKey="sessions" visible={visible} onToggle={() => toggle(setVisible, 'sessions')}
            value={hoveredDay ? `${formatCount(hoveredDay.sessions)}/day` : `${formatCount(totalSess)} · 30d`} />
          <SeriesChip seriesKey="installs" visible={visible} onToggle={() => toggle(setVisible, 'installs')}
            value={`${formatCount(installs)} · 30d`} />
          <div className="num ml-auto text-[10px] text-muted-foreground">
            {hoveredDay
              ? <>{hoveredDay.date.toISOString().slice(5, 10)}</>
              : <>hover for daily values · hover any marker for pre/post effect</>}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {loading ? (
          <LoadingState label="Loading harness narrative…" height="h-[240px]" />
        ) : days.length === 0 ? (
          <p className="py-8 text-center text-[11px] italic text-muted-foreground">
            No usage data in this range.
          </p>
        ) : (
          <div className="relative h-[240px]">
            {/* Left-axis ($) labels — HTML overlay so they don't warp under
                preserveAspectRatio=none. */}
            <div
              className="pointer-events-none absolute z-10 select-none"
              style={{
                top: `${(MARGIN.top / VIEW_H) * 100}%`,
                bottom: `${(MARGIN.bottom / VIEW_H) * 100}%`,
                left: 0,
                width: `${(MARGIN.left / VIEW_W) * 100}%`,
              }}
            >
              {yCostTicks.map((v) => (
                <div key={v}
                  className="num absolute -translate-y-1/2 whitespace-nowrap pr-1.5 text-right text-[10px] text-muted-foreground"
                  style={{ top: `${(yCost(v) / PLOT_H) * 100}%`, right: 0 }}
                >
                  {formatCost(v)}
                </div>
              ))}
            </div>
            {/* Right-axis (sessions) labels */}
            <div
              className="pointer-events-none absolute z-10 select-none"
              style={{
                top: `${(MARGIN.top / VIEW_H) * 100}%`,
                bottom: `${(MARGIN.bottom / VIEW_H) * 100}%`,
                right: 0,
                width: `${(MARGIN.right / VIEW_W) * 100}%`,
              }}
            >
              {ySess.ticks(4).map((v) => (
                <div key={`s-${v}`}
                  className="num absolute -translate-y-1/2 whitespace-nowrap pl-1.5 text-left text-[10px] text-muted-foreground"
                  style={{ top: `${(ySess(v) / PLOT_H) * 100}%`, left: 0 }}
                >
                  {formatCount(v)}
                </div>
              ))}
            </div>
            {/* X-axis labels */}
            <div
              className="pointer-events-none absolute z-10 flex select-none justify-between"
              style={{
                top: `${((MARGIN.top + PLOT_H + 4) / VIEW_H) * 100}%`,
                left: `${(MARGIN.left / VIEW_W) * 100}%`,
                right: `${(MARGIN.right / VIEW_W) * 100}%`,
              }}
            >
              {xTicks.map((d, i) => (
                <span key={i} className="num text-[9px] text-muted-foreground">
                  {d.toISOString().slice(5, 10)}
                </span>
              ))}
            </div>

            <svg
              ref={svgRef}
              viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
              preserveAspectRatio="none"
              className="h-full w-full overflow-visible"
              style={{ cursor: 'crosshair' }}
              role="img"
              aria-label="Daily cost and session count over 30 days with install markers"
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
              onMouseLeave={() => {
                setHoverX(null); setHoverIdx(null); setHoveredMarkerId(null);
              }}
            >
              <g transform={`translate(${MARGIN.left}, ${MARGIN.top})`}>
                {/* Y gridlines (cost) */}
                {yCostTicks.map((v) => (
                  <line key={v}
                    x1={0} x2={PLOT_W}
                    y1={yCost(v)} y2={yCost(v)}
                    className="stroke-border/40"
                    vectorEffect="non-scaling-stroke"
                  />
                ))}

                {/* SURFACE-UNIQUE: pre/post window shading on marker hover.
                    Highlights the 7d-before (chart-1 tint) and 7d-after
                    (chart-2 tint) windows around the hovered install
                    marker — visualizes the comparison the per-marker
                    delta badge already encodes. */}
                {hoveredMarker && (() => {
                  const t = hoveredMarker.ts.getTime();
                  const beforeStart = xScale(new Date(Math.max(visibleStart, t - 7 * 86_400_000)));
                  const beforeEnd   = xScale(hoveredMarker.ts);
                  const afterStart  = xScale(hoveredMarker.ts);
                  const afterEnd    = xScale(new Date(Math.min(visibleEnd, t + 7 * 86_400_000)));
                  return (
                    <g aria-hidden>
                      <rect x={beforeStart} y={0} width={Math.max(0, beforeEnd - beforeStart)} height={PLOT_H}
                        fill="hsl(var(--chart-1))" fillOpacity={0.06} />
                      <rect x={afterStart} y={0} width={Math.max(0, afterEnd - afterStart)} height={PLOT_H}
                        fill="hsl(var(--chart-2))" fillOpacity={0.08} />
                    </g>
                  );
                })()}

                {/* Cost area */}
                {visible.has('cost') && (
                  <path d={costPath} fill={SERIES_META.cost.color} fillOpacity={0.35} vectorEffect="non-scaling-stroke" />
                )}

                {/* Sessions overlay */}
                {visible.has('sessions') && (
                  <path d={sessPath} stroke={SERIES_META.sessions.color}
                    strokeWidth={1.6} fill="none" strokeLinecap="round"
                    vectorEffect="non-scaling-stroke" />
                )}

                {/* X axis spine */}
                <line x1={0} x2={PLOT_W} y1={PLOT_H} y2={PLOT_H} className="stroke-border" vectorEffect="non-scaling-stroke" />

                {/* Empty-state annotation when the installs chip is on but
                    no install markers fell in the visible window. Keeps the
                    user from wondering "are they not rendered?" — the
                    answer is rendered in-chart. */}
                {visible.has('installs') && markers.length === 0 && (
                  <text
                    x={PLOT_W / 2}
                    y={18}
                    textAnchor="middle"
                    fill="hsl(var(--muted-foreground))"
                    fontSize="10"
                    fontStyle="italic"
                  >
                    no installs in this 30d window
                  </text>
                )}

                {/* Install markers + per-marker delta badge (surface-unique).
                    Each marker carries a small ±X% badge in the top gutter
                    using its 7d pre/post comparison. Tone: chart-2 for cost
                    drop, chart-5 for cost rise, muted when too few samples
                    on either side. Hovering sets hoveredMarkerId which
                    drives the window-shading above. */}
                {visible.has('installs') && markers.map((m) => {
                  const x = xScale(m.ts);
                  const delta = perInstallDelta.get(m.id);
                  const tone =
                    delta == null         ? 'text-muted-foreground' :
                    delta.pct <= -0.05    ? 'text-chart-2' :
                    delta.pct >=  0.05    ? 'text-chart-5' :
                                            'text-muted-foreground';
                  return (
                    <Tooltip key={m.id}>
                      <TooltipTrigger asChild>
                        <g
                          className="cursor-pointer"
                          onMouseEnter={() => setHoveredMarkerId(m.id)}
                          onMouseLeave={() => setHoveredMarkerId((id) => (id === m.id ? null : id))}
                          onClick={() => drillNav('/actions', `Audit log · install ${m.kind}`)}
                          aria-label={`${m.type === 'install' ? 'Installed' : 'Uninstalled'} ${m.kind}`}
                        >
                          <line
                            x1={x} x2={x} y1={0} y2={PLOT_H}
                            stroke={SERIES_META.installs.color}
                            strokeOpacity={hoveredMarkerId === m.id ? 0.85 : 0.55}
                            strokeWidth={1}
                            strokeDasharray="3,3"
                            vectorEffect="non-scaling-stroke"
                          />
                          {m.type === 'install' ? (
                            <circle cx={x} cy={6} r={hoveredMarkerId === m.id ? 4.5 : 3.5}
                              fill={SERIES_META.installs.color}
                              vectorEffect="non-scaling-stroke" />
                          ) : (
                            <circle cx={x} cy={6} r={3.5} fill="none"
                              stroke={SERIES_META.sessions.color} strokeWidth={1.5}
                              vectorEffect="non-scaling-stroke" />
                          )}
                          {/* Per-install delta badge — printed in the top
                              gutter just below the marker dot. Suppressed
                              when delta isn't computable (too-few-samples
                              window). */}
                          {delta != null && (
                            <text
                              x={x} y={18}
                              textAnchor="middle"
                              className={cn('num font-medium', tone)}
                              fontSize="9"
                            >
                              {delta.pct >= 0 ? '+' : ''}{(delta.pct * 100).toFixed(0)}%
                            </text>
                          )}
                        </g>
                      </TooltipTrigger>
                      <TooltipContent side="top">
                        <div className="space-y-0.5 text-[11px]">
                          <div className="font-medium">
                            {m.type === 'install' ? 'Installed' : 'Uninstalled'} · {m.kind}
                          </div>
                          <div className="num text-muted-foreground">{m.ts.toISOString().slice(0, 10)}</div>
                          <div className="truncate font-mono text-muted-foreground">{m.target}</div>
                          {delta != null && (
                            <div className="num text-muted-foreground">
                              7d: <span className={tone}>{formatCost(delta.before)}/d → {formatCost(delta.after)}/d</span>
                              {' '}({delta.pct >= 0 ? '+' : ''}{formatPercentRaw(delta.pct * 100)})
                            </div>
                          )}
                          <div className="text-[10px] italic text-muted-foreground">click to open audit log</div>
                        </div>
                      </TooltipContent>
                    </Tooltip>
                  );
                })}

                {/* Hover crosshair — tracks the cursor's raw X (not snapped
                    to a day) so it slides smoothly across the chart instead
                    of stepping in 1-day jumps. The intersection rings below
                    still snap to the nearest data point. */}
                {hoverX != null && (
                  <line
                    x1={hoverX} x2={hoverX}
                    y1={0} y2={PLOT_H}
                    stroke="hsl(var(--foreground))"
                    strokeWidth={1}
                    strokeDasharray="3 3"
                    opacity={0.55}
                    vectorEffect="non-scaling-stroke"
                  />
                )}

                {/* Per-series intersection rings at the hover X */}
                {hoverIdx != null && hoveredDay && (
                  <g>
                    {visible.has('cost') && (
                      <circle cx={xScale(hoveredDay.date)} cy={yCost(hoveredDay.cost)} r={4.5}
                        fill="none" stroke={SERIES_META.cost.color} strokeWidth={1.5}
                        vectorEffect="non-scaling-stroke" />
                    )}
                    {visible.has('sessions') && (
                      <circle cx={xScale(hoveredDay.date)} cy={ySess(hoveredDay.sessions)} r={4}
                        fill="none" stroke={SERIES_META.sessions.color} strokeWidth={1.5}
                        vectorEffect="non-scaling-stroke" />
                    )}
                  </g>
                )}
              </g>
            </svg>
          </div>
        )}

        {/* SURFACE-UNIQUE: cumulative install effect tally. Sums every
            measurable install's pre/post change to answer "are installs
            net-bending the curve?". Only prints when at least one install
            had enough surrounding data to score. */}
        {!loading && cumulativeEffect.countedInstalls > 0 && (
          <div className="num mt-3 text-[10px] text-muted-foreground">
            Cumulative install effect ({formatCount(cumulativeEffect.countedInstalls)} scored):{' '}
            <span className={cn('font-medium', cumulativeEffect.net < 0 ? 'text-chart-2' : cumulativeEffect.net > 0 ? 'text-chart-5' : 'text-foreground')}>
              {cumulativeEffect.net >= 0 ? '+' : ''}{formatCost(cumulativeEffect.net)}/day net
            </span>
            {cumulativeEffect.net < 0
              ? ' — installs are compounding'
              : cumulativeEffect.net > 0
                ? ' — review whether installs are paying off'
                : ' — installs net-neutral so far'}
          </div>
        )}

        {!loading && days.length > 0 && (
          <Takeaway>
            {installs === 0
              ? 'No installs in this window — the harness curve is whatever it was before you opened mission control.'
              : `${formatCount(installs)} install${installs === 1 ? '' : 's'} in 30d · ${formatCount(perInstallDelta.size)} scored · hover any marker for its pre/post comparison.`}
          </Takeaway>
        )}
      </CardContent>
    </Card>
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
  // Fixed-width column so the chip + sub-line don't reflow as the live
  // value changes length on hover. truncate-with-ellipsis on the value
  // contains overflow without pushing neighbours around.
  return (
    <div className="flex w-[140px] shrink-0 flex-col items-stretch gap-0.5">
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
