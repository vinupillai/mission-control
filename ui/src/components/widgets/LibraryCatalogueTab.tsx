import { useMemo, useState } from 'react';
import { ArrowUpRight, ShieldCheck, Lock, Compass, Search } from 'lucide-react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Input } from '@/components/ui/input';
import {
  formatRelativeTime, formatCount, formatCountUnit, formatPercent,
} from '@/lib/format';
import { cn } from '@/lib/utils';
import { useLibraryCatalogue } from '@/hooks/useApi';
import type { CatalogueGate, CatalogueItem } from '@/lib/api';
import { StatBox } from './StatBox';
import { ChartLegend, type LegendItem } from '@/components/charts/ChartLegend';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import { LoadingStatBox } from '@/components/widgets/charter/loading-states';

const GATE_LEGEND: LegendItem[] = [
  { kind: 'gate-sealed',   label: 'Sealed (≥85%)' },
  { kind: 'gate-flight',   label: 'In flight (≥65%)' },
  { kind: 'gate-dev',      label: 'In dev (≥45%)' },
  { kind: 'gate-proposed', label: 'Proposed' },
];

const GATE_FILTERS: { value: 'all' | CatalogueGate; label: string }[] = [
  { value: 'all',            label: 'All' },
  { value: 'sealed',         label: 'Sealed' },
  { value: 'in-flight',      label: 'In flight' },
  { value: 'in-development', label: 'In dev' },
  { value: 'proposed',       label: 'Proposed' },
];

export function LibraryCatalogueTab() {
  const { data, isLoading } = useLibraryCatalogue();
  const [gate, setGate] = useState<'all' | CatalogueGate>('all');
  const [q, setQ] = useState('');

  const items = data?.items ?? [];
  const counts = data?.counts;

  const filtered = useMemo(() => {
    const base = gate === 'all' ? items : items.filter((it) => it.gate === gate);
    const needle = q.trim().toLowerCase();
    if (!needle) return base;
    return base.filter((it) =>
      it.name.toLowerCase().includes(needle)
      || it.kind.toLowerCase().includes(needle)
      || it.anchor_tool.toLowerCase().includes(needle),
    );
  }, [items, gate, q]);

  // Pick the dominant + most-recent named technique so the Takeaway names a
  // real card the user can click into rather than rolling up to "N sealed".
  const dominant = useMemo(
    () => [...items].sort((a, b) => b.evidence_sessions - a.evidence_sessions)[0],
    [items],
  );
  const newestSeal = useMemo(
    () => items.filter((i) => i.gate === 'sealed' && i.sealed_at)
      .sort((a, b) => (b.sealed_at ?? '').localeCompare(a.sealed_at ?? ''))[0],
    [items],
  );

  return (
    <div className="space-y-6">
      <SummaryStrip counts={counts} loading={isLoading} totalEvidence={items.reduce((s, it) => s + it.evidence_sessions, 0)} />

      <Card>
        <CardContent className="flex flex-wrap items-center gap-3 p-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {GATE_FILTERS.map((f) => {
              const n = !counts ? 0
                : f.value === 'all'            ? counts.all
                : f.value === 'sealed'         ? counts.sealed
                : f.value === 'in-flight'      ? counts.in_flight
                : f.value === 'in-development' ? counts.in_development
                : counts.proposed;
              const isActive = gate === f.value;
              return (
                <button
                  key={f.value}
                  type="button"
                  onClick={() => setGate(f.value)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                    isActive
                      ? 'border-chart-1/40 bg-chart-1/10 text-foreground'
                      : 'border-transparent text-muted-foreground hover:bg-accent/40 hover:text-foreground',
                  )}
                >
                  {f.label}
                  <span className="num text-[10px] text-muted-foreground">{n}</span>
                </button>
              );
            })}
          </div>
          <div className="relative ml-auto min-w-[200px] flex-1">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search by name, kind, or anchor tool…"
              className="pl-8"
            />
          </div>
        </CardContent>
      </Card>

      <ChartLegend items={GATE_LEGEND} className="px-1" />


      {isLoading ? (
        <Grid>
          {Array.from({ length: 6 }).map((_, i) => (
            <Card key={i}><CardContent className="space-y-3 p-4">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-3 w-24" />
            </CardContent></Card>
          ))}
        </Grid>
      ) : filtered.length === 0 ? (
        <Card><CardContent className="py-12 text-center text-sm text-muted-foreground">
          No techniques match.
        </CardContent></Card>
      ) : (
        <Grid>
          {filtered.map((it) => <TechniqueCard key={it.slug} it={it} />)}
        </Grid>
      )}

      {!isLoading && dominant && (
        <Takeaway>
          Most-evidenced technique:{' '}
          <span className="font-semibold not-italic text-foreground">{dominant.name}</span>{' '}
          ({formatCountUnit(dominant.evidence_sessions, 'session')}).
          {newestSeal && newestSeal.slug !== dominant.slug && (
            <> Newest seal:{' '}
              <span className="font-semibold not-italic text-foreground">{newestSeal.name}</span>
              {' '}· {formatRelativeTime(newestSeal.sealed_at)}.
            </>
          )}
          {' '}Click any card to drill into evidence.
        </Takeaway>
      )}
    </div>
  );
}

