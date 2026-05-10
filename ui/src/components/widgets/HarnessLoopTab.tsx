import { useMemo, useRef, useState } from 'react';
import { Repeat } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoadingState, LoadingStrip } from '@/components/widgets/charter/loading-states';
import { ChartLegend } from '@/components/charts/ChartLegend';
import { StatBox } from '@/components/widgets/StatBox';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import { ActionConfirmSheet } from '@/components/widgets/ActionConfirmSheet';
import { primitiveToActionRequest } from '@/components/widgets/charter/primitiveToActionRequest';
import { InsightStrip, type Insight } from '@/components/widgets/charter/InsightStrip';
import { findPrimitiveByPattern, findPrimitiveById } from '@/components/widgets/charter/findPrimitive';
import { DrillSheet, type DrillSection } from '@/components/widgets/charter/DrillSheet';
import { useByTool, useHarnessCharter, useSessions } from '@/hooks/useApi';
import { useRestoreDrill } from '@/lib/use-restore-drill';
import { usePreference } from '@/lib/preferences';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatCount, formatPercentRaw, formatDuration } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import type { CharterPrimitive, Range, SessionRow, ToolRow } from '@/lib/api';

const RANGES: { value: Range; label: string }[] = [
  { value: '7d',  label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'all', label: 'All' },
];

// Iteration buckets — chosen so a healthy session lands in one of the middle
// bands; 0 calls flags premature wrap, 100+ flags context-anxiety / runaway.
type IterationBucket = {
  label: string;
  /** Inclusive lower bound. */
  lo: number;
  /** Inclusive upper bound; null = open-ended. */
  hi: number | null;
};
const ITERATION_BUCKETS: IterationBucket[] = [
  { label: '0',     lo: 0,   hi: 0 },
  { label: '1–5',   lo: 1,   hi: 5 },
  { label: '6–15',  lo: 6,   hi: 15 },
  { label: '16–40', lo: 16,  hi: 40 },
  { label: '41–100', lo: 41, hi: 100 },
  { label: '100+',  lo: 101, hi: null },
];

// Premature wrap = the model emitted at least one assistant turn but never
// invoked a tool. A heuristic for context-anxiety hooks / overcautious agents.
const PREMATURE_WRAP_THRESHOLD = 0.10;

