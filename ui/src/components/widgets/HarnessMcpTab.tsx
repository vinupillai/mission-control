import { useMemo, useState } from 'react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { StatBox } from '@/components/widgets/StatBox';
import { InsightStrip, type Insight } from '@/components/widgets/charter/InsightStrip';
import { DrillSheet, type DrillSection } from '@/components/widgets/charter/DrillSheet';
import { useHarnessMcp } from '@/hooks/useApi';
import { useRestoreDrill } from '@/lib/use-restore-drill';
import { formatCount, formatCountUnit, formatPercent, formatDuration } from '@/lib/format';
import { usePreference } from '@/lib/preferences';
import type { HarnessMcpServer, McpHistogramBin, Range } from '@/lib/api';

const RANGES: { value: Range; label: string }[] = [
  { value: '7d',  label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'all', label: 'All' },
];

export function HarnessMcpTab() {
  const [{ value: range }, setRange] = usePreference('range.harness');
  const { data, isLoading } = useHarnessMcp(range);
  const [unusedDrillOpen, setUnusedDrillOpen] = useState(false);
  useRestoreDrill((d) => { if (d.kind === 'unused-mcp') setUnusedDrillOpen(true); });

  const servers = data?.servers ?? [];
  const unusedServers = useMemo(
    () => servers.filter((s) => s.calls === 0),
    [servers],
  );

  // The unused-MCP insight (folded in from the deleted Extensibility tab on
  // 2026-05-09). Every registered MCP server ships its tool schemas to the
  // model on every prompt — idle servers tax the loop without paying back.
  const insights: Insight[] = useMemo(() => {
    const out: Insight[] = [];
    if (unusedServers.length > 0) {
      out.push({
        observation: `${formatCount(unusedServers.length)} MCP server${unusedServers.length === 1 ? '' : 's'} haven't been called in this range.`,
        recommendation: 'Disable unused servers — their tool schemas bloat every prompt regardless.',
        severity: 'opportunity',
        ctaLabel: 'Review unused MCP',
        onCta: () => setUnusedDrillOpen(true),
      });
    }
    return out;
  }, [unusedServers]);

  return (
    <div className="space-y-6">
      <Header range={range} onRange={(v) => setRange({ value: v })} summary={data?.summary} />
      <InsightStrip insights={insights} loading={isLoading} />
      {isLoading ? (
        <Skeleton className="h-[440px] w-full rounded-lg" />
      ) : servers.length === 0 ? (
        <EmptyMcp />
      ) : (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          {servers.map((s) => <ServerCard key={s.server} server={s} />)}
        </div>
      )}
      <UnusedMcpDrill
        open={unusedDrillOpen}
        onClose={() => setUnusedDrillOpen(false)}
        servers={unusedServers}
      />
    </div>
  );
}

// ─── Unused MCP servers drill ──────────────────────────────────────────────

function UnusedMcpDrill({
  open, onClose, servers,
}: {
  open: boolean;
  onClose: () => void;
  servers: HarnessMcpServer[];
}) {
  const sections: DrillSection[] = [
    {
      title: 'Servers with zero calls in this range',
      body: servers.length === 0 ? (
        <p className="text-[11px] italic text-muted-foreground">All MCP servers earned at least one call.</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {servers.map((s) => (
            <li key={s.server} className="flex items-center justify-between px-3 py-2 text-xs">
              <span className="truncate font-medium">{s.server}</span>
              <span className="num text-[10px] text-muted-foreground">
                {formatCount(s.tool_count)} tool{s.tool_count === 1 ? '' : 's'} · 0 calls
              </span>
            </li>
          ))}
        </ul>
      ),
    },
    {
      title: 'Why this matters',
      body: (
        <p className="text-xs text-muted-foreground">
          Every MCP server ships its tool schemas to the model on every prompt — the schema itself is
          the cost, not the calls. Idle servers tax every loop iteration without paying back.
        </p>
      ),
    },
  ];
  return (
    <DrillSheet
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      kicker="Unused MCP servers"
      title={`${formatCount(servers.length)} server${servers.length === 1 ? '' : 's'} unused`}
      description="Disable them in your MCP config to shrink the per-prompt tool schema."
      sections={sections}
      returnLabel={'MCP · unused servers'}
      returnTo={'/harness?tab=mcp'}
      returnDrill={{ kind: 'unused-mcp', id: 'all' }}
    />
  );
}

