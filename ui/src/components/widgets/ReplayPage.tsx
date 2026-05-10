import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Bot, Brain, Check, ChevronLeft, ChevronRight, Cog, Loader2, Pause, Play, Terminal, User, X,
} from 'lucide-react';
import { useIsLive, useSessionReplay, useSessions } from '@/hooks/useApi';
import { SmartBack } from '@/components/shell/SmartBack';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';
import { LiveChip } from './LiveChip';
import {
  formatCost, formatTokens, formatCount, formatCountUnit,
  formatDuration, formatRelativeTime, shortCwd,
} from '@/lib/format';
import type { ReplayEvent, ReplayEventKind, SessionReplay } from '@/lib/api';

// Per-kind colour + icon. Each kind gets a distinct, visible swatch — the
// previous "muted-foreground at low alpha" for thinking + system rendered
// invisible against the muted-bg composition track. Now both have their
// own hues so all six categories read in the stacked bar and legend.
const KIND_META: Record<ReplayEventKind, { label: string; colorClass: string; bg: string; icon: typeof User }> = {
  user:        { label: 'user',        colorClass: 'text-chart-1', bg: 'bg-chart-1', icon: User      },
  assistant:   { label: 'assistant',   colorClass: 'text-chart-2', bg: 'bg-chart-2', icon: Bot       },
  thinking:    { label: 'thinking',    colorClass: 'text-chart-4', bg: 'bg-chart-4', icon: Brain     },
  tool_use:    { label: 'tool use',    colorClass: 'text-chart-5', bg: 'bg-chart-5', icon: Terminal  },
  tool_result: { label: 'tool result', colorClass: 'text-chart-3', bg: 'bg-chart-3', icon: Check     },
  system:      { label: 'system',      colorClass: 'text-foreground/70', bg: 'bg-slate-400 dark:bg-slate-500', icon: Cog },
};

const KINDS: ReplayEventKind[] = ['user', 'assistant', 'thinking', 'tool_use', 'tool_result', 'system'];

const MAX_EVENTS_OPTIONS = [3000, 5000, 10000, 20000] as const;
type MaxEventsOption = (typeof MAX_EVENTS_OPTIONS)[number];

export function ReplayPage({ id, initialEventId }: { id: string; initialEventId?: string }) {
  const navigate = useNavigate();
  // Replay payload is potentially large (~1.5KB per event after enrichment)
  // — a 20k-event session is ~30MB JSON. Default to 3k for performance;
  // expose a picker so the user can opt in to bigger windows when they
  // hit the truncation marker.
  const [maxEvents, setMaxEvents] = useState<MaxEventsOption>(3000);
  const { data, isLoading, isFetching } = useSessionReplay(id, maxEvents);
  const isLive = useIsLive(id);
  const [selectedIdx, setSelectedIdx] = useState(0);

  // Live-tail: when new events arrive on a live session AND the user is
  // already at the tail (or this is first paint), jump to the new last
  // event. The picker now keeps the LATEST max_events (not the first), so
  // pairing that with auto-advance gives a continuously-scrolling timeline
  // for in-flight sessions. Don't yank the user if they're inspecting an
  // earlier event — only follow when they're tailing. Skips when the page
  // was opened via deep-link (`?event=<id>`); the positionedRef effect
  // owns initial selection in that case.
  const selectedIdxRef = useRef(selectedIdx);
  useEffect(() => { selectedIdxRef.current = selectedIdx; }, [selectedIdx]);
  const prevEventCountRef = useRef(0);
  useEffect(() => {
    if (!data || !isLive) return;
    const newCount = data.events.length;
    const oldCount = prevEventCountRef.current;
    if (newCount === 0 || newCount === oldCount) {
      prevEventCountRef.current = newCount;
      return;
    }
    const userAtTail = oldCount === 0
      ? !initialEventId
      : selectedIdxRef.current >= oldCount - 1;
    if (userAtTail) setSelectedIdx(newCount - 1);
    prevEventCountRef.current = newCount;
  }, [data?.events.length, isLive, initialEventId]);
  // When the page is opened with `?event=<tool_use_id>` (from a Tool detail
  // recent-error row), jump the scrubber to that event the first time the
  // payload arrives. Prefer the matching tool_RESULT event — it carries the
  // is_error flag and the error_text in `content`, so the EventDetail card
  // shows the failure immediately. Fall back to the tool_use call (the
  // event that produced the params) when no matching result exists.
  // Idempotent — only fires once per id × initialEventId.
  const positionedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!data || !initialEventId) return;
    const key = `${id}::${initialEventId}`;
    if (positionedRef.current === key) return;
    const resultIdx = data.events.findIndex(
      (e) => e.kind === 'tool_result' && e.tool_use_id === initialEventId && e.is_error,
    );
    const idx = resultIdx >= 0
      ? resultIdx
      : data.events.findIndex((e) => e.tool_use_id === initialEventId);
    if (idx >= 0) setSelectedIdx(idx);
    positionedRef.current = key;
  }, [data, id, initialEventId]);
  // Synchronized hover state across the three replay cards. Composition bar
  // reads it (so percentages preview where the cursor is); fill chart writes
  // it on mousemove; event timeline reads it to highlight + writes it from
  // marker hover. `null` means "no hover — fall back to selectedIdx".
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [filter, setFilter] = useState<Set<ReplayEventKind>>(new Set(KINDS));

  // Auto-play state — steps through events at a fixed cadence.
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(8);  // events per second
  useEffect(() => {
    if (!playing || !data) return;
    const total = data.events.length;
    if (total === 0) return;
    const id = setInterval(() => {
      setSelectedIdx((cur) => {
        const next = cur + 1;
        if (next >= total) {
          setPlaying(false);
          return cur;
        }
        return next;
      });
    }, 1000 / speed);
    return () => clearInterval(id);
  }, [playing, speed, data]);

  // Keyboard navigation: ←/→ step, space play/pause.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!data) return;
      if (e.target instanceof HTMLInputElement) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setSelectedIdx((i) => Math.max(0, i - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setSelectedIdx((i) => Math.min(data.events.length - 1, i + 1));
      } else if (e.key === ' ') {
        e.preventDefault();
        setPlaying((p) => !p);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [data]);

  // SmartBack reads `?return=<key>` and routes back to the originating
  // page when the user drilled in via `useDrillNav` (Learned patterns,
  // tool-error rows, sessions list, …). The fallback fires only on a
  // direct deep-link with no history, in which case `/session/${id}` —
  // the structural parent — is the right destination.
  const backFallback = () => { navigate({ to: `/session/${id}` }); };

  // "Last seen" arrow — visual marker on the event timeline at the index
  // of the last event the user saw on their previous visit. Replaces the
  // earlier numeric counter, which was hard to interpret. The arrow is
  // a fixed reference point: events to the LEFT are ones the user has
  // already seen; events to the RIGHT are new since their last visit.
  //
  // Mechanics:
  //   - On mount, read the stored count from localStorage. lastSeenIdx
  //     is `stored - 1` (the index of the last event they saw). Stays
  //     frozen for the duration of this visit.
  //   - On unmount or visibility HIDDEN, write the current events.length
  //     to localStorage so the next visit's arrow lands on the right
  //     event (the last one this visit saw).
  //   - First-ever visit: lastSeenIdx is null; no arrow rendered.
  const SEEN_KEY = `mc:replay-seen:${id}`;
  const eventsLengthRef = useRef(0);
  useEffect(() => { if (data) eventsLengthRef.current = data.events.length; }, [data?.events.length]);

  const [lastSeenIdx] = useState<number | null>(() => {
    try {
      const v = localStorage.getItem(SEEN_KEY);
      if (v == null) return null;
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n > 0 ? n - 1 : null;
    } catch {
      return null;
    }
  });

  // Persist current count when the user leaves (unmount or tab hidden)
  // so the next visit's arrow shows where they were now.
  useEffect(() => {
    function persist() {
      try { localStorage.setItem(SEEN_KEY, String(eventsLengthRef.current)); } catch {}
    }
    function onVis() {
      if (document.visibilityState === 'hidden') persist();
    }
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      persist();
    };
  }, [SEEN_KEY]);

  if (isLoading || !data) return <Loading fallback={backFallback} />;

  const evt = data.events[selectedIdx];

  return (
    <ReplayBody
      data={data}
      selectedIdx={selectedIdx}
      onSelect={setSelectedIdx}
      hoverIdx={hoverIdx}
      onHover={setHoverIdx}
      filter={filter}
      lastSeenIdx={lastSeenIdx}
      onToggleFilter={(k) => {
        setFilter((cur) => {
          const next = new Set(cur);
          if (next.has(k)) next.delete(k);
          else next.add(k);
          return next;
        });
      }}
      playing={playing}
      onTogglePlay={() => setPlaying((p) => !p)}
      speed={speed}
      onSpeed={setSpeed}
      evt={evt}
      backFallback={backFallback}
      maxEvents={maxEvents}
      onMaxEventsChange={setMaxEvents}
      loading={isFetching}
    />
  );
}

