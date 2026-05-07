import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import { useActivityBucket } from '@/hooks/useApi';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { Donut, type DonutSlice } from '@/components/charts/Donut';
import { Gauge } from '@/components/charts/Gauge';
import { StatBox } from '@/components/widgets/StatBox';
import { RoleCompositionStrip, TokenCompositionStrip } from '@/components/widgets/SessionComposition';
import { ErrorBadge } from '@/components/widgets/ErrorBadge';
import { useSessionComposition } from '@/hooks/useApi';
import { formatCost, formatDuration, formatCount, formatCountUnit, formatPercent, formatPercentRaw, formatTokens } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { ActivityGranularity } from '@/lib/api';

const TOOL_SLICE_COLORS = ['text-chart-1', 'text-chart-2', 'text-chart-5', 'text-chart-4', 'text-chart-3'];

type Props = {
  ts: string | null;
  granularity: ActivityGranularity;
  bucketSeconds?: number;
  /** When set, the drill is filtered to one session — used by SessionTimeline. */
  sessionId?: string;
  onOpenChange: (open: boolean) => void;
};

const GRANULARITY_LABEL: Record<ActivityGranularity, string> = {
  second: 'second',
  minute: 'minute',
  hour: 'hour',
  day: 'day',
};

export function BucketDrillSheet({ ts, granularity, bucketSeconds, sessionId, onOpenChange }: Props) {
  const open = ts != null;
  const navigate = useNavigate();
  const { data, isLoading } = useActivityBucket(ts, granularity, bucketSeconds, sessionId);

  const openSession = (id: string) => {
    onOpenChange(false);
    navigate({ to: `/session/${id}` });
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col sm:max-w-md">
        <SheetHeader className="shrink-0 space-y-1.5">
          <SheetTitle className="flex items-center gap-2 text-base">
            Activity drill
            <Badge variant="outline" className="text-[10px] capitalize">
              {GRANULARITY_LABEL[granularity]}
            </Badge>
          </SheetTitle>
          <SheetDescription className="num text-xs">
            {ts ?? '—'}
          </SheetDescription>
        </SheetHeader>

        {isLoading || !data ? (
          <div className="mt-6 space-y-3">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : (
          <ScrollArea className="-mx-6 mt-4 flex-1 px-6">
            <div className="space-y-5 pb-6 pr-3">
              <SummarySection
                summary={data.summary}
                rangeStart={data.range.start}
                rangeEnd={data.range.end}
              />

              <Separator />

              <SessionsSection
                sessions={data.sessions}
                totalCalls={data.summary.tool_calls}
                onOpenSession={openSession}
              />
            </div>
          </ScrollArea>
        )}
      </SheetContent>
    </Sheet>
  );
}

function SummarySection({
  summary,
  rangeStart,
  rangeEnd,
}: {
  summary: {
    tool_calls: number;
    sessions: number;
    errors: number;
    avg_duration_ms: number | null;
    max_duration_ms: number | null;
  };
  rangeStart: string;
  rangeEnd: string;
}) {
  return (
    <div>
      <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        Summary
      </h3>
      <div className="grid grid-cols-2 gap-3">
        <StatBox kicker="Tool calls" value={formatCountUnit(summary.tool_calls, 'call')} tone="primary" />
        <StatBox kicker="Sessions"   value={formatCountUnit(summary.sessions, 'session')}   tone="positive" />
        <StatBox
          kicker="Errors"
          value={formatCountUnit(summary.errors, 'error')}
          tone={summary.errors > 0 ? 'destructive' : 'muted'}
        />
        <StatBox kicker="Avg call duration" value={formatDuration(summary.avg_duration_ms ?? 0)} />
      </div>
      <div className="mt-3 num text-[11px] text-muted-foreground">
        {fmtTime(rangeStart)} → {fmtTime(rangeEnd)}
      </div>
    </div>
  );
}

type SessionRow = {
  session_id: string;
  project: string | null;
  cwd: string | null;
  model: string | null;
  calls: number;
  errors: number;
  first_ts: string;
  last_ts: string;
  tools: { tool_name: string; calls: number; errors: number }[];
  // Lifetime totals on the session row (added so the card can render a
  // token-composition glimpse without an extra fetch per row).
  total_tokens: number;
  cost_usd: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_create_tokens: number;
};

function SessionsSection({
  sessions,
  totalCalls,
  onOpenSession,
}: {
  sessions: SessionRow[];
  totalCalls: number;
  onOpenSession: (id: string) => void;
}) {
  // Single session → expand by default. Multi → all collapsed (cleaner first view).
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    setExpanded(sessions.length === 1 ? new Set([sessions[0].session_id]) : new Set());
  }, [sessions]);

  if (sessions.length === 0) {
    return <Empty heading="Sessions" body="No sessions touched this window." />;
  }

  function toggle(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
          Sessions · {sessions.length}
        </h3>
        {sessions.length > 1 && (
          <Badge variant="outline" className="border-chart-1/50 text-[10px] text-chart-1">
            multi-session
          </Badge>
        )}
      </div>
      <div className="space-y-2.5">
        {sessions.map((s) => (
          <SessionCard
            key={s.session_id}
            s={s}
            totalCalls={totalCalls}
            isOpen={expanded.has(s.session_id)}
            onToggle={() => toggle(s.session_id)}
            onOpenSession={() => onOpenSession(s.session_id)}
          />
        ))}
      </div>
    </div>
  );
}

