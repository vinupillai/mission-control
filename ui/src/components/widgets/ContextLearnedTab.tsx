import { useState } from 'react';
import { ArrowRight, Lightbulb, Clock, AlertTriangle, ChevronRight, Workflow } from 'lucide-react';
import { useDrillNav } from '@/lib/use-drill-nav';
import { useContextPatterns } from '@/hooks/useApi';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Sparkline } from '@/components/charts/Sparkline';
import { Takeaway } from './charter/Takeaway';
import { LoadingState } from './charter/loading-states';
import { cn } from '@/lib/utils';
import {
  formatCount, formatPercent, formatPercentRaw, formatRelativeTime, formatCountUnit,
} from '@/lib/format';
import { usePreference } from '@/lib/preferences';
import type {
  ContextPatterns, LearnedPattern, LearnedPatternKind, Range,
} from '@/lib/api';

const RANGES: { value: Range; label: string }[] = [
  { value: '7d',  label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'all', label: 'all' },
];

const KIND_FILTERS: { value: LearnedPatternKind | 'all'; label: string }[] = [
  { value: 'all',        label: 'all' },
  { value: 'sequence',   label: 'sequences' },
  { value: 'timeofday',  label: 'time-of-day' },
  { value: 'error-corr', label: 'failure modes' },
];

/**
 * Pillar 1 advisor — auto-extracted behavioural patterns. Each card uses a
 * visual paradigm matched to the pattern's *kind*: sequence → arrow chain,
 * time-of-day → hour-bar mini-heatmap, failure-mode → ratio gauge. All carry
 * a per-day occurrence sparkline so the trend is legible at a glance.
 *
 * Click any card → first sample session opens in the replay route.
 */
