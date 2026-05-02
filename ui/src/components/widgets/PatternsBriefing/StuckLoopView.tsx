import { useMemo } from 'react';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useSessionReplay } from '@/hooks/useApi';
import { formatDuration } from '@/lib/format';
import type { PatternIntelligence, ReplayEvent } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * Stuck-loop visualisation — a transcript of the selected loop instance.
 *
 * The instance switcher now lives in the parent route (PatternDetailPage), so
 * this view is purely the transcript. The selected instance is resolved from
 * the `instance` prop — a composite `session_id::ts` value, since a session
 * can have multiple recorded loops. When null or unmatched, falls back to the
 * first evidence row (the worst loop the detector recorded).
 *
 * The body is height-locked via `min-h-[480px]` so toggling instances doesn't
 * jolt the page layout while replay data streams in.
 */
type LoopDetail = {
  tool?: string;
  signature?: string;
  count?: number;
  duration_ms?: number;
  start_ts?: string;
  end_ts?: string;
  breakout_tool?: string | null;
  project?: string;
};

const CONTEXT_TURNS_BEFORE = 2;
// Expand the post-loop window until we hit a tool_use (the actual breakout
// move) or run out of events. Bounded so we never trail more than ~6 events.
const CONTEXT_TURNS_AFTER_MIN = 2;
const CONTEXT_TURNS_AFTER_MAX = 6;
const ARG_TRUNCATE = 60;

export function StuckLoopView({
  pattern,
  instance,
}: {
  pattern: PatternIntelligence;
  instance?: string;
}) {
  const evidence = pattern.evidence;
  const active = useMemo(() => {
    if (instance) {
      // Prefer exact match on the composite tab value (`session_id::ts`).
      // Fall back to a session_id-only match for legacy bookmarks.
      const exact = evidence.find((e) => `${e.session_id}::${e.ts}` === instance);
      if (exact) return exact;
      const legacy = evidence.find((e) => e.session_id === instance);
      if (legacy) return legacy;
    }
    return evidence[0];
  }, [evidence, instance]);

  const detail = (active?.detail ?? {}) as LoopDetail;
  const sessionId = active?.session_id ?? null;
  const startTs = detail.start_ts ?? null;
  const endTs = detail.end_ts ?? null;
  const breakout = detail.breakout_tool ?? null;
  const tool = detail.tool ?? 'unknown';
  const signature = detail.signature ?? tool;
  const count = detail.count ?? 0;

  return (
    <LoopTranscript
      sessionId={sessionId}
      startTs={startTs}
      endTs={endTs}
      breakout={breakout}
      loopTool={tool}
      loopSignature={signature}
      loopCount={count}
      loopDuration={detail.duration_ms ?? 0}
      project={detail.project}
    />
  );
}

// ────────────────────────────────────────────────────────────────────────────
// LoopTranscript — shadcn Card containing a scrollable monospace transcript
// of the loop window. Rows are paired tool_use + tool_result; user/assistant
// text rows render verbatim. Loop-start and breakout rows carry chips.