function Header({
  range, onRange, summary,
}: {
  range: Range; onRange: (r: Range) => void;
  summary?: { servers: number; tools: number; calls: number; errors: number };
}) {
  const errRate = summary && summary.calls > 0 ? summary.errors / summary.calls : 0;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center">
            <h2 className="text-base font-semibold">MCP servers</h2>
          </div>
          <p className="text-xs text-muted-foreground">
            Distribution of latency · violin shape highlights the long tail
          </p>
        </div>
        <Tabs value={range} onValueChange={(v) => onRange(v as Range)}>
          <TabsList className="h-8">
            {RANGES.map((r) => (
              <TabsTrigger key={r.value} value={r.value} className="h-6 px-3 text-xs">{r.label}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatBox kicker="Servers"    value={formatCount(summary?.servers ?? 0)} tone="primary" />
        <StatBox kicker="Tools"      value={formatCount(summary?.tools ?? 0)}   sub="across all servers" />
        <StatBox kicker="Calls"      value={formatCount(summary?.calls ?? 0)} />
        <StatBox kicker="Error rate" value={formatPercent(errRate)}
                 tone={errRate > 0.05 ? 'destructive' : 'positive'}
                 sub={`${formatCount(summary?.errors ?? 0)} errors`} />
      </div>
    </div>
  );
}

// ─── Server card with violin ────────────────────────────────────────────────

function ServerCard({ server }: { server: HarnessMcpServer }) {
  const drillNav = useDrillNav();
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="truncate text-sm">{server.server}</CardTitle>
            <CardDescription className="text-xs">
              {formatCountUnit(server.tool_count, 'tool')} · {formatCountUnit(server.calls, 'call')}
              {server.errors > 0 && (
                <span className="text-destructive"> · {formatCountUnit(server.errors, 'error')}</span>
              )}
            </CardDescription>
          </div>
          <Badge variant="outline" className="font-mono text-[10px]">mcp</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <Violin server={server} />

        <div className="grid grid-cols-3 gap-3">
          <StatBox kicker="p50" value={server.p50 != null ? formatDuration(server.p50) : '—'} tone="positive" />
          <StatBox kicker="p95" value={server.p95 != null ? formatDuration(server.p95) : '—'} tone="primary" />
          <StatBox kicker="p99" value={server.p99 != null ? formatDuration(server.p99) : '—'}
                   tone={server.p99 != null && server.p99 > 5000 ? 'destructive' : 'peak'} />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between text-[10px] uppercase tracking-wider text-muted-foreground">
            <span>Top tools</span>
            <span>calls</span>
          </div>
          {server.tools.slice(0, 5).map((t) => {
            const fullName = `mcp__${server.server}__${t.tool}`;
            const max = server.tools[0]?.calls ?? 1;
            return (
              <button
                key={t.tool}
                type="button"
                data-anchor-id={`mcp-tool-${fullName}`}
                onClick={() =>
                  drillNav(
                    `/tool-detail/${fullName}`,
                    `Tool · ${t.tool}`,
                  )
                }
                className="group flex w-full items-center gap-2 text-left transition-colors hover:bg-accent/40 rounded px-1 py-0.5"
              >
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] group-hover:text-chart-1">{t.tool}</span>
                <div className="h-1 w-24 overflow-hidden rounded-full bg-muted/40">
                  <div className="h-full bg-chart-2/70" style={{ width: `${(t.calls / max) * 100}%` }} />
                </div>
                <span className="num w-12 text-right text-[10px] text-muted-foreground">
                  {formatCount(t.calls)}
                </span>
                {t.errors > 0 && (
                  <span className="num w-8 text-right text-[10px] text-destructive">
                    {formatCount(t.errors)}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Violin chart ───────────────────────────────────────────────────────────
//
// Symmetric mirrored histogram. Each bin is rendered as two rectangles spread
// from a central baseline; bin counts are scaled to half the chart height. A
// smooth bezier outline connects bin tops on both sides for the "violin"
// silhouette. p50/p95/p99 ticks overlay it.

const V_W = 360;
const V_H = 96;
const V_PAD_L = 6;
const V_PAD_R = 6;
const V_PAD_T = 8;
const V_PAD_B = 16;

function Violin({ server }: { server: HarnessMcpServer }) {
  const [hoverBin, setHoverBin] = useState<number | null>(null);
  const hist = server.histogram;

  const built = useMemo(() => {
    const innerW = V_W - V_PAD_L - V_PAD_R;
    const innerH = V_H - V_PAD_T - V_PAD_B;
    const halfH = innerH / 2;
    const baseline = V_PAD_T + halfH;

    if (!hist.bins.length || hist.max_count === 0) {
      return { paths: { top: '', bot: '', area: '' }, bars: [], baseline, scale: { lo: 0, hi: 0 } };
    }

    const binW = innerW / hist.bins.length;

    // Symmetric "bars" — each bin gets a mirrored vertical extent for the
    // discrete-tooltip targets. The smooth path below paints the silhouette.
    const bars = hist.bins.map((b, i) => {
      const h = (b.count / hist.max_count) * halfH * 0.92;
      const x = V_PAD_L + i * binW;
      return { i, x, w: binW, top: baseline - h, bot: baseline + h, count: b.count, lo: b.lo, hi: b.hi };
    });

    // Smoothed bezier outlines top + bottom — gives the chart its violin look.
    const smooth = (pts: { x: number; y: number }[]): string => {
      if (pts.length === 0) return '';
      let p = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]; const b = pts[i + 1];
        const cx = (a.x + b.x) / 2;
        p += ` C${cx.toFixed(1)},${a.y.toFixed(1)} ${cx.toFixed(1)},${b.y.toFixed(1)} ${b.x.toFixed(1)},${b.y.toFixed(1)}`;
      }
      return p;
    };

    const topPts = bars.map((b) => ({ x: b.x + b.w / 2, y: b.top }));
    const botPts = bars.map((b) => ({ x: b.x + b.w / 2, y: b.bot }));

    const top = smooth(topPts);
    const bot = smooth([...botPts].reverse());
    const area = `${top} L${botPts[botPts.length - 1].x.toFixed(1)},${botPts[botPts.length - 1].y.toFixed(1)} ${
      ((): string => {
        let s = '';
        for (let i = botPts.length - 1; i > 0; i--) {
          const a = botPts[i]; const b = botPts[i - 1];
          const cx = (a.x + b.x) / 2;
          s += ` C${cx.toFixed(1)},${a.y.toFixed(1)} ${cx.toFixed(1)},${b.y.toFixed(1)} ${b.x.toFixed(1)},${b.y.toFixed(1)}`;
        }
        return s;
      })()
    } Z`;

    return {
      paths: { top, bot, area },
      bars,
      baseline,
      scale: { lo: hist.min, hi: hist.max },
    };
  }, [hist]);

  const xForMs = (ms: number) => {
    const innerW = V_W - V_PAD_L - V_PAD_R;
    const range = built.scale.hi - built.scale.lo || 1;
    return V_PAD_L + ((ms - built.scale.lo) / range) * innerW;
  };

  if (server.samples === 0) {
    return (
      <div className="flex h-[96px] items-center justify-center rounded-md border bg-muted/20 text-[10px] text-muted-foreground">
        No latency samples in this range
      </div>
    );
  }

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${V_W} ${V_H}`} className="w-full" role="img" aria-label="Latency violin">
        {/* Central baseline */}
        <line x1={V_PAD_L} x2={V_W - V_PAD_R} y1={built.baseline} y2={built.baseline}
              stroke="hsl(var(--border))" strokeWidth={0.6} />

        {/* Filled silhouette */}
        <path d={built.paths.area} fill="hsl(var(--chart-2))" fillOpacity={0.18} />
        <path d={built.paths.top}  stroke="hsl(var(--chart-2))" strokeWidth={1.2} fill="none" />
        <path d={built.paths.bot}  stroke="hsl(var(--chart-2))" strokeWidth={1.2} fill="none" />

        {/* Hit-target rects per bin */}
        {built.bars.map((b) => (
          <rect
            key={b.i}
            x={b.x} y={V_PAD_T} width={b.w} height={V_H - V_PAD_T - V_PAD_B}
            fill={hoverBin === b.i ? 'hsl(var(--chart-2) / 0.18)' : 'transparent'}
            stroke="none"
            onMouseEnter={() => setHoverBin(b.i)}
            onMouseLeave={() => setHoverBin(null)}
            style={{ cursor: 'crosshair' }}
          />
        ))}

        {/* Percentile ticks — chart-1 (p50), chart-1 (p95 dashed), chart-5 (p99) */}
        {server.p50 != null && (
          <PercentileTick x={xForMs(server.p50)} ms={server.p50} y0={V_PAD_T} y1={V_H - V_PAD_B}
                          colour="hsl(var(--chart-1))" label="p50" />
        )}
        {server.p95 != null && (
          <PercentileTick x={xForMs(server.p95)} ms={server.p95} y0={V_PAD_T} y1={V_H - V_PAD_B}
                          colour="hsl(var(--chart-1))" dashed label="p95" />
        )}
        {server.p99 != null && (
          <PercentileTick x={xForMs(server.p99)} ms={server.p99} y0={V_PAD_T} y1={V_H - V_PAD_B}
                          colour="hsl(var(--chart-5))" label="p99" />
        )}

        {/* Min / max ticks */}
        <text x={V_PAD_L} y={V_H - 3} className="fill-muted-foreground num text-[8px]">
          {server.min_ms != null ? formatDuration(server.min_ms) : ''}
        </text>
        <text x={V_W - V_PAD_R} y={V_H - 3} textAnchor="end" className="fill-muted-foreground num text-[8px]">
          {server.max_ms != null ? formatDuration(server.max_ms) : ''}
        </text>
      </svg>

      {/* Tooltip overlay anchored to whichever bin is hovered */}
      {hoverBin != null && (
        <BinTooltip bin={hist.bins[hoverBin]} server={server} />
      )}

      <ChartLegend
        className="mt-1"
        items={[
          { kind: 'mid',    label: 'distribution' },
          { kind: 'target', label: 'p50 / p95' },
          { kind: 'peak',   label: 'p99' },
        ]}
      />
    </div>
  );
}

function PercentileTick({
  x, ms, y0, y1, colour, dashed, label,
}: {
  x: number; ms: number; y0: number; y1: number; colour: string; dashed?: boolean; label: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <g>
          <line x1={x} x2={x} y1={y0} y2={y1}
                stroke={colour} strokeWidth={1.2}
                strokeDasharray={dashed ? '3 3' : undefined} />
          <text x={x} y={y0 - 1} textAnchor="middle"
                className="fill-muted-foreground num text-[8px]">
            {label}
          </text>
        </g>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-[11px]">
        <span className="font-medium">{label}</span> ·{' '}
        <span className="num">{formatDuration(ms)}</span>
      </TooltipContent>
    </Tooltip>
  );
}

function BinTooltip({ bin, server }: { bin: McpHistogramBin; server: HarnessMcpServer }) {
  const pct = server.samples > 0 ? bin.count / server.samples : 0;
  return (
    <div className="pointer-events-none absolute -top-12 left-1/2 -translate-x-1/2 rounded-md border bg-popover px-2 py-1 text-[10px] shadow-md">
      <div className="num font-medium">
        {formatDuration(bin.lo)}{' – '}{formatDuration(bin.hi)}
      </div>
      <div className="num text-muted-foreground">
        {formatCountUnit(bin.count, 'call')} · {formatPercent(pct)}
      </div>
    </div>
  );
}

function EmptyMcp() {
  return (
    <Card>
      <CardContent className="flex flex-col items-center justify-center gap-2 py-16 text-center">
        <p className="text-sm font-medium">No MCP calls in this range</p>
        <p className="max-w-md text-xs text-muted-foreground">
          MCP servers register tools as <span className="font-mono">mcp__&lt;server&gt;__&lt;tool&gt;</span>.
          Once a session uses one, this view aggregates per-server stats with full latency distributions.
        </p>
      </CardContent>
    </Card>
  );
}
