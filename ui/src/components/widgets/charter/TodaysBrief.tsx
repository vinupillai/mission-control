import { useMemo } from 'react';
import { Flame, Clock, ArrowRight, Sparkles } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { LoadingState } from '@/components/widgets/charter/loading-states';
import {
  useActionsLog,
  useHarnessCharter,
  usePatternsIntelligence,
} from '@/hooks/useApi';
import { formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { ActionLogRow, CharterPrimitive } from '@/lib/api';

/**
 * The daily-return surface — top of Mission Control. Three columns:
 *
 *   1. Streak — consecutive days the engineer either applied an action or
 *               had a charter primitive activate. Surfaces the longest run
 *               on record so today's number has a horizon to chase.
 *   2. Today's recommended action — the top-1 priority primitive, with the
 *               same one-click Install pathway as the rest of Overview.
 *   3. What changed since yesterday — last-24h delta from the action log
 *               (installs / uninstalls) and the pattern detector (new fires).
 *
 * The middle column is bigger (md:col-span-2 of a 4-col grid on desktop)
 * because it carries the imperative — the rest are context.
 */
export function TodaysBrief({
  onApply,
}: {
  onApply: (primitive: CharterPrimitive) => void;
}) {
  const { data: actions } = useActionsLog(200);
  const { data: charter } = useHarnessCharter();
  // Patterns is *optional enrichment* for the changes column (adds
  // detector-fire rows). Don't gate the column's render on it — when the
  // patterns endpoint is slow / empty / errors, the column was hanging on
  // its skeleton forever. We pass `null` through to computeRecentChanges
  // and just show the action-log half until patterns lands.
  const { data: patterns } = usePatternsIntelligence('7d');

  const { current, longest } = useMemo(
    () => computeStreak(actions?.items ?? []),
    [actions],
  );

  const heroPrimitive = (charter?.hero ?? [])[0] ?? null;

  const changes = useMemo(
    () => computeRecentChanges(actions?.items ?? [], patterns),
    [actions, patterns],
  );

  return (
    <Card>
      <CardContent className="grid grid-cols-1 gap-4 p-4 md:grid-cols-4">
        {actions ? (
          <StreakColumn current={current} longest={longest} />
        ) : (
          <LoadingState label="Streak…" height="h-24" />
        )}
        {charter ? (
          <ActionColumn primitive={heroPrimitive} onApply={onApply} />
        ) : (
          <LoadingState label="Today's action…" height="h-24" className="md:col-span-2" />
        )}
        {actions ? (
          <ChangesColumn changes={changes} patternsLoaded={!!patterns} />
        ) : (
          <LoadingState label="Recent changes…" height="h-24" />
        )}
      </CardContent>
    </Card>
  );
}

// ─── Streak ────────────────────────────────────────────────────────────────

function StreakColumn({ current, longest }: { current: number; longest: number }) {
  const tone =
    current >= 7 ? 'text-chart-2'
    : current >= 3 ? 'text-chart-1'
    : 'text-muted-foreground';

  return (
    <div className="flex flex-col items-start gap-1">
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
        <Flame className={cn('h-3 w-3', current >= 3 ? 'text-chart-5' : 'text-muted-foreground/60')} />
        Streak
      </div>
      <div className="flex items-baseline gap-2">
        <span className={cn('num text-4xl font-semibold tracking-tight tabular-nums', tone)}>
          {current}
        </span>
        <span className="text-[11px] text-muted-foreground">day streak</span>
      </div>
      <div className="text-[10px] text-muted-foreground">
        longest: <span className="num text-foreground">{longest}</span> days
      </div>
    </div>
  );
}

// ─── Today's recommended action ────────────────────────────────────────────

function ActionColumn({
  primitive,
  onApply,
}: {
  primitive: CharterPrimitive | null;
  onApply: (primitive: CharterPrimitive) => void;
}) {
  if (!primitive) {
    return (
      <div className="flex flex-col gap-1.5 rounded-md border border-dashed border-border/60 bg-muted/20 px-3 py-3 md:col-span-2">
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
          <Sparkles className="h-3 w-3 text-chart-2" />
          Today's action
        </div>
        <div className="text-sm font-medium leading-snug">
          Charter is healthy — no priority gaps right now.
        </div>
        <p className="text-[11px] italic text-muted-foreground">
          "Find the simplest solution; only increase complexity when needed." — Anthropic
        </p>
      </div>
    );
  }

  const effortLabel =
    primitive.effort_minutes < 30 ? '<30m'
    : primitive.effort_minutes <= 60 ? '~1h'
    : '~half-day';

  return (
    <div className="flex flex-col gap-2 rounded-md border bg-chart-1/[0.04] px-3 py-3 md:col-span-2">
      <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-muted-foreground">
        <Sparkles className="h-3 w-3 text-chart-1" />
        Today's action
        <Badge variant="outline" className="ml-auto px-1.5 py-0 text-[9px]">
          {primitive.action.kind} · {effortLabel}
        </Badge>
      </div>
      <div className="text-sm font-semibold leading-snug">{primitive.title}</div>
      <p className="line-clamp-2 text-[11px] text-muted-foreground">
        {primitive.description || `Highest-leverage gap in the ${primitive.component} component`}
      </p>
      <div className="mt-auto flex items-center justify-end pt-1">
        <Button size="sm" onClick={() => onApply(primitive)} className="gap-1">
          Install
          <ArrowRight className="h-3 w-3" />
        </Button>
      </div>
    </div>
  );
}

// ─── What changed since yesterday ──────────────────────────────────────────

function ChangesColumn({
  changes, patternsLoaded,
}: {
  changes: ChangeItem[];
  patternsLoaded: boolean;
}) {
  const visible = changes.slice(0, 4);
  const overflow = Math.max(0, changes.length - visible.length);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
        <Clock className="h-3 w-3" />
        Since yesterday
      </div>
      {visible.length === 0 ? (
        // The empty state is the most-common state — most days don't have
        // installs. Show a numeric headline so this column has the same
        // visual weight as Streak (a number + qualifier) instead of one
        // wisp of italic text floating in dead space.
        <>
          <div className="flex items-baseline gap-2">
            <span className="num text-4xl font-semibold tracking-tight tabular-nums text-muted-foreground">
              0
            </span>
            <span className="text-[11px] text-muted-foreground">changes</span>
          </div>
          <p className="text-[10px] text-muted-foreground">
            No installs or detector fires in the last 24h
            {!patternsLoaded && ' · patterns loading…'}
          </p>
        </>
      ) : (
        <>
          <div className="flex items-baseline gap-2">
            <span className="num text-2xl font-semibold tracking-tight tabular-nums">
              {changes.length}
            </span>
            <span className="text-[11px] text-muted-foreground">
              change{changes.length === 1 ? '' : 's'}
            </span>
          </div>
          <ul className="space-y-1">
            {visible.map((c, i) => (
              <li key={i} className="flex items-start gap-1.5 text-[11px] leading-snug">
                <span className={cn('mt-0.5 inline-block w-2 shrink-0 text-[12px]', c.tone)}>
                  {c.symbol}
                </span>
                <span className="min-w-0 flex-1 truncate text-foreground/85">{c.label}</span>
                {c.relative && (
                  <span className="num shrink-0 text-[10px] text-muted-foreground">{c.relative}</span>
                )}
              </li>
            ))}
          </ul>
          {(overflow > 0 || !patternsLoaded) && (
            <p className="text-[10px] text-muted-foreground">
              {overflow > 0 && `+${overflow} more`}
              {overflow > 0 && !patternsLoaded && ' · '}
              {!patternsLoaded && 'patterns loading…'}
            </p>
          )}
        </>
      )}
    </div>
  );
}

