import { memo } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { formatCountUnit } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { ReplayEventKind, SessionComposition } from '@/lib/api';

/**
 * Static "where the session's events landed" decomposition by replay role.
 *
 * Used by:
 *   * `<SessionCompositionCard>` on Session detail — full bar + legend
 *   * `<TokenCompositionStrip>` on BucketDrillSheet's SessionCard — thin
 *      glimpse from token decomposition (input / cache / output)
 *
 * The role-event composition is a property of the whole session — moving
 * it out of `/replay` (the time-travel paradigm) and onto Session detail
 * makes the slide-card glimpse + click-through-to-full-bar pattern work.
 */

export const REPLAY_KINDS: ReplayEventKind[] = [
  'user', 'assistant', 'thinking', 'tool_use', 'tool_result', 'system',
];

export const REPLAY_KIND_LABEL: Record<ReplayEventKind, string> = {
  user:        'user',
  assistant:   'assistant',
  thinking:    'thinking',
  tool_use:    'tool use',
  tool_result: 'tool result',
  system:      'system',
};

export const REPLAY_KIND_HSL: Record<ReplayEventKind, string> = {
  user:        'hsl(var(--chart-1))',
  assistant:   'hsl(var(--chart-2))',
  thinking:    'hsl(var(--chart-4))',
  tool_use:    'hsl(var(--chart-5))',
  tool_result: 'hsl(var(--chart-3))',
  system:      'hsl(220 13% 60%)',
};

// ─── Full composition card — Session detail ────────────────────────────────
//
// Memoised so a parent re-render (driven by useSession refetching every 5 s
// on a live session) does NOT re-paint the composition bar unless its own
// data prop actually changed. React Query returns a referentially-stable
// data reference when the response is structurally equal, so this card
// only re-renders when useSessionComposition fetches a new payload.