function SessionCard({
  s,
  totalCalls,
  isOpen,
  onToggle,
  onOpenSession,
}: {
  s: SessionRow;
  totalCalls: number;
  isOpen: boolean;
  onToggle: () => void;
  onOpenSession: () => void;
}) {
  const pct = totalCalls > 0 ? (s.calls / totalCalls) * 100 : 0;
  return (
    <div className="overflow-hidden rounded-md border bg-card">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        className="flex w-full items-start gap-3 p-3 text-left transition-colors hover:bg-accent/40"
      >
        <ChevronDown
          className={cn(
            'mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform',
            isOpen && 'rotate-180',
          )}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium">
              {s.project ?? s.session_id.slice(0, 8)}
            </span>
            {s.model && (
              <Badge variant="outline" className="font-mono text-[10px]">
                {s.model.replace('claude-', '')}
              </Badge>
            )}
          </div>
          {/* Meta line — segments wrap atomically (each in
              whitespace-nowrap) so a wrap can only happen at a `·`
              separator. Without this, narrow card widths broke between
              "4.90" and "M tok" mid-number, which read as a layout bug. */}
          <div className="mt-1 num flex flex-wrap items-baseline gap-x-1.5 text-[11px] text-muted-foreground">
            <span className="whitespace-nowrap">
              {formatCount(s.calls)} call{s.calls === 1 ? '' : 's'}
            </span>
            {s.errors > 0 ? (
              <span className="whitespace-nowrap">
                · <ErrorBadge errors={s.errors} sessionId={s.session_id} prefix={null} />
              </span>
            ) : null}
            <span className="whitespace-nowrap">· {formatPercentRaw(pct)} of bucket</span>
            <span className="whitespace-nowrap">· {s.tools.length} tool{s.tools.length === 1 ? '' : 's'}</span>
            {s.total_tokens > 0 ? (
              <>
                <span className="whitespace-nowrap">· {formatTokens(s.total_tokens)} tok</span>
                <span className="whitespace-nowrap">· {formatCost(s.cost_usd)}</span>
              </>
            ) : null}
          </div>
          {/* Composition glimpse — when the card is collapsed we render
              the cheap token-share strip (data already on the row). When
              expanded, we lazy-fetch role-event composition via
              /api/sessions/{id}/composition and swap to the richer view.
              Lazy fetch keeps the slide open responsive when the bucket
              has many sessions; only one fires at a time per expand. */}
          <CompositionGlimpse session={s} expanded={isOpen} />
        </div>
      </button>

      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            className="overflow-hidden border-t bg-muted/20"
          >
            <div className="space-y-4 p-3">
              {/* Tools list — internal space-y-2 so per-tool rows breathe. */}
              {s.tools.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">
                  No tool calls recorded for this session in the bucket.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {s.tools.map((t) => {
                    const tpct = s.calls > 0 ? (t.calls / s.calls) * 100 : 0;
                    return (
                      <div
                        key={t.tool_name}
                        className="flex items-baseline justify-between gap-2 font-mono text-[11px]"
                      >
                        <span className="truncate text-foreground/90">{t.tool_name}</span>
                        <span className="num text-muted-foreground">
                          {formatCountUnit(t.calls, 'call')} · {formatPercentRaw(tpct)}
                          {t.errors > 0 && (
                            <span className="ml-1 text-destructive">·{t.errors}</span>
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Charts row — divider above is implicit via space-y-4 from parent. */}
              <SessionCharts s={s} />

              {/* Footer — same 16px gap above as everywhere else. */}
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-[10px] text-muted-foreground/70">
                  {s.session_id}
                </span>
                <button
                  type="button"
                  onClick={onOpenSession}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                >
                  Open session
                  <ArrowUpRight className="h-3 w-3" />
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Composition glimpse on the slide-card. When the card is collapsed
 *  we render the cheap token-share strip (input / cache_read /
 *  cache_create / output) since those numbers already live on the
 *  session row — zero extra fetches. When the user expands the card we
 *  lazy-fetch the role-event composition (user / assistant / thinking
 *  / tool_use / tool_result / system) and swap to that strip — the
 *  richer view, but only paid for on-demand. Only one card is
 *  typically expanded at a time, so the JSONL parse cost stays bounded. */
function CompositionGlimpse({ session, expanded }: { session: SessionRow; expanded: boolean }) {
  const composition = useSessionComposition(expanded ? session.session_id : null);

  // While expanded but composition is still loading, keep the token
  // strip visible so the card doesn't visibly empty out mid-expand.
  const showRoleStrip = expanded && composition.data && composition.data.total_events > 0;

  if (showRoleStrip) {
    return <RoleCompositionStrip className="mt-2" data={composition.data!} />;
  }
  if (session.total_tokens > 0) {
    return (
      <TokenCompositionStrip
        className="mt-2"
        input={session.input_tokens}
        output={session.output_tokens}
        cacheRead={session.cache_read_tokens}
        cacheCreate={session.cache_create_tokens}
      />
    );
  }
  return null;
}

/** Tool-mix donut + error-rate gauge for an expanded session in the bucket drill.
 *  Stays small so the expansion doesn't blow up the sheet height. */
function SessionCharts({ s }: { s: SessionRow }) {
  if (s.tools.length === 0) return null;

  // Top-5 tools as slices; lump the rest into "other".
  const sorted = [...s.tools].sort((a, b) => b.calls - a.calls);
  const top = sorted.slice(0, 5);
  const otherCalls = sorted.slice(5).reduce((sum, t) => sum + t.calls, 0);
  const sliceTip = (label: string, calls: number, errors: number) => (
    <div className="space-y-0.5 text-[11px]">
      <div className="font-medium">{label}</div>
      <div className="num text-muted-foreground">
        {formatCount(calls)} call{calls === 1 ? '' : 's'} · {formatPercentRaw((calls / s.calls) * 100)}
        {errors > 0 ? ` · ${errors} err` : ''}
      </div>
    </div>
  );
  const slices: DonutSlice[] = top.map((t, i) => ({
    label: t.tool_name,
    value: t.calls,
    colorClass: TOOL_SLICE_COLORS[i],
    tooltip: sliceTip(t.tool_name, t.calls, t.errors),
  }));
  if (otherCalls > 0) {
    const otherErrors = sorted.slice(5).reduce((sum, t) => sum + t.errors, 0);
    slices.push({
      label: 'other',
      value: otherCalls,
      colorClass: 'text-muted-foreground',
      tooltip: sliceTip(`other (${sorted.length - 5} tools)`, otherCalls, otherErrors),
    });
  }

  // Error rate as a fraction; gauge color escalates with severity.
  const errRate = s.calls > 0 ? s.errors / s.calls : 0;
  const errColor =
    errRate >= 0.10 ? 'text-destructive'
    : errRate >= 0.02 ? 'text-chart-1'
    : 'text-chart-2';

  return (
    // 2×2 grid: circles in row 1 (always same height), captions in row 2.
    // This keeps the two ring-shaped charts aligned even though the donut's
    // legend takes more vertical space than the gauge's caption.
    <div className="grid grid-cols-2 grid-rows-[auto_1fr] gap-x-3 gap-y-2 border-t border-border/60 pt-4">
      <div className="flex justify-center">
        <Donut
          slices={slices}
          size={92}
          centerLabel={formatCount(s.calls)}
          centerSub="tool mix"
          centerTooltip={
            <div className="space-y-0.5 text-[11px]">
              <div className="font-medium">Tool mix · {sorted.length} distinct</div>
              <div className="num text-muted-foreground">
                {formatCount(s.calls)} call{s.calls === 1 ? '' : 's'} this bucket
              </div>
            </div>
          }
        />
      </div>
      <div className="flex justify-center">
        <Gauge
          value={errRate}
          centerLabel={formatPercent(errRate)}
          centerSub="error rate"
          colorClass={errColor}
          size={92}
          tooltip={
            <div className="space-y-0.5 text-[11px]">
              <div className="font-medium">Error rate</div>
              <div className="num text-muted-foreground">
                {s.errors === 0
                  ? `0 errors in ${formatCount(s.calls)} calls`
                  : `${s.errors} error${s.errors === 1 ? '' : 's'} in ${formatCount(s.calls)} calls`}
              </div>
            </div>
          }
        />
      </div>

      <ul className="grid w-full grid-cols-1 content-start gap-0.5 text-[10px]">
        {slices.slice(0, 3).map((sl) => (
          <li key={sl.label} className="flex items-center gap-1">
            <span className={`h-1.5 w-1.5 rounded-sm ${sl.colorClass} bg-current`} />
            <span className="truncate font-mono">{sl.label}</span>
            <span className="num ml-auto text-muted-foreground">
              {formatPercentRaw((sl.value / s.calls) * 100)}
            </span>
          </li>
        ))}
        {slices.length > 3 && (
          <li className="text-[10px] text-muted-foreground">+ {slices.length - 3} more</li>
        )}
      </ul>

      <p className="text-[10px] text-muted-foreground text-center self-start">
        {s.errors === 0 ? 'no errors' : `${s.errors} of ${s.calls} calls`}
      </p>
    </div>
  );
}


function Empty({ heading, body }: { heading: string; body: string }) {
  return (
    <div>
      <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        {heading}
      </h3>
      <p className="text-xs text-muted-foreground">{body}</p>
    </div>
  );
}

function fmtTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}