export function ContextLearnedTab() {
  const [{ value: range }, setRange] = usePreference('range.context');
  const [filter, setFilter] = useState<LearnedPatternKind | 'all'>('all');
  const { data, isLoading } = useContextPatterns(range);

  // Header + range tabs render immediately even before data resolves; the
  // filter / hero / cards swap to a LoadingState placeholder so the page
  // chrome doesn't blink. Top-level early-return removed so the user can
  // change range while a request is in flight.
  const filtered = !data
    ? []
    : (filter === 'all' ? data.patterns : data.patterns.filter((p) => p.kind === filter));
  const counts: Record<LearnedPatternKind | 'all', number> = {
    'all':        data?.patterns.length ?? 0,
    'sequence':   data?.patterns.filter((p) => p.kind === 'sequence').length ?? 0,
    'timeofday':  data?.patterns.filter((p) => p.kind === 'timeofday').length ?? 0,
    'error-corr': data?.patterns.filter((p) => p.kind === 'error-corr').length ?? 0,
  };

  return (
    <div className="space-y-6">
      <Header range={range} onRange={(v) => setRange({ value: v })} />
      {isLoading || !data ? (
        <LoadingState label="Extracting learned patterns…" height="h-44" />
      ) : (
        <>
          <Hero data={data} />
          <FilterBar filter={filter} onFilter={setFilter} counts={counts} />
          {filtered.length === 0 ? (
            <EmptyState filter={filter} />
          ) : (
            <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
              {filtered.map((p) => <PatternCard key={p.id} pattern={p} />)}
            </div>
          )}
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
        <h2 className="text-base font-semibold">Learned patterns</h2>
        <p className="text-xs text-muted-foreground">
          Recurring sequences · habit windows · failure modes — auto-extracted from session activity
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

// ─── Hero — fleet baseline + headline counts ──────────────────────────────

function Hero({ data }: { data: ContextPatterns }) {
  const seqs   = data.patterns.filter((p) => p.kind === 'sequence');
  const tods   = data.patterns.filter((p) => p.kind === 'timeofday');
  const errs   = data.patterns.filter((p) => p.kind === 'error-corr');
  const topSeq = seqs[0];
  // Most-prevalent pattern by session_count is the strongest "you do this often" signal.
  const mostApplied = [...data.patterns].sort((a, b) => b.session_count - a.session_count)[0];
  const worstFailure = [...errs].sort(
    (a, b) => ((b.rate ?? 0) / Math.max(b.fleet_rate ?? 0.0001, 0.0001))
            - ((a.rate ?? 0) / Math.max(a.fleet_rate ?? 0.0001, 0.0001)),
  )[0];

  return (
    <Card className="overflow-hidden border-chart-4/30 bg-gradient-to-br from-chart-4/[0.06] via-card to-card">
      <CardContent className="grid gap-6 p-6 lg:grid-cols-[auto_1fr]">
        <div className="flex flex-col gap-2 lg:min-w-[280px]">
          <span className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
            <Lightbulb className="h-3 w-3 text-chart-4" />
            Patterns detected
          </span>
          <span className="num text-5xl font-semibold tracking-tight text-chart-4">
            {formatCount(data.patterns.length)}
          </span>
          <span className="text-sm text-muted-foreground">
            {topSeq
              ? <>Top sequence: <span className="font-mono">{topSeq.sequence?.join(' → ') ?? topSeq.title}</span> · {formatCountUnit(topSeq.evidence_count, 'occurrence')}</>
              : 'Not enough activity yet — spend a few more sessions to populate.'}
          </span>
        </div>

        <div className="flex flex-col gap-3 self-center">
          <div className="grid grid-cols-3 gap-3">
            <KindStat icon={<Workflow className="h-3 w-3" />} label="Sequences"  count={seqs.length} tone="text-chart-1" />
            <KindStat icon={<Clock className="h-3 w-3" />}    label="Habit windows" count={tods.length} tone="text-chart-2" />
            <KindStat icon={<AlertTriangle className="h-3 w-3" />} label="Failure modes" count={errs.length} tone="text-chart-5" />
          </div>
          {mostApplied ? (
            <Takeaway>
              Most-applied pattern: <span className="font-mono">{mostApplied.title}</span> seen across{' '}
              <span className="num">{formatCountUnit(mostApplied.session_count, 'session')}</span>.{' '}
              {worstFailure
                ? <>Worst failure mode: <span className="font-mono">{worstFailure.title}</span> at{' '}
                    <span className="num">{formatPercent(worstFailure.rate ?? 0)}</span> error rate — click the card to replay.</>
                : 'No outlier failure modes in this range.'}
            </Takeaway>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function KindStat({
  icon, label, count, tone,
}: {
  icon: React.ReactNode;
  label: string;
  count: number;
  tone: string;
}) {
  return (
    <div className="flex flex-col gap-0.5 rounded-md border bg-muted/30 px-3 py-2">
      <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-muted-foreground">
        {icon}
        {label}
      </span>
      <span className={cn('num text-xl font-semibold', tone)}>
        {formatCount(count)}
      </span>
    </div>
  );
}

// ─── Filter bar ────────────────────────────────────────────────────────────

function FilterBar({
  filter, onFilter, counts,
}: {
  filter: LearnedPatternKind | 'all';
  onFilter: (v: LearnedPatternKind | 'all') => void;
  counts: Record<LearnedPatternKind | 'all', number>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {KIND_FILTERS.map((k) => (
        <button
          key={k.value}
          type="button"
          onClick={() => onFilter(k.value)}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors',
            filter === k.value
              ? 'border-chart-4/60 bg-chart-4/10 text-chart-4'
              : 'border-border text-muted-foreground hover:bg-muted/50',
          )}
        >
          {k.label}
          <span className="num text-[10px] opacity-70">{counts[k.value]}</span>
        </button>
      ))}
    </div>
  );
}

// ─── Pattern card — visual paradigm picked by kind ────────────────────────

function PatternCard({ pattern }: { pattern: LearnedPattern }) {
  const drillNav = useDrillNav();
  const firstSession = pattern.sample_sessions[0];
  const onOpen = () => {
    if (!firstSession) return;
    drillNav(`/replay/${firstSession}`, `Replay · ${firstSession.slice(0, 6)}`);
  };

  return (
    <Card
      role="button"
      tabIndex={firstSession ? 0 : -1}
      data-anchor-id={firstSession ? `learned-pattern-${pattern.kind}-${firstSession}` : undefined}
      onClick={firstSession ? onOpen : undefined}
      onKeyDown={(e) => {
        if (firstSession && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onOpen();
        }
      }}
      className={cn(
        'group flex h-full flex-col transition-colors',
        firstSession && 'cursor-pointer hover:border-chart-4/40 hover:bg-accent/20 focus-visible:border-chart-4/60 focus-visible:outline-none',
      )}
    >
      <CardHeader className="flex-row items-start justify-between gap-3 space-y-0 pb-3">
        <div className="min-w-0 flex-1">
          <KindBadge kind={pattern.kind} />
          <CardTitle className="mt-2 line-clamp-2 text-sm">
            {pattern.title}
          </CardTitle>
          <CardDescription className="mt-1 line-clamp-2 text-xs">
            {pattern.subtitle}
          </CardDescription>
        </div>
        <ChevronRight className={cn(
          'h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform',
          firstSession && 'group-hover:translate-x-0.5 group-hover:text-foreground',
        )} />
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3">
        {pattern.kind === 'sequence'   && <SequenceVisual pattern={pattern} />}
        {pattern.kind === 'timeofday'  && <TimeOfDayVisual pattern={pattern} />}
        {pattern.kind === 'error-corr' && <ErrorCorrVisual pattern={pattern} />}
        <Footer pattern={pattern} />
      </CardContent>
    </Card>
  );
}

function KindBadge({ kind }: { kind: LearnedPatternKind }) {
  if (kind === 'sequence') {
    return (
      <Badge variant="outline" className="border-chart-1/40 text-chart-1">
        <Workflow className="mr-1 h-3 w-3" />
        sequence
      </Badge>
    );
  }
  if (kind === 'timeofday') {
    return (
      <Badge variant="outline" className="border-chart-2/40 text-chart-2">
        <Clock className="mr-1 h-3 w-3" />
        habit window
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="border-chart-5/40 text-chart-5">
      <AlertTriangle className="mr-1 h-3 w-3" />
      failure mode
    </Badge>
  );
}

// ─── Sequence visual: arrow chain ─────────────────────────────────────────

function SequenceVisual({ pattern }: { pattern: LearnedPattern }) {
  const seq = pattern.sequence ?? [];
  const trend = pattern.sparkline_values;
  return (
    <div className="space-y-3">
      <div className="rounded-md border bg-muted/20 p-3">
        <ScrollArea>
          <ol className="flex items-center gap-1.5">
            {seq.map((tool, i) => (
              <li key={i} className="flex items-center gap-1.5">
                <span className="rounded-md border border-chart-1/40 bg-chart-1/10 px-2 py-1 font-mono text-xs text-chart-1">
                  {tool}
                </span>
                {i < seq.length - 1 && (
                  <ArrowRight className="h-3 w-3 shrink-0 text-muted-foreground" />
                )}
              </li>
            ))}
          </ol>
        </ScrollArea>
      </div>
      <SparklineRow
        values={trend}
        tooltipLabel="occurrences/day"
        tone="text-chart-1"
      />
    </div>
  );
}

// ─── Time-of-day visual: 24-hour bar mini-heatmap ────────────────────────

function TimeOfDayVisual({ pattern }: { pattern: LearnedPattern }) {
  const bars = pattern.hour_bars ?? [];
  const max = Math.max(1, ...bars);
  const ws = pattern.window_start ?? 0;
  const we = pattern.window_end ?? 0;
  return (
    <div className="space-y-3">
      <div className="rounded-md border bg-muted/20 p-3">
        <div className="flex h-14 items-end gap-px">
          {bars.map((v, h) => {
            const inWindow = h >= ws && h < we;
            const heightPct = Math.max((v / max) * 100, v > 0 ? 4 : 0);
            return (
              <Tooltip key={h}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className={cn(
                      'flex-1 rounded-sm transition-opacity hover:opacity-100',
                      inWindow ? 'bg-chart-2' : 'bg-chart-2/35',
                      v === 0 && 'bg-muted/50',
                    )}
                    style={{ height: `${heightPct}%`, minHeight: 1 }}
                    aria-label={`${h.toString().padStart(2, '0')}:00 — ${v} calls`}
                  />
                </TooltipTrigger>
                <TooltipContent side="top" className="text-[11px]">
                  <div className="num font-medium">{h.toString().padStart(2, '0')}:00</div>
                  <div className="num text-muted-foreground">{formatCountUnit(v, 'call')}</div>
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
        <div className="mt-1 flex justify-between text-[9px] num text-muted-foreground">
          <span>00</span><span>06</span><span>12</span><span>18</span><span>23</span>
        </div>
      </div>
      <SparklineRow
        values={pattern.sparkline_values}
        tooltipLabel="calls/day"
        tone="text-chart-2"
      />
    </div>
  );
}

// ─── Failure-mode visual: rate vs fleet baseline ──────────────────────────

function ErrorCorrVisual({ pattern }: { pattern: LearnedPattern }) {
  const rate = pattern.rate ?? 0;
  const fleet = pattern.fleet_rate ?? 0;
  // Width scale: anchor at max(2× fleet, 10%) so the bar shows meaningful range.
  const scaleMax = Math.max(0.1, fleet * 4, rate * 1.2);
  const ratePct = (rate / scaleMax) * 100;
  const fleetPct = (fleet / scaleMax) * 100;
  return (
    <div className="space-y-3">
      <div className="space-y-2 rounded-md border bg-muted/20 p-3">
        <div>
          <div className="flex items-baseline justify-between text-[11px]">
            <span className="text-muted-foreground">this tool</span>
            <span className="num font-semibold text-chart-5">{formatPercent(rate)}</span>
          </div>
          <div className="mt-1 h-2 w-full overflow-hidden rounded-sm bg-muted/30 ring-1 ring-border">
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="h-full bg-chart-5" style={{ width: `${ratePct}%` }} />
              </TooltipTrigger>
              <TooltipContent side="top" className="text-[11px]">
                <div className="num">{formatCountUnit(pattern.errors ?? 0, 'error')} of {formatCountUnit(pattern.calls ?? 0, 'call')}</div>
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
        <div>
          <div className="flex items-baseline justify-between text-[11px]">
            <span className="text-muted-foreground">fleet baseline</span>
            <span className="num text-muted-foreground">{formatPercent(fleet)}</span>
          </div>
          <div className="mt-1 h-2 w-full overflow-hidden rounded-sm bg-muted/30 ring-1 ring-border">
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="h-full bg-chart-2/60" style={{ width: `${fleetPct}%` }} />
              </TooltipTrigger>
              <TooltipContent side="top" className="text-[11px]">
                <div className="num">avg across all tools</div>
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
        {fleet > 0 && (
          <p className="num text-[10px] text-muted-foreground">
            {formatPercentRaw((rate / fleet) * 100)} of baseline · {(rate / fleet).toFixed(1)}× more error-prone
          </p>
        )}
      </div>
      <SparklineRow
        values={pattern.sparkline_values}
        tooltipLabel="errors/day"
        tone="text-chart-5"
      />
    </div>
  );
}

// ─── Sparkline row — common to all kinds ──────────────────────────────────

function SparklineRow({
  values, tooltipLabel, tone,
}: {
  values: number[];
  tooltipLabel: string;
  tone: string;
}) {
  const total = values.reduce((s, v) => s + v, 0);
  const peak = Math.max(0, ...values);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn('inline-flex items-center gap-2', tone)}>
          <Sparkline values={values} width={140} height={24} area showLastDot />
          <span className="text-[10px] text-muted-foreground">{tooltipLabel}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-[11px]">
        <div className="num">{formatCount(total)} total · peak {formatCount(peak)}</div>
        <div className="text-muted-foreground">over the selected range</div>
      </TooltipContent>
    </Tooltip>
  );
}

// ─── Footer — provenance + confidence ─────────────────────────────────────

function Footer({ pattern }: { pattern: LearnedPattern }) {
  const sessionsLabel = formatCountUnit(pattern.session_count, 'session');
  return (
    <div className="mt-auto flex items-center justify-between border-t border-border/60 pt-2 text-[10px] text-muted-foreground">
      <span className="num">
        {sessionsLabel} · {formatRelativeTime(pattern.last_seen)}
      </span>
      <ConfidenceBar confidence={pattern.confidence} />
    </div>
  );
}

function ConfidenceBar({ confidence }: { confidence: number }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex items-center gap-1.5">
          <span className="text-[9px] uppercase tracking-wider">conf</span>
          <span className="relative inline-block h-1 w-16 overflow-hidden rounded-full bg-muted ring-1 ring-border">
            <span
              className="absolute inset-y-0 left-0 bg-chart-4"
              style={{ width: `${confidence * 100}%` }}
            />
          </span>
          <span className="num">{(confidence * 100).toFixed(0)}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-[11px]">
        <div className="num">{formatPercent(confidence)} confidence</div>
        <div className="text-muted-foreground">Heuristic — combines session count and evidence count.</div>
      </TooltipContent>
    </Tooltip>
  );
}

// ─── Empty state + loading ────────────────────────────────────────────────

function EmptyState({ filter }: { filter: LearnedPatternKind | 'all' }) {
  const label =
    filter === 'sequence'   ? 'tool sequences' :
    filter === 'timeofday'  ? 'habit windows' :
    filter === 'error-corr' ? 'failure modes' :
    'patterns';
  return (
    <Card>
      <CardContent className="flex flex-col items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
        <Lightbulb className="h-5 w-5" />
        <p>No {label} detected in this range yet.</p>
      </CardContent>
    </Card>
  );
}

