import { useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useDrillNav } from '@/lib/use-drill-nav';
import {
  ArrowLeft, ArrowUpRight, Coins, FolderGit2, Wrench, Zap,
} from 'lucide-react';
import { SmartBack } from '@/components/shell/SmartBack';
import { useContextHealth, useProject } from '@/hooks/useApi';
import { aggregateProjects, letterGrade, type ProjectAgg } from '@/components/widgets/ContextHealth/cache-actions';
import { ProjectCachePlanSection } from '@/components/widgets/ContextHealth/ProjectCachePlanSection';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { ErrorBadge } from '@/components/widgets/ErrorBadge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Donut, type DonutSlice } from '@/components/charts/Donut';
import { Gauge } from '@/components/charts/Gauge';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { StatBox } from './StatBox';
import { cn } from '@/lib/utils';
import {
  formatCost, formatTokens, formatPercent, formatPercentRaw,
  formatCount, formatCountUnit, formatRelativeTime, formatDuration,
} from '@/lib/format';
import { usePreference } from '@/lib/preferences';
import type { ProjectDetail, Range } from '@/lib/api';

const RANGES: { value: Range; label: string }[] = [
  { value: '7d',  label: '7 days' },
  { value: '30d', label: '30 days' },
];

const TOOL_COLOURS = [
  'text-chart-1', 'text-chart-2', 'text-chart-5', 'text-chart-3', 'text-chart-4',
] as const;

export function ProjectPage({ slug }: { slug: string }) {
  const navigate = useNavigate();
  const drillNav = useDrillNav();
  const [{ value: range }, setRange] = usePreference('range.project');
  const { data, isLoading, error } = useProject(slug, range);
  // Cache aggregates for this project — feed the new
  // ProjectCachePlanSection (the action plan that used to live in the
  // grades-card slider sheet, now hosted on the project page).
  // ContextHealth fetches a 30d window across ALL projects; we filter
  // client-side to this slug.
  const { data: contextHealth } = useContextHealth('30d');
  const projectAgg = useMemo<ProjectAgg | null>(() => {
    if (!contextHealth) return null;
    const aggs = aggregateProjects(contextHealth.sessions);
    return aggs.find((p) => p.project === slug) ?? null;
  }, [contextHealth, slug]);

  if (isLoading || !data) {
    if (error) {
      return (
        <div className="space-y-4">
          <button
            type="button"
            onClick={() => navigate({ to: '/' })}
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            back to Today
          </button>
          <Card>
            <CardContent className="p-6 text-sm text-muted-foreground">
              Project <span className="font-mono">{slug}</span> not found or has no sessions yet.
            </CardContent>
          </Card>
        </div>
      );
    }
    return <Loading onBack={() => navigate({ to: '/' })} slug={slug} />;
  }

  return (
    <div className="space-y-6">
      <Header data={data} projectAgg={projectAgg} onBack={() => navigate({ to: '/' })} />
      <RangeStrip data={data} range={range} onRange={(v) => setRange({ value: v })} />

      <div className="grid gap-6 lg:grid-cols-2">
        <ToolMixCard data={data} />
        <CacheCard data={data} />
      </div>

      {/* Cache action plan — moved from the slider sheet on /context.
          Lives here because the project page is where the user does
          deep work; surfacing the plan inline (not in a popover)
          keeps Generate + recipes + sessions table all in one
          scrollable workspace. */}
      {projectAgg ? <ProjectCachePlanSection project={projectAgg} /> : null}

      <SessionsCard
        data={data}
        onOpenSession={(id) => drillNav(`/session/${id}`, `Session · ${slug} ${id.slice(0, 6)}`)}
      />
    </div>
  );
}

// ─── Header ─────────────────────────────────────────────────────────────────
//
// One status row only — lifetime totals (sessions / tokens / cost) live in
// the StatBox row below; the header itself stays narrative.