function ReplayBody({
  data, selectedIdx, onSelect, hoverIdx, onHover, filter, onToggleFilter,
  playing, onTogglePlay, speed, onSpeed, evt, backFallback,
  maxEvents, onMaxEventsChange, loading, lastSeenIdx,
}: {
  data: SessionReplay;
  selectedIdx: number;
  onSelect: (idx: number) => void;
  hoverIdx: number | null;
  onHover: (idx: number | null) => void;
  filter: Set<ReplayEventKind>;
  onToggleFilter: (k: ReplayEventKind) => void;
  playing: boolean;
  onTogglePlay: () => void;
  speed: number;
  onSpeed: (n: number) => void;
  evt: ReplayEvent | undefined;
  backFallback: () => void;
  maxEvents: MaxEventsOption;
  onMaxEventsChange: (n: MaxEventsOption) => void;
  loading: boolean;
  lastSeenIdx: number | null;
}) {
  // Composition is precomputed once per session — O(N) build → O(1) reads.
  // This is THE hot path during play / scrub. Without this, every tick
  // triggered an O(N) re-walk of all events.
  const compositionTable = useMemo(() => buildCompositionTable(data.events), [data.events]);
  // Per-event insights for the marker tooltip (timing, payload, context
  // state, pattern signals). Built once; tooltip renders are O(1).
  const insights = useMemo(() => buildInsights(data), [data]);

  return (
    <div className="w-full min-w-0 space-y-6">
      <Header
        data={data}
        backFallback={backFallback}
        maxEvents={maxEvents}
        onMaxEventsChange={onMaxEventsChange}
        loading={loading}
      />
      <FillAndTimeline
        data={data}
        insights={insights}
        compositionTable={compositionTable}
        selectedIdx={selectedIdx}
        onSelect={onSelect}
        hoverIdx={hoverIdx}
        onHover={onHover}
        filter={filter}
        onToggleFilter={onToggleFilter}
        playing={playing}
        onTogglePlay={onTogglePlay}
        speed={speed}
        onSpeed={onSpeed}
        lastSeenIdx={lastSeenIdx}
      />
      {evt && <EventDetail evt={evt} index={selectedIdx} total={data.events.length} />}
    </div>
  );
}

// ─── Header ─────────────────────────────────────────────────────────────────

function Header({
  data, backFallback, maxEvents, onMaxEventsChange, loading,
}: {
  data: SessionReplay;
  backFallback: () => void;
  maxEvents: MaxEventsOption;
  onMaxEventsChange: (n: MaxEventsOption) => void;
  loading: boolean;
}) {
  const s = data.session;

  // Tokens since last reset — current "active context" size. We look for
  // the most recent compaction / reset event in the stream; if found,
  // count input tokens added since then. If no reset, fall back to the
  // latest context_fill sample (= cumulative through the session).
  const activeContext = useMemo(() => {
    if (data.context_fill.length === 0) return null;
    const latestFill = data.context_fill[data.context_fill.length - 1].tokens;
    let resetCount = 0;
    let lastResetIdx = -1;
    for (let i = 0; i < data.events.length; i++) {
      const e = data.events[i];
      if (e.kind === 'system' && (e.subtype === 'compact' || /compact|reset/i.test(e.content || ''))) {
        resetCount++;
        lastResetIdx = i;
      }
    }
    const peak = data.context_fill.reduce((m, x) => Math.max(m, x.tokens), 0);
    return { latestFill, peak, resetCount, lastResetIdx };
  }, [data.events, data.context_fill]);

  // Pull a window of recent sessions so we can find the one immediately
  // before this one — scoped to the SAME PROJECT so the cost delta is a
  // like-for-like comparison. Cross-project costs aren't comparable
  // (different workloads, different files, different model choices).
  // Limit 50; the runtime-query hook keeps it scoped to the active
  // runtime, so no Claude vs Codex bleed.
  const { data: recent } = useSessions('30d', 50);
  const priorSession = useMemo(() => {
    if (!recent?.items || !s.started_at) return null;
    const myStart = new Date(s.started_at).getTime();
    const before = recent.items
      .filter((r) => r.session_id !== s.session_id && r.started_at)
      .filter((r) => r.project === s.project)
      .filter((r) => new Date(r.started_at!).getTime() < myStart)
      .sort((a, b) => new Date(b.started_at!).getTime() - new Date(a.started_at!).getTime());
    return before[0] ?? null;
  }, [recent?.items, s.session_id, s.started_at, s.project]);
  const costDelta = priorSession ? s.cost_usd - priorSession.cost_usd : null;

  return (
    <div className="space-y-3">
      <SmartBack fallback={backFallback} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        {/* Left — title + id + secondary meta (model · events · duration · started) */}
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-base font-semibold">
              Replay · {s.project ?? shortCwd(s.cwd) ?? s.session_id.slice(0, 8)}
            </h1>
            {/* Pulsating chip — only renders while the session is in
                useLiveSessions().items. Doubles as the user-facing
                signal that the event timeline + chart + counters
                refetch every ~5 s. */}
            <LiveChip sessionId={s.session_id} />
          </div>
          <p className="num text-xs text-muted-foreground">
            {s.session_id}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            {s.model && (
              <Badge variant="outline" className="font-mono text-[10px]">
                {s.model.replace('claude-', '')}
              </Badge>
            )}
            <span className="num">
              {formatCountUnit(data.events.length, 'event')}
            </span>
            <span className="num">
              {formatDuration(s.duration_ms ?? 0)}
            </span>
            <span className="num">
              started {formatRelativeTime(s.started_at)}
            </span>
          </div>
        </div>

        {/* Right — primary stat cards. Tokens (cumulative billing) ·
            Since last reset (current active context) · Cost (with prior
            delta). Same StatBox chrome as the dashboard's other tiles. */}
        <div className="flex shrink-0 gap-2">
          <div className="flex min-w-[120px] flex-col gap-0.5 rounded-md border bg-muted/20 px-3 py-2">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Tokens
            </span>
            <span className="num text-lg font-semibold leading-tight">
              {formatTokens(s.total_tokens)}
            </span>
          </div>
          {activeContext && (
            <div
              className="flex min-w-[140px] flex-col gap-0.5 rounded-md border bg-muted/20 px-3 py-2"
              title={
                activeContext.resetCount > 0
                  ? `Current context after ${activeContext.resetCount} reset${activeContext.resetCount === 1 ? '' : 's'} · peak was ${formatTokens(activeContext.peak)}`
                  : `Current context · no resets in this session · peak ${formatTokens(activeContext.peak)}`
              }
            >
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                Since last reset
              </span>
              <span className="num text-lg font-semibold leading-tight">
                {formatTokens(activeContext.latestFill)}
              </span>
              <span className="num text-[10px] text-muted-foreground">
                {activeContext.resetCount > 0
                  ? `${activeContext.resetCount} reset${activeContext.resetCount === 1 ? '' : 's'} · ${activeContext.peak > 0 ? ((activeContext.latestFill / activeContext.peak) * 100).toFixed(0) : '—'}% of peak`
                  : `no resets · ${activeContext.peak > 0 ? ((activeContext.latestFill / activeContext.peak) * 100).toFixed(0) : '—'}% of peak`}
              </span>
            </div>
          )}
          <div className="flex min-w-[140px] flex-col gap-0.5 rounded-md border bg-muted/20 px-3 py-2">
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Cost
            </span>
            <span className="num text-lg font-semibold leading-tight">
              {formatCost(s.cost_usd)}
            </span>
            {costDelta != null && Math.abs(costDelta) > 0.005 && priorSession && (
              <span
                className={cn(
                  'num inline-flex items-center gap-1 text-[10px] font-medium',
                  costDelta > 0 ? 'text-rose-400' : 'text-emerald-400',
                )}
                title={`Prior session: ${formatCost(priorSession.cost_usd)}`}
              >
                {costDelta > 0
                  ? <ArrowUp className="h-2.5 w-2.5" />
                  : <ArrowDown className="h-2.5 w-2.5" />}
                {formatCost(Math.abs(costDelta))}
                <span className="text-muted-foreground/80">vs prior</span>
              </span>
            )}
          </div>
        </div>
      </div>
      {/* Three-track grid so the Show: picker stays anchored regardless of
          whether the cap badge or the trailing hint render. The earlier
          flex-wrap row shifted the picker left whenever truncation
          flipped — visually jarring on every max-events change. */}
      <div className="grid items-center gap-3 text-[11px] text-muted-foreground md:grid-cols-[auto_auto_1fr]">
        <span>
          Loaded <span className="num font-medium tabular-nums text-foreground">{formatCount(data.events.length)}</span> event{data.events.length === 1 ? '' : 's'}
          {' · '}
          cap <span
            className={cn(
              'num font-medium tabular-nums',
              data.truncated ? 'text-chart-5' : 'text-foreground/70',
            )}
          >
            {formatCount(maxEvents)}
          </span>
        </span>
        <div className="inline-flex items-center gap-2">
          <span>Show:</span>
          <div className="inline-flex overflow-hidden rounded-full border bg-card">
            {MAX_EVENTS_OPTIONS.map((opt) => {
              const active = opt === maxEvents;
              return (
                <button
                  key={opt}
                  type="button"
                  onClick={() => onMaxEventsChange(opt)}
                  disabled={loading || active}
                  className={cn(
                    'num px-2.5 py-0.5 text-[10.5px] font-medium tabular-nums transition',
                    active
                      ? 'bg-foreground text-background'
                      : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                    'disabled:cursor-not-allowed',
                  )}
                >
                  {opt >= 1000 ? `${opt / 1000}k` : opt}
                </button>
              );
            })}
          </div>
          {loading ? (
            <span className="num inline-flex items-center gap-1 text-[10.5px] text-chart-5">
              <Loader2 className="h-3 w-3 animate-spin" />
              loading…
            </span>
          ) : null}
        </div>
        <span className={cn(
          'text-[10.5px]',
          data.truncated ? 'text-chart-5' : 'text-transparent',
        )}>
          {data.truncated
            ? 'Bigger windows pay a bandwidth + memory cost — bump only if you need the rest.'
            : 'placeholder so the row reserves space and the picker never shifts.'}
        </span>
      </div>
    </div>
  );
}

