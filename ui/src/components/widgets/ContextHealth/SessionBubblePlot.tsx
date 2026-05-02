import { useMemo, useState } from 'react';
import { Target } from 'lucide-react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import {
  formatCost, formatTokens, formatPercent, formatPercentRaw, formatCountUnit,
} from '@/lib/format';
import { Takeaway } from '../charter/Takeaway';
import type { ContextHealth } from '@/lib/api';

/** X = log(total_tokens), Y = fresh-share (0..target..1, target marked).
 *  Size = cost. Colour = project (cycle through chart colours).
 *  Top-right danger-zone tinted; click to drill. */
export function SessionBubblePlot({ data }: { data: ContextHealth }) {
  const drillNav = useDrillNav();
  const sessions = data.sessions;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <CardTitle className="text-sm">Session leak landscape</CardTitle>
            <CardDescription className="text-xs">
              Each circle is a session · X = total tokens (log) · Y = fresh-input share · size = cost · click to drill
            </CardDescription>
          </div>
          <span className="num text-2xl font-semibold tracking-tight">
            {formatCountUnit(sessions.length, 'session')}
          </span>
        </div>
      </CardHeader>
      <CardContent>
        {sessions.length === 0 ? (
          <p className="text-xs text-muted-foreground">No sessions in this range.</p>
        ) : (
          <>
            <BubblePlot
              sessions={sessions}
              target={data.summary.target_create}
              onOpen={(id) => {
                const s = sessions.find((x) => x.session_id === id);
                drillNav(
                  `/session/${id}`,
                  `Session · ${s?.project ?? id.slice(0, 6)}`,
                );
              }}
            />
            <DangerZoneTakeaway sessions={sessions} target={data.summary.target_create} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

function DangerZoneTakeaway({
  sessions, target,
}: {
  sessions: ContextHealth['sessions'];
  target: number;
}) {
  // Danger-zone definition mirrors the rect drawn on the SVG: top 40% of the
  // log-token range and fresh share above target. Surfacing the count + worst
  // example is the actionable insight beyond the bubble shape itself.
  const inDanger = useMemo(() => {
    if (sessions.length === 0) return [] as ContextHealth['sessions'];
    const tokens = sessions.map((s) => Math.max(s.total_tokens, 1));
    const xLogMin = Math.log10(Math.min(...tokens));
    const xLogMax = Math.log10(Math.max(...tokens)) || (xLogMin + 1);
    const cutoff = xLogMin + (xLogMax - xLogMin) * 0.6;
    return sessions
      .filter((s) => s.fresh_share > target && Math.log10(Math.max(s.total_tokens, 1)) >= cutoff)
      .sort((a, b) => b.leak_usd - a.leak_usd);
  }, [sessions, target]);

  if (inDanger.length === 0) {
    return (
      <Takeaway>
        No sessions in the danger zone — large sessions are staying within the {formatPercentRaw(target * 100)} fresh-share target.
      </Takeaway>
    );
  }
  const worst = inDanger[0];
  const totalLeak = inDanger.reduce((s, x) => s + x.leak_usd, 0);
  return (
    <Takeaway>
      {inDanger.length} session{inDanger.length === 1 ? '' : 's'} in the danger zone (large + fresh-heavy) leaked{' '}
      <span className="num">{formatCost(totalLeak)}</span>. Worst:{' '}
      <span className="font-mono">{worst.project ?? worst.session_id.slice(0, 8)}</span> at{' '}
      <span className="num">{formatPercent(worst.fresh_share)}</span> fresh — click the bubble to drill.
    </Takeaway>
  );
}

const BP_W = 880;
const BP_H = 360;
const BP_PAD_L = 56;
const BP_PAD_R = 28;
const BP_PAD_T = 32;
const BP_PAD_B = 56;

const PROJECT_COLOURS = [
  'text-chart-1', 'text-chart-2', 'text-chart-3', 'text-chart-4', 'text-chart-5',
] as const;

type BubbleNode = {
  id: string;
  cx: number;
  cy: number;
  r: number;
  sessions: ContextHealth['sessions'];
  colourClass: string;
};

function BubblePlot({
  sessions, target, onOpen,
}: {
  sessions: ContextHealth['sessions'];
  target: number;
  onOpen: (id: string) => void;
}) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const hovered = sessions.find((s) => s.session_id === hoveredId);

  const view = useMemo(() => {
    const innerW = BP_W - BP_PAD_L - BP_PAD_R;
    const innerH = BP_H - BP_PAD_T - BP_PAD_B;
    const tokens = sessions.map((s) => Math.max(s.total_tokens, 1));
    const xMin = Math.min(...tokens);
    const xMax = Math.max(...tokens);
    const xLogMin = Math.log10(xMin);
    const xLogMax = Math.log10(xMax) || (xLogMin + 1);
    const xSpan = xLogMax - xLogMin || 1;
    const xAt = (t: number) => BP_PAD_L + ((Math.log10(Math.max(t, 1)) - xLogMin) / xSpan) * innerW;
    const maxShare = Math.max(...sessions.map((s) => s.fresh_share), 0);
    const yMax = maxShare > 0.5 ? 1 : Math.max(maxShare * 1.4, target * 2.5, 0.05);
    const yAt = (frac: number) => BP_PAD_T + (1 - Math.min(frac, yMax) / yMax) * innerH;

    const maxCost = Math.max(...sessions.map((s) => s.cost_usd), 0.01);
    const rAt = (cost: number) => 4 + Math.sqrt(Math.max(cost, 0) / maxCost) * 18;

    const projectKey = (s: ContextHealth['sessions'][number]) =>
      s.project ?? s.session_id.slice(0, 8);
    const projects = Array.from(new Set(sessions.map(projectKey)));
    const colourFor = (s: ContextHealth['sessions'][number]) =>
      PROJECT_COLOURS[projects.indexOf(projectKey(s)) % PROJECT_COLOURS.length];

    const nodes: BubbleNode[] = [];
    for (const s of sessions) {
      const cx = xAt(Math.max(s.total_tokens, 1));
      const cy = yAt(s.fresh_share);
      const r = rAt(s.cost_usd);
      let merged = false;
      for (const node of nodes) {
        const dx = cx - node.cx;
        const dy = cy - node.cy;
        const dist = Math.hypot(dx, dy);
        if (dist < (node.r + r) * 0.7) {
          const wA = node.sessions.reduce((sum, x) => sum + x.cost_usd, 0.001);
          const wB = s.cost_usd + 0.001;
          const totalW = wA + wB;
          node.cx = (node.cx * wA + cx * wB) / totalW;
          node.cy = (node.cy * wA + cy * wB) / totalW;
          node.r  = Math.sqrt(node.r * node.r + r * r);
          node.sessions.push(s);
          merged = true;
          break;
        }
      }
      if (!merged) {
        nodes.push({
          id: s.session_id,
          cx, cy, r,
          sessions: [s],
          colourClass: colourFor(s),
        });
      }
    }

    return { xAt, yAt, rAt, xLogMin, xLogMax, colourFor, projects, yMax, nodes };
  }, [sessions, target]);

  const xTicks = useMemo(() => {
    const ticks: { v: number; label: string; major: boolean }[] = [];
    for (let p = Math.floor(view.xLogMin); p <= Math.ceil(view.xLogMax); p++) {
      [1, 2, 5].forEach((m) => {
        const v = m * Math.pow(10, p);
        const fmt = (n: number) => n >= 1_000_000_000 ? `${n / 1_000_000_000}B`
          : n >= 1_000_000 ? `${n / 1_000_000}M`
          : n >= 1_000 ? `${n / 1_000}k`
          : `${n}`;
        ticks.push({ v, label: fmt(v), major: m === 1 });
      });
    }
    return ticks;
  }, [view]);

  const yTicks = useMemo(() => {
    const yMax = view.yMax;
    const step = yMax / 4;
    return [0, step, step * 2, step * 3, yMax].map((v) => ({
      v,
      label: yMax >= 0.5 ? `${(v * 100).toFixed(0)}%` : formatPercentRaw(v * 100),
    }));
  }, [view.yMax]);

  return (
    <div className="space-y-2">
      <div className="relative">
        <svg
          viewBox={`0 0 ${BP_W} ${BP_H}`}
          preserveAspectRatio="none"
          className="h-[360px] w-full"
          role="img"
          aria-label="Session leak bubble plot"
        >
          <rect
            x={view.xAt(Math.pow(10, view.xLogMin + (view.xLogMax - view.xLogMin) * 0.6))}
            y={BP_PAD_T}
            width={BP_W - BP_PAD_R - view.xAt(Math.pow(10, view.xLogMin + (view.xLogMax - view.xLogMin) * 0.6))}
            height={view.yAt(target) - BP_PAD_T}
            fill="hsl(var(--chart-5))"
            opacity={0.06}
          />

          <line x1={BP_PAD_L} x2={BP_W - BP_PAD_R} y1={BP_H - BP_PAD_B} y2={BP_H - BP_PAD_B} stroke="hsl(var(--border))" strokeWidth={1} />
          <line x1={BP_PAD_L} x2={BP_PAD_L} y1={BP_PAD_T} y2={BP_H - BP_PAD_B} stroke="hsl(var(--border))" strokeWidth={1} />

          {yTicks.map((t) => (
            <g key={t.v}>
              <line
                x1={BP_PAD_L} x2={BP_W - BP_PAD_R}
                y1={view.yAt(t.v)} y2={view.yAt(t.v)}
                stroke="hsl(var(--border))" strokeWidth={1} strokeDasharray="2 4" opacity={0.35}
              />
              <text
                x={BP_PAD_L - 8} y={view.yAt(t.v) + 3}
                textAnchor="end"
                className="fill-muted-foreground num text-[10px]"
              >
                {t.label}
              </text>
            </g>
          ))}

          <line
            x1={BP_PAD_L} x2={BP_W - BP_PAD_R}
            y1={view.yAt(target)} y2={view.yAt(target)}
            stroke="hsl(var(--chart-2))"
            strokeWidth={1}
            strokeDasharray="4 3"
            opacity={0.6}
          />
          <text x={BP_W - BP_PAD_R - 4} y={view.yAt(target) - 4} textAnchor="end"
                className="fill-chart-2 text-[10px]">
            target {formatPercentRaw(target * 100)}
          </text>

          {xTicks.map((t) => (
            <g key={t.v}>
              <line
                x1={view.xAt(t.v)} x2={view.xAt(t.v)}
                y1={BP_H - BP_PAD_B} y2={BP_H - BP_PAD_B + (t.major ? 4 : 2)}
                stroke="hsl(var(--border))"
              />
              {t.major && (
                <text
                  x={view.xAt(t.v)}
                  y={BP_H - BP_PAD_B + 16}
                  textAnchor="middle"
                  className="fill-muted-foreground num text-[10px]"
                >
                  {t.label}
                </text>
              )}
            </g>
          ))}

          <text x={BP_PAD_L} y={BP_PAD_T - 10} className="fill-muted-foreground text-[10px]">
            fresh share ↑ · zoomed to {(view.yMax * 100).toFixed(view.yMax >= 0.5 ? 0 : 1)}% max · worst sessions up here
          </text>
          <text x={(BP_PAD_L + BP_W - BP_PAD_R) / 2} y={BP_H - BP_PAD_B + 36} textAnchor="middle"
                className="fill-muted-foreground text-[10px]">
            total tokens (log) →
          </text>

          {hovered && (
            <g pointerEvents="none">
              <line
                x1={view.xAt(Math.max(hovered.total_tokens, 1))}
                x2={view.xAt(Math.max(hovered.total_tokens, 1))}
                y1={view.yAt(hovered.fresh_share)}
                y2={BP_H - BP_PAD_B}
                stroke="hsl(var(--foreground))"
                strokeWidth={1}
                strokeDasharray="2 3"
                opacity={0.45}
              />
              <line
                x1={BP_PAD_L}
                x2={view.xAt(Math.max(hovered.total_tokens, 1))}
                y1={view.yAt(hovered.fresh_share)}
                y2={view.yAt(hovered.fresh_share)}
                stroke="hsl(var(--foreground))"
                strokeWidth={1}
                strokeDasharray="2 3"
                opacity={0.45}
              />
              <rect
                x={view.xAt(Math.max(hovered.total_tokens, 1)) - 22}
                y={BP_H - BP_PAD_B + 1}
                width={44} height={14}
                fill="hsl(var(--foreground))" rx={3}
              />
              <text
                x={view.xAt(Math.max(hovered.total_tokens, 1))}
                y={BP_H - BP_PAD_B + 11}
                textAnchor="middle"
                className="fill-background num text-[9px] font-medium"
              >
                {formatTokens(hovered.total_tokens)}
              </text>
              <rect
                x={BP_PAD_L - 36}
                y={view.yAt(hovered.fresh_share) - 7}
                width={32} height={14}
                fill="hsl(var(--foreground))" rx={3}
              />
              <text
                x={BP_PAD_L - 20}
                y={view.yAt(hovered.fresh_share) + 3}
                textAnchor="middle"
                className="fill-background num text-[9px] font-medium"
              >
                {formatPercent(hovered.fresh_share)}
              </text>
            </g>
          )}
        </svg>

        <div
          className="pointer-events-none absolute overflow-hidden"
          style={{
            left:   `${(BP_PAD_L / BP_W) * 100}%`,
            top:    `${(BP_PAD_T / BP_H) * 100}%`,
            width:  `${((BP_W - BP_PAD_L - BP_PAD_R) / BP_W) * 100}%`,
            height: `${((BP_H - BP_PAD_T - BP_PAD_B) / BP_H) * 100}%`,
          }}
        >
          {view.nodes.map((node) => {
            const innerW = BP_W - BP_PAD_L - BP_PAD_R;
            const innerH = BP_H - BP_PAD_T - BP_PAD_B;
            return (
              <BubbleNodeView
                key={node.id}
                node={node}
                cx={((node.cx - BP_PAD_L) / innerW) * 100}
                cy={((node.cy - BP_PAD_T) / innerH) * 100}
                rPct={(node.r / innerW) * 100}
                dimmed={hoveredId != null && !node.sessions.some((s) => s.session_id === hoveredId)}
                onOpen={() => {
                  const top = [...node.sessions].sort((a, b) => b.cost_usd - a.cost_usd)[0];
                  onOpen(top.session_id);
                }}
                onEnter={() => setHoveredId(node.sessions[0].session_id)}
                onLeave={() => setHoveredId(null)}
              />
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
        {view.projects.slice(0, 5).map((p, i) => (
          <span key={p} className="inline-flex items-center gap-1.5">
            <span className={cn('h-2 w-2 rounded-full bg-current', PROJECT_COLOURS[i % PROJECT_COLOURS.length])} />
            <span className="truncate font-mono">{p}</span>
          </span>
        ))}
        {view.projects.length > 5 && <span className="text-muted-foreground/70">+{view.projects.length - 5} more</span>}
        <span className="ml-auto inline-flex items-center gap-1.5">
          <Target className="h-3 w-3 text-chart-5" />
          danger zone · big sessions with high fresh share
        </span>
      </div>
    </div>
  );
}

function BubbleNodeView({
  node, cx, cy, rPct, dimmed, onOpen, onEnter, onLeave,
}: {
  node: BubbleNode;
  cx: number;
  cy: number;
  rPct: number;
  dimmed: boolean;
  onOpen: () => void;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const sizePx = `${rPct * 2}%`;
  const isCluster = node.sessions.length > 1;
  const totalCost = node.sessions.reduce((s, x) => s + x.cost_usd, 0);
  const totalTokens = node.sessions.reduce((s, x) => s + x.total_tokens, 0);
  const avgFresh = node.sessions.reduce((s, x) => s + x.fresh_share, 0) / node.sessions.length;
  const errors = node.sessions.reduce((s, x) => s + x.error_count, 0);
  const top = node.sessions[0];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onOpen}
          onMouseEnter={onEnter}
          onMouseLeave={onLeave}
          onFocus={onEnter}
          onBlur={onLeave}
          aria-label={isCluster ? `Cluster of ${node.sessions.length} sessions` : `Session ${top.project ?? top.session_id.slice(0, 8)}`}
          className={cn(
            'pointer-events-auto absolute flex items-center justify-center rounded-full bg-current ring-1 ring-background/50 transition-all hover:scale-110 hover:opacity-100 hover:ring-2 hover:ring-foreground/40 focus:outline-none focus:ring-2 focus:ring-foreground/40',
            node.colourClass,
            dimmed ? 'opacity-25' : 'opacity-75',
          )}
          style={{
            left: `${cx}%`,
            top: `${cy}%`,
            width: sizePx,
            paddingTop: sizePx,
            transform: 'translate(-50%, -50%)',
          }}
        >
          {isCluster && (
            <span className="num absolute inset-0 flex items-center justify-center text-[10px] font-semibold text-background mix-blend-luminosity">
              {node.sessions.length}
            </span>
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        {isCluster ? (
          <>
            <div className="font-medium">
              Cluster · {node.sessions.length} sessions
            </div>
            <div className="num text-muted-foreground">
              {formatTokens(totalTokens)} total · {formatPercent(avgFresh)} avg fresh
            </div>
            <div className="num text-muted-foreground">
              {formatCost(totalCost)} cost · {formatCountUnit(errors, 'error')}
            </div>
            <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto pr-1">
              {node.sessions.slice(0, 6).map((s) => (
                <li key={s.session_id} className="truncate font-mono text-[10px]">
                  · {s.project ?? s.session_id.slice(0, 8)} · {formatTokens(s.total_tokens)}
                </li>
              ))}
              {node.sessions.length > 6 && (
                <li className="text-[10px] text-muted-foreground/70">
                  +{node.sessions.length - 6} more sessions in cluster
                </li>
              )}
            </ul>
            <div className="text-[10px] text-muted-foreground/80">
              click to open the largest-cost session →
            </div>
          </>
        ) : (
          <>
            <div className="font-medium truncate max-w-[280px]">
              {top.project ?? top.session_id.slice(0, 8)}
              {top.model && (
                <span className="ml-1 font-mono text-muted-foreground">{top.model.replace('claude-', '')}</span>
              )}
            </div>
            <div className="num text-muted-foreground">
              {formatTokens(top.total_tokens)} total · {formatPercent(top.fresh_share)} fresh
            </div>
            <div className="num text-muted-foreground">
              {formatCost(top.cost_usd)} · leak {formatCost(top.leak_usd)}
            </div>
            {top.error_count > 0 && (
              <div className="num text-destructive">
                {formatCountUnit(top.error_count, 'error')}
              </div>
            )}
            <div className="text-[10px] text-muted-foreground/80">click to open the session →</div>
          </>
        )}
      </TooltipContent>
    </Tooltip>
  );
}