function Header({
  data, projectAgg, onBack,
}: {
  data: ProjectDetail;
  projectAgg: ProjectAgg | null;
  onBack: () => void;
}) {
  const l = data.lifetime;
  const grade = projectAgg ? letterGrade(projectAgg.reuse) : null;
  return (
    <div className="space-y-3">
      {/* SmartBack reads `?return=<key>` from the URL and routes back
          to the originating page (e.g. /context when the user clicked
          a project tile from the cache grades). Falls back to Today
          when no return context is present (direct deep-link). The
          old hardcoded "back to Today" ignored the return trail and
          always sent the user home. */}
      <SmartBack fallback={onBack} />
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        {/* LEFT — original layout restored: project label + name on
            top, metadata strip (last active, first seen, models)
            below. The cache grade is the only addition; it lives on
            the right as an end-of-line accent. */}
        <div>
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Project
          </p>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <FolderGit2 className="h-5 w-5 self-center text-chart-1" />
            <span className="font-mono">{data.project}</span>
          </h1>
          <div className="mt-2 flex flex-wrap items-baseline gap-3 text-xs text-muted-foreground">
            {l.last_active && (
              <span className="num">last active {formatRelativeTime(l.last_active)}</span>
            )}
            {l.first_seen && (
              <span className="num">first seen {formatRelativeTime(l.first_seen)}</span>
            )}
            {l.models.map((m) => (
              <Badge key={m} variant="outline" className="font-mono text-[10px]">
                {m.replace('claude-', '')}
              </Badge>
            ))}
          </div>
        </div>

        {/* RIGHT — cache grade only. Big letter + reuse % stacked. */}
        {grade ? (
          <div className="flex items-baseline gap-2">
            <span className={cn('num text-5xl font-bold leading-none tracking-tight', grade.tone)}>
              {grade.letter}
            </span>
            <div className="flex flex-col text-right">
              <span className={cn('num text-[12px] font-semibold tabular-nums', grade.tone)}>
                {projectAgg ? formatPercent(projectAgg.reuse) : ''} reuse
              </span>
              <span className="text-[9px] uppercase tracking-wider text-muted-foreground">
                cache grade
              </span>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ─── Range strip — lifetime + range stats together ─────────────────────────
//
// Lifetime is the primary anchor (top-line numbers people remember). Range
// (7d / 30d) is comparative. One unified row, no chart — pure numbers.

function RangeStrip({
  data, range, onRange,
}: {
  data: ProjectDetail;
  range: Range;
  onRange: (r: Range) => void;
}) {
  const l = data.lifetime;
  const r = data.range_stats;
  // Show the range row only when it adds information — when the range
  // and lifetime totals are identical (single-session projects), the
  // lower row duplicates the upper one. CLAUDE.md rule 20b: "no
  // duplicate data on a single screen". Hide instead of render-twice.
  const lifetimeMatchesRange =
    r.cost_usd === l.cost_usd &&
    r.tokens === l.tokens &&
    r.sessions === l.sessions;
  return (
    <div className="space-y-2">
      {/* Range filter floats above the card on the right — controls
          the range stats AND the daily-spend chart inside the card,
          but doesn't crowd the card content itself. The user wanted
          the tabs outside the card; this places them so they read as
          a page-level filter governing the card below. */}
      <div className="flex items-center justify-end">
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
      <Card>
        <CardContent className="space-y-4 p-4">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <StatBox
              kicker="Lifetime spend"
              value={formatCost(l.cost_usd)}
              sub={formatCountUnit(l.sessions, 'session')}
              tone="primary"
            />
            <StatBox
              kicker="Lifetime tokens"
              value={formatTokens(l.tokens)}
              sub={formatCountUnit(l.tool_calls, 'tool call')}
            />
            <StatBox
              kicker="Lifetime cache"
              value={formatPercent(l.cache_hit_rate)}
              sub={`${formatTokens(l.cache_read_tokens)} reused`}
              tone={l.cache_hit_rate >= 0.9 ? 'positive' : 'default'}
            />
            {l.errors > 0 ? (
              <StatBox
                kicker="Lifetime errors"
                value={formatCount(l.errors)}
                sub="across all sessions"
                tone="destructive"
              />
            ) : (
              <StatBox kicker="Lifetime errors" value="0" sub="clean" tone="positive" />
            )}
          </div>

          {/* Range row — ALWAYS rendered so flipping 7d ↔ 30d doesn't
              cause the daily-spend chart below to jump up. When the
              range totals exactly match lifetime (typical for single-
              session projects), we render a same-height status banner
              instead of a row of duplicated StatBoxes — communicates
              "same as lifetime" without the layout shift the prior
              conditional caused. */}
          <div className="border-t pt-4">
            {lifetimeMatchesRange ? (
              <div className="flex h-[68px] items-center justify-center rounded-md border border-dashed border-border/60 bg-muted/20 px-4">
                <p className="text-center text-[11.5px] text-muted-foreground">
                  All lifetime activity falls within the <span className="num font-medium text-foreground">{range}</span> window —
                  the totals above are the {range} totals.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <StatBox
                  kicker={`${range} · spend`}
                  value={formatCost(r.cost_usd)}
                  sub={l.cost_usd > 0 ? `${formatPercentRaw((r.cost_usd / l.cost_usd) * 100)} of lifetime` : '—'}
                  tone="primary"
                />
                <StatBox
                  kicker={`${range} · tokens`}
                  value={formatTokens(r.tokens)}
                  sub={l.tokens > 0 ? `${formatPercentRaw((r.tokens / l.tokens) * 100)} of lifetime` : '—'}
                />
                <StatBox
                  kicker={`${range} · sessions`}
                  value={formatCount(r.sessions)}
                  sub={l.sessions > 0 ? `${r.sessions} of ${l.sessions} lifetime` : '—'}
                />
              </div>
            )}
          </div>

          {/* Daily-spend chart — embedded inline because the 7d/30d
              filter (now floating above the card on the right) drives
              both the range stats above and this chart. One card,
              three views: lifetime totals, range totals, daily trend. */}
          <div className="border-t pt-4">
            <DailyTrendChart data={data} />
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Daily trend — bar-per-day with cost stack + interactive hover ─────────
//
// Bars not lines: per DNA 20d this surface needs a different paradigm than
// the line-chart trends used elsewhere (Today's cost trajectory / Cache
// daily trend). Each bar is a day's spend; bar tip carries a hover dot.

const DT_W = 1100;
const DT_H = 200;
const DT_PAD_L = 56;
const DT_PAD_R = 16;
const DT_PAD_T = 24;
const DT_PAD_B = 36;

/** Daily-spend chart body — embedded inside the RangeStrip card so
 *  the 7d/30d filter visually owns both the stat grids and the chart.
 *  Drops the standalone Card wrapper + the spent-total callout (the
 *  range row already shows `${range} · spend`; rule 20b — no duplicate
 *  data on a single screen). */
function DailyTrendChart({ data }: { data: ProjectDetail }) {
  const days = data.daily;
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const built = useMemo(() => {
    const innerW = DT_W - DT_PAD_L - DT_PAD_R;
    const innerH = DT_H - DT_PAD_T - DT_PAD_B;
    const stepX = days.length > 0 ? innerW / Math.max(days.length, 1) : 0;
    const xAt = (i: number) => DT_PAD_L + (i + 0.5) * stepX;
    const maxCost = Math.max(...days.map((d) => d.cost_usd), 0.01);
    const yAt = (v: number) => DT_PAD_T + (1 - v / maxCost) * innerH;
    const baseline = DT_H - DT_PAD_B;
    const barW = Math.max(stepX * 0.62, 3);
    return { xAt, yAt, baseline, maxCost, stepX, barW, innerW };
  }, [days]);

  if (days.length === 0) {
    return (
      <p className="text-[11px] text-muted-foreground">
        No activity in this range.
      </p>
    );
  }

  const peakDay = days.reduce((m, d) => d.cost_usd > m.cost_usd ? d : m, days[0]);
  const stride = Math.max(1, Math.ceil(days.length / 7));

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Daily spend
        </span>
        <span className="text-[10.5px] text-muted-foreground">
          Bar per day · hover for breakdown · taller = costlier
        </span>
      </div>
      <div className="relative">
          <svg
            viewBox={`0 0 ${DT_W} ${DT_H}`}
            preserveAspectRatio="none"
            className="h-44 w-full"
            role="img"
            aria-label={`Daily spend bar chart for ${data.project}`}
          >
            {/* Y-axis grid + labels */}
            {[0, 0.25, 0.5, 0.75, 1].map((f) => {
              const v = built.maxCost * f;
              const y = DT_PAD_T + (1 - f) * (DT_H - DT_PAD_T - DT_PAD_B);
              return (
                <g key={f}>
                  <line x1={DT_PAD_L} x2={DT_W - DT_PAD_R} y1={y} y2={y}
                        stroke="hsl(var(--border))" strokeWidth={1} strokeDasharray="2 4" opacity={0.35} />
                  <text x={DT_PAD_L - 6} y={y + 3} textAnchor="end"
                        className="fill-muted-foreground num text-[9px]">
                    {formatCost(v)}
                  </text>
                </g>
              );
            })}
            {/* X-axis baseline */}
            <line x1={DT_PAD_L} x2={DT_W - DT_PAD_R} y1={built.baseline} y2={built.baseline}
                  stroke="hsl(var(--border))" strokeWidth={1} />
            {/* Bars */}
            {days.map((d, i) => {
              const cx = built.xAt(i);
              const top = built.yAt(d.cost_usd);
              const isPeak = d.date === peakDay.date;
              const isHovered = hoveredIdx === i;
              return (
                <rect
                  key={d.date}
                  x={cx - built.barW / 2}
                  y={top}
                  width={built.barW}
                  height={Math.max(built.baseline - top, 1)}
                  rx={1.5}
                  fill={isPeak ? 'hsl(var(--chart-5))' : 'hsl(var(--chart-1))'}
                  fillOpacity={isHovered ? 0.95 : 0.7}
                  className="transition-opacity"
                />
              );
            })}
            {/* X-axis labels at regular intervals */}
            {days.map((d, i) => (i % stride === 0 || i === days.length - 1) && (
              <text
                key={d.date}
                x={built.xAt(i)} y={built.baseline + 14}
                textAnchor="middle"
                className="fill-muted-foreground num text-[9px]"
              >{shortDate(d.date)}</text>
            ))}
            {/* Y-axis title */}
            <text x={DT_PAD_L} y={DT_PAD_T - 8} className="fill-muted-foreground text-[9px]">
              cost / day
            </text>
          </svg>
          {/* Bar hover overlays */}
          <div className="pointer-events-none absolute inset-0">
            {days.map((d, i) => {
              const cx = (built.xAt(i) / DT_W) * 100;
              const top = (built.yAt(d.cost_usd) / DT_H) * 100;
              const widthPct = (built.barW / DT_W) * 100;
              return (
                <BarHoverDot
                  key={d.date}
                  cxPct={cx}
                  topPct={top}
                  widthPct={widthPct}
                  day={d}
                  onEnter={() => setHoveredIdx(i)}
                  onLeave={() => setHoveredIdx(null)}
                />
              );
            })}
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="h-2 w-3 rounded-sm bg-chart-1/70" />
            <span>daily cost</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="h-2 w-3 rounded-sm bg-chart-5/95" />
            <span>peak day · {peakDay.date} · {formatCost(peakDay.cost_usd)}</span>
          </span>
        </div>
      </div>
  );
}

function BarHoverDot({
  cxPct, topPct, widthPct, day, onEnter, onLeave,
}: {
  cxPct: number;
  topPct: number;
  widthPct: number;
  day: ProjectDetail['daily'][number];
  onEnter: () => void;
  onLeave: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onMouseEnter={onEnter}
          onMouseLeave={onLeave}
          aria-label={`${day.date} · ${formatCost(day.cost_usd)}`}
          className="pointer-events-auto absolute h-full -translate-x-1/2 cursor-help"
          style={{ left: `${cxPct}%`, top: `${topPct}%`, width: `${widthPct * 1.5}%`, height: `${100 - topPct}%` }}
        />
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        <div className="font-medium">{day.date}</div>
        <div className="num text-chart-1">{formatCost(day.cost_usd)} cost</div>
        <div className="num text-muted-foreground">
          {formatTokens(day.billable_tokens)} billable · {formatCountUnit(day.sessions, 'session')}
        </div>
        <div className="num text-muted-foreground">
          read {formatTokens(day.cache_read_tokens)} · create {formatTokens(day.cache_create_tokens)} · fresh {formatTokens(day.input_tokens)}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function shortDate(iso: string): string {
  const [, m, d] = iso.split('-');
  return `${m}/${d}`;
}

// ─── Tool mix — donut + ranked legend ──────────────────────────────────────

function ToolMixCard({ data }: { data: ProjectDetail }) {
  const tools = data.tools;
  if (tools.length === 0) {
    return (
      <Card className="flex h-full flex-col">
        <CardHeader><CardTitle className="text-sm">Tool mix</CardTitle></CardHeader>
        <CardContent className="text-xs text-muted-foreground">No tool calls recorded.</CardContent>
      </Card>
    );
  }
  const total = tools.reduce((s, t) => s + t.calls, 0) || 1;
  const slices: DonutSlice[] = tools.slice(0, 5).map((t, i) => ({
    label: t.tool_name,
    value: t.calls,
    colorClass: TOOL_COLOURS[i],
    tooltip: (
      <div className="space-y-0.5 text-[11px]">
        <div className="font-medium">{t.tool_name}</div>
        <div className="num text-muted-foreground">
          {formatCountUnit(t.calls, 'call')} · {formatPercent(t.calls / total)}
          {t.errors > 0 && <span className="text-destructive"> · {formatCountUnit(t.errors, 'error')}</span>}
          {t.avg_ms != null && ` · avg ${formatDuration(t.avg_ms)}`}
        </div>
      </div>
    ),
  }));
  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-sm">
              <Wrench className="h-3.5 w-3.5 text-chart-3" />
              Tool mix
            </CardTitle>
            <CardDescription className="text-xs">
              Lifetime tool calls in this project · top 5 plotted
            </CardDescription>
          </div>
          <span className="num text-xs text-muted-foreground">
            {formatCountUnit(tools.length, 'distinct tool')}
          </span>
        </div>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col items-center gap-4">
        <Donut
          slices={slices}
          size={140}
          centerLabel={formatCount(total)}
          centerSub="calls"
          centerTooltip={
            <div className="space-y-0.5 text-[11px]">
              <div className="font-medium">All tool calls · lifetime</div>
              <div className="num text-muted-foreground">{formatCount(total)} across {tools.length} tools</div>
            </div>
          }
        />
        <ul className="grid w-full grid-cols-1 gap-1.5 text-xs">
          {tools.slice(0, 5).map((t, i) => (
            <li key={t.tool_name} className="flex items-center gap-2">
              <span className={`h-2 w-2 rounded-sm ${TOOL_COLOURS[i]} bg-current`} />
              <span className="truncate font-mono">{t.tool_name}</span>
              <span className="num ml-auto font-medium">{formatPercent(t.calls / total)}</span>
              <span className="num w-16 text-right text-muted-foreground">{formatCount(t.calls)}</span>
              <ErrorBadge errors={t.errors} toolName={t.tool_name} className="w-12 text-right" prefix={null} />
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

// ─── Cache card — lifetime gauge + commentary ──────────────────────────────

function CacheCard({ data }: { data: ProjectDetail }) {
  const l = data.lifetime;
  const billable = l.input_tokens + l.cache_read_tokens + l.cache_create_tokens;
  const verdict = l.cache_hit_rate >= 0.95
    ? 'elite — keep this prompt structure'
    : l.cache_hit_rate >= 0.85
      ? 'healthy — most input is reused from cache'
      : l.cache_hit_rate >= 0.70
        ? 'OK — there\'s room to amortise the prefix more'
        : 'low — restructure the prompt for caching';
  const tone = l.cache_hit_rate >= 0.95 ? 'text-chart-2'
    : l.cache_hit_rate >= 0.7 ? 'text-chart-1' : 'text-destructive';
  return (
    <Card className="flex h-full flex-col">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Coins className="h-3.5 w-3.5 text-chart-2" />
          Cache pattern
        </CardTitle>
        <CardDescription className="text-xs">
          Lifetime cache reuse for this project · target 70% · ideal 95%+
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col items-center gap-4">
        {billable === 0 ? (
          <p className="text-xs text-muted-foreground">No billable input yet.</p>
        ) : (
          <>
            <Gauge
              value={l.cache_hit_rate}
              centerLabel={formatPercent(l.cache_hit_rate)}
              centerSub="cache hit"
              colorClass={tone}
              target={0.95}
              size={160}
              tooltip={
                <div className="space-y-0.5 text-[11px]">
                  <div className="font-medium">Lifetime cache hit · {formatPercent(l.cache_hit_rate)}</div>
                  <div className="num text-muted-foreground">
                    {formatTokens(l.cache_read_tokens)} reused · {formatTokens(l.input_tokens)} fresh
                  </div>
                </div>
              }
            />
            <p className="text-center text-xs text-foreground">{verdict}</p>
            <ChartLegend
              items={[
                { kind: 'series', label: 'cache hit' },
                { kind: 'target', label: 'target 95%' },
              ]}
              className="justify-end"
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Sessions list ─────────────────────────────────────────────────────────

function SessionsCard({
  data, onOpenSession,
}: {
  data: ProjectDetail;
  onOpenSession: (id: string) => void;
}) {
  const sessions = data.sessions;
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-sm">
              <Zap className="h-3.5 w-3.5 text-chart-1" />
              Recent sessions in this project
            </CardTitle>
            <CardDescription className="text-xs">
              Most recent {Math.min(sessions.length, 30)} of {formatCount(data.lifetime.sessions)} lifetime · click any row to open
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="px-0">
        <div className="divide-y">
          {sessions.map((s) => (
            <button
              key={s.session_id}
              type="button"
              data-anchor-id={`project-session-${s.session_id}`}
              onClick={() => onOpenSession(s.session_id)}
              className="flex w-full items-center gap-3 px-6 py-2.5 text-left transition-colors hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="num truncate text-sm font-medium">
                    {s.session_id.slice(0, 8)}
                  </span>
                  {s.model && (
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {s.model.replace('claude-', '')}
                    </Badge>
                  )}
                </div>
                <div className="num truncate text-xs text-muted-foreground">
                  {formatRelativeTime(s.started_at)}
                  {s.duration_ms != null && ` · ${formatDuration(s.duration_ms)}`}
                  {' · '}{formatCountUnit(s.assistant_turns, 'turn')} · {formatCountUnit(s.tool_count, 'tool call')}
                  {s.error_count > 0 && (
                    <span className="ml-1 text-destructive">· {formatCountUnit(s.error_count, 'error')}</span>
                  )}
                </div>
              </div>
              <div className="num text-right text-sm tabular-nums">
                <div>{formatTokens(s.total_tokens)}</div>
                <div className="text-xs text-muted-foreground">{formatCost(s.cost_usd)}</div>
              </div>
              <ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground" />
            </button>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function Loading({ onBack, slug }: { onBack: () => void; slug: string }) {
  // Render the chrome (back button + slug header) immediately so the page
  // reads as filling in, not stalled. Only the data-bound widgets sit behind
  // a placeholder. The global ReturnBanner is mounted in AppShell.
  return (
    <div className="space-y-6">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        back to Today
      </button>
      <div className="space-y-1">
        <p className="text-[10px] uppercase tracking-wider text-muted-foreground">Project</p>
        <h1 className="font-mono text-2xl font-semibold tracking-tight">{slug}</h1>
      </div>
      <Skeleton className="h-28" />
      <Skeleton className="h-44" />
      <div className="grid gap-6 lg:grid-cols-2">
        <Skeleton className="h-72" />
        <Skeleton className="h-72" />
      </div>
      <Skeleton className="h-48" />
    </div>
  );
}