// ─── Context-fill chart ─────────────────────────────────────────────────────

// Three synchronized replay cards (composition · fill · timeline).
// Layout choices:
//   1. Composition is its own card so the legend has room to breathe and
//      each kind reads as a first-class entity (icon + label + %).
//   2. Fill + timeline are stacked separate cards with a shared x-axis;
//      a vertical play scrubber + hover crosshair appear on both, driven
//      by the parent's `selectedIdx` and `hoverIdx`.
const CF_W = 1100;
const CF_H = 140;            // total viewBox height (no phase strip — moved below x-axis)
const CF_PAD_L = 56;         // left padding for y-axis labels
const CF_PAD_R = 56;         // right padding — wider to host the cost ($) axis
const CF_PAD_T = 18;
const CF_PAD_B = 28;

const KIND_HSL: Record<ReplayEventKind, string> = {
  user:        'hsl(var(--chart-1))',
  assistant:   'hsl(var(--chart-2))',
  thinking:    'hsl(var(--chart-4))',          // distinct hue (was invisible muted-foreground)
  tool_use:    'hsl(var(--chart-5))',
  tool_result: 'hsl(var(--chart-3))',
  system:      'hsl(220 13% 60%)',             // visible mid-slate in both themes
};

// Per-event insights — precomputed once per session in O(N) and indexed by
// event id for O(1) tooltip rendering. The tooltip surfaces structured
// forensic info (timing, payload, context state, pattern signals) so the
// user can read what this instant means without leaving the chart.
type MarkerInsight = {
  elapsedMs: number;                  // from session start
  prevGapMs: number | null;           // gap from previous event
  prevKind: ReplayEventKind | null;
  nthOfKind: number;                  // 1-based position among same-kind events
  totalOfKind: number;
  contextFill: number | null;         // input tokens at or just before this event
  contextFillPct: number | null;      // of session peak (0..1)
  sessionPct: number;                 // 0..100, position in event stream
  inLoop: boolean;                    // last ≥3 events same tool name
  loopRunLength: number;              // streak length
  isRetry: boolean;                   // previous failed tool_result for same tool
};

function buildInsights(data: SessionReplay): MarkerInsight[] {
  const events = data.events;
  if (events.length === 0) return [];
  const sessionStart = data.session.started_at
    ? new Date(data.session.started_at).getTime()
    : new Date(events[0].ts).getTime();

  // Sort fill samples by ts so we can sweep them in order.
  const fillSamples = [...data.context_fill]
    .map((s) => ({ tsMs: new Date(s.ts).getTime(), tokens: s.tokens }))
    .sort((a, b) => a.tsMs - b.tsMs);
  const peakFill = fillSamples.reduce((m, s) => Math.max(m, s.tokens), 0);

  const out: MarkerInsight[] = new Array(events.length);
  const kindCount: Record<ReplayEventKind, number> = {
    user: 0, assistant: 0, thinking: 0, tool_use: 0, tool_result: 0, system: 0,
  };
  let fillCursor = 0;
  let lastFill = 0;
  let runKind: ReplayEventKind | null = null;
  let runTool: string | null = null;
  let runLen = 0;

  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    const tsMs = new Date(e.ts).getTime();
    kindCount[e.kind]++;

    // Sweep fill samples up to this event's ts.
    while (fillCursor < fillSamples.length && fillSamples[fillCursor].tsMs <= tsMs) {
      lastFill = fillSamples[fillCursor].tokens;
      fillCursor++;
    }

    // Tight-loop run length — number of consecutive tool_uses of the same
    // tool ending at this event. Resets when kind/tool changes.
    if (e.kind === 'tool_use' && e.tool_name) {
      if (runKind === 'tool_use' && runTool === e.tool_name) {
        runLen++;
      } else {
        runKind = 'tool_use';
        runTool = e.tool_name;
        runLen = 1;
      }
    } else {
      runKind = e.kind;
      runTool = null;
      runLen = 0;
    }

    // Retry — previous event was a failed tool_result for THIS tool name.
    let isRetry = false;
    if (e.kind === 'tool_use' && e.tool_name && i >= 2) {
      const prevResult = events[i - 1];
      const prevUse = events[i - 2];
      if (
        prevResult.kind === 'tool_result' && prevResult.is_error &&
        prevUse.kind === 'tool_use' && prevUse.tool_name === e.tool_name
      ) {
        isRetry = true;
      }
    }

    const prev = i > 0 ? events[i - 1] : null;
    const prevTs = prev ? new Date(prev.ts).getTime() : null;

    out[i] = {
      elapsedMs: tsMs - sessionStart,
      prevGapMs: prevTs != null ? tsMs - prevTs : null,
      prevKind: prev ? prev.kind : null,
      nthOfKind: kindCount[e.kind],
      totalOfKind: data.counts[e.kind] ?? kindCount[e.kind],
      contextFill: lastFill > 0 ? lastFill : null,
      contextFillPct: lastFill > 0 && peakFill > 0 ? lastFill / peakFill : null,
      sessionPct: events.length > 1 ? (i / (events.length - 1)) * 100 : 100,
      inLoop: runLen >= 3,
      loopRunLength: runLen,
      isRetry,
    };
  }

  return out;
}

