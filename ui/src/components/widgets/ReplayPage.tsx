import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import {
  ArrowLeft, Bot, Brain, Check, ChevronLeft, ChevronRight, Cog, Pause, Play, Terminal, User, X,
} from 'lucide-react';
import { useSessionReplay } from '@/hooks/useApi';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import {
  formatCost, formatTokens, formatCount, formatCountUnit,
  formatDuration, formatRelativeTime, shortCwd,
} from '@/lib/format';
import type { ReplayEvent, ReplayEventKind, SessionReplay } from '@/lib/api';
import { ReturnBanner } from './charter/ReturnBanner';

// Per-kind colour + icon. Colours come from chart-N tokens to keep theming consistent.
const KIND_META: Record<ReplayEventKind, { label: string; colorClass: string; bg: string; icon: typeof User }> = {
  user:        { label: 'user',        colorClass: 'text-chart-1',         bg: 'bg-chart-1',         icon: User      },
  assistant:   { label: 'assistant',   colorClass: 'text-chart-2',         bg: 'bg-chart-2',         icon: Bot       },
  thinking:    { label: 'thinking',    colorClass: 'text-muted-foreground', bg: 'bg-muted-foreground/60', icon: Brain    },
  tool_use:    { label: 'tool use',    colorClass: 'text-chart-5',         bg: 'bg-chart-5',         icon: Terminal  },
  tool_result: { label: 'tool result', colorClass: 'text-chart-3',         bg: 'bg-chart-3',         icon: Check     },
  system:      { label: 'system',      colorClass: 'text-muted-foreground', bg: 'bg-muted-foreground/40', icon: Cog       },
};

const KINDS: ReplayEventKind[] = ['user', 'assistant', 'thinking', 'tool_use', 'tool_result', 'system'];

export function ReplayPage({ id }: { id: string }) {
  const navigate = useNavigate();
  const { data, isLoading } = useSessionReplay(id);
  const [selectedIdx, setSelectedIdx] = useState(0);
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

  if (isLoading || !data) return <Loading onBack={() => navigate({ to: `/session/${id}` })} />;

  const evt = data.events[selectedIdx];

  return (
    <div className="w-full min-w-0 space-y-6">
      <ReturnBanner />
      <Header
        data={data}
        onBack={() => navigate({ to: `/session/${id}` })}
      />
      <ContextFillChart
        data={data}
        selectedIdx={selectedIdx}
        onSelect={setSelectedIdx}
      />
      <EventTimeline
        data={data}
        selectedIdx={selectedIdx}
        onSelect={setSelectedIdx}
        filter={filter}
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
      />
      {evt && <EventDetail evt={evt} index={selectedIdx} total={data.events.length} />}
    </div>
  );
}

// ─── Header ─────────────────────────────────────────────────────────────────

function Header({ data, onBack }: { data: SessionReplay; onBack: () => void }) {
  const s = data.session;
  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        back to session detail
      </button>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold">
            Replay · {s.project ?? shortCwd(s.cwd) ?? s.session_id.slice(0, 8)}
          </h1>
          <p className="num text-xs text-muted-foreground">
            {s.session_id}
          </p>
        </div>
        <div className="flex flex-wrap items-baseline gap-3 text-xs">
          {s.model && (
            <Badge variant="outline" className="font-mono text-[10px]">
              {s.model.replace('claude-', '')}
            </Badge>
          )}
          <span className="num text-muted-foreground">
            {formatCountUnit(data.events.length, 'event')}
          </span>
          <span className="num text-muted-foreground">
            {formatDuration(s.duration_ms ?? 0)}
          </span>
          <span className="num text-muted-foreground">
            {formatTokens(s.total_tokens)} · {formatCost(s.cost_usd)}
          </span>
          <span className="num text-muted-foreground">
            started {formatRelativeTime(s.started_at)}
          </span>
        </div>
      </div>
      {data.truncated && (
        <p className="text-[11px] text-chart-5">
          Replay truncated to {formatCount(data.events.length)} events · raise the limit if you need the rest.
        </p>
      )}
    </div>
  );
}

// ─── Context-fill chart ─────────────────────────────────────────────────────

const CF_W = 1100;
const CF_H = 140;
const CF_PAD_L = 56;
const CF_PAD_R = 16;
const CF_PAD_T = 18;
const CF_PAD_B = 28;

