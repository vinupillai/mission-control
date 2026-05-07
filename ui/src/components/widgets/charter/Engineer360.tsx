import { useMemo } from 'react';
import { Trophy, BookOpen, FileEdit, Quote, Users, CheckCircle2 } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { LoadingState } from '@/components/widgets/charter/loading-states';
import { ChartLegend, type LegendItem } from '@/components/charts/ChartLegend';
import { StatBox } from '@/components/widgets/StatBox';
import { Takeaway } from '@/components/widgets/charter/Takeaway';
import {
  useHarnessPractice,
  useHarnessCharter,
  useActionsLog,
  useUsage,
} from '@/hooks/useApi';
import {
  formatCount,
  formatCost,
  formatPercent,
  formatPercentRaw,
} from '@/lib/format';
import { cn } from '@/lib/utils';
import type {
  ActionLogRow,
  CharterPrimitive,
  PracticeResponse,
  UsageDay,
} from '@/lib/api';

/**
 * Engineer 360° — the personal-arc view. Diagnosis lead + three mini-cards:
 *
 *   Lead: archetype + next-step nudge
 *   1. Practice scoreboard — 5 dimensions, compact rows w/ status dot
 *   2. Knowledge breadth   — primitives stacked-bar by tier
 *   3. Personal bests      — lowest $/task, peak cache hit, longest streak
 */

const PRACTICE_THRESHOLDS = {
  techniques:   { healthy: 14, due: 30 },
  reading:      { healthy:  7, due: 14 },
  shipped:      { healthy: 30, due: 90 },
  citations:    { healthy: 30, due: 90 },
  transmission: { healthy:  0, due: 90 },
} as const;

type PracticeDim = keyof typeof PRACTICE_THRESHOLDS;

const PRACTICE_ICONS: Record<PracticeDim, React.ComponentType<{ className?: string }>> = {
  techniques:   CheckCircle2,
  reading:      BookOpen,
  shipped:      FileEdit,
  citations:    Quote,
  transmission: Users,
};

const TIER_LABEL = ['deployed', 'priority', 'candidate', 'consider', 'monitor'] as const;
type TierKey = (typeof TIER_LABEL)[number];

const TIER_TONE: Record<TierKey, string> = {
  deployed:  'bg-chart-2',
  priority:  'bg-chart-1',
  candidate: 'bg-chart-5',
  consider:  'bg-chart-5/60',
  monitor:   'bg-muted-foreground/40',
};

const TIER_LEGEND: LegendItem[] = [
  { kind: 'gate-sealed',   label: 'deployed' },
  { kind: 'gate-flight',   label: 'priority' },
  { kind: 'gate-dev',      label: 'candidate' },
  { kind: 'gate-proposed', label: 'consider · monitor' },
];