// Prefix-sum composition table. For each event index i, holds the cumulative
// `length`-share + count by kind for events [0..i]. Looked up in O(1) when
// the user scrubs or play advances — the previous O(N) re-scan was the
// dominant cost when sessions had thousands of events.
type CompositionRow = { kind: ReplayEventKind; share: number; raw: number; count: number };

function buildCompositionTable(events: ReplayEvent[]): CompositionRow[][] {
  // Weighted by event COUNT, not character length. Length-weighting was
  // burying thinking + system at <0.05% because the parser doesn't always
  // populate `length` for those kinds, while tool results carry kilobytes
  // of payload. Counting each event equally surfaces every category.
  const counts: Record<ReplayEventKind, number> = {
    user: 0, assistant: 0, thinking: 0, tool_use: 0, tool_result: 0, system: 0,
  };
  let total = 0;
  const out: CompositionRow[][] = new Array(events.length);
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    counts[e.kind] += 1;
    total += 1;
    out[i] = KINDS.map((k) => ({
      kind: k,
      share: total > 0 ? counts[k] / total : 0,
      raw: counts[k],
      count: counts[k],
    }));
  }
  return out;
}

// ─── Combined fill chart + event timeline ─────────────────────────────────
//
// Single card: shared title + description on the left, kind-legend chips +
// play controls on the right. Body has the area chart on top and the
// scrolling marker strip below, both aligned to the same plot-area width
// (CF_PAD_L .. CF_W − CF_PAD_R) so events line up with their fill points.
// Scroll arrows flank the marker strip; clicking them pages the strip
// horizontally without disturbing the chart.