export function HarnessLoopTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [{ value: range }, setRange] = usePreference('range.harness');
  const { data: charter, isLoading: loadingCharter } = useHarnessCharter();
  const { data: sessionsData, isLoading: loadingSessions } = useSessions(range, 200);
  const { data: byTool } = useByTool(range, 12);
  const [applyTarget, setApplyTarget] = useState<CharterPrimitive | null>(null);
  const [longLoopDrillOpen, setLongLoopDrillOpen] = useState(false);
  // Per-day and per-bucket session-list drills — make the trend-dots and
  // histogram bars clickable instead of inert. Audit recommendation 2026-05-09.
  const [daySessionDrill, setDaySessionDrill] = useState<{ date: string; sessions: SessionRow[] } | null>(null);
  const [bucketSessionDrill, setBucketSessionDrill] = useState<{ bucket: IterationBucket; sessions: SessionRow[] } | null>(null);
  // Ad-hoc session list drill — used by the long-loop insight to surface
  // the user's actual longest sessions instead of an aggregate tool list.
  // Carries its own copy so labels read naturally regardless of source.
  const [adHocSessionDrill, setAdHocSessionDrill] = useState<{
    kicker: string; title: string; description: string; sessions: SessionRow[];
  } | null>(null);

  // Re-open the long-loop drill when the user navigates back via ReturnBanner.
  useRestoreDrill((drill) => {
    if (drill.kind === 'long-loop') setLongLoopDrillOpen(true);
  });

  const allPrimitives = charter?.primitives ?? [];
  const sessions = sessionsData?.items ?? [];

  // Headline iteration stats (drive both stat strip + p95 trend takeaway).
  const loopStats = useMemo(() => {
    if (sessions.length === 0) {
      return { medianIters: 0, p95Iters: 0, prematureRate: 0, sampledSessions: 0 };
    }
    const tools = sessions.map((s) => s.tool_count).sort((a, b) => a - b);
    const median = tools[Math.floor(tools.length / 2)] ?? 0;
    const p95 = tools[Math.min(tools.length - 1, Math.floor(tools.length * 0.95))] ?? 0;
    const premature = sessions.filter((s) => s.assistant_turns > 1 && s.tool_count === 0).length;
    return {
      medianIters: median,
      p95Iters: p95,
      prematureRate: premature / sessions.length,
      sampledSessions: sessions.length,
    };
  }, [sessions]);

  // Histogram bucket counts for the left card. Map every session into exactly
  // one bucket via lo/hi bounds.
  const histogram = useMemo(() => {
    const counts = ITERATION_BUCKETS.map(() => 0);
    for (const s of sessions) {
      const i = ITERATION_BUCKETS.findIndex(
        (b) => s.tool_count >= b.lo && (b.hi === null || s.tool_count <= b.hi),
      );
      if (i >= 0) counts[i] += 1;
    }
    return counts;
  }, [sessions]);

  // p50 / p95 daily series for the right card. Group by local-date string
  // off `started_at`, compute median + p95 of tool_count per day.
  const dailyTrend = useMemo(() => buildDailyTrend(sessions, 28), [sessions]);

  // Sessions grouped by local date — used by the trend-dot click drill.
  const sessionsByDate = useMemo(() => {
    const map = new Map<string, SessionRow[]>();
    for (const s of sessions) {
      if (!s.started_at) continue;
      const d = new Date(s.started_at);
      if (Number.isNaN(d.getTime())) continue;
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const arr = map.get(key) ?? [];
      arr.push(s);
      map.set(key, arr);
    }
    return map;
  }, [sessions]);

  // Sessions grouped by iteration bucket — used by the histogram click drill.
  const sessionsByBucket = useMemo(() => {
    const arr: SessionRow[][] = ITERATION_BUCKETS.map(() => []);
    for (const s of sessions) {
      const i = ITERATION_BUCKETS.findIndex(
        (b) => s.tool_count >= b.lo && (b.hi === null || s.tool_count <= b.hi),
      );
      if (i >= 0) arr[i].push(s);
    }
    return arr;
  }, [sessions]);

  const onApplied = () => {
    if (applyTarget) toast.success(`Installed ${applyTarget.title}`);
    setApplyTarget(null);
    qc.invalidateQueries({ queryKey: ['harness-charter'] });
    qc.invalidateQueries({ queryKey: ['actions-log'] });
  };
  const action = applyTarget ? primitiveToActionRequest(applyTarget) : null;

  const loopInsights = useMemo<Insight[]>(() => {
    const out: Insight[] = [];
    if (sessions.length === 0) return out;

    // A — premature-wrap rate above 10% threshold. Primary: open the long-loop
    // drill (lists the offending sessions). Secondary: install the matching
    // context-anxiety / premature-wrap primitive when one exists.
    if (loopStats.prematureRate > PREMATURE_WRAP_THRESHOLD) {
      const prim =
        findPrimitiveByPattern(allPrimitives, 'premature-wrap')
        ?? findPrimitiveByPattern(allPrimitives, 'context-anxiety-detected');
      const pct = formatPercentRaw(loopStats.prematureRate * 100);
      out.push({
        observation: `${pct} of sessions ended with 0 tool calls — premature-wrap rate above the ${formatPercentRaw(PREMATURE_WRAP_THRESHOLD * 100)} threshold.`,
        recommendation: 'Install a context-anxiety detector hook to flag patterns that wrap loops early.',
        severity: 'critical',
        ctaLabel: 'Investigate sessions',
        onCta: () => setLongLoopDrillOpen(true),
        secondaryCtaLabel: prim ? truncateLabel(`Install ${prim.title}`) : undefined,
        onSecondaryCta: prim ? () => setApplyTarget(prim) : undefined,
      });
    }

    // B+C — long loops (formerly two near-duplicate insights, merged
    // 2026-05-09 per audit). Fires when EITHER the trend is climbing OR
    // the absolute p95 is high. The card carries both framings: a
    // plain-English headline ("4× longer than they used to be"), the
    // numerical comparison, and a telemetry-grounded "why" pulled from
    // byTool — naming the tool that concentrates loop cost.
    const trendClimbing =
      dailyTrend.points.length >= 4
      && dailyTrend.earlyP95Avg > 0
      && dailyTrend.lateP95Avg > dailyTrend.earlyP95Avg * 1.2;
    const absoluteHigh = loopStats.p95Iters > 30;
    if (trendClimbing || absoluteHigh) {
      const start = Math.round(dailyTrend.earlyP95Avg);
      const end = Math.round(dailyTrend.lateP95Avg);
      // "4× longer than they used to be" reads more naturally than "+284%".
      // Use ratio when ≥ 2×, otherwise fall back to a percentage delta.
      const ratio = start > 0 ? dailyTrend.lateP95Avg / dailyTrend.earlyP95Avg : 1;
      const trendPhrase = trendClimbing
        ? ratio >= 2
          ? `${ratio.toFixed(1)}× longer than they used to be`
          : `${Math.round((ratio - 1) * 100)}% longer than they used to be`
        : null;
      const headline = trendPhrase
        ? `Your longest sessions are ${trendPhrase}.`
        : `The worst 5% of your sessions take ${formatCount(loopStats.p95Iters)}+ tool calls.`;

      // Comparison sentence — ties the headline to concrete numbers.
      const comparison = trendClimbing
        ? `30 days ago a long session ran ~${formatCount(start)} tool calls; now ~${formatCount(end)}.`
        : `Your typical session is ${formatCount(loopStats.medianIters)} tool calls — long sessions sit at ${formatCount(loopStats.p95Iters)}+.`;

      // Why — derive the dominant tool from byTool (calls × avg_ms cost).
      // When one tool concentrates ≥ 40% of the cost, name it as the most
      // likely culprit. Below that, the load is spread and we don't speculate.
      const ranked = [...(byTool?.items ?? [])]
        .filter((t) => t.avg_ms != null)
        .map((t) => ({ tool: t.tool_name, cost: t.calls * (t.avg_ms ?? 0) }))
        .sort((a, b) => b.cost - a.cost);
      const totalCost = ranked.reduce((s, x) => s + x.cost, 0);
      const top = ranked[0];
      const topShare = top && totalCost > 0 ? top.cost / totalCost : 0;
      const why = top && topShare >= 0.4
        ? ` ${top.tool} concentrates ${formatPercentRaw(topShare * 100)} of your tool-call cost — a stuck pattern in one tool is the most common cause.`
        : '';

      // Sprint-contract skill — describe what it does, don't just name it.
      const prim = findPrimitiveById(allPrimitives, 'sprint-contract-skill');
      const installLabel = prim
        ? 'Install Sprint Contract — checkpoint every 50 calls'
        : undefined;

      out.push({
        observation: headline,
        recommendation: comparison + why,
        severity: trendClimbing ? 'warn' : 'opportunity',
        // Primary: open the user's actual longest sessions, not a generic
        // tool-pressure list. The user wants to read what happened in those
        // sessions, not see another aggregate.
        ctaLabel: 'Open longest 3 sessions',
        onCta: () => {
          const longest = [...sessions]
            .sort((a, b) => b.tool_count - a.tool_count)
            .slice(0, 3);
          setAdHocSessionDrill({
            kicker: 'Long-loop investigation',
            title: 'Your 3 longest sessions',
            description: 'Open each to read the run — look for repeated tool calls, retry loops, or scope creep that compounded the iteration count.',
            sessions: longest,
          });
        },
        secondaryCtaLabel: installLabel,
        onSecondaryCta: prim ? () => setApplyTarget(prim) : undefined,
      });
    }
    return out;
  }, [sessions, loopStats, dailyTrend, byTool, allPrimitives, navigate]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <Repeat className="h-5 w-5 text-muted-foreground" />
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">Loop</h2>
          </div>
          <p className="text-xs text-muted-foreground">
            Reasoning loop health · iteration count · premature-wrap detection
          </p>
        </div>
        <div className="ml-auto flex items-center gap-3">
          {(loadingSessions || loadingCharter) ? <LoadingStrip label="Loading loop data…" /> : null}
          <Tabs value={range} onValueChange={(v) => setRange({ value: v as Range })}>
            <TabsList className="h-8">
              {RANGES.map((r) => (
                <TabsTrigger key={r.value} value={r.value} className="h-6 px-3 text-xs">{r.label}</TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
      </div>

      {/* Insight strip — observations + one-click actions */}
      <InsightStrip insights={loopInsights} loading={loadingSessions || loadingCharter} />

      {/* Primary viz — 2 real charts side by side */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2 [&>*]:h-full" >
        {/* Left — iteration distribution histogram */}
        <Card className="flex h-full flex-col">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Iteration distribution</CardTitle>
            <CardDescription className="text-xs">
              Sessions binned by tool_count · 30d
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col">
            {loadingSessions ? (
              <LoadingState label="Loading iteration distribution…" height="h-[220px]" />
            ) : sessions.length === 0 ? (
              <p className="py-8 text-center text-[11px] italic text-muted-foreground">
                No sessions in this range.
              </p>
            ) : (
              <IterationHistogram
                counts={histogram}
                onBucketClick={(i) => {
                  if (sessionsByBucket[i].length > 0) {
                    setBucketSessionDrill({ bucket: ITERATION_BUCKETS[i], sessions: sessionsByBucket[i] });
                  }
                }}
              />
            )}
            <ChartLegend
              className="mt-3"
              items={[
                { kind: 'peak', label: '0 calls (premature wrap)' },
                { kind: 'mid',  label: 'normal session' },
              ]}
            />
          </CardContent>
        </Card>

        {/* Right — p50 / p95 trend over 28d */}
        <Card className="flex h-full flex-col">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Iteration trend · p50 / p95</CardTitle>
            <CardDescription className="text-xs">
              Daily median &amp; p95 tool_count · last 28d
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col">
            {loadingSessions ? (
              <LoadingState label="Loading iteration trend…" height="h-[220px]" />
            ) : dailyTrend.points.length === 0 ? (
              <p className="py-8 text-center text-[11px] italic text-muted-foreground">
                Not enough daily history yet.
              </p>
            ) : (
              <IterationTrendChart
                points={dailyTrend.points}
                onPointClick={(date) => {
                  const dayRows = sessionsByDate.get(date) ?? [];
                  if (dayRows.length > 0) setDaySessionDrill({ date, sessions: dayRows });
                }}
              />
            )}
            <ChartLegend
              className="mt-3"
              items={[
                { kind: 'mid',  label: 'p50 (median)' },
                { kind: 'peak', label: 'p95 (long tail)' },
              ]}
            />
            {!loadingSessions ? <Takeaway>{trendTakeaway(dailyTrend)}</Takeaway> : null}
          </CardContent>
        </Card>
      </div>

      {/* Loop stat strip retired 2026-05-09 — Median / P95 / Premature-wrap
          all duplicate the same numbers shown above the harness tabs in
          VitalsRow. The histogram + trend chart ARE the operational body. */}

      {action && applyTarget ? (
        <ActionConfirmSheet
          open={!!applyTarget}
          onOpenChange={(o) => !o && setApplyTarget(null)}
          action={action}
          kind={action.kind}
          onApplied={onApplied}
        />
      ) : null}

      <LongLoopDrill
        open={longLoopDrillOpen}
        onClose={() => setLongLoopDrillOpen(false)}
        dailyTrend={dailyTrend}
        loopStats={loopStats}
        tools={byTool?.items ?? []}
      />

      <SessionListDrill
        open={daySessionDrill != null}
        onClose={() => setDaySessionDrill(null)}
        kicker="Sessions on day"
        title={daySessionDrill ? daySessionDrill.date : ''}
        description={daySessionDrill ? `${formatCount(daySessionDrill.sessions.length)} session${daySessionDrill.sessions.length === 1 ? '' : 's'} on this date` : ''}
        sessions={daySessionDrill?.sessions ?? []}
        navigate={navigate}
      />

      <SessionListDrill
        open={bucketSessionDrill != null}
        onClose={() => setBucketSessionDrill(null)}
        kicker="Iteration bucket"
        title={bucketSessionDrill ? `${bucketSessionDrill.bucket.label} tool calls` : ''}
        description={bucketSessionDrill ? `${formatCount(bucketSessionDrill.sessions.length)} session${bucketSessionDrill.sessions.length === 1 ? '' : 's'} in this bucket` : ''}
        sessions={bucketSessionDrill?.sessions ?? []}
        navigate={navigate}
      />

      <SessionListDrill
        open={adHocSessionDrill != null}
        onClose={() => setAdHocSessionDrill(null)}
        kicker={adHocSessionDrill?.kicker ?? ''}
        title={adHocSessionDrill?.title ?? ''}
        description={adHocSessionDrill?.description ?? ''}
        sessions={adHocSessionDrill?.sessions ?? []}
        navigate={navigate}
      />
    </div>
  );
}

// ─── Session list drill — used by both trend-dot and histogram clicks ─────

function SessionListDrill({
  open, onClose, kicker, title, description, sessions, navigate,
}: {
  open: boolean;
  onClose: () => void;
  kicker: string;
  title: string;
  description: string;
  sessions: SessionRow[];
  navigate: ReturnType<typeof useNavigate>;
}) {
  // Sort newest first; cap visible to 30 to avoid overflowing the sheet —
  // long-tail days produce 100+ rows and the user wants the most recent.
  const ranked = useMemo(
    () => [...sessions].sort((a, b) => (b.started_at ?? '').localeCompare(a.started_at ?? '')).slice(0, 30),
    [sessions],
  );
  return (
    <DrillSheet
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      kicker={kicker}
      title={title}
      description={description}
      sections={[
        {
          title: 'Sessions',
          body: ranked.length === 0 ? (
            <p className="text-[11px] italic text-muted-foreground">No sessions to list.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {ranked.map((s) => {
                const startedShort = s.started_at?.slice(11, 16) ?? '—';
                return (
                  <li key={s.session_id}>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        navigate({ to: `/session/${encodeURIComponent(s.session_id)}` as never });
                      }}
                      className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/30"
                    >
                      <div className="min-w-0 flex-1">
                        <span className="num text-[10px] text-muted-foreground">{startedShort}</span>{' '}
                        <span className="truncate font-mono text-[11px]">{s.session_id.slice(0, 8)}</span>
                      </div>
                      <span className="num text-[10px] text-muted-foreground">
                        {formatCount(s.tool_count)} tools · {formatDuration(s.duration_ms ?? 0)}
                      </span>
                    </button>
                  </li>
                );
              })}
              {sessions.length > ranked.length ? (
                <li className="px-3 py-2 text-[10px] italic text-muted-foreground">
                  +{formatCount(sessions.length - ranked.length)} more not shown
                </li>
              ) : null}
            </ul>
          ),
        },
      ]}
    />
  );
}

// ─── Long-loop drill — keeps the user on the Loop surface ─────────────────

function LongLoopDrill({
  open, onClose, dailyTrend, loopStats, tools,
}: {
  open: boolean;
  onClose: () => void;
  dailyTrend: DailyTrend;
  loopStats: { medianIters: number; p95Iters: number; prematureRate: number; sampledSessions: number };
  tools: ToolRow[];
}) {
  // Tools ranked by call-count × avg latency — proxy for "tools that drag a
  // loop". Real correlation requires per-loop-iteration tool data the API
  // doesn't expose; this is the honest first cut.
  const toolPressure = useMemo(() => {
    return [...tools]
      .map((t) => ({ ...t, pressure: t.calls * (t.avg_ms ?? 0) }))
      .sort((a, b) => b.pressure - a.pressure)
      .slice(0, 5);
  }, [tools]);

  const sections: DrillSection[] = [
    {
      title: 'Trend',
      body: (
        <div className="grid grid-cols-2 gap-3">
          <StatBox kicker="Early p95" value={formatCount(Math.round(dailyTrend.earlyP95Avg))} sub="first half avg" tone="muted" />
          <StatBox kicker="Late p95"  value={formatCount(Math.round(dailyTrend.lateP95Avg))}  sub="last half avg"  tone="peak"  />
          <StatBox kicker="Median"    value={formatCount(loopStats.medianIters)}              sub="iterations / session" />
          <StatBox kicker="Sampled"   value={formatCount(loopStats.sampledSessions)}          sub="sessions · 30d" tone="muted" />
        </div>
      ),
    },
    {
      title: 'Most-active tools (call-count × latency)',
      body: toolPressure.length === 0 ? (
        <p className="text-[11px] italic text-muted-foreground">No tool-call data in this window.</p>
      ) : (
        <ul className="space-y-1.5">
          {toolPressure.map((t) => (
            <li key={t.tool_name} className="flex items-center justify-between gap-3 rounded-md border bg-muted/10 px-2 py-1.5">
              <span className="truncate text-xs font-medium">{t.tool_name}</span>
              <span className="num text-[10px] text-muted-foreground">
                {formatCount(t.calls)} calls · {(t.avg_ms ?? 0).toFixed(0)} ms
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
          Long loops compound — every extra iteration carries the full context from the previous one.
          Tools at the top of this list dominate iteration cost and are the cheapest place to intervene.
        </p>
      ),
    },
  ];

  // When a single tool dominates loop pressure, route the drill jump-out at
  // its detail page. No clear top tool → drop the drillTo entirely; the
  // back banner is the user's escape.
  const topTool = toolPressure[0];
  const drillTo = topTool
    ? {
        label: `Open ${topTool.tool_name} detail`,
        to: `/tool-detail/${encodeURIComponent(topTool.tool_name)}`,
      }
    : undefined;

  return (
    <DrillSheet
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      kicker="Long-loop investigation"
      title="P95 iteration trend"
      description="What's driving long loops in your last 28 days"
      sections={sections}
      drillTo={drillTo}
      returnLabel={'Loop · long-loop investigation'}
      returnTo={'/harness?tab=loop'}
      returnDrill={{ kind: 'long-loop', id: 'all' }}
    />
  );
}

// ─── Histogram viz ─────────────────────────────────────────────────────────

function IterationHistogram({ counts, onBucketClick }: { counts: number[]; onBucketClick: (bucketIndex: number) => void }) {
  const max = Math.max(...counts, 1);
  const total = counts.reduce((s, n) => s + n, 0);
  const W = 480;
  const H = 220;
  const PAD = { top: 12, right: 12, bottom: 28, left: 28 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const bandW = plotW / counts.length;
  const ticks = [0, 0.5, 1].map((r) => Math.round(max * r));
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const hoverShare = hoverIdx != null && total > 0 ? counts[hoverIdx] / total : 0;
  const hoverBucket = hoverIdx != null ? ITERATION_BUCKETS[hoverIdx] : null;

  return (
    <div className="space-y-1.5">
      {/* Live-style scrubber strip — mirrors LiveCockpitChart's pattern.
          Idle: instructional placeholder. Hovering: bucket label + count
          + share. Click hint when the bucket has sessions to drill into. */}
      <ChartScrubber idle={hoverIdx == null} idleHint="hover a bar to read its bucket · click to view sessions">
        {hoverBucket && (
          <>
            <span className="num font-medium text-foreground">{hoverBucket.label} tool calls</span>
            <span aria-hidden className="text-muted-foreground/50">·</span>
            <span className="num text-foreground/85">{formatCount(counts[hoverIdx!])} sessions</span>
            <span className="num text-muted-foreground">{formatPercentRaw(hoverShare * 100)}</span>
            {counts[hoverIdx!] > 0 ? (
              <span className="ml-auto text-[10px] text-muted-foreground">click to view sessions</span>
            ) : null}
          </>
        )}
      </ChartScrubber>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label="Iteration distribution histogram"
        onMouseLeave={() => setHoverIdx(null)}
      >
        <g transform={`translate(${PAD.left}, ${PAD.top})`}>
          {/* Y ticks + gridlines */}
          {ticks.map((t, i) => {
            const y = plotH - (t / max) * plotH;
            return (
              <g key={i}>
                <line x1={0} x2={plotW} y1={y} y2={y} className="stroke-border/40" strokeDasharray="2 3" />
                <text x={-6} y={y} textAnchor="end" dy="0.35em" className="fill-muted-foreground" fontSize="9">
                  {formatCount(t)}
                </text>
              </g>
            );
          })}

          {/* Bars */}
          {counts.map((n, i) => {
            const h = (n / max) * plotH;
            const x = i * bandW + 4;
            const w = bandW - 8;
            const y = plotH - h;
            const isPremature = i === 0;
            const fillCls = isPremature ? 'fill-chart-5' : 'fill-chart-2';
            const isHovered = hoverIdx === i;
            return (
              <g
                key={i}
                onMouseEnter={() => setHoverIdx(i)}
                onClick={() => n > 0 && onBucketClick(i)}
                style={{ cursor: n > 0 ? 'pointer' : 'default' }}
              >
                <rect
                  x={x}
                  y={y}
                  width={w}
                  height={Math.max(h, 1)}
                  rx={2}
                  className={cn(fillCls, 'transition-opacity', isHovered ? 'opacity-100' : 'opacity-90 hover:opacity-100')}
                />
                <text
                  x={x + w / 2}
                  y={plotH + 14}
                  textAnchor="middle"
                  className={cn('fill-muted-foreground', isHovered && 'fill-foreground')}
                  fontSize="9"
                >
                  {ITERATION_BUCKETS[i].label}
                </text>
              </g>
            );
          })}

          {/* Hover crosshair — vertical guide on the hovered bar */}
          {hoverIdx != null && (
            <line
              x1={hoverIdx * bandW + bandW / 2}
              x2={hoverIdx * bandW + bandW / 2}
              y1={0} y2={plotH}
              className="stroke-foreground/40"
              strokeWidth={0.75}
              strokeDasharray="2 3"
              pointerEvents="none"
            />
          )}

          {/* Baseline */}
          <line x1={0} x2={plotW} y1={plotH} y2={plotH} className="stroke-border" />
        </g>
      </svg>
    </div>
  );
}

// ─── p50 / p95 daily trend ─────────────────────────────────────────────────

type DailyPoint = { date: string; p50: number; p95: number; n: number };
type DailyTrend = {
  points: DailyPoint[];
  /** First / last halves' p95 averages — used to phrase the takeaway. */
  earlyP95Avg: number;
  lateP95Avg: number;
  delta: number;
};

function buildDailyTrend(sessions: SessionRow[], days: number): DailyTrend {
  if (sessions.length === 0) {
    return { points: [], earlyP95Avg: 0, lateP95Avg: 0, delta: 0 };
  }
  // Local-date bucketing; matches the spec's DATE(ts, 'localtime') rule.
  const byDay = new Map<string, number[]>();
  for (const s of sessions) {
    if (!s.started_at) continue;
    const d = new Date(s.started_at);
    if (Number.isNaN(d.getTime())) continue;
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const arr = byDay.get(key) ?? [];
    arr.push(s.tool_count);
    byDay.set(key, arr);
  }
  // Build a continuous date axis ending today so empty days render as gaps.
  const points: DailyPoint[] = [];
  const today = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const arr = (byDay.get(key) ?? []).slice().sort((a, b) => a - b);
    if (arr.length === 0) continue;
    const p50 = arr[Math.floor(arr.length / 2)] ?? 0;
    const p95 = arr[Math.min(arr.length - 1, Math.floor(arr.length * 0.95))] ?? 0;
    points.push({ date: key, p50, p95, n: arr.length });
  }
  if (points.length < 2) return { points, earlyP95Avg: 0, lateP95Avg: 0, delta: 0 };
  const half = Math.max(1, Math.floor(points.length / 2));
  const earlyP95Avg = points.slice(0, half).reduce((s, p) => s + p.p95, 0) / half;
  const lateP95Avg = points.slice(-half).reduce((s, p) => s + p.p95, 0) / half;
  return { points, earlyP95Avg, lateP95Avg, delta: lateP95Avg - earlyP95Avg };
}

function IterationTrendChart({ points, onPointClick }: { points: DailyPoint[]; onPointClick: (date: string) => void }) {
  const W = 480;
  const H = 220;
  const PAD = { top: 12, right: 12, bottom: 28, left: 28 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const max = Math.max(1, ...points.map((p) => p.p95));
  const ticks = [0, 0.5, 1].map((r) => Math.round(max * r));
  const xAt = (i: number) => (points.length === 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const yAt = (v: number) => plotH - (v / max) * plotH;
  const linePath = (pick: (p: DailyPoint) => number) =>
    points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i)} ${yAt(pick(p))}`).join(' ');

  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  // Find the nearest data point to the cursor's x — same idiom as
  // LiveCockpitChart so a continuous hover always selects something.
  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg || points.length === 0) return;
    const rect = svg.getBoundingClientRect();
    const xPx = e.clientX - rect.left;
    const xVbInner = (xPx / rect.width) * W - PAD.left;
    if (xVbInner < 0 || xVbInner > plotW) { setHoverIdx(null); return; }
    let best = 0; let bestDist = Infinity;
    for (let i = 0; i < points.length; i++) {
      const d = Math.abs(xAt(i) - xVbInner);
      if (d < bestDist) { bestDist = d; best = i; }
    }
    setHoverIdx(best);
  };

  const hovered = hoverIdx != null ? points[hoverIdx] : null;

  return (
    <div className="space-y-1.5">
      {/* Live-style scrubber strip — date + p50 + p95 + N sessions. */}
      <ChartScrubber idle={hovered == null} idleHint="hover the chart to read p50 / p95 by day · click to view sessions">
        {hovered && (
          <>
            <span className="num font-medium text-foreground">{hovered.date}</span>
            <span aria-hidden className="text-muted-foreground/50">·</span>
            <span className="inline-flex items-center gap-1">
              <span className="text-chart-2">p50</span>
              <span className="num text-foreground/95">{formatCount(hovered.p50)}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="text-chart-5">p95</span>
              <span className="num text-foreground/95">{formatCount(hovered.p95)}</span>
            </span>
            <span className="num text-muted-foreground">{formatCount(hovered.n)} sessions</span>
            <span className="ml-auto text-[10px] text-muted-foreground">click to view sessions</span>
          </>
        )}
      </ChartScrubber>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label="Iteration p50/p95 trend"
        style={{ cursor: 'crosshair' }}
        onMouseMove={onMove}
        onMouseLeave={() => setHoverIdx(null)}
        onClick={() => { if (hovered) onPointClick(hovered.date); }}
      >
        <g transform={`translate(${PAD.left}, ${PAD.top})`}>
          {ticks.map((t, i) => {
            const y = yAt(t);
            return (
              <g key={i}>
                <line x1={0} x2={plotW} y1={y} y2={y} className="stroke-border/40" strokeDasharray="2 3" />
                <text x={-6} y={y} textAnchor="end" dy="0.35em" className="fill-muted-foreground" fontSize="9">
                  {formatCount(t)}
                </text>
              </g>
            );
          })}

          {/* p50 line */}
          <path d={linePath((p) => p.p50)} className="fill-none stroke-chart-2" strokeWidth={1.5} />
          {/* p95 line */}
          <path d={linePath((p) => p.p95)} className="fill-none stroke-chart-5" strokeWidth={1.5} />

          {/* Per-day dots. The hovered day's dots scale up + outline so the
              user has visual feedback that matches the scrubber readout. */}
          {points.map((p, i) => {
            const isHovered = hoverIdx === i;
            return (
              <g key={p.date} pointerEvents="none">
                <circle cx={xAt(i)} cy={yAt(p.p50)} r={isHovered ? 4 : 2.5}
                        className={cn('fill-chart-2', isHovered && 'stroke-background')}
                        strokeWidth={isHovered ? 1.5 : 0} />
                <circle cx={xAt(i)} cy={yAt(p.p95)} r={isHovered ? 4 : 2.5}
                        className={cn('fill-chart-5', isHovered && 'stroke-background')}
                        strokeWidth={isHovered ? 1.5 : 0} />
              </g>
            );
          })}

          {/* Hover crosshair anchored to the snapped point — uniform with
              the cockpit / degradation / cost surfaces. */}
          {hoverIdx != null && (
            <line
              x1={xAt(hoverIdx)} x2={xAt(hoverIdx)} y1={0} y2={plotH}
              className="stroke-foreground/45"
              strokeWidth={1}
              strokeDasharray="2 3"
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
            />
          )}

          <line x1={0} x2={plotW} y1={plotH} y2={plotH} className="stroke-border" />

          {/* X axis: first / last labels only — keeps it readable. */}
          {points.length > 0 && (
            <>
              <text x={0} y={plotH + 14} textAnchor="start" className="fill-muted-foreground" fontSize="9">
                {points[0].date.slice(5)}
              </text>
              <text x={plotW} y={plotH + 14} textAnchor="end" className="fill-muted-foreground" fontSize="9">
                {points[points.length - 1].date.slice(5)}
              </text>
            </>
          )}
        </g>
      </svg>
    </div>
  );
}

// ─── Live-style scrubber strip ─────────────────────────────────────────────
//
// Mirrors LiveCockpitChart's scrubber: idle = instructional placeholder,
// active = live readout of values at the hover point. Sits above the chart,
// never over the data, so values are readable at all times during hover.

function ChartScrubber({
  idle, idleHint, children,
}: {
  idle: boolean;
  idleHint: string;
  children?: React.ReactNode;
}) {
  if (idle) {
    return (
      <div className="flex h-7 items-center gap-2 rounded-md border border-dashed border-border/50 bg-muted/15 px-2.5 text-[10.5px] text-muted-foreground">
        <span className="font-medium">hover the chart</span>
        <span aria-hidden>·</span>
        <span>{idleHint}</span>
      </div>
    );
  }
  return (
    <div className="flex h-7 flex-wrap items-center gap-x-3 gap-y-0 rounded-md border border-border/60 bg-popover/95 px-2.5 text-[11px]">
      {children}
    </div>
  );
}

/** Trim a CTA label so it fits the 6-line button without wrapping. */
function truncateLabel(label: string, max = 28): string {
  return label.length <= max ? label : `${label.slice(0, max - 1)}…`;
}

function trendTakeaway(t: DailyTrend): string {
  if (t.points.length < 2) return 'Need at least two active days to call a trend — keep shipping.';
  const start = formatCount(Math.round(t.earlyP95Avg));
  const end = formatCount(Math.round(t.lateP95Avg));
  if (Math.abs(t.delta) < 1) {
    return `p95 iterations held flat near ${end} across the window — loop length is stable.`;
  }
  if (t.delta > 0) {
    return `p95 iterations climbed from ${start} to ${end} over the window — long loops are getting longer.`;
  }
  return `p95 iterations fell from ${start} to ${end} over the window — long loops are shortening.`;
}