function Grid({ children }: { children: React.ReactNode }) {
  return <div className="grid auto-rows-fr gap-6 md:grid-cols-2 xl:grid-cols-3 [&>*]:h-full">{children}</div>;
}

// ────────────────────────────────────────────────────────────────────────────

function SummaryStrip({
  counts, loading, totalEvidence,
}: { counts: { all: number; sealed: number; in_flight: number; in_development: number; proposed: number } | undefined; loading: boolean; totalEvidence: number }) {
  if (loading || !counts) {
    return (
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_2fr] items-stretch">
        <LoadingStatBox kicker="Total" />
        <LoadingStatBox kicker="Evidence sessions" />
        <LoadingStatBox kicker="Gate distribution" />
      </div>
    );
  }
  // Per-gate counts collapse into a single inline progress bar so they don't
  // duplicate the filter pill row above. The two StatBoxes carry the totals
  // that aren't already on the pills.
  const total = Math.max(counts.all, 1);
  const segments: { gate: CatalogueGate; n: number; cls: string; label: string }[] = [
    { gate: 'sealed',         n: counts.sealed,         cls: 'bg-chart-2',                label: 'Sealed' },
    { gate: 'in-flight',      n: counts.in_flight,      cls: 'bg-chart-1',                label: 'In flight' },
    { gate: 'in-development', n: counts.in_development, cls: 'bg-chart-5',                label: 'In dev' },
    { gate: 'proposed',       n: counts.proposed,       cls: 'bg-muted-foreground/40',    label: 'Proposed' },
  ];
  return (
    <div className="grid gap-3 items-stretch sm:grid-cols-[1fr_1fr_2fr]">
      <StatBox kicker="Total"             value={formatCountUnit(counts.all, 'technique')} />
      <StatBox kicker="Evidence sessions" value={formatCount(totalEvidence)}  sub="across anchor tools" />
      <div className="flex flex-col gap-1.5 rounded-md border bg-muted/20 px-3 py-2">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Gate distribution</span>
        <div className="flex h-3 w-full overflow-hidden rounded-sm ring-1 ring-border">
          {segments.map((s) => s.n > 0 && (
            <Tooltip key={s.gate}>
              <TooltipTrigger asChild>
                <div
                  className={cn('h-full transition-opacity hover:opacity-80', s.cls)}
                  style={{ width: `${(s.n / total) * 100}%` }}
                  aria-label={`${s.label} ${s.n}`}
                />
              </TooltipTrigger>
              <TooltipContent className="text-[11px]">
                {s.label} · {formatCount(s.n)} · {formatPercent(s.n / total)}
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-muted-foreground">
          {segments.map((s) => (
            <span key={s.gate} className="num">
              <span className={cn('mr-1 inline-block h-1.5 w-1.5 rounded-sm align-middle', s.cls)} />
              {s.label} {formatCount(s.n)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function TechniqueCard({ it }: { it: CatalogueItem }) {
  const drillNav = useDrillNav();
  const open = () => drillNav(`/detail/${it.slug}`, `Technique · ${it.name}`);
  const meta = GATE_META[it.gate];
  const Icon = meta.icon;

  return (
    <Card
      role="link"
      tabIndex={0}
      data-anchor-id={`technique-${it.slug}`}
      onClick={open}
      onKeyDown={(e) => { if (e.key === 'Enter') open(); }}
      className="group cursor-pointer transition-colors hover:border-chart-1/40 focus-visible:border-chart-1/40 focus-visible:outline-none"
    >
      <CardContent className="flex h-full flex-col gap-3 p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h3 className="truncate text-sm font-semibold tracking-tight">{it.name}</h3>
              <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
            </div>
            <p className="font-mono text-[10px] text-muted-foreground">{it.version}</p>
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className={cn(
                'inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider',
                meta.borderClass, meta.bgClass, meta.textClass,
              )}>
                <Icon className="h-3 w-3" />
                {meta.label}
              </span>
            </TooltipTrigger>
            <TooltipContent>POP {formatPercent(it.pop)} · {meta.gateLabel}</TooltipContent>
          </Tooltip>
        </div>

        <p className="line-clamp-2 text-xs text-muted-foreground">{it.description}</p>

        <PopGate it={it} />

        <div className="mt-auto grid grid-cols-3 gap-2 border-t pt-3">
          <StatBox kicker="Sessions"  value={formatCount(it.evidence_sessions)} tone="muted" className="px-2 py-1.5" />
          <StatBox kicker="Calls"     value={formatCount(it.evidence_calls)}    tone="muted" className="px-2 py-1.5" />
          <StatBox kicker="Last used" value={formatRelativeTime(it.last_used)}  tone="muted" className="px-2 py-1.5" />
        </div>

        <div className="flex items-center justify-between text-[10px] text-muted-foreground">
          <Badge variant="outline" className="font-mono text-[9px]">{it.kind}</Badge>
          <span className="num">anchor: {it.anchor_tool}</span>
        </div>
      </CardContent>
    </Card>
  );
}

// ─── POP-gate trajectory mini-chart ─────────────────────────────────────────

const GATE_THRESHOLDS = { sealed: 0.85, flight: 0.65, dev: 0.45 } as const;

/** SVG mini-chart: trajectory line + 3 horizontal gate thresholds. The endpoint
 *  dot tone tells you which gate the technique currently sits in. */
function PopGate({ it }: { it: CatalogueItem }) {
  const W = 220;
  const H = 56;
  const PAD_X = 6;
  const PAD_Y = 4;
  const innerW = W - PAD_X * 2;
  const innerH = H - PAD_Y * 2;
  const pts = it.trajectory;

  const stepX = pts.length > 1 ? innerW / (pts.length - 1) : 0;
  const yFor = (v: number) => PAD_Y + innerH - v * innerH;

  const path = pts
    .map((v, i) => `${i === 0 ? 'M' : 'L'}${(PAD_X + i * stepX).toFixed(1)},${yFor(v).toFixed(1)}`)
    .join(' ');

  const areaPath = pts.length > 0
    ? `${path} L${(PAD_X + (pts.length - 1) * stepX).toFixed(1)},${(PAD_Y + innerH).toFixed(1)} L${PAD_X.toFixed(1)},${(PAD_Y + innerH).toFixed(1)} Z`
    : '';

  const lastX = PAD_X + (pts.length - 1) * stepX;
  const lastY = yFor(it.pop);
  const colorClass = GATE_META[it.gate].lineClass;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="relative">
          <svg
            role="img"
            width="100%"
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            className={cn('h-14 w-full', colorClass)}
          >
            {/* Trajectory area — drawn first so the gate rules sit ON TOP */}
            <path d={areaPath} fill="currentColor" fillOpacity={0.10} />
            <path d={path} stroke="currentColor" strokeWidth={1.4} fill="none" strokeLinecap="round" strokeLinejoin="round" />
            {/* Gate threshold rules — opacity/width bumped so they're visible
                over the area fill (was 0.12/0.6, invisible). */}
            {([
              ['sealed',  GATE_THRESHOLDS.sealed],
              ['flight',  GATE_THRESHOLDS.flight],
              ['dev',     GATE_THRESHOLDS.dev],
            ] as const).map(([k, v]) => (
              <line
                key={k}
                x1={PAD_X} x2={W - PAD_X}
                y1={yFor(v)} y2={yFor(v)}
                stroke="currentColor"
                strokeOpacity={0.30}
                strokeDasharray="2 2"
                strokeWidth={1.0}
              />
            ))}
            {/* Endpoint dot */}
            <circle cx={lastX} cy={lastY} r={2.6} fill="currentColor" />
            <circle cx={lastX} cy={lastY} r={5} fill="currentColor" fillOpacity={0.18} />
          </svg>
          <div className="pointer-events-none absolute inset-x-1 top-0 flex justify-between text-[8px] uppercase tracking-wider text-muted-foreground/60">
            <span>POP trajectory · 8w</span>
            <span className="num text-foreground/80">{formatPercent(it.pop)}</span>
          </div>
        </div>
      </TooltipTrigger>
      <TooltipContent className="space-y-0.5 text-[11px]">
        <div className="font-medium">{it.name}</div>
        <div className="num text-primary-foreground/70">
          POP {formatPercent(it.pop)} · {GATE_META[it.gate].gateLabel}
        </div>
        <div className="text-primary-foreground/70">
          Trajectory ends at {formatPercent(pts[pts.length - 1] ?? 0)}; thresholds at 45 / 65 / 85%.
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

// ─── Gate meta ──────────────────────────────────────────────────────────────

const GATE_META: Record<CatalogueGate, {
  label: string; gateLabel: string;
  borderClass: string; bgClass: string; textClass: string; lineClass: string;
  icon: typeof ShieldCheck;
}> = {
  'sealed': {
    label: 'Sealed', gateLabel: 'Gate IV',
    borderClass: 'border-chart-2/40', bgClass: 'bg-chart-2/10', textClass: 'text-chart-2',
    lineClass: 'text-chart-2', icon: ShieldCheck,
  },
  'in-flight': {
    label: 'In flight', gateLabel: 'Gate III',
    borderClass: 'border-chart-1/40', bgClass: 'bg-chart-1/10', textClass: 'text-chart-1',
    lineClass: 'text-chart-1', icon: Compass,
  },
  'in-development': {
    label: 'In dev', gateLabel: 'Gate II',
    borderClass: 'border-chart-5/40', bgClass: 'bg-chart-5/10', textClass: 'text-chart-5',
    lineClass: 'text-chart-5', icon: Lock,
  },
  'proposed': {
    label: 'Proposed', gateLabel: 'Gate I',
    borderClass: 'border-muted-foreground/30', bgClass: 'bg-muted/30', textClass: 'text-muted-foreground',
    lineClass: 'text-muted-foreground', icon: Lock,
  },
};