function FillAndTimeline({
  data, insights, compositionTable, selectedIdx, onSelect, hoverIdx, onHover, filter, onToggleFilter,
  playing, onTogglePlay, speed, onSpeed, lastSeenIdx,
}: {
  data: SessionReplay;
  insights: MarkerInsight[];
  compositionTable: CompositionRow[][];
  selectedIdx: number;
  onSelect: (idx: number) => void;
  hoverIdx: number | null;
  onHover: (idx: number | null) => void;
  filter: Set<ReplayEventKind>;
  onToggleFilter: (k: ReplayEventKind) => void;
  playing: boolean;
  onTogglePlay: () => void;
  speed: number;
  onSpeed: (n: number) => void;
  lastSeenIdx: number | null;
}) {
  const events = data.events;
  const scrollRef = useRef<HTMLDivElement>(null);

  // Keep selected event in view as it advances during play / scrub.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const target = el.querySelector<HTMLElement>(`[data-idx="${selectedIdx}"]`);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }, [selectedIdx]);

  const padLeftPct = (CF_PAD_L / CF_W) * 100;
  const padRightPct = (CF_PAD_R / CF_W) * 100;

  function pageScroll(dir: -1 | 1) {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: 'smooth' });
  }

  // Track whether the "you are here" arrow (the down arrow above the
  // last-seen marker) is in the visible part of the scroll strip. When
  // it scrolls offscreen — typical on long timelines, e.g., user lands
  // at event 0 but their last visit ended at event 3000 — we replace
  // the down arrow with a directional pill at the relevant edge so the
  // affordance never disappears. Click jumps the strip to the latest
  // event; once the marker re-enters view, the down arrow takes back
  // over and the pill vanishes.
  const [markerHidden, setMarkerHidden] = useState<'left' | 'right' | null>(null);
  useEffect(() => {
    if (lastSeenIdx == null) { setMarkerHidden(null); return; }
    const el = scrollRef.current;
    if (!el) return;
    function check() {
      const target = el!.querySelector<HTMLElement>(`[data-idx="${lastSeenIdx}"]`);
      if (!target) { setMarkerHidden(null); return; }
      const cr = el!.getBoundingClientRect();
      const mr = target.getBoundingClientRect();
      if (mr.right < cr.left) setMarkerHidden('left');
      else if (mr.left > cr.right) setMarkerHidden('right');
      else setMarkerHidden(null);
    }
    check();
    el.addEventListener('scroll', check, { passive: true });
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', check);
      ro.disconnect();
    };
  }, [lastSeenIdx, events.length]);

  function jumpToLatest() {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ left: el.scrollWidth, behavior: 'smooth' });
  }

  // Per-kind cumulative tokens + share at the current focus event. Updates
  // as the user hovers or scrubs; rendered as a sub-line under each kind
  // chip in the legend so the live numbers stay anchored to the kind they
  // belong to (the previous floating panel flickered as it tracked the
  // cursor). Compute lookup by event ts → fill sample.
  const focusIdx = hoverIdx ?? selectedIdx;
  const kindValuesAtFocus = useMemo(() => {
    const out: Partial<Record<ReplayEventKind, { tokens: number; share: number }>> = {};
    if (events.length === 0 || data.context_fill.length === 0) return out;
    const tsToIdx = new Map<string, number>();
    events.forEach((e, i) => { tsToIdx.set(e.ts, i); });
    const samples = data.context_fill
      .map((s) => ({ idx: tsToIdx.get(s.ts) ?? -1, tokens: s.tokens }))
      .filter((s) => s.idx >= 0)
      .sort((a, b) => a.idx - b.idx);
    let sampleIdx = -1;
    for (let i = samples.length - 1; i >= 0; i--) {
      if (samples[i].idx <= focusIdx) { sampleIdx = i; break; }
    }
    if (sampleIdx < 0) return out;
    const sample = samples[sampleIdx];
    const comp = compositionTable[sample.idx];
    if (!comp) return out;
    for (const k of KINDS) {
      const share = comp.find((c) => c.kind === k)?.share ?? 0;
      out[k] = { tokens: sample.tokens * share, share };
    }
    return out;
  }, [events, data.context_fill, compositionTable, focusIdx]);

  // Burn rate + cumulative cost — each precomputed once.
  const burnRate = useMemo(() => buildBurnRate(events, data.context_fill), [events, data.context_fill]);
  const totalCost = data.session.cost_usd ?? 0;
  const costPoints = useMemo(
    () => buildCumulativeCost(events, data.context_fill, totalCost),
    [events, data.context_fill, totalCost],
  );
  // Peak fill across the session and live fill at the focus event — feed
  // the right-end peak/cost chip pair on the legend row.
  const peakTokens = useMemo(
    () => data.context_fill.reduce((m, s) => Math.max(m, s.tokens), 0),
    [data.context_fill],
  );
  const currentFill = useMemo(() => {
    let total = 0;
    for (const k of KINDS) total += kindValuesAtFocus[k]?.tokens ?? 0;
    return total;
  }, [kindValuesAtFocus]);

  // Toggleable overlays — burn rate background and cost line. Both
  // default-on; clicking the relevant chip in the legend hides them.
  const [burnRateVisible, setBurnRateVisible] = useState(true);
  const [costVisible, setCostVisible] = useState(true);

  return (
    <Card>
      <CardHeader className="space-y-3 pb-3">
        {/* Top row: title + kind legend + play controls */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="text-sm">Context fill &amp; event timeline</CardTitle>
            <CardDescription className="text-xs">
              Input-token fill across {formatCountUnit(events.length, 'event')} ·
              {' '}aligned timeline below ·
              {' '}<span className="text-foreground/70">←/→</span> to step ·
              {' '}<span className="text-foreground/70">space</span> to play
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onSelect(Math.max(0, selectedIdx - 1))}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border bg-card transition-colors hover:bg-accent/40"
              aria-label="Previous event"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onTogglePlay}
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[11px] font-medium transition-colors',
                playing
                  ? 'border-chart-2/60 bg-chart-2/10 text-chart-2'
                  : 'bg-card hover:bg-accent/40',
              )}
            >
              {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
              {playing ? 'pause' : 'play'}
            </button>
            <button
              type="button"
              onClick={() => onSelect(Math.min(events.length - 1, selectedIdx + 1))}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border bg-card transition-colors hover:bg-accent/40"
              aria-label="Next event"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <select
              value={speed}
              onChange={(e) => onSpeed(Number(e.target.value))}
              className="num h-7 rounded-md border bg-card px-2 text-[11px]"
              aria-label="Playback speed"
            >
              {[2, 4, 8, 16, 32, 64].map((s) => (
                <option key={s} value={s}>{s}× / sec</option>
              ))}
            </select>
          </div>
        </div>

        {/* Kind legend — chips drive filter toggles; below each chip a
            live sub-line shows that kind's cumulative tokens + share at
            the current focus event. The values reuse the same num /
            muted-foreground style as the chip count. */}
        <div className="flex flex-wrap gap-x-3 gap-y-2">
          {KINDS.map((k) => {
            const active = filter.has(k);
            const count = data.counts[k] ?? 0;
            const meta = KIND_META[k];
            const Icon = meta.icon;
            const v = kindValuesAtFocus[k];
            return (
              <div key={k} className="flex flex-col items-stretch gap-0.5">
                <button
                  type="button"
                  onClick={() => onToggleFilter(k)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] transition-colors',
                    active
                      ? 'border-foreground/20 bg-card hover:bg-accent/40'
                      : 'border-dashed opacity-50 hover:opacity-100',
                  )}
                  aria-pressed={active}
                  title={`Click to ${active ? 'hide' : 'show'} ${meta.label} markers`}
                >
                  <span className="h-2 w-2 rounded-sm" style={{ background: KIND_HSL[k] }} />
                  <Icon className={cn('h-3 w-3', meta.colorClass)} />
                  <span className="capitalize">{meta.label}</span>
                  <span className="num text-muted-foreground">{formatCount(count)}</span>
                </button>
                {/* Live sub-line — width is bounded by the chip above
                    (column shares it via items-stretch) and font size is
                    set so the longest value still fits, so the line keeps
                    a constant footprint. We always render content (even
                    "0 · 0.0%") so the column never collapses, eliminating
                    the layout-shift flicker when values come and go. */}
                <div className={cn(
                  'num w-full pl-2.5 text-[9px] tabular-nums text-muted-foreground transition-opacity',
                  v ? 'opacity-100' : 'opacity-40',
                )}>
                  <span className="text-foreground">
                    {formatTokens(v?.tokens ?? 0)}
                  </span>
                  {' · '}
                  {((v?.share ?? 0) * 100).toFixed(1)}%
                </div>
              </div>
            );
          })}

          {/* Right-end summary chips — peak tokens (session-wide max
              context fill) + cost (cumulative $). Both share the same
              chip+sub-line treatment as the kind chips so the row reads
              as a single horizontal scale. */}
          <div className="ml-auto flex items-start gap-2">
            {peakTokens > 0 && (
              <div className="flex flex-col items-stretch gap-0.5">
                <button
                  type="button"
                  onClick={() => setBurnRateVisible((v) => !v)}
                  aria-pressed={burnRateVisible}
                  title="Burn rate: tokens added to context per event-bucket. Tall bars mean the window grew quickly there. Click to toggle the background overlay."
                  className={cn(
                    'num inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] transition-colors',
                    burnRateVisible
                      ? 'border-foreground/20 bg-card hover:bg-accent/40'
                      : 'border-dashed opacity-50 hover:opacity-100',
                  )}
                >
                  <span className="text-muted-foreground capitalize">burn rate · peak</span>
                  <span className="font-medium">{formatTokens(peakTokens)}</span>
                </button>
                <div className="num pl-2.5 text-[9px] tabular-nums text-muted-foreground">
                  <span className="text-foreground">{formatTokens(currentFill)}</span>
                  {' · '}
                  {peakTokens > 0 ? ((currentFill / peakTokens) * 100).toFixed(1) : '0.0'}%
                </div>
              </div>
            )}
            {totalCost > 0 ? (() => {
              let costAtFocus = 0;
              for (let i = costPoints.length - 1; i >= 0; i--) {
                if (costPoints[i].eventIdx <= focusIdx) {
                  costAtFocus = costPoints[i].cost;
                  break;
                }
              }
              return (
                <div className="flex flex-col items-stretch gap-0.5">
                  <button
                    type="button"
                    onClick={() => setCostVisible((v) => !v)}
                    aria-pressed={costVisible}
                    title={`Click to ${costVisible ? 'hide' : 'show'} cost line`}
                    className={cn(
                      'num inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] transition-colors',
                      costVisible
                        ? 'border-chart-3/40 bg-chart-3/10 text-chart-3 hover:bg-chart-3/15'
                        : 'border-dashed text-chart-3/60 opacity-50 hover:opacity-100',
                    )}
                  >
                    <span className="h-2 w-2 rounded-sm bg-chart-3" />
                    <span className="capitalize">cost</span>
                    <span className="font-medium">{formatCost(totalCost)}</span>
                  </button>
                  <div className={cn(
                    'num pl-2.5 text-[9px] tabular-nums text-muted-foreground transition-opacity',
                    costVisible ? 'opacity-100' : 'opacity-40',
                  )}>
                    <span className="text-foreground">{formatCost(costAtFocus)}</span>
                    {' · '}
                    {totalCost > 0 ? ((costAtFocus / totalCost) * 100).toFixed(1) : '0.0'}%
                  </div>
                </div>
              );
            })() : (
              /* No cost data — render a greyed placeholder chip so the
                 layout stays consistent across runtimes that price out
                 to zero (e.g. codex models the rate-card doesn't cover). */
              <div className="flex flex-col items-stretch gap-0.5">
                <span
                  className="num inline-flex items-center gap-1.5 rounded-md border border-dashed bg-muted/20 px-2 py-1 text-[10px] text-muted-foreground opacity-60"
                  title="This session has no cost data — the runtime's pricing table doesn't cover the model used, or the session is too short to round to a cent."
                >
                  <span className="h-2 w-2 rounded-sm bg-muted-foreground/50" />
                  <span className="capitalize">cost</span>
                  <span className="font-medium">no data</span>
                </span>
                <div className="num pl-2.5 text-[9px] tabular-nums text-muted-foreground opacity-40">
                  —
                </div>
              </div>
            )}
          </div>
        </div>

      </CardHeader>

      <CardContent className="space-y-3">
        <FillChart
          data={data}
          compositionTable={compositionTable}
          filter={filter}
          burnRate={burnRate}
          burnRateVisible={burnRateVisible}
          costPoints={costPoints}
          totalCost={totalCost}
          costVisible={costVisible}
          selectedIdx={selectedIdx}
          onSelect={onSelect}
          hoverIdx={hoverIdx}
          onHover={onHover}
        />

        {/* Strip wrapper has the exact horizontal padding of the chart's
            plot area, so the strip box itself is the same width as the
            chart's x-axis. The arrows then float at the edges of this
            narrower box (half on, half off), overlaying the leftmost
            and rightmost visible markers. */}
        <div
          style={{
            paddingLeft: `${padLeftPct}%`,
            paddingRight: `${padRightPct}%`,
          }}
        >
          <div className="relative">
            <button
              type="button"
              onClick={() => pageScroll(-1)}
              className="absolute top-1/2 z-20 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-border/60 bg-card/70 text-foreground/80 backdrop-blur transition-colors hover:bg-card hover:text-foreground"
              aria-label="Scroll timeline left"
              style={{ left: '-29px' }}
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => pageScroll(1)}
              className="absolute top-1/2 z-20 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-border/60 bg-card/70 text-foreground/80 backdrop-blur transition-colors hover:bg-card hover:text-foreground"
              aria-label="Scroll timeline right"
              style={{ right: '-29px' }}
            >
              <ChevronRight className="h-4 w-4" />
            </button>

            <div
              ref={scrollRef}
              className="overflow-x-auto overflow-y-visible"
              onMouseLeave={() => onHover(null)}
            >
              <div className="flex gap-px pt-4 pb-1">
                {events.map((e, i) => (
                  <EventMarker
                    key={i}
                    evt={e}
                    idx={i}
                    total={events.length}
                    insight={insights[i]}
                    selected={i === selectedIdx}
                    hovered={i === hoverIdx}
                    dimmed={!filter.has(e.kind)}
                    lastSeen={lastSeenIdx != null && i === lastSeenIdx}
                    onSelect={onSelect}
                    onHover={onHover}
                  />
                ))}
              </div>
            </div>

            {markerHidden && (
              <button
                type="button"
                onClick={jumpToLatest}
                className={cn(
                  'absolute top-0 z-30 inline-flex h-5 items-center gap-1 rounded-full',
                  'border border-chart-2/50 bg-chart-2/15 px-2 text-[10px] font-medium text-chart-2',
                  'backdrop-blur transition-colors hover:bg-chart-2/25 hover:text-foreground',
                )}
                style={markerHidden === 'left' ? { left: 4 } : { right: 4 }}
                aria-label="Jump to latest event"
                title="Last-seen marker is offscreen — click to jump to latest"
              >
                {markerHidden === 'left'
                  ? <ArrowLeft className="h-3 w-3" aria-hidden />
                  : <ArrowRight className="h-3 w-3" aria-hidden />}
                <span>latest</span>
              </button>
            )}
          </div>

          <div className="flex items-baseline justify-between gap-2 pt-2 text-[11px] text-muted-foreground">
            <span className="num">
              event {selectedIdx + 1} / {formatCount(events.length)}
            </span>
            <span className="num">
              {events[selectedIdx] ? new Date(events[selectedIdx].ts).toLocaleString() : ''}
            </span>
            <span className="num">
              {Math.round(((selectedIdx + 1) / events.length) * 100)}%
            </span>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function FillChart({
  data, compositionTable, filter, burnRate, burnRateVisible, costPoints, totalCost, costVisible,
  selectedIdx, onSelect, hoverIdx, onHover,
}: {
  data: SessionReplay;
  compositionTable: CompositionRow[][];
  filter: Set<ReplayEventKind>;
  burnRate: BurnBucket[];
  burnRateVisible: boolean;
  costPoints: CostPoint[];
  totalCost: number;
  costVisible: boolean;
  selectedIdx: number;
  onSelect: (idx: number) => void;
  hoverIdx: number | null;
  onHover: (idx: number | null) => void;
}) {
  const svgRef = useRef<SVGSVGElement>(null);

  const built = useMemo(() => {
    const events = data.events;
    type Pt = { x: number; y: number; idx: number; tokens: number };
    type Band = { kind: ReplayEventKind; areaPath: string };
    const innerW = CF_W - CF_PAD_L - CF_PAD_R;
    if (events.length === 0) {
      return {
        points: [] as Pt[],
        bands: [] as Band[],
        maxTokens: 1,
        xAt: (_: number) => CF_PAD_L,
        yAt: (_: number) => CF_PAD_T,
        idxFromX: (_: number) => 0,
        sampleAt: (_: number) => -1,
        stackTopsBySample: [] as number[][],
        kindOrder: [] as ReplayEventKind[],
        samples: [] as { idx: number; tokens: number }[],
      };
    }
    const xPerIdx = innerW / Math.max(events.length - 1, 1);
    const xAt = (i: number) => CF_PAD_L + i * xPerIdx;
    const idxFromX = (x: number) => {
      const i = Math.round((x - CF_PAD_L) / xPerIdx);
      return Math.max(0, Math.min(events.length - 1, i));
    };

    const tsToIdx = new Map<string, number>();
    events.forEach((e, i) => { tsToIdx.set(e.ts, i); });
    const realSamples = data.context_fill
      .map((s) => ({ idx: tsToIdx.get(s.ts) ?? -1, tokens: s.tokens }))
      .filter((s) => s.idx >= 0)
      .sort((a, b) => a.idx - b.idx);
    // Pad both ends so the area + stacked bands span the full timeline.
    // - Leading zero-fill sample at event idx 0 — codex (and many other
    //   sessions) have a long preamble of user/system/thinking events
    //   before the first assistant turn (which is when fill samples are
    //   recorded). Without this prepend, the chart starts mid-x.
    // - Trailing flat sample at the last event — there are usually
    //   tool_uses / tool_results AFTER the last assistant turn that
    //   carry no fill sample. Without this append, the area cliff-drops
    //   to baseline at the last sample's x.
    const samples = realSamples.length > 0
      ? [
          ...(realSamples[0].idx > 0 ? [{ idx: 0, tokens: 0 }] : []),
          ...realSamples,
          ...(realSamples[realSamples.length - 1].idx < events.length - 1
            ? [{ idx: events.length - 1, tokens: realSamples[realSamples.length - 1].tokens }]
            : []),
        ]
      : realSamples;
    const maxTokens = Math.max(...samples.map((s) => s.tokens), 1);
    const yAt = (tok: number) =>
      CF_PAD_T + (1 - tok / maxTokens) * (CF_H - CF_PAD_T - CF_PAD_B);
    const points = samples.map((s) => ({ x: xAt(s.idx), y: yAt(s.tokens), idx: s.idx, tokens: s.tokens }));

    // Order kinds by first appearance in the event stream — matches the
    // composition card and the scrubber dot legend.
    const seen = new Set<ReplayEventKind>();
    const allOrder: ReplayEventKind[] = [];
    for (const e of events) {
      if (!seen.has(e.kind)) {
        seen.add(e.kind);
        allOrder.push(e.kind);
      }
    }
    for (const k of KINDS) if (!seen.has(k)) allOrder.push(k);

    // Filter — when a kind is hidden via the legend, skip its band. The
    // top fill outline still represents the true total; visible bands sum
    // to total × (sum of visible shares).
    const kindOrder = allOrder.filter((k) => filter.has(k));

    // Per-sample stacked Y values for the visible kinds only.
    const stackTopsBySample: number[][] = samples.map((s) => {
      const comp = compositionTable[s.idx];
      const tops: number[] = [];
      let acc = 0;
      for (const k of kindOrder) {
        const share = comp ? (comp.find((c) => c.kind === k)?.share ?? 0) : 0;
        acc += s.tokens * share;
        tops.push(acc);
      }
      return tops;
    });

    function buildBandPath(kindIndex: number): string {
      const top = samples.map((s, si) => ({
        x: xAt(s.idx),
        y: yAt(stackTopsBySample[si][kindIndex]),
      }));
      const bottom = samples.map((s, si) => ({
        x: xAt(s.idx),
        y: yAt(kindIndex === 0 ? 0 : stackTopsBySample[si][kindIndex - 1]),
      }));
      return (
        `M${bottom[0].x.toFixed(1)},${bottom[0].y.toFixed(1)} ` +
        top.map((p) => `L${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ') + ' ' +
        [...bottom].reverse().map((p) => `L${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ') + ' Z'
      );
    }

    const bands: Band[] = kindOrder.map((k, i) => ({ kind: k, areaPath: buildBandPath(i) }));

    // Map an event index → nearest sample index in `samples` (latest <= idx).
    function sampleAt(eventIdx: number): number {
      let lo = 0, hi = samples.length - 1, ans = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (samples[mid].idx <= eventIdx) {
          ans = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return ans;
    }

    return { points, bands, maxTokens, xAt, yAt, idxFromX, sampleAt, stackTopsBySample, kindOrder, samples };
  }, [data, compositionTable, filter]);

  const focusIdx = hoverIdx ?? selectedIdx;

  // Per-kind scrubber dots — track `focusIdx` (hover ?? selected) so they
  // follow the cursor as it moves over the chart and snap to the dotted
  // scrubber when not hovering. Each dot sits at the top of its band,
  // coloured to match. The companion callout panel renders the full
  // breakdown at this point.
  const scrubDots = useMemo(() => {
    if (built.samples.length === 0) return [] as Array<{
      kind: ReplayEventKind; tokens: number; share: number; xPct: number; yPct: number;
    }>;
    const sampleIdx = built.sampleAt(focusIdx);
    if (sampleIdx < 0) return [];
    const tops = built.stackTopsBySample[sampleIdx];
    if (!tops || tops.length === 0) return [];
    const totalTokens = built.samples[sampleIdx].tokens;
    const xPct = (built.xAt(built.samples[sampleIdx].idx) / CF_W) * 100;
    return built.kindOrder.map((k, i) => {
      const tokens = tops[i] - (i > 0 ? tops[i - 1] : 0);
      const share = totalTokens > 0 ? tokens / totalTokens : 0;
      const yPct = (built.yAt(tops[i]) / CF_H) * 100;
      return { kind: k, tokens, share, xPct, yPct };
    });
  }, [built, focusIdx]);


  function svgXFromEvent(e: React.MouseEvent<SVGSVGElement>): number | null {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    const ratio = CF_W / rect.width;
    const vbX = (e.clientX - rect.left) * ratio;
    if (vbX < CF_PAD_L || vbX > CF_W - CF_PAD_R) return null;
    return vbX;
  }

  return built.points.length === 0 ? (
    <p className="text-xs text-muted-foreground">No assistant turns to plot yet.</p>
  ) : (
    <div className="relative h-56">
      {/* Y-axis labels rendered as HTML so they don't stretch with the SVG.
          The SVG uses preserveAspectRatio="none" to fill width × height,
          which warps any text rendered inside it. Positioning ticks here
          via top: % keeps them at natural typographic proportions while
          still aligning to the chart's grid lines. */}
      <div
        className="pointer-events-none absolute z-10 select-none"
        style={{
          top: `${(CF_PAD_T / CF_H) * 100}%`,
          bottom: `${(CF_PAD_B / CF_H) * 100}%`,
          left: 0,
          width: `${(CF_PAD_L / CF_W) * 100}%`,
        }}
      >
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <div
            key={f}
            className="num absolute -translate-y-1/2 whitespace-nowrap pr-1.5 text-right text-[10px] text-muted-foreground"
            style={{ top: `${(1 - f) * 100}%`, right: 0 }}
          >
            {formatTokens(built.maxTokens * f)}
          </div>
        ))}
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${CF_W} ${CF_H}`}
        className="h-full w-full"
        style={{ cursor: 'crosshair' }}
        preserveAspectRatio="none"
        role="img"
        aria-label="Context-window fill across turns"
        onMouseMove={(e) => {
          const x = svgXFromEvent(e);
          const next = x == null ? null : built.idxFromX(x);
          if (next !== hoverIdx) onHover(next);
        }}
        onMouseLeave={() => { if (hoverIdx !== null) onHover(null); }}
        onClick={(e) => {
          const x = svgXFromEvent(e);
          if (x != null) onSelect(built.idxFromX(x));
        }}
      >
        {/* Burn-rate background bars — solid vertical bars per bucket
            behind the stacked area. Opacity bumped from 0.06 → 0.18 so
            the pattern reads at a glance without overwhelming the
            stacked area painted on top. Toggleable via the peak chip. */}
        {burnRateVisible && (() => {
          if (burnRate.length === 0) return null;
          const maxBurn = Math.max(...burnRate.map((b) => b.tokens), 1);
          const chartTop = CF_PAD_T;
          const chartBottom = CF_H - CF_PAD_B;
          const chartH = chartBottom - chartTop;
          return burnRate.map((b, i) => {
            if (b.tokens <= 0) return null;
            const x1 = built.xAt(b.startIdx);
            const x2 = built.xAt(b.endIdx) + 1;
            const h = (b.tokens / maxBurn) * chartH;
            return (
              <rect
                key={i}
                x={x1}
                y={chartBottom - h}
                width={Math.max(1, x2 - x1)}
                height={h}
                fill="hsl(var(--foreground))"
                opacity={0.18}
              />
            );
          });
        })()}

        {/* Y-axis grid lines only — labels live in the HTML overlay above.
            vectorEffect prevents stroke from being stretched by the SVG's
            none-aspect-ratio scaling. */}
        {[0, 0.25, 0.5, 0.75, 1].map((f) => {
          const y = CF_PAD_T + (1 - f) * (CF_H - CF_PAD_T - CF_PAD_B);
          return (
            <line
              key={f}
              x1={CF_PAD_L} x2={CF_W - CF_PAD_R} y1={y} y2={y}
              stroke="hsl(var(--border))" strokeWidth={1} strokeDasharray="2 4"
              opacity={0.35}
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
        {/* Stacked area — one band per kind, in first-appearance order. */}
        {built.bands.map((b) => (
          <path
            key={b.kind}
            d={b.areaPath}
            fill={KIND_HSL[b.kind]}
            fillOpacity={0.55}
          />
        ))}
        {/* Top outline — overall fill curve, on top of all bands */}
        <path
          d={
            `M${built.points[0].x.toFixed(1)},${built.points[0].y.toFixed(1)} ` +
            built.points.slice(1).map((p) => `L${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
          }
          stroke="hsl(var(--foreground))"
          strokeWidth={1.5}
          fill="none"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />

        {/* Cumulative cost line — plotted on the right y-axis. Chart's
            chart-3 token (orange) so it reads as a separate metric.
            Hidden when the cost chip is toggled off. */}
        {costVisible && costPoints.length > 1 && totalCost > 0 && (() => {
          const chartTop = CF_PAD_T;
          const chartBottom = CF_H - CF_PAD_B;
          const chartH = chartBottom - chartTop;
          const yAtCost = (c: number) => chartBottom - (c / totalCost) * chartH;
          const d = costPoints.map((p, i) => {
            const x = built.xAt(p.eventIdx).toFixed(1);
            const y = yAtCost(p.cost).toFixed(1);
            return `${i === 0 ? 'M' : 'L'}${x},${y}`;
          }).join(' ');
          return (
            <path
              d={d}
              stroke="hsl(var(--chart-3))"
              strokeWidth={1.5}
              fill="none"
              strokeLinecap="round"
              strokeDasharray="4 3"
              vectorEffect="non-scaling-stroke"
            />
          );
        })()}

        {/* Hover crosshair */}
        {hoverIdx != null && (
          <line
            x1={built.xAt(hoverIdx)} x2={built.xAt(hoverIdx)}
            y1={CF_PAD_T} y2={CF_H - CF_PAD_B}
            stroke="hsl(var(--foreground))" strokeWidth={1} opacity={0.45}
            vectorEffect="non-scaling-stroke"
          />
        )}
        {/* Selected scrubber */}
        <line
          x1={built.xAt(selectedIdx)} x2={built.xAt(selectedIdx)}
          y1={CF_PAD_T} y2={CF_H - CF_PAD_B}
          stroke="hsl(var(--foreground))" strokeWidth={1.25} strokeDasharray="3 3" opacity={0.85}
          vectorEffect="non-scaling-stroke"
        />
      </svg>

      {/* Right y-axis labels — cumulative cost in $. Same HTML-overlay
          treatment as the left axis so the text doesn't stretch.
          Hidden when the cost chip is toggled off. */}
      {costVisible && totalCost > 0 && (
        <div
          className="pointer-events-none absolute z-10 select-none"
          style={{
            top: `${(CF_PAD_T / CF_H) * 100}%`,
            bottom: `${(CF_PAD_B / CF_H) * 100}%`,
            right: 0,
            width: `${(CF_PAD_R / CF_W) * 100}%`,
          }}
        >
          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <div
              key={f}
              className="num absolute -translate-y-1/2 whitespace-nowrap pl-1.5 text-left text-[10px] text-muted-foreground"
              style={{ top: `${(1 - f) * 100}%`, left: 0 }}
            >
              {formatCost(totalCost * f)}
            </div>
          ))}
        </div>
      )}
      {/* Per-kind scrubber dots — one at the top of each visible band at
          the focus event's x. Colour matches the band; the breakdown
          callout next to the line shows the values. The wrapper is
          pointer-events-none so mouse events still reach the SVG
          underneath. */}
      <div className="pointer-events-none absolute inset-0">
        {scrubDots.map((d) => (
          <span
            key={d.kind}
            className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full ring-1 ring-background"
            style={{
              left: `${d.xPct}%`,
              top: `${d.yPct}%`,
              width: 4.5,
              height: 4.5,
              background: KIND_HSL[d.kind],
            }}
            aria-hidden
          />
        ))}
      </div>

    </div>
  );
}