function ContextFillChart({
  data, selectedIdx, onSelect,
}: {
  data: SessionReplay;
  selectedIdx: number;
  onSelect: (idx: number) => void;
}) {
  // Map each context-fill sample to its event index by ts (binary-search-able).
  // Then render an area chart of tokens-in over event order.
  const built = useMemo(() => {
    const events = data.events;
    type Pt = { x: number; y: number; idx: number; tokens: number };
    if (events.length === 0) {
      return {
        points: [] as Pt[],
        maxTokens: 1,
        xAt: (_: number) => 0,
        yAt: (_: number) => 0,
        innerW: 0,
        innerH: 0,
      };
    }
    const innerW = CF_W - CF_PAD_L - CF_PAD_R;
    const innerH = CF_H - CF_PAD_T - CF_PAD_B;
    const xPerIdx = innerW / Math.max(events.length - 1, 1);
    const xAt = (i: number) => CF_PAD_L + i * xPerIdx;

    // Sample at each context_fill entry; locate matching event by ts.
    const tsToIdx = new Map<string, number>();
    events.forEach((e, i) => { tsToIdx.set(e.ts, i); });
    const samples = data.context_fill
      .map((s) => ({ idx: tsToIdx.get(s.ts) ?? -1, tokens: s.tokens }))
      .filter((s) => s.idx >= 0)
      .sort((a, b) => a.idx - b.idx);
    const maxTokens = Math.max(...samples.map((s) => s.tokens), 1);
    const yAt = (tok: number) =>
      CF_PAD_T + (1 - tok / maxTokens) * innerH;
    const points = samples.map((s) => ({ x: xAt(s.idx), y: yAt(s.tokens), idx: s.idx, tokens: s.tokens }));

    return { points, maxTokens, xAt, yAt, innerW, innerH };
  }, [data]);

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <CardTitle className="text-sm">Context-window fill</CardTitle>
            <CardDescription className="text-xs">
              Total input tokens at each assistant turn · scroll the timeline below
            </CardDescription>
          </div>
          <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
            <span className="num text-2xl font-semibold tracking-tight">
              {formatTokens(built.maxTokens)}
            </span>
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              peak
            </span>
          </span>
        </div>
      </CardHeader>
      <CardContent>
        {built.points.length === 0 ? (
          <p className="text-xs text-muted-foreground">No assistant turns to plot yet.</p>
        ) : (
          <svg viewBox={`0 0 ${CF_W} ${CF_H}`} className="h-32 w-full" preserveAspectRatio="none" role="img"
               aria-label="Context-window fill across turns">
            {/* Y-axis grid + labels */}
            {[0, 0.25, 0.5, 0.75, 1].map((f) => {
              const v = built.maxTokens * f;
              const y = CF_PAD_T + (1 - f) * (CF_H - CF_PAD_T - CF_PAD_B);
              return (
                <g key={f}>
                  <line x1={CF_PAD_L} x2={CF_W - CF_PAD_R} y1={y} y2={y}
                        stroke="hsl(var(--border))" strokeWidth={1} strokeDasharray="2 4" opacity={0.35} />
                  <text x={CF_PAD_L - 6} y={y + 3} textAnchor="end"
                        className="fill-muted-foreground num text-[9px]">
                    {formatTokens(v)}
                  </text>
                </g>
              );
            })}
            {/* Area + line */}
            <path
              d={
                built.points.length > 0
                  ? `M${built.points[0].x.toFixed(1)},${(CF_H - CF_PAD_B).toFixed(1)} ` +
                    built.points.map((p) => `L${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ') +
                    ` L${built.points[built.points.length - 1].x.toFixed(1)},${(CF_H - CF_PAD_B).toFixed(1)} Z`
                  : ''
              }
              fill="hsl(var(--chart-1))"
              fillOpacity={0.16}
            />
            <path
              d={
                built.points.length > 0
                  ? `M${built.points[0].x.toFixed(1)},${built.points[0].y.toFixed(1)} ` +
                    built.points.slice(1).map((p) => `L${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
                  : ''
              }
              stroke="hsl(var(--chart-1))"
              strokeWidth={1.5}
              fill="none"
              strokeLinecap="round"
            />
            {/* Selected scrubber */}
            {built.xAt && (
              <line
                x1={built.xAt(selectedIdx)} x2={built.xAt(selectedIdx)}
                y1={CF_PAD_T} y2={CF_H - CF_PAD_B}
                stroke="hsl(var(--foreground))" strokeWidth={1} strokeDasharray="3 3" opacity={0.5}
              />
            )}
            {/* Sample dots — clickable */}
            {built.points.map((p) => (
              <circle
                key={p.idx}
                cx={p.x} cy={p.y} r={selectedIdx === p.idx ? 4 : 2}
                fill="hsl(var(--chart-1))"
                stroke="hsl(var(--background))"
                strokeWidth={1.5}
                onClick={() => onSelect(p.idx)}
                style={{ cursor: 'pointer' }}
              >
                <title>{`event ${p.idx + 1} · ${formatTokens(p.tokens)} input`}</title>
              </circle>
            ))}
          </svg>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Event timeline strip ──────────────────────────────────────────────────

function EventTimeline({
  data, selectedIdx, onSelect, filter, onToggleFilter, playing, onTogglePlay, speed, onSpeed,
}: {
  data: SessionReplay;
  selectedIdx: number;
  onSelect: (idx: number) => void;
  filter: Set<ReplayEventKind>;
  onToggleFilter: (k: ReplayEventKind) => void;
  playing: boolean;
  onTogglePlay: () => void;
  speed: number;
  onSpeed: (n: number) => void;
}) {
  const events = data.events;
  const scrollRef = useRef<HTMLDivElement>(null);

  // Keep the selected event in view as it changes.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const target = el.querySelector<HTMLElement>(`[data-idx="${selectedIdx}"]`);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  }, [selectedIdx]);

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <CardTitle className="text-sm">Event timeline</CardTitle>
            <CardDescription className="text-xs">
              {formatCountUnit(events.length, 'event')} · ←/→ to step · space to play / pause · click any marker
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
      </CardHeader>
      <CardContent className="space-y-3">
        {/* Filter toggles + counts */}
        <div className="flex flex-wrap gap-2">
          {KINDS.map((k) => {
            const active = filter.has(k);
            const count = data.counts[k] ?? 0;
            const meta = KIND_META[k];
            const Icon = meta.icon;
            return (
              <button
                key={k}
                type="button"
                onClick={() => onToggleFilter(k)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] transition-colors',
                  active
                    ? 'border-foreground/20 bg-card hover:bg-accent/40'
                    : 'border-dashed opacity-60 hover:opacity-100',
                )}
              >
                <span className={cn('h-2 w-2 rounded-sm', meta.bg)} />
                <Icon className={cn('h-3 w-3', meta.colorClass)} />
                <span className="capitalize">{meta.label}</span>
                <span className="num text-muted-foreground">{formatCount(count)}</span>
              </button>
            );
          })}
        </div>

        {/* Event marker strip — scrolls horizontally inside its parent */}
        <div ref={scrollRef} className="relative w-full overflow-x-auto overflow-y-hidden">
          <div className="flex gap-px pb-1">
            {events.map((e, i) => (
              <EventMarker
                key={i}
                evt={e}
                idx={i}
                selected={i === selectedIdx}
                dimmed={!filter.has(e.kind)}
                onSelect={() => onSelect(i)}
              />
            ))}
          </div>
        </div>

        {/* Position indicator */}
        <div className="flex items-baseline justify-between gap-2 text-[11px] text-muted-foreground">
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
      </CardContent>
    </Card>
  );
}

function EventMarker({
  evt, idx, selected, dimmed, onSelect,
}: {
  evt: ReplayEvent;
  idx: number;
  selected: boolean;
  dimmed: boolean;
  onSelect: () => void;
}) {
  const meta = KIND_META[evt.kind];
  const isError = evt.kind === 'tool_result' ? evt.is_error : !!evt.error;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-idx={idx}
          onClick={onSelect}
          aria-label={`Event ${idx + 1} · ${evt.kind}`}
          className={cn(
            'shrink-0 transition-all',
            'h-9 w-1.5 rounded-sm',
            isError ? 'bg-destructive' : meta.bg,
            selected && 'ring-2 ring-offset-2 ring-offset-background ring-foreground/60 h-12',
            dimmed && !selected && 'opacity-15',
            !selected && !dimmed && 'opacity-80 hover:opacity-100 hover:scale-y-110',
          )}
        />
      </TooltipTrigger>
      <TooltipContent side="top" className="space-y-0.5 text-[11px]">
        <div className="font-medium">
          #{idx + 1} · {meta.label}
          {evt.tool_name && ` · ${evt.tool_name}`}
          {isError && <span className="ml-1 text-destructive">· error</span>}
        </div>
        <div className="num text-muted-foreground">
          {new Date(evt.ts).toLocaleTimeString()}
          {evt.duration_ms != null && ` · ${formatDuration(evt.duration_ms)}`}
          {evt.tokens_out != null && ` · ${formatTokens(evt.tokens_out)} out`}
        </div>
        {evt.content && (
          <div className="line-clamp-2 max-w-[300px] text-[10px] text-muted-foreground/90">
            {evt.content.slice(0, 120)}
          </div>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

// ─── Detail panel ──────────────────────────────────────────────────────────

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

function Loading({ onBack }: { onBack: () => void }) {
  // Replay is reached via Session detail — render the back affordance and
  // return banner up-front so the surface chrome is never blank.
  return (
    <div className="space-y-6">
      <ReturnBanner />
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        back to session detail
      </button>
      <Skeleton className="h-9 w-64" />
      <Skeleton className="h-44" />
      <Skeleton className="h-32" />
      <Skeleton className="h-48" />
    </div>
  );
}
