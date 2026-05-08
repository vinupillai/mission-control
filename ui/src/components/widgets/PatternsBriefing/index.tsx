import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Inbox, Wrench, Sparkles, Brain, FileText, Terminal, Bot, ShieldAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { usePatternsIntelligence } from '@/hooks/useApi';
import { formatCost, formatDuration, formatTokens, formatCount } from '@/lib/format';
import { pushReturnContext } from '@/lib/return-context';
import type {
  ActionKind,
  PatternEvidence,
  PatternIntelligence,
  PatternRange,
} from '@/lib/api';
import { cn } from '@/lib/utils';
import { CaseRow } from './CaseRow';
import { AuditPulse } from './AuditPulse';

/**
 * Patterns intelligence — single-card layout. The Library hub tab strip is
 * the only navigation above this surface; everything else lives inside one
 * outer <Card> so the IA reads cleanly:
 *
 *   1. Card header — kicker + title + summary line (left), range tabs
 *      (7d / 30d / all) right-aligned. A 2px progress bar pulses on top
 *      while a new range is in flight and the prior range is still on screen.
 *   2. Separator divides header from body.
 *   3. Group tab strip (Hooks / Skills / Memory / …) — primary navigation
 *      INSIDE the briefing card. Strong active state (chart-1 ring + tint)
 *      mirrors PatternDetailPage's instance tabs so the visual language is
 *      consistent across the patterns surfaces.
 *   4. Active group section — title + description + 2-line case rows.
 *   5. Audit pulse — closing-loop feed of recently-applied actions.
 *
 * Per-row interaction: clicking the row body navigates to `/patterns/$id`
 * (full-canvas detail page); the Apply button opens <ActionConfirmSheet>
 * directly. Per-row preview line varies per kind (cache_bust shows session
 * count + cache-create tokens, stuck_loop shows iter count + duration +
 * breakout, skill_emergence shows occurrences across sessions).
 */