// Memoized — without this, every scrub re-renders all N markers (and N can
// be 2k+). React.memo + stable callbacks (parent uses useCallback for
// onSelect/onHover passed in) means only the few markers whose
// `selected`/`hovered`/`dimmed` props change actually re-render.
const EventMarker = memo(_EventMarker);
function _EventMarker({
  evt, idx, selected, hovered, dimmed, lastSeen, onSelect, onHover,
}: {
  evt: ReplayEvent;
  idx: number;
  total: number;
  insight: MarkerInsight;
  selected: boolean;
  hovered: boolean;
  dimmed: boolean;
  lastSeen?: boolean;
  onSelect: (idx: number) => void;
  onHover: (idx: number | null) => void;
}) {
  const meta = KIND_META[evt.kind];
  const isError = evt.kind === 'tool_result' ? evt.is_error : !!evt.error;

  // Tooltip removed — the pinned breakdown panel on the chart and the
  // EventDetail card below already show everything the marker tooltip
  // used to surface. Hovering still updates `focusIdx` (see onMouseEnter)
  // so the chart panel reflects this event's instant.
  return (
    <span className="relative shrink-0">
      {lastSeen && (
        <ArrowDown
          aria-label="Last seen on previous visit"
          className="pointer-events-none absolute left-1/2 -top-3.5 h-3 w-3 -translate-x-1/2 text-chart-2 drop-shadow-[0_0_3px_hsl(var(--background))]"
        />
      )}
      <button
        type="button"
        data-idx={idx}
        onClick={() => onSelect(idx)}
        onMouseEnter={() => onHover(idx)}
        onFocus={() => onHover(idx)}
        aria-label={`Event ${idx + 1} · ${evt.kind}`}
        className={cn(
          'block transition-all',
          'h-9 w-1.5 rounded-sm',
          isError ? 'bg-destructive' : meta.bg,
          selected && 'ring-2 ring-offset-2 ring-offset-background ring-foreground/60 h-12',
          !selected && hovered && 'ring-1 ring-foreground/40 h-10',
          dimmed && !selected && 'opacity-15',
          !selected && !dimmed && 'opacity-80 hover:opacity-100 hover:scale-y-110',
        )}
      />
    </span>
  );
}