export const SessionCompositionCard = memo(SessionCompositionCardImpl);
function SessionCompositionCardImpl({ data }: { data: SessionComposition }) {
  const total = Object.values(data.counts).reduce((s, n) => s + (n ?? 0), 0);
  // Build segments in first-appearance order (matches the prior Replay
  // surface). Kinds that never appeared still surface at 0% for legend
  // legibility.
  const ordered = (() => {
    const seen = new Set<ReplayEventKind>(data.kind_order);
    const trail = REPLAY_KINDS.filter((k) => !seen.has(k));
    return [...data.kind_order, ...trail].map((k) => ({
      kind:  k,
      count: data.counts[k] ?? 0,
      share: total > 0 ? (data.counts[k] ?? 0) / total : 0,
    }));
  })();

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Context composition</CardTitle>
        <CardDescription className="text-xs">
          Event share by category across {formatCountUnit(data.total_events, 'event')}
          {data.truncated ? ' · sampled at the 20k cap — composition may be approximate' : ' · ordered by first appearance'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted ring-1 ring-border/40">
          {ordered.map((c) =>
            c.share > 0 ? (
              <div
                key={c.kind}
                className="h-full"
                style={{ width: `${c.share * 100}%`, background: REPLAY_KIND_HSL[c.kind] }}
                title={`${REPLAY_KIND_LABEL[c.kind]} · ${(c.share * 100).toFixed(1)}%`}
              />
            ) : null,
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
          {ordered.map((c) => (
            <span key={c.kind} className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-2 w-3 rounded-sm" style={{ background: REPLAY_KIND_HSL[c.kind] }} />
              <span className="capitalize">{REPLAY_KIND_LABEL[c.kind]}</span>
              <span className="num font-medium tabular-nums text-foreground">
                {(c.share * 100).toFixed(1)}%
              </span>
            </span>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Thin role-event strip — slide-card glimpse (lazy-loaded) ─────────────
//
// Same colour scheme + first-appearance ordering as the full
// SessionCompositionCard, but in a compact strip layout fit for the
// slide-card. Used by BucketDrillSheet's SessionCard once the user
// expands the card and the role-event composition has been fetched.

export function RoleCompositionStrip({
  data, className,
}: {
  data: SessionComposition;
  className?: string;
}) {
  const total = Object.values(data.counts).reduce((s, n) => s + (n ?? 0), 0);
  if (total === 0) {
    return (
      <div className={cn('text-[10px] text-muted-foreground', className)}>
        no event composition
      </div>
    );
  }
  const ordered = (() => {
    const seen = new Set<ReplayEventKind>(data.kind_order);
    const trail = REPLAY_KINDS.filter((k) => !seen.has(k));
    return [...data.kind_order, ...trail].map((k) => ({
      kind:  k,
      count: data.counts[k] ?? 0,
      share: total > 0 ? (data.counts[k] ?? 0) / total : 0,
    }));
  })();

  return (
    <div className={cn('space-y-1', className)}>
      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted ring-1 ring-border/40">
        {ordered.map((c) =>
          c.share > 0 ? (
            <div
              key={c.kind}
              className="h-full"
              style={{ width: `${c.share * 100}%`, background: REPLAY_KIND_HSL[c.kind] }}
              title={`${REPLAY_KIND_LABEL[c.kind]} · ${(c.share * 100).toFixed(1)}%`}
            />
          ) : null,
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[9.5px] text-muted-foreground">
        {ordered.map((c) => {
          if (c.share <= 0) return null;
          return (
            <span key={c.kind} className="inline-flex items-center gap-1 whitespace-nowrap">
              <span aria-hidden className="h-1.5 w-1.5 rounded-sm" style={{ background: REPLAY_KIND_HSL[c.kind] }} />
              <span>{REPLAY_KIND_LABEL[c.kind]}</span>
              <span className="num font-medium tabular-nums text-foreground/80">
                {(c.share * 100).toFixed(0)}%
              </span>
            </span>
          );
        })}
      </div>
    </div>
  );
}

// ─── Thin token-composition strip — slide-card glimpse ─────────────────────
//
// Drops onto BucketDrillSheet's SessionCard. The slide card list can have
// 5-20 sessions and we don't want to fire one /composition request per
// row — so this glimpse uses TOKEN decomposition (which already lives on
// the sessions table) instead of role-event decomposition. Both answer
// "where did the work go", from different angles.

const TOKEN_PARTS = [
  { key: 'input',        label: 'input',        color: 'hsl(var(--chart-1))' },
  { key: 'cache_read',   label: 'cache read',   color: 'hsl(var(--chart-3))' },
  { key: 'cache_create', label: 'cache create', color: 'hsl(var(--chart-2))' },
  { key: 'output',       label: 'output',       color: 'hsl(var(--chart-5))' },
] as const;
type TokenPartKey = (typeof TOKEN_PARTS)[number]['key'];

export function TokenCompositionStrip({
  input, output, cacheRead, cacheCreate, className,
}: {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate: number;
  className?: string;
}) {
  const counts: Record<TokenPartKey, number> = {
    input, cache_read: cacheRead, cache_create: cacheCreate, output,
  };
  const total = Object.values(counts).reduce((s, n) => s + n, 0);
  if (total === 0) {
    return (
      <div className={cn('text-[10px] text-muted-foreground', className)}>
        no token decomposition yet
      </div>
    );
  }
  return (
    <div className={cn('space-y-1', className)}>
      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted ring-1 ring-border/40">
        {TOKEN_PARTS.map((p) => {
          const share = counts[p.key] / total;
          return share > 0 ? (
            <div
              key={p.key}
              className="h-full"
              style={{ width: `${share * 100}%`, background: p.color }}
              title={`${p.label} · ${(share * 100).toFixed(1)}%`}
            />
          ) : null;
        })}
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[9.5px] text-muted-foreground">
        {TOKEN_PARTS.map((p) => {
          const share = counts[p.key] / total;
          if (share <= 0) return null;
          return (
            <span key={p.key} className="inline-flex items-center gap-1">
              <span aria-hidden className="h-1.5 w-1.5 rounded-sm" style={{ background: p.color }} />
              <span>{p.label}</span>
              <span className="num font-medium tabular-nums text-foreground/80">
                {(share * 100).toFixed(0)}%
              </span>
            </span>
          );
        })}
      </div>
    </div>
  );
}