function LoopTranscript({
  sessionId,
  startTs,
  endTs,
  breakout,
  loopTool,
  loopSignature,
  loopCount,
  loopDuration,
  project,
}: {
  sessionId: string | null;
  startTs: string | null;
  endTs: string | null;
  breakout: string | null;
  loopTool: string;
  loopSignature: string;
  loopCount: number;
  loopDuration: number;
  project: string | undefined;
}) {
  const { data, isLoading } = useSessionReplay(sessionId);

  const rows = useMemo(
    () => buildTranscript(data?.events ?? [], startTs, endTs, loopSignature),
    [data, startTs, endTs, loopSignature],
  );

  const sessionShort = sessionId ? `${sessionId.slice(0, 8)}…` : '—';

  // Resolve the row indices for the rendered window — derived once we have rows.
  const windowLabel = useMemo(() => {
    if (rows.length === 0) return null;
    const first = rows[0].turn;
    const last = rows[rows.length - 1].turn;
    return `turns ${first}–${last}`;
  }, [rows]);

  const subtitle = [
    `session ${sessionShort}`,
    windowLabel,
    project,
  ].filter(Boolean).join(' · ');

  return (
    <Card className="min-h-[480px]">
      <CardHeader className="space-y-1 p-4 pb-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
            Loop transcript
          </CardTitle>
          {breakout && (
            <Badge
              variant="secondary"
              className="border-chart-2/40 bg-chart-2/10 text-[10px] font-mono text-chart-2"
            >
              breaks via {breakout}
            </Badge>
          )}
        </div>
        <CardDescription className="num truncate text-[11px] tabular-nums">
          {subtitle}
        </CardDescription>
      </CardHeader>
      <CardContent className="min-w-0 p-0">
        {isLoading ? (
          <div className="px-4 py-4 text-xs text-muted-foreground">
            Loading session replay…
          </div>
        ) : rows.length === 0 ? (
          <FallbackSignature
            tool={loopTool}
            signature={loopSignature}
            count={loopCount}
            duration={loopDuration}
            breakout={breakout}
          />
        ) : (
          <ScrollArea className="max-h-[420px] w-full">
            <div className="min-w-0 px-4 pb-4">
              <pre className="min-w-0 whitespace-pre font-mono text-[11px] leading-5 text-foreground/90">
                {rows.map((row, i) => (
                  <TranscriptRow key={i} row={row} />
                ))}
              </pre>
            </div>
          </ScrollArea>
        )}
      </CardContent>
    </Card>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Transcript row — one line per event. Loop-start and breakout get chips at
// the right edge.

type Row =
  | {
      kind: 'event';
      turn: number;
      label: string;        // 'user' | 'assistant' | 'thinking' | tool name
      args: string;         // truncated args / message
      result: string;       // '→ ok' | '→ exit N: <err>' | ''
      isLoop: boolean;
      isLoopStart: boolean;
      isBreakout: boolean;
    }
  | {
      kind: 'collapsed';
      turn: number;
      label: string;        // tool name
      reps: number;          // collapsed iteration count
    };

function TranscriptRow({ row }: { row: Row }) {
  if (row.kind === 'collapsed') {
    return (
      <div className="flex items-center gap-2 py-0.5 text-muted-foreground/80">
        <span className="num w-12 shrink-0 text-right tabular-nums text-muted-foreground/60">
          …
        </span>
        <span className="italic">
          ×{row.reps} more iteration{row.reps === 1 ? '' : 's'} of the same {row.label} pattern
        </span>
      </div>
    );
  }

  const labelTone =
    row.label === 'user'
      ? 'text-chart-2'
      : row.label === 'assistant'
        ? 'text-foreground/70'
        : row.label === 'thinking'
          ? 'text-muted-foreground/70'
          : 'text-chart-1';

  const isError = row.result.startsWith('→ exit');

  return (
    <div
      className={cn(
        'flex min-w-0 items-baseline gap-2 py-0.5',
        row.isLoop && 'text-foreground/90',
      )}
    >
      <span className="num w-12 shrink-0 text-right tabular-nums text-muted-foreground/60">
        Turn {row.turn}
      </span>
      <span className={cn('w-16 shrink-0 truncate font-medium', labelTone)}>
        {row.label}
      </span>
      <span className="min-w-0 flex-1 truncate text-foreground/80">
        {row.args}
      </span>
      {row.result && (
        <span
          className={cn(
            'shrink-0 truncate text-[10px]',
            isError ? 'text-destructive' : 'text-chart-2',
          )}
        >
          {row.result}
        </span>
      )}
      {row.isLoopStart && (
        <Badge
          variant="secondary"
          className="shrink-0 border-chart-5/40 bg-chart-5/10 px-1.5 py-0 text-[9px] font-mono uppercase tracking-wider text-chart-5"
        >
          loop start
        </Badge>
      )}
      {row.isBreakout && (
        <Badge
          variant="secondary"
          className="shrink-0 border-chart-2/40 bg-chart-2/10 px-1.5 py-0 text-[9px] font-mono uppercase tracking-wider text-chart-2"
        >
          breakout
        </Badge>
      )}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Transcript builder. Pure function: takes the raw event timeline + loop
// window and returns rendered rows.
//
//   1. Locate loop bounds in the event index by `start_ts` / `end_ts`.
//   2. Walk forward, pairing each `tool_use` with its following `tool_result`.
//   3. Number turns starting from the first context event (turn 1).
//   4. Within the loop window: keep the FIRST 3 iterations + last 1, collapse
//      the middle into a single "×N more iterations" row.
//   5. Mark the first iteration as `loop start` and the first `tool_use`
//      AFTER the loop as `breakout` (skipping intermediate thinking / text).

function buildTranscript(
  events: ReplayEvent[],
  startTs: string | null,
  endTs: string | null,
  loopSignature: string,
): Row[] {
  if (events.length === 0 || !startTs || !endTs) return [];

  // First, pair tool_use events with their tool_result by tool_use_id.
  const resultByUseId = new Map<string, ReplayEvent>();
  for (const e of events) {
    if (e.kind === 'tool_result' && e.tool_use_id) {
      resultByUseId.set(e.tool_use_id, e);
    }
  }

  // Build a list of "primary" events (everything except tool_result, which
  // is folded into the preceding tool_use). Number them sequentially as turns.
  type Primary = {
    idx: number;          // 1-based turn number
    ev: ReplayEvent;
    inLoop: boolean;       // ts within [startTs, endTs]
  };
  const primaries: Primary[] = [];
  let turn = 0;
  for (const e of events) {
    if (e.kind === 'tool_result') continue;
    turn += 1;
    primaries.push({
      idx: turn,
      ev: e,
      inLoop: e.ts >= startTs && e.ts <= endTs,
    });
  }

  // Locate loop window.
  const firstLoop = primaries.findIndex((p) => p.inLoop);
  if (firstLoop === -1) return [];
  let lastLoop = firstLoop;
  for (let i = primaries.length - 1; i >= firstLoop; i -= 1) {
    if (primaries[i].inLoop) {
      lastLoop = i;
      break;
    }
  }

  // Slice context window. The post-loop slice is dynamic — expand until we
  // hit a tool_use (so the breakout chip lands on a real tool) or until we
  // bump the max bound.
  const winStart = Math.max(0, firstLoop - CONTEXT_TURNS_BEFORE);
  let winEnd = Math.min(primaries.length - 1, lastLoop + CONTEXT_TURNS_AFTER_MIN);
  const hardCap = Math.min(primaries.length - 1, lastLoop + CONTEXT_TURNS_AFTER_MAX);
  while (winEnd < hardCap) {
    let hit = false;
    for (let i = lastLoop + 1; i <= winEnd; i += 1) {
      if (primaries[i].ev.kind === 'tool_use') { hit = true; break; }
    }
    if (hit) break;
    winEnd += 1;
  }

  // Identify the loop iterations: tool_use events inside [firstLoop, lastLoop]
  // whose arg-signature matches loopSignature. We don't actually need the
  // signature to match (the detector already validated this — the window IS
  // the loop), but it lets us collapse confidently.
  const loopIterIdx: number[] = [];
  for (let i = firstLoop; i <= lastLoop; i += 1) {
    const p = primaries[i];
    if (p.ev.kind === 'tool_use') loopIterIdx.push(i);
  }

  // Decide which loop-iteration indices to render verbatim vs collapse.
  // Keep first 3 + last 1 verbatim (so user sees the start AND the final
  // attempt before breakout); collapse the middle.
  const KEEP_HEAD = 3;
  const KEEP_TAIL = 1;
  const totalIters = loopIterIdx.length;
  const collapseFrom = totalIters > KEEP_HEAD + KEEP_TAIL ? KEEP_HEAD : -1;
  const collapseTo = totalIters > KEEP_HEAD + KEEP_TAIL ? totalIters - KEEP_TAIL : -1;
  const collapsedIndices = new Set<number>();
  if (collapseFrom !== -1) {
    for (let k = collapseFrom; k < collapseTo; k += 1) {
      collapsedIndices.add(loopIterIdx[k]);
    }
  }
  const collapsedReps = collapsedIndices.size;
  const collapseInsertAfter = collapseFrom !== -1 ? loopIterIdx[collapseFrom - 1] : -1;

  // Locate the breakout primary — the first `tool_use` strictly AFTER the
  // loop window. If none exists in the slice, fall back to lastLoop + 1.
  let breakoutIdx = -1;
  for (let i = lastLoop + 1; i <= winEnd; i += 1) {
    if (primaries[i].ev.kind === 'tool_use') { breakoutIdx = i; break; }
  }
  if (breakoutIdx === -1 && lastLoop + 1 <= winEnd) breakoutIdx = lastLoop + 1;

  // Render rows.
  const rows: Row[] = [];
  const loopToolName = (() => {
    const first = primaries[firstLoop];
    return first.ev.tool_name ?? loopSignature.split(':')[0];
  })();

  for (let i = winStart; i <= winEnd; i += 1) {
    if (collapsedIndices.has(i)) {
      // Skip — represented by the collapsed row inserted after the head.
      continue;
    }
    const p = primaries[i];
    const isLoop = p.inLoop && p.ev.kind === 'tool_use';
    const isLoopStart = i === firstLoop;
    const isBreakout = i === breakoutIdx;
    rows.push(eventRow(p.idx, p.ev, resultByUseId, isLoop, isLoopStart, isBreakout));

    if (i === collapseInsertAfter && collapsedReps > 0) {
      rows.push({
        kind: 'collapsed',
        turn: primaries[i].idx + 1,
        label: loopToolName,
        reps: collapsedReps,
      });
    }
  }

  return rows;
}

function eventRow(
  turn: number,
  ev: ReplayEvent,
  resultByUseId: Map<string, ReplayEvent>,
  isLoop: boolean,
  isLoopStart: boolean,
  isBreakout: boolean,
): Row {
  if (ev.kind === 'user') {
    return {
      kind: 'event',
      turn,
      label: 'user',
      args: truncate(stripWhitespace(ev.content ?? ''), 100),
      result: '',
      isLoop,
      isLoopStart,
      isBreakout,
    };
  }
  if (ev.kind === 'assistant') {
    return {
      kind: 'event',
      turn,
      label: 'assistant',
      args: truncate(stripWhitespace(ev.content ?? ''), 100),
      result: '',
      isLoop,
      isLoopStart,
      isBreakout,
    };
  }
  if (ev.kind === 'thinking') {
    return {
      kind: 'event',
      turn,
      label: 'thinking',
      args: ev.length ? `(${ev.length} chars)` : '(internal)',
      result: '',
      isLoop,
      isLoopStart,
      isBreakout,
    };
  }
  if (ev.kind === 'tool_use') {
    const toolName = ev.tool_name ?? 'tool';
    const args = truncate(abbreviateArgs(toolName, ev.content ?? ''), ARG_TRUNCATE);
    const result = ev.tool_use_id ? resultIndicator(resultByUseId.get(ev.tool_use_id)) : '';
    return {
      kind: 'event',
      turn,
      label: toolName,
      args,
      result,
      isLoop,
      isLoopStart,
      isBreakout,
    };
  }
  return {
    kind: 'event',
    turn,
    label: ev.kind,
    args: truncate(stripWhitespace(ev.content ?? ''), 100),
    result: '',
    isLoop,
    isLoopStart,
    isBreakout,
  };
}

// ────────────────────────────────────────────────────────────────────────────
// Helpers — pure string formatters.

function stripWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  return s.slice(0, n - 1) + '…';
}

/** Parse the JSON-ish args string and pull the most informative field.
 * Server-side replay endpoint truncates long args to ~600 chars, which can
 * leave the trailing JSON unparseable — regex fallback extracts the field
 * we care about (file_path, command, pattern) directly from the raw text.
 */
function abbreviateArgs(toolName: string, args: string): string {
  if (!args) return '';
  let parsed: Record<string, unknown> | null = null;
  try {
    const obj = JSON.parse(args);
    if (obj && typeof obj === 'object') parsed = obj as Record<string, unknown>;
  } catch { /* fall through to regex */ }

  if (toolName === 'Bash') {
    const cmd = parsed && typeof parsed.command === 'string'
      ? parsed.command
      : extractField(args, 'command') ?? '';
    return stripWhitespace(cmd);
  }
  if (toolName === 'Read' || toolName === 'Edit' || toolName === 'Write' || toolName === 'MultiEdit') {
    const fp = (parsed?.file_path as string) ?? (parsed?.notebook_path as string)
      ?? extractField(args, 'file_path') ?? extractField(args, 'notebook_path') ?? '';
    const line = parsed?.offset ?? parsed?.line ?? parsed?.start_line;
    return line ? `${fp} (line ${String(line)})` : fp;
  }
  if (toolName === 'Grep' || toolName === 'Glob') {
    const p = (parsed?.pattern as string) ?? extractField(args, 'pattern') ?? '';
    return `pattern=${p}`;
  }
  if (parsed) {
    const firstKey = Object.keys(parsed)[0];
    if (!firstKey) return '';
    return `${firstKey}=${String(parsed[firstKey])}`;
  }
  return stripWhitespace(args);
}

/** Pull a string-valued field out of a (possibly truncated) JSON blob via
 * a non-greedy regex. Cheap and resilient to mid-string truncation. */
function extractField(raw: string, field: string): string | null {
  const m = raw.match(new RegExp(`"${field}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`));
  if (!m) return null;
  return m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

function resultIndicator(result: ReplayEvent | undefined): string {
  if (!result) return '';
  if (!result.is_error) return '→ ok';
  const raw = result.content ?? result.error ?? 'error';
  const firstLine = stripWhitespace(raw.split('\n')[0] ?? '');
  return `→ ${truncate(firstLine, 40)}`;
}

// ────────────────────────────────────────────────────────────────────────────
// Fallback rendering when session replay is unavailable. Shows the static
// loop signature line so the evidence sheet still carries information.

function FallbackSignature({
  tool, signature, count, duration, breakout,
}: {
  tool: string;
  signature: string;
  count: number;
  duration: number;
  breakout: string | null;
}) {
  return (
    <div className="space-y-2 px-4 pb-4 text-xs">
      <div className="text-muted-foreground">
        Transcript not available for this loop instance.
      </div>
      <div className="num font-mono tabular-nums text-foreground/85">
        <span className="text-chart-1">{tool}</span>
        <span className="text-muted-foreground"> on </span>
        <span className="text-chart-1">{signature}</span>
        <span className="text-muted-foreground">
          {' '}×{count} over {formatDuration(duration)}
        </span>
        {breakout && (
          <>
            <span className="text-muted-foreground"> → </span>
            <span className="text-chart-2">{breakout}</span>
          </>
        )}
      </div>
    </div>
  );
}