// Burn-rate buckets: split the event stream into N evenly-sized bins; sum
// the input-token delta landing in each bin. Used to render the burn-rate
// background ribbon inside the chart and the comparison ribbon below.
type BurnBucket = { startIdx: number; endIdx: number; tokens: number };

function buildBurnRate(events: ReplayEvent[], fillSamples: { ts: string; tokens: number }[], N = 80): BurnBucket[] {
  if (events.length === 0 || fillSamples.length === 0) return [];
  const bucketSize = events.length / N;
  const buckets: BurnBucket[] = [];
  for (let bi = 0; bi < N; bi++) {
    buckets.push({
      startIdx: Math.floor(bi * bucketSize),
      endIdx: Math.min(events.length - 1, Math.ceil((bi + 1) * bucketSize) - 1),
      tokens: 0,
    });
  }
  const tsToIdx = new Map<string, number>();
  events.forEach((e, i) => { tsToIdx.set(e.ts, i); });
  // Use the first sample as the baseline so the initial context load (system
  // prompt, etc.) doesn't get attributed to bucket 0 as a 50 k spike that
  // makes every subsequent bucket look like noise. We track GROWTH from
  // sample-to-sample only.
  let prev = fillSamples[0].tokens;
  for (let i = 1; i < fillSamples.length; i++) {
    const s = fillSamples[i];
    const eventIdx = tsToIdx.get(s.ts);
    if (eventIdx == null) continue;
    const delta = Math.max(0, s.tokens - prev);
    const bi = Math.min(N - 1, Math.floor(eventIdx / bucketSize));
    buckets[bi].tokens += delta;
    prev = s.tokens;
  }
  return buckets;
}