// ─── Helpers ───────────────────────────────────────────────────────────────

/**
 * A "day on streak" = a local-time calendar date with at least one applied
 * action_log row. Counts consecutive days back from today (today itself
 * doesn't have to land yet — the streak survives an empty today).
 *
 * Longest run = greatest consecutive-day cluster across the whole window.
 */
function computeStreak(items: ActionLogRow[]): { current: number; longest: number } {
  const days = new Set<string>();
  for (const a of items) {
    if (a.status !== 'applied') continue;
    const ts = a.applied_at ?? a.created_at;
    if (!ts) continue;
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) continue;
    days.add(localDateKey(d));
  }
  if (days.size === 0) return { current: 0, longest: 0 };

  // Sort ascending so we can walk forward and tally consecutive runs.
  const sorted = Array.from(days).sort();
  let longest = 0;
  let run = 1;
  for (let i = 1; i < sorted.length; i++) {
    const prev = parseDateKey(sorted[i - 1]);
    const curr = parseDateKey(sorted[i]);
    const dayDiff = Math.round((curr.getTime() - prev.getTime()) / 86_400_000);
    if (dayDiff === 1) {
      run += 1;
    } else {
      longest = Math.max(longest, run);
      run = 1;
    }
  }
  longest = Math.max(longest, run);

  // Current streak — walk *back* from today (or yesterday if today is empty)
  // counting consecutive days with at least one applied action.
  const today = localDateKey(new Date());
  let cursor = parseDateKey(today);
  let current = 0;
  // If today isn't on the streak, start from yesterday so an empty today
  // doesn't reset a 30-day run.
  if (!days.has(today)) cursor = new Date(cursor.getTime() - 86_400_000);
  while (days.has(localDateKey(cursor))) {
    current += 1;
    cursor = new Date(cursor.getTime() - 86_400_000);
  }

  return { current, longest };
}