export function PatternsBriefing() {
  const [range, setRange] = useState<PatternRange>('30d');
  const { data, isFetching } = usePatternsIntelligence(range);

  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { tab?: string; group?: string };

  const patterns = data?.patterns ?? [];
  const summary = data?.summary;
  // First-load (no data anywhere) → full layout skeleton. Subsequent range
  // switches keep `data` populated via `placeholderData: (prev) => prev`, so
  // the skeleton never re-fires and the user sees the previous range's data
  // with a subtle refreshing pulse on the header tabs while the new range
  // streams in.
  const isFirstLoad = !data;
  const isRefreshingRange = isFetching && !!data;

  const groups = useMemo(() => groupByAction(patterns), [patterns]);
  const visibleGroups = GROUP_ORDER
    .map((g) => ({ ...g, patterns: groups[g.action] ?? [] }))
    .filter((g) => g.patterns.length > 0);

  // Default group resolves at render time. Highest aggregate impact wins;
  // ties break toward Hooks (cost-recovery wins) > Skills > Memory > rest.
  // Returns GroupAction (ActionKind | 'review') since instruction_decay
  // patterns route to the new Review verb tab.
  const defaultGroup = useMemo<GroupAction | null>(() => {
    if (visibleGroups.length === 0) return null;
    const ranked = [...visibleGroups].sort((a, b) => {
      const aImpact = a.patterns.reduce((sum, p) => sum + normaliseImpact(p), 0);
      const bImpact = b.patterns.reduce((sum, p) => sum + normaliseImpact(p), 0);
      if (bImpact !== aImpact) return bImpact - aImpact;
      return TIE_BREAK[a.action] - TIE_BREAK[b.action];
    });
    return ranked[0].action;
  }, [visibleGroups]);

  const requested = search.group as GroupAction | undefined;
  const activeGroup: GroupAction | null =
    requested && visibleGroups.some((g) => g.action === requested)
      ? requested
      : defaultGroup;

  const setActiveGroup = (g: GroupAction) => {
    navigate({
      to: '/library',
      search: { tab: search.tab ?? 'patterns', group: g } as never,
    });
  };

  // Row click → navigate to the canonical detail route. The Sheet is gone:
  // detail lives at `/patterns/$id`, with the briefing's range + active group
  // forwarded so the breadcrumb back-link restores exact context. We also
  // push a return-context so the global ReturnBanner can guide the user back
  // (and pick up tab/range filter state preserved in the source URL).
  const openPattern = (p: PatternIntelligence) => {
    const back = window.location.pathname + window.location.search;
    const key = pushReturnContext({
      label: `Pattern · ${p.id}`,
      to: back,
    });
    navigate({
      to: '/patterns/$id',
      params: { id: p.id },
      search: {
        range,
        group: activeGroup ?? undefined,
        return: key,
      } as never,
    });
  };

  const activeGroupView = activeGroup
    ? visibleGroups.find((g) => g.action === activeGroup) ?? null
    : null;

  // Hottest pattern across every group — names the single highest-impact case
  // so the header sentence stops being a roll-up of counts. Computed BEFORE
  // the first-load early return so the hook order stays stable across renders
  // (rules-of-hooks: every render must call the same hooks in the same order).
  const hottest = useMemo<PatternIntelligence | null>(() => {
    if (patterns.length === 0) return null;
    return [...patterns].sort((a, b) => normaliseImpact(b) - normaliseImpact(a))[0];
  }, [patterns]);

  if (isFirstLoad) {
    return (
      <div className="space-y-8">
        <PatternsBriefingSkeleton />
      </div>
    );
  }

  const totalCost = summary?.total_potential_impact.cost_usd ?? 0;
  const totalMin = summary?.total_potential_impact.time_minutes ?? 0;
  const totalPatterns = summary?.total_patterns ?? 0;

  return (
    <div className="space-y-8">
      <Card className="relative overflow-hidden">
        {/* Range-switch refreshing bar — appears only while a new range is in
            flight AND prior data is still on screen. Sits flush at the top so
            the layout doesn't shift when it shows/hides. */}
        {isRefreshingRange && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 h-0.5 overflow-hidden bg-muted/40"
          >
            <div className="h-full w-1/3 animate-pulse bg-chart-1" />
          </div>
        )}

        <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 p-4 pb-3 md:items-center">
          <div className="min-w-0 space-y-1">
            <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Forensic intelligence briefing
            </p>
            <CardTitle className="text-sm font-semibold tracking-tight">
              Patterns intelligence
            </CardTitle>
            <CardDescription className="text-xs">
              {buildNarrative({ totalPatterns, totalCost, totalMin, range, hottest })}
            </CardDescription>
          </div>
          <Tabs value={range} onValueChange={(v) => setRange(v as PatternRange)}>
            <TabsList>
              <TabsTrigger value="7d">7d</TabsTrigger>
              <TabsTrigger value="30d">30d</TabsTrigger>
              <TabsTrigger value="all">All</TabsTrigger>
            </TabsList>
          </Tabs>
        </CardHeader>

        <Separator />

        <CardContent className="space-y-4 p-4">
          {visibleGroups.length === 0 || !activeGroupView ? (
            <EmptyState range={range} />
          ) : (
            <>
              <GroupTabStrip
                groups={visibleGroups}
                active={activeGroupView.action}
                onChange={setActiveGroup}
              />
              <ActiveGroupSection group={activeGroupView} onOpen={openPattern} />
            </>
          )}

          <Separator />

          <AuditPulse />
        </CardContent>
      </Card>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Header narrative — one summary line under the title.

function buildNarrative({
  totalPatterns,
  totalCost,
  totalMin,
  range,
  hottest,
}: {
  totalPatterns: number;
  totalCost: number;
  totalMin: number;
  range: PatternRange;
  hottest: PatternIntelligence | null;
}): string {
  if (totalPatterns === 0) {
    return 'No exploitable patterns detected in this window. The harness is operating cleanly — keep moving.';
  }
  const bits: string[] = [`${totalPatterns} pattern${totalPatterns === 1 ? '' : 's'} from ${range}`];
  if (totalCost > 0) bits.push(`${formatCost(totalCost)} recoverable`);
  if (totalMin > 0) bits.push(`${formatDuration(totalMin * 60_000)} recoverable`);
  // Name the hottest pattern so the line points at a specific case, not a
  // generic count. The CaseRow below carries the apply CTA.
  if (hottest) bits.push(`hottest: ${hottest.title}`);
  return bits.join(' · ');
}

// ────────────────────────────────────────────────────────────────────────────
// Group tab strip — primary navigation INSIDE the briefing card. Active state
// matches PatternDetailPage's instance tabs (chart-1 tint + ring) so users
// recognise "this is the patterns surface" wherever they see it.

function GroupTabStrip({
  groups,
  active,
  onChange,
}: {
  groups: GroupView[];
  active: GroupAction;
  onChange: (g: GroupAction) => void;
}) {
  return (
    <Tabs value={active} onValueChange={(v) => onChange(v as ActionKind)}>
      <TabsList className="inline-flex h-auto w-max flex-nowrap gap-1 bg-transparent p-0">
        {groups.map((g) => (
          <TabsTrigger
            key={g.action}
            value={g.action}
            className={cn(
              'h-auto shrink-0 gap-2 whitespace-nowrap rounded-md border border-border bg-card px-3 py-2 text-muted-foreground transition-colors',
              'hover:text-foreground',
              'data-[state=active]:bg-chart-1/10 data-[state=active]:text-chart-1',
              'data-[state=active]:ring-1 data-[state=active]:ring-chart-1/40',
              'data-[state=active]:shadow-none',
            )}
          >
            <span className={cn('flex h-4 w-4 items-center justify-center', g.iconClass)}>
              {g.icon}
            </span>
            <span>{g.tabLabel}</span>
            <Badge
              variant="secondary"
              className="num h-4 min-w-[1.25rem] justify-center px-1 text-[10px] tabular-nums"
            >
              {g.patterns.length}
            </Badge>
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Active group section — title + description + 2-line case rows. No nested
// card; the rows live directly inside the outer briefing card's content.

function ActiveGroupSection({
  group,
  onOpen,
}: {
  group: GroupView;
  onOpen: (p: PatternIntelligence) => void;
}) {
  const sorted = useMemo(
    () => [...group.patterns].sort((a, b) => normaliseImpact(b) - normaliseImpact(a)),
    [group.patterns],
  );

  return (
    <div className="space-y-3">
      <div className="flex items-start gap-3">
        <span
          className={cn(
            'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center',
            group.iconClass,
          )}
        >
          {group.icon}
        </span>
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold tracking-tight">{group.title}</h3>
            <Badge
              variant="secondary"
              className="num h-4 min-w-[1.25rem] justify-center px-1 text-[10px] tabular-nums"
            >
              {sorted.length}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">{group.description}</p>
        </div>
      </div>
      <div className="divide-y divide-border overflow-hidden rounded-md border">
        {sorted.map((p) => (
          <CaseRow
            key={p.id}
            pattern={p}
            onSelect={() => onOpen(p)}
            previewLine={buildPreviewLine(p)}
          />
        ))}
      </div>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Group taxonomy — one entry per supported action verb. Pattern kinds map
// into action verbs; future kinds slot into existing groups (claude_md,
// command, agent) without restructuring.

/** GroupAction extends ActionKind with `'review'` — the no-install verb
 *  used by `instruction_decay` patterns whose remediation is *open the
 *  flagged session and look*, not *install a primitive*. */
type GroupAction = ActionKind | 'review';

type GroupDef = {
  action: GroupAction;
  /** Long form used as the active-section heading. */
  title: string;
  /** Short form used in the group tab strip. */
  tabLabel: string;
  description: string;
  icon: ReactNode;
  iconClass: string;
};

type GroupView = GroupDef & { patterns: PatternIntelligence[] };

const GROUP_ORDER: GroupDef[] = [
  {
    action: 'hook',
    title: 'Hooks to add',
    tabLabel: 'Hooks',
    description:
      'Hooks strip noise from tool output and prevent cache invalidation. Each adds a `PostToolUse` rule that runs automatically.',
    icon: <Wrench className="h-4 w-4" />,
    iconClass: 'text-chart-5',
  },
  {
    action: 'skill',
    title: 'Skills to seal',
    tabLabel: 'Skills',
    description:
      'Skills codify recurring tool sequences as one-command workflows. Each becomes a `/<command>` you can invoke directly.',
    icon: <Sparkles className="h-4 w-4" />,
    iconClass: 'text-chart-2',
  },
  {
    action: 'memory',
    title: 'Memory to enrich',
    tabLabel: 'Memory',
    description:
      'Memory entries teach future sessions to recognise stuck-loop signatures and break out faster. Saved to your project memory.',
    icon: <Brain className="h-4 w-4" />,
    iconClass: 'text-chart-1',
  },
  {
    action: 'claude_md',
    title: 'CLAUDE.md rules to add',
    tabLabel: 'CLAUDE.md',
    description:
      'CLAUDE.md rules capture preferences and conventions Claude should always follow. Appended to your project or global instructions.',
    icon: <FileText className="h-4 w-4" />,
    iconClass: 'text-chart-3',
  },
  {
    action: 'command',
    title: 'Slash commands to save',
    tabLabel: 'Commands',
    description:
      'Slash-commands save recurring prompt templates as `/<name>`. Reusable from any session.',
    icon: <Terminal className="h-4 w-4" />,
    iconClass: 'text-chart-4',
  },
  {
    action: 'agent',
    title: 'Agents to spin up',
    tabLabel: 'Agents',
    description:
      'Agents codify recurring task structures as standalone subagents you can dispatch.',
    icon: <Bot className="h-4 w-4" />,
    iconClass: 'text-foreground/80',
  },
  {
    action: 'review',
    title: 'Sessions to review',
    tabLabel: 'Review',
    description:
      'Sessions where the LLM auditor detected instruction-decay — tasks the agent silently dropped, rules it later violated, or claims it made without follow-through. Click any row to open the flagged session.',
    icon: <ShieldAlert className="h-4 w-4" />,
    iconClass: 'text-destructive',
  },
];

// Tie-break order for default-group resolution when aggregate impacts are
// equal. Cost-recovery (Hooks) wins over Skills, which win over Memory.
// Review sits last — informational, not installable.
const TIE_BREAK: Record<GroupAction, number> = {
  hook: 0, skill: 1, memory: 2, claude_md: 3, command: 4, agent: 5, review: 6,
};

function groupByAction(patterns: PatternIntelligence[]): Record<GroupAction, PatternIntelligence[]> {
  const out: Record<GroupAction, PatternIntelligence[]> = {
    hook: [], skill: [], memory: [], claude_md: [], command: [], agent: [], review: [],
  };
  for (const p of patterns) {
    const action = resolveAction(p);
    if (!action) continue;
    out[action].push(p);
  }
  return out;
}

// Resolve a pattern to its action group. Prefer the server's recommended
// action (it knows best); fall back to kind-derived defaults so patterns
// without a recommendation still land in the right bucket.
function resolveAction(p: PatternIntelligence): GroupAction | null {
  if (p.recommended_action) return p.recommended_action.kind;
  switch (p.kind) {
    case 'cache_bust':        return 'hook';
    case 'skill_emergence':   return 'skill';
    case 'stuck_loop':        return 'memory';
    case 'instruction_decay': return 'review';
  }
}

// Normalise impact for in-group ordering (highest leverage first).
function normaliseImpact(p: PatternIntelligence): number {
  switch (p.impact.kind) {
    case 'cost':   return p.impact.estimate;
    case 'time':   return p.impact.estimate;
    case 'errors': return p.impact.estimate;
  }
}

// ────────────────────────────────────────────────────────────────────────────
// Per-row preview line — varies per kind. Pulls real numbers off the evidence
// payload so each row earns its second line. Falls back gracefully when the
// detector hasn't populated the relevant fields.

function buildPreviewLine(p: PatternIntelligence): string {
  const evidence = p.evidence ?? [];
  const sessions = new Set(evidence.map((e) => e.session_id)).size;

  switch (p.kind) {
    case 'cache_bust': {
      const top = [...evidence].sort((a, b) => {
        const at = (a.detail as { tokens?: number }).tokens ?? 0;
        const bt = (b.detail as { tokens?: number }).tokens ?? 0;
        return bt - at;
      })[0];
      const topTokens = (top?.detail as { tokens?: number } | undefined)?.tokens ?? 0;
      const sessionsLabel = `${sessions} session${sessions === 1 ? '' : 's'} affected`;
      return topTokens > 0
        ? `${sessionsLabel} · ${formatTokens(topTokens)} cache-create on top occurrence`
        : sessionsLabel;
    }

    case 'stuck_loop': {
      // Largest instance surfaces the worst-case loop. Breakout is the most
      // common breakout tool across instances (more reliable signal than the
      // top instance alone).
      const top = [...evidence].sort((a, b) => {
        const ac = (a.detail as { count?: number }).count ?? 0;
        const bc = (b.detail as { count?: number }).count ?? 0;
        return bc - ac;
      })[0];
      const topDetail = (top?.detail ?? {}) as {
        count?: number;
        duration_ms?: number;
      };
      const breakoutCounts = new Map<string, number>();
      for (const e of evidence) {
        const bt = (e.detail as { breakout_tool?: string | null }).breakout_tool;
        if (bt) breakoutCounts.set(bt, (breakoutCounts.get(bt) ?? 0) + 1);
      }
      const topBreakout = [...breakoutCounts.entries()]
        .sort((a, b) => b[1] - a[1])[0]?.[0];

      const bits: string[] = [];
      if (topDetail.count != null && topDetail.duration_ms != null) {
        bits.push(`${formatCount(topDetail.count)} instances over ${formatDuration(topDetail.duration_ms)}`);
      } else if (evidence.length > 0) {
        bits.push(`${evidence.length} instance${evidence.length === 1 ? '' : 's'} recorded`);
      }
      if (topBreakout) bits.push(`breaks via ${topBreakout}`);
      return bits.join(' · ') || `${sessions} session${sessions === 1 ? '' : 's'} stuck`;
    }

    case 'skill_emergence': {
      const occurrences = evidence.length;
      return `${formatCount(occurrences)} occurrence${occurrences === 1 ? '' : 's'} across ${sessions} session${sessions === 1 ? '' : 's'}`;
    }

    case 'instruction_decay': {
      const tasks = evidence.filter((e) => (e.detail as { kind?: string }).kind === 'task' || (e as PatternEvidence & { kind?: string }).kind === 'task').length;
      const drops = evidence.filter((e) => (e.detail as { kind?: string }).kind === 'silent_drop' || (e as PatternEvidence & { kind?: string }).kind === 'silent_drop').length;
      const violations = evidence.filter((e) => (e.detail as { kind?: string }).kind === 'rule_violation' || (e as PatternEvidence & { kind?: string }).kind === 'rule_violation').length;
      const bits: string[] = [];
      if (tasks) bits.push(`${tasks} task${tasks === 1 ? '' : 's'} skipped`);
      if (drops) bits.push(`${drops} silent drop${drops === 1 ? '' : 's'}`);
      if (violations) bits.push(`${violations} rule violation${violations === 1 ? '' : 's'}`);
      return bits.join(' · ') || `${evidence.length} signal${evidence.length === 1 ? '' : 's'} flagged`;
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────

/**
 * Layout-shaped skeleton — mirrors the single-card layout so the page
 * structure is recognisable from t=0 and nothing shifts when data lands:
 *
 *   1. Card header  → kicker + title + description + range tabs
 *   2. Group tab strip placeholders (4 chips)
 *   3. Active group section header (icon + title + description)
 *   4. 5 case-row placeholders inside a bordered list
 *   5. AuditPulse placeholder at the bottom (its own internal skeleton when
 *      it owns its loading state, but here we render a shape stub so the
 *      outer card height matches the loaded layout)
 */
function PatternsBriefingSkeleton() {
  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 p-4 pb-3 md:items-center">
        <div className="min-w-0 flex-1 space-y-2">
          <Skeleton className="h-2.5 w-40" />
          <Skeleton className="h-4 w-56" />
          <Skeleton className="h-3 w-72" />
        </div>
        <Skeleton className="h-9 w-48 shrink-0 rounded-md" />
      </CardHeader>

      <Separator />

      <CardContent className="space-y-4 p-4">
        {/* Group tab strip */}
        <div className="flex flex-wrap gap-1">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-9 w-24 rounded-md" />
          ))}
        </div>

        {/* Active group section header */}
        <div className="flex items-start gap-3">
          <Skeleton className="mt-0.5 h-5 w-5 shrink-0 rounded" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton className="h-4 w-1/4" />
            <Skeleton className="h-3 w-3/4" />
          </div>
        </div>

        {/* Case rows */}
        <div className="divide-y divide-border overflow-hidden rounded-md border">
          {Array.from({ length: 5 }).map((_, i) => (
            <div
              key={i}
              className="flex min-h-16 items-center gap-2.5 px-3 py-2.5"
            >
              <Skeleton className="h-8 w-[3px] shrink-0 rounded-full" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Skeleton className="h-4 w-1/2" />
                  <Skeleton className="h-4 w-20 shrink-0 rounded-full" />
                </div>
                <Skeleton className="h-3 w-2/3" />
              </div>
              <Skeleton className="h-6 w-14 shrink-0 rounded-md" />
            </div>
          ))}
        </div>

        <Separator />

        {/* Audit pulse placeholder — shape stub so the outer card height
            doesn't pop when the real <AuditPulse> mounts. */}
        <div className="space-y-2">
          <Skeleton className="h-3 w-32" />
          <Skeleton className="h-3 w-2/3" />
          <div className="space-y-1">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-7 w-full rounded-md" />
            ))}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function EmptyState({ range }: { range: PatternRange }) {
  return (
    <div className="flex flex-col items-center gap-3 py-8 text-center text-sm text-muted-foreground">
      <Inbox className="h-6 w-6 opacity-50" />
      <div>
        No patterns detected in the <span className="font-mono">{range}</span> window.
      </div>
      <div className="max-w-md text-xs">
        The forensic detectors look for cache-bust noise, stuck loops, and
        emergent skills. They activate as soon as session telemetry shows
        enough recurrence to be statistically interesting.
      </div>
    </div>
  );
}