// Cumulative cost approximation. The backend doesn't expose per-event
// token splits, so we attribute totalCost across samples by the *positive
// growth* in context fill — never by absolute fill. Compaction / cache
// resets drop fill (e.g. 700k → 50k), but you've already PAID for those
// tokens; the running total cannot dip. So we sum only
// Math.max(0, sample - prev), normalize, and accumulate. The result is
// monotonically non-decreasing and reaches exactly totalCost at the
// final sample.
type CostPoint = { eventIdx: number; cost: number };

function buildCumulativeCost(
  events: ReplayEvent[],
  fillSamples: { ts: string; tokens: number }[],
  totalCost: number,
): CostPoint[] {
  if (events.length === 0 || fillSamples.length === 0 || totalCost <= 0) return [];
  const tsToIdx = new Map<string, number>();
  events.forEach((e, i) => { tsToIdx.set(e.ts, i); });

  // Pass 1 — sum positive growth. The first sample counts as growth
  // from zero (the initial context: system prompt + tools + first user
  // message all cost money). Drops contribute 0 so cumulative never
  // moves backward.
  const positiveDeltas: number[] = new Array(fillSamples.length);
  let prev = 0;
  let totalPositive = 0;
  for (let i = 0; i < fillSamples.length; i++) {
    const d = Math.max(0, fillSamples[i].tokens - prev);
    positiveDeltas[i] = d;
    totalPositive += d;
    prev = fillSamples[i].tokens;
  }
  if (totalPositive <= 0) return [];

  // Pass 2 — accumulate scaled deltas to build the monotonic cost curve.
  const costPerToken = totalCost / totalPositive;
  const out: CostPoint[] = [];
  let cumulative = 0;
  for (let i = 0; i < fillSamples.length; i++) {
    cumulative += positiveDeltas[i];
    const idx = tsToIdx.get(fillSamples[i].ts);
    if (idx != null) {
      out.push({ eventIdx: idx, cost: cumulative * costPerToken });
    }
  }
  return out;
}

function EventDetail({ evt, index, total }: { evt: ReplayEvent; index: number; total: number }) {
  const meta = KIND_META[evt.kind];
  const Icon = meta.icon;
  const isError = evt.kind === 'tool_result' ? evt.is_error : !!evt.error;
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div className="flex items-center gap-2">
            <Icon className={cn('h-4 w-4', meta.colorClass)} />
            <CardTitle className="text-sm capitalize">
              {meta.label}
              {evt.tool_name && (
                <span className="ml-1.5 font-mono text-muted-foreground">· {evt.tool_name}</span>
              )}
              {isError && (
                <span className="ml-1.5 inline-flex items-center gap-0.5 text-destructive">
                  <X className="h-3 w-3" /> error
                </span>
              )}
            </CardTitle>
            <CardDescription className="text-xs">
              event #{index + 1} of {formatCount(total)}
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-3 num text-[11px] text-muted-foreground">
            <span>{new Date(evt.ts).toLocaleString()}</span>
            {evt.duration_ms != null && <span>{formatDuration(evt.duration_ms)}</span>}
            {evt.tokens_out != null && <span>{formatTokens(evt.tokens_out)} output tokens</span>}
            {evt.length != null && <span>{formatCount(evt.length)} chars</span>}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {evt.content ? (
          <ScrollArea className="max-h-72 rounded-md border bg-muted/20 p-3">
            <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-foreground/90">
              {evt.content}
            </pre>
          </ScrollArea>
        ) : (
          <p className="text-xs text-muted-foreground">No content captured for this event.</p>
        )}
        {evt.tool_use_id && (
          <p className="num mt-2 text-[10px] text-muted-foreground">
            tool_use_id · {evt.tool_use_id}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Loading ───────────────────────────────────────────────────────────────

function Loading({ fallback }: { fallback: () => void }) {
  // Replay is reached via various drills (Session detail, Tool errors,
  // Learned patterns, sessions list). SmartBack reads `?return=<key>`
  // and routes back to the originating page; falls back to the session
  // detail (the structural parent) on a direct deep-link.
  return (
    <div className="space-y-6">
      <SmartBack fallback={fallback} />
      <Skeleton className="h-9 w-64" />
      <Skeleton className="h-44" />
      <Skeleton className="h-32" />
      <Skeleton className="h-48" />
    </div>
  );
}