export function Engineer360() {
  const { data: practice } = useHarnessPractice();
  const { data: charter } = useHarnessCharter();
  const { data: actions } = useActionsLog(50);
  const { data: usage } = useUsage('30d');

  const allReady = !!(practice && charter && actions && usage);

  // Lift the smart inferences above the layout so the diagnosis card sits
  // first (the lead) and the supporting cards (records, this-week) follow
  // as evidence. Replaces the previous 4-equal-cards grid that read as a
  // stat dump without a takeaway.
  const archetype = practice ? deriveArchetype(practice) : null;
  const nextStep = (practice && charter && actions)
    ? deriveNextStep(practice, charter.primitives ?? [], actions.items ?? [])
    : null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm">Engineer 360°</CardTitle>
        <CardDescription className="text-xs">
          Your harness archetype, where you're underinvested, and the records you've set
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* Lead row — the diagnosis. "You're a Reader-Builder" + the
            specific weakest-dimension call-out + the recommended next
            step. This is the smart synthesis the previous design lacked. */}
        {practice && archetype && nextStep ? (
          <DiagnosisRow archetype={archetype} nextStep={nextStep} />
        ) : (
          <LoadingState label="Synthesising profile…" height="h-[80px]" />
        )}

        {/* Evidence row — three columns. Practice scoreboard remains as
            the operational detail behind the archetype. Knowledge breadth
            shows doctrine coverage. Personal bests anchor the records.
            "This week" got folded into TodaysBrief (no longer needed
            here). */}
        <div className="grid grid-cols-1 items-stretch gap-3 md:grid-cols-3">
          {practice ? (
            <PracticeMini practice={practice} />
          ) : (
            <LoadingState label="Practice…" height="h-[220px]" />
          )}
          {charter ? (
            <KnowledgeBreadthMini primitives={charter.primitives ?? []} />
          ) : (
            <LoadingState label="Knowledge breadth…" height="h-[220px]" />
          )}
          {actions && usage ? (
            <PersonalBestsMini actions={actions.items ?? []} days={usage.days ?? []} />
          ) : (
            <LoadingState label="Personal bests…" height="h-[220px]" />
          )}
        </div>
        {allReady ? (
          <Takeaway>
            {buildEngineerTakeaway(practice, charter.primitives ?? [], actions.items ?? [])}
          </Takeaway>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ─── Diagnosis lead — archetype + next-step ────────────────────────────────

type Archetype = {
  label: string;
  blurb: string;
  active: PracticeDim[];
  inactive: PracticeDim[];
};

type NextStep = {
  title: string;
  reason: string;
};

const DIM_DISPLAY: Record<PracticeDim, string> = {
  techniques:   'Techniques',
  reading:      'Reading',
  shipped:      'Shipping',
  citations:    'Citations',
  transmission: 'Transmission',
};

/**
 * Distil the practice scoreboard into a one-word archetype.
 * Active = a dimension where the user has at least one entry in the
 * window. Reader-only ≠ Mentor-only ≠ Polymath. The label is the lead
 * the user reads BEFORE they look at the per-dimension breakdown.
 */
function deriveArchetype(practice: PracticeResponse): Archetype {
  const dims: PracticeDim[] = ['techniques', 'reading', 'shipped', 'citations', 'transmission'];
  const active: PracticeDim[] = [];
  const inactive: PracticeDim[] = [];
  // PracticeTechniques carries adopted/candidate/null_result; the other
  // four share a count field. Discriminate on the dim name explicitly so
  // TS narrows the union correctly.
  for (const d of dims) {
    let hasActivity = false;
    if (d === 'techniques') {
      const t = practice.techniques;
      hasActivity = (t.adopted + t.candidate + t.null_result) > 0;
    } else {
      hasActivity = practice[d].count > 0;
    }
    (hasActivity ? active : inactive).push(d);
  }

  const labelFor = (d: PracticeDim): string => {
    switch (d) {
      case 'techniques':   return 'Builder';
      case 'reading':      return 'Reader';
      case 'shipped':      return 'Writer';
      case 'citations':    return 'Cited Voice';
      case 'transmission': return 'Mentor';
    }
  };

  if (active.length === 0) {
    return {
      label: 'Unstarted',
      blurb: 'No practice entries logged yet — start with a single reading or technique.',
      active, inactive,
    };
  }
  if (active.length === dims.length) {
    return {
      label: 'Polymath',
      blurb: 'All five practice dimensions active — rare and durable.',
      active, inactive,
    };
  }
  if (active.length >= 3) {
    return {
      label: 'Generalist',
      blurb: `${active.length} of 5 dimensions active — broad practice, ${inactive.length} gap${inactive.length === 1 ? '' : 's'} to close.`,
      active, inactive,
    };
  }
  // 1 or 2 active — name them.
  const composite = active.map(labelFor).join('-');
  return {
    label: composite,
    blurb: `${active.length} of 5 dimensions active. Strongest in ${active.map((d) => DIM_DISPLAY[d]).join(' + ')}.`,
    active, inactive,
  };
}

/**
 * Pick the single most actionable thing the engineer should do next. Walks
 * a priority cascade: (1) install one priority primitive if doctrine has
 * priorities and none are deployed; (2) close the weakest practice
 * dimension if there's an obvious zero; (3) refresh a stale dimension
 * that was once active; (4) keep going.
 */
function deriveNextStep(
  practice: PracticeResponse,
  primitives: CharterPrimitive[],
  actions: ActionLogRow[],
): NextStep {
  const deployed = primitives.filter((p) => p.tier === 'deployed').length;
  const priorities = primitives.filter((p) => p.tier === 'priority');

  // 1. Doctrine priority gap — a tier='priority' primitive that hasn't
  // been deployed is the highest-leverage next step.
  if (priorities.length > 0 && deployed < primitives.length) {
    const top = [...priorities].sort((a, b) => b.leverage - a.leverage)[0];
    return {
      title: `Install "${top.title}"`,
      reason: `Top-priority charter gap · ${top.component} component · est. ${top.effort_minutes < 60 ? `${top.effort_minutes}m` : `~${Math.round(top.effort_minutes / 60)}h`}`,
    };
  }

  // 2. Empty practice dimension — name the first one that has no entries.
  const dims: PracticeDim[] = ['shipped', 'citations', 'transmission', 'reading', 'techniques'];
  for (const d of dims) {
    let empty = false;
    if (d === 'techniques') {
      const t = practice.techniques;
      empty = (t.adopted + t.candidate + t.null_result) === 0;
    } else {
      empty = practice[d].count === 0;
    }
    if (empty) {
      return {
        title: `Open your ${DIM_DISPLAY[d]} dimension`,
        reason: nextStepReason(d),
      };
    }
  }

  // 3. Stale dimension — past the "due" threshold for any dim.
  for (const d of dims) {
    const slice = practice[d];
    const daysAgo = slice.last_days_ago;
    if (daysAgo != null && daysAgo > PRACTICE_THRESHOLDS[d].due) {
      return {
        title: `Refresh ${DIM_DISPLAY[d]}`,
        reason: `Last entry ${daysAgo}d ago — past the ${PRACTICE_THRESHOLDS[d].due}d staleness threshold.`,
      };
    }
  }

  // 4. Recent installs but doctrine still light — keep building.
  const recent7d = actions.filter((a) => {
    const ts = a.applied_at ?? a.created_at;
    if (!ts) return false;
    return new Date(ts).getTime() >= Date.now() - 7 * 86_400_000 && a.status === 'applied';
  }).length;
  return {
    title: 'Keep the cadence',
    reason: recent7d > 0
      ? `${recent7d} install${recent7d === 1 ? '' : 's'} this week — practice cadence is live.`
      : 'No installs this week — pick the next priority primitive when ready.',
  };
}

function nextStepReason(d: PracticeDim): string {
  switch (d) {
    case 'shipped':      return 'Convert one technique into a public-facing artefact.';
    case 'citations':    return 'Reference any past technique in a new piece of work.';
    case 'transmission': return 'Share one technique with a teammate or mentee.';
    case 'reading':      return 'Add one source to ~/dna/reading-log.';
    case 'techniques':   return 'Adopt one new technique from the registry.';
  }
}

function DiagnosisRow({ archetype, nextStep }: { archetype: Archetype; nextStep: NextStep }) {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {/* Archetype card */}
      <div className="flex flex-col gap-1.5 rounded-md border bg-chart-2/[0.04] p-3">
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
          <Trophy className="h-3 w-3 text-chart-2" />
          Archetype
        </div>
        <div className="text-base font-semibold leading-tight text-foreground">
          You're a {archetype.label}
        </div>
        <p className="text-[11px] leading-snug text-muted-foreground">
          {archetype.blurb}
        </p>
        {archetype.inactive.length > 0 && archetype.label !== 'Unstarted' && (
          <div className="num mt-1 text-[10px] text-muted-foreground">
            Quiet dimensions:{' '}
            <span className="text-foreground">
              {archetype.inactive.map((d) => DIM_DISPLAY[d]).join(' · ')}
            </span>
          </div>
        )}
      </div>

      {/* Next-step card */}
      <div className="flex flex-col gap-1.5 rounded-md border border-chart-1/30 bg-chart-1/[0.06] p-3">
        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
          <CheckCircle2 className="h-3 w-3 text-chart-1" />
          Next step
        </div>
        <div className="text-base font-semibold leading-tight text-foreground">
          {nextStep.title}
        </div>
        <p className="text-[11px] leading-snug text-muted-foreground">
          {nextStep.reason}
        </p>
      </div>
    </div>
  );
}

// ─── Mini 1 — Practice scoreboard ──────────────────────────────────────────

function PracticeMini({ practice }: { practice: PracticeResponse | undefined }) {
  if (!practice) {
    return (
      <MiniShell title="Practice">
        <p className="text-[11px] italic text-muted-foreground">No practice data yet.</p>
      </MiniShell>
    );
  }

  // Each row carries an optional "last headline" so hovering reveals the
  // most recent entry's title — narrative depth without breaking the
  // compact 5-row layout. Techniques has no entries exposed; falls back to
  // a status mix.
  const rows: {
    dim: PracticeDim;
    label: string;
    metric: string;
    sub: string;
    daysAgo: number | null;
    lastTitle: string | null;
    lastUrl: string | null;
  }[] = [
    {
      dim: 'techniques',
      label: 'Techniques',
      metric: `${formatCount(practice.techniques.adopted)}/${formatCount(practice.techniques.candidate)}`,
      sub: relativeFromDays(practice.techniques.last_days_ago),
      daysAgo: practice.techniques.last_days_ago,
      lastTitle: `${formatCount(practice.techniques.adopted)} adopted · ${formatCount(practice.techniques.candidate)} candidate · ${formatCount(practice.techniques.null_result)} null`,
      lastUrl: null,
    },
    {
      dim: 'reading',
      label: 'Reading',
      metric: formatCount(practice.reading.count),
      sub: relativeFromDays(practice.reading.last_days_ago),
      daysAgo: practice.reading.last_days_ago,
      lastTitle: lastEntryField(practice.reading.entries, 'title'),
      lastUrl: lastEntryField(practice.reading.entries, 'url'),
    },
    {
      dim: 'shipped',
      label: 'Shipped',
      metric: formatCount(practice.shipped.count),
      sub: relativeFromDays(practice.shipped.last_days_ago),
      daysAgo: practice.shipped.last_days_ago,
      lastTitle: lastEntryField(practice.shipped.entries, 'title'),
      lastUrl: lastEntryField(practice.shipped.entries, 'url'),
    },
    {
      dim: 'citations',
      label: 'Citations',
      metric: formatCount(practice.citations.count),
      sub: relativeFromDays(practice.citations.last_days_ago),
      daysAgo: practice.citations.last_days_ago,
      lastTitle: lastEntryField(practice.citations.entries, 'cited_by'),
      lastUrl: lastEntryField(practice.citations.entries, 'url'),
    },
    {
      dim: 'transmission',
      label: 'Transmission',
      metric: formatCount(practice.transmission.count),
      sub: relativeFromDays(practice.transmission.last_days_ago),
      daysAgo: practice.transmission.last_days_ago,
      lastTitle: lastEntryField(practice.transmission.entries, 'mentee'),
      lastUrl: null,
    },
  ];

  return (
    <MiniShell title="Practice · 90d">
      <ul className="flex flex-col gap-1.5">
        {rows.map((r) => {
          const Icon = PRACTICE_ICONS[r.dim];
          const dotMark = practiceDot(r.daysAgo, r.dim);
          const row = (
            <li className="flex items-baseline justify-between gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1.5 truncate text-foreground/85">
                <Icon className="h-3 w-3 text-muted-foreground" />
                {r.label}
              </span>
              <span className="num inline-flex items-center gap-1 shrink-0 tabular-nums text-foreground">
                <span className={cn('text-[12px] leading-none', dotColor(r.daysAgo, r.dim))}>{dotMark}</span>
                {r.metric}
                <span className="text-[10px] text-muted-foreground">· {r.sub}</span>
              </span>
            </li>
          );
          if (!r.lastTitle) return <div key={r.dim}>{row}</div>;
          return (
            <Tooltip key={r.dim}>
              <TooltipTrigger asChild><div>{row}</div></TooltipTrigger>
              <TooltipContent side="left" className="max-w-[300px]">
                <div className="space-y-1 text-[11px] leading-snug">
                  <p className="font-medium text-foreground">Last: {r.lastTitle}</p>
                  {r.lastUrl ? <p className="text-muted-foreground break-all">{r.lastUrl}</p> : null}
                </div>
              </TooltipContent>
            </Tooltip>
          );
        })}
      </ul>
    </MiniShell>
  );
}

function lastEntryField(entries: Record<string, unknown>[], field: string): string | null {
  if (entries.length === 0) return null;
  const v = entries[entries.length - 1][field];
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function practiceDot(daysAgo: number | null, dim: PracticeDim): string {
  if (daysAgo === null) return '○';
  if (daysAgo <= PRACTICE_THRESHOLDS[dim].healthy) return '◉';
  if (daysAgo <= PRACTICE_THRESHOLDS[dim].due) return '◐';
  return '○';
}

function dotColor(daysAgo: number | null, dim: PracticeDim): string {
  if (daysAgo === null) return 'text-muted-foreground/60';
  if (daysAgo <= PRACTICE_THRESHOLDS[dim].healthy) return 'text-chart-2';
  if (daysAgo <= PRACTICE_THRESHOLDS[dim].due) return 'text-chart-1';
  return 'text-muted-foreground/60';
}

function relativeFromDays(daysAgo: number | null): string {
  if (daysAgo === null) return '—';
  if (daysAgo === 0) return 'today';
  if (daysAgo === 1) return '1d ago';
  return `${daysAgo}d ago`;
}

// ─── Mini 2 — Knowledge breadth ─────────────────────────────────────────────

function KnowledgeBreadthMini({ primitives }: { primitives: CharterPrimitive[] }) {
  const counts = useMemo(() => {
    const c: Record<TierKey, number> = {
      deployed: 0, priority: 0, candidate: 0, consider: 0, monitor: 0,
    };
    for (const p of primitives) c[p.tier] += 1;
    return c;
  }, [primitives]);

  const total = primitives.length;
  const deployed = counts.deployed;
  const pct = total > 0 ? deployed / total : 0;

  // Empty doctrine — the previous "0 of 0 · 0% of doctrine" read as
  // misleading data (you can't have 0% of zero). Special-case to a
  // genuine empty state with a directional nudge.
  if (total === 0) {
    return (
      <MiniShell title="Knowledge breadth">
        <div className="flex flex-col gap-2">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">deployed</div>
            <div className="num text-lg font-semibold tracking-tight text-muted-foreground">—</div>
          </div>
          <p className="text-[11px] leading-snug text-muted-foreground">
            Doctrine YAML hasn't mapped any primitives yet. Extend{' '}
            <code className="rounded bg-muted px-1 font-mono text-[10px]">harness-doctrine-map.yml</code>{' '}
            to start tracking coverage.
          </p>
        </div>
      </MiniShell>
    );
  }

  return (
    <MiniShell title="Knowledge breadth">
      <div className="flex flex-col gap-2">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">deployed</div>
          <div className="num text-lg font-semibold tracking-tight">
            {formatCount(deployed)} <span className="text-xs text-muted-foreground">of {formatCount(total)}</span>
          </div>
          <div className="num text-[10px] text-muted-foreground">{formatPercent(pct)} of doctrine</div>
        </div>
        <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted/40">
          {TIER_LABEL.map((tier) => {
            const value = counts[tier];
            if (value === 0) return null;
            const width = total > 0 ? (value / total) * 100 : 0;
            return (
              <Tooltip key={tier}>
                <TooltipTrigger asChild>
                  <div
                    className={cn('h-full', TIER_TONE[tier])}
                    style={{ width: `${width}%` }}
                    aria-label={`${tier}: ${value}`}
                  />
                </TooltipTrigger>
                <TooltipContent side="top" className="max-w-[260px]">
                  <p className="text-[11px] leading-snug">
                    <strong className="text-foreground">{tier}</strong> — {formatCount(value)} primitives ·{' '}
                    {tier === 'deployed' ? 'live in your harness'
                      : tier === 'priority' ? 'top doctrine gaps to install next'
                      : tier === 'candidate' ? 'mapped but not yet activated'
                      : tier === 'consider' ? 'low-pain or low-confidence picks'
                      : 'tracked, no immediate action'}
                  </p>
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
        <ChartLegend items={TIER_LEGEND} className="text-[9px]" />
      </div>
    </MiniShell>
  );
}

// ─── Mini 4 — Personal bests ───────────────────────────────────────────────

function PersonalBestsMini({
  actions,
  days,
}: {
  actions: ActionLogRow[];
  days: UsageDay[];
}) {
  const bests = useMemo(() => computePersonalBests(actions, days), [actions, days]);

  return (
    <MiniShell title="Personal bests">
      <ul className="space-y-2">
        <li>
          <StatBox
            kicker="Lowest $/task"
            value={bests.lowestCost.value}
            sub={bests.lowestCost.sub}
            tone="positive"
          />
        </li>
        <li>
          <StatBox
            kicker="Best cache hit"
            value={bests.bestCache.value}
            sub={bests.bestCache.sub}
            tone="primary"
          />
        </li>
        <li>
          <StatBox
            kicker="Longest streak"
            value={bests.longestStreak.value}
            sub={bests.longestStreak.sub}
            tone="peak"
          />
        </li>
      </ul>
    </MiniShell>
  );
}

function computePersonalBests(
  actions: ActionLogRow[],
  days: UsageDay[],
): {
  lowestCost: { value: string; sub: string };
  bestCache: { value: string; sub: string };
  longestStreak: { value: string; sub: string };
} {
  // Lowest $/session — across the 30-day window, find the day with min cost
  // per session (sessions ≥ 1 to avoid divide-by-zero noise).
  let lowestDay: UsageDay | null = null;
  let lowestRate = Infinity;
  for (const d of days) {
    if (d.sessions < 1) continue;
    const rate = d.cost_usd / d.sessions;
    if (rate > 0 && rate < lowestRate) { lowestRate = rate; lowestDay = d; }
  }

  // Highest cache-hit ratio — find the day with peak cache_read / billable.
  let bestDay: UsageDay | null = null;
  let bestRatio = 0;
  for (const d of days) {
    const billable = d.input_tokens + d.cache_create_tokens + d.cache_read_tokens;
    if (billable < 1000) continue;
    const ratio = d.cache_read_tokens / billable;
    if (ratio > bestRatio) { bestRatio = ratio; bestDay = d; }
  }

  // Longest streak — derived from action-log applied_at days.
  const streakDays = new Set<string>();
  for (const a of actions) {
    if (a.status !== 'applied') continue;
    const ts = a.applied_at ?? a.created_at;
    if (!ts) continue;
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) continue;
    streakDays.add(localDateKey(d));
  }
  const longest = computeLongestRun(streakDays);

  // Find the date the longest run *ended* — best human-readable anchor.
  const endDate = findLongestRunEnd(streakDays, longest);

  return {
    lowestCost: lowestDay
      ? {
          value: formatCost(lowestRate),
          sub: `on ${lowestDay.date}`,
        }
      : { value: '—', sub: 'no qualifying days' },
    bestCache: bestDay
      ? {
          value: formatPercentRaw(bestRatio * 100),
          sub: `on ${bestDay.date}`,
        }
      : { value: '—', sub: 'no qualifying days' },
    longestStreak: longest > 0
      ? {
          value: `${longest} days`,
          sub: endDate ? `ending ${endDate}` : 'ever',
        }
      : { value: '—', sub: 'no streak yet' },
  };
}

function computeLongestRun(days: Set<string>): number {
  if (days.size === 0) return 0;
  const sorted = Array.from(days).sort();
  let longest = 1;
  let run = 1;
  for (let i = 1; i < sorted.length; i++) {
    const prev = parseDateKey(sorted[i - 1]);
    const curr = parseDateKey(sorted[i]);
    const dayDiff = Math.round((curr.getTime() - prev.getTime()) / 86_400_000);
    if (dayDiff === 1) { run += 1; longest = Math.max(longest, run); }
    else { run = 1; }
  }
  return longest;
}

function findLongestRunEnd(days: Set<string>, target: number): string | null {
  if (days.size === 0 || target === 0) return null;
  const sorted = Array.from(days).sort();
  let run = 1;
  let bestEnd: string | null = null;
  for (let i = 1; i < sorted.length; i++) {
    const prev = parseDateKey(sorted[i - 1]);
    const curr = parseDateKey(sorted[i]);
    const dayDiff = Math.round((curr.getTime() - prev.getTime()) / 86_400_000);
    if (dayDiff === 1) {
      run += 1;
      if (run === target) bestEnd = sorted[i];
    } else {
      run = 1;
    }
  }
  return bestEnd;
}

// ─── Shell + helpers ───────────────────────────────────────────────────────

function MiniShell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col gap-2 rounded-md border bg-muted/20 p-3">
      <div className="flex items-center gap-1.5">
        <Trophy className="h-3 w-3 text-muted-foreground" aria-hidden />
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{title}</span>
      </div>
      <div className="flex-1">{children}</div>
    </div>
  );
}

function buildEngineerTakeaway(
  practice: PracticeResponse | undefined,
  primitives: CharterPrimitive[],
  actions: ActionLogRow[],
): string {
  if (!practice) return 'No practice data yet — log an entry in ~/dna to seed the scoreboard.';
  const deployed = primitives.filter((p) => p.tier === 'deployed').length;
  const total = primitives.length;
  const pct = total > 0 ? Math.round((deployed / total) * 100) : 0;
  const recent7d = actions.filter((a) => {
    const ts = a.applied_at ?? a.created_at;
    if (!ts) return false;
    const t = new Date(ts).getTime();
    return !Number.isNaN(t) && t >= Date.now() - 7 * 24 * 60 * 60_000;
  }).length;
  if (recent7d > 0) {
    return `${pct}% doctrine deployed · ${recent7d} harness change${recent7d === 1 ? '' : 's'} this week — practice cadence is live.`;
  }
  return `${pct}% doctrine deployed · no installs this week — pick a priority and ship one.`;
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