type ChangeItem = {
  symbol: string;
  tone: string;
  label: string;
  relative: string | null;
};

function computeRecentChanges(
  actions: ActionLogRow[],
  patterns: ReturnType<typeof usePatternsIntelligence>['data'],
): ChangeItem[] {
  const out: ChangeItem[] = [];
  const cutoff = Date.now() - 24 * 60 * 60_000;

  for (const a of actions) {
    const ts = a.applied_at ?? a.created_at;
    if (!ts) continue;
    const t = new Date(ts).getTime();
    if (Number.isNaN(t) || t < cutoff) continue;
    if (a.status === 'applied') {
      out.push({
        symbol: '✓',
        tone: 'text-chart-2',
        label: `Installed ${a.kind} · ${shortLabel(a.target_path)}`,
        relative: formatRelativeTime(ts),
      });
    } else if (a.status === 'reverted') {
      out.push({
        symbol: '−',
        tone: 'text-muted-foreground',
        label: `Removed ${a.kind} · ${shortLabel(a.target_path)}`,
        relative: formatRelativeTime(ts),
      });
    }
  }

  for (const p of patterns?.patterns ?? []) {
    const fires24h = p.evidence.filter((e) => {
      const t = new Date(e.ts).getTime();
      return !Number.isNaN(t) && t >= cutoff;
    }).length;
    if (fires24h >= 2) {
      out.push({
        symbol: '↑',
        tone: 'text-chart-5',
        label: `${p.title} firing ${fires24h}× in last 24h`,
        relative: null,
      });
    }
  }

  // Most recent first, falling back to detector lines (no `relative`).
  out.sort((a, b) => {
    if (!a.relative && !b.relative) return 0;
    if (!a.relative) return 1;
    if (!b.relative) return -1;
    return 0;
  });

  return out;
}

function localDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1);
}

function shortLabel(p: string): string {
  return p.replace(/^\/Users\/[^/]+/, '~').split('/').slice(-2).join('/');
}
