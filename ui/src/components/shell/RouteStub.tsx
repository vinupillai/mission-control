import { lazy, Suspense, useEffect, useMemo } from 'react';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { SmartBack } from '@/components/shell/SmartBack';
import { ArrowRight, ArrowUpRight, TrendingUp, Coins, Zap, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { tabsByHub, type Hub } from '@/lib/routes';
import { useDrillNav } from '@/lib/use-drill-nav';
import { useSummary, useUsage, useSessions, useBaseline, useRuntimes } from '@/hooks/useApi';
import { useManifest, useActiveRuntime } from '@/lib/runtime';
import { TimelineStrip } from '@/components/charts/TimelineStrip';
import { HistoryTab } from '@/components/widgets/HistoryTab';
const LibraryPatternsBriefing = lazy(() =>
  import('@/components/widgets/LibraryPatternsBriefing').then((m) => ({
    default: m.LibraryPatternsBriefing,
  })),
);
const LibraryAggregatesTab = lazy(() =>
  import('@/components/widgets/LibraryAggregatesTab').then((m) => ({
    default: m.LibraryAggregatesTab,
  })),
);
// Heavy tabs are code-split. Each carries its own data hooks + charts; loading
// them lazily trims the initial dashboard bundle by >40%. The skeleton heights
// roughly match each tab's first paint so layout doesn't jolt.
const LibraryCatalogueTab    = lazy(() => import('@/components/widgets/LibraryCatalogueTab').then((m) => ({ default: m.LibraryCatalogueTab })));
const LibraryNotesTab        = lazy(() => import('@/components/widgets/LibraryNotesTab').then((m) => ({ default: m.LibraryNotesTab })));
const ContextCacheTab        = lazy(() => import('@/components/widgets/ContextCacheTab').then((m) => ({ default: m.ContextCacheTab })));
const ContextHealthTab       = lazy(() => import('@/components/widgets/ContextHealthTab').then((m) => ({ default: m.ContextHealthTab })));
const ContextDegradationTab  = lazy(() => import('@/components/widgets/ContextDegradationTab').then((m) => ({ default: m.ContextDegradationTab })));
const LiveNowTab             = lazy(() => import('@/components/widgets/LiveNowTab').then((m) => ({ default: m.LiveNowTab })));
const HarnessSubagentsTab    = lazy(() => import('@/components/widgets/HarnessSubagentsTab').then((m) => ({ default: m.HarnessSubagentsTab })));
// Detectors retired in Dispatch 5; backend endpoint stays for future fold-in
// to per-component sensor sections.
// HarnessCohortsTab is now mounted under /library?tab=cohorts (Dispatch 5).
const HarnessCohortsTab      = lazy(() => import('@/components/widgets/HarnessCohortsTab').then((m) => ({ default: m.HarnessCohortsTab })));
// MCP + Skills restored as standalone harness tabs 2026-05-09 — replaced
// the Extensibility shell which mixed YAML doctrine inventory with
// telemetry. Each now carries a zero-call insight (idle MCP / idle skills).
const HarnessMcpTab          = lazy(() => import('@/components/widgets/HarnessMcpTab').then((m) => ({ default: m.HarnessMcpTab })));
const HarnessSkillsTab       = lazy(() => import('@/components/widgets/HarnessSkillsTab').then((m) => ({ default: m.HarnessSkillsTab })));
const HarnessOverviewTab     = lazy(() => import('@/components/widgets/HarnessOverviewTab').then((m) => ({ default: m.HarnessOverviewTab })));
const HarnessCharterTab      = lazy(() => import('@/components/widgets/HarnessCharterTab').then((m) => ({ default: m.HarnessCharterTab })));
const HarnessLoopTab          = lazy(() => import('@/components/widgets/HarnessLoopTab').then((m) => ({ default: m.HarnessLoopTab })));
const HarnessToolsTab         = lazy(() => import('@/components/widgets/HarnessToolsTab').then((m) => ({ default: m.HarnessToolsTab })));
import { KpiTile } from '@/components/widgets/KpiTile';
import { AttentionBanner } from '@/components/widgets/AttentionBanner';
import { DailyBriefingCard } from '@/components/widgets/DailyBriefingCard';
import { LiveSessionCard } from '@/components/widgets/LiveSessionCard';
import { TodaysIntent } from '@/components/widgets/TodaysIntent';
import { WhereTokensWent } from '@/components/widgets/WhereTokensWent';
import { CacheNudgeCard } from '@/components/widgets/CacheNudgeCard';
import { HourOfDayCard } from '@/components/widgets/HourOfDayCard';
import { CumulativeMonthCard } from '@/components/widgets/CumulativeMonthCard';
import { PatternsCard } from '@/components/widgets/PatternsCard';
import {
  formatTokens,
  formatCost,
  formatPercent,
  formatPercentRaw,
  formatCount,
  formatCountUnit,
  formatRelativeTime,
  shortCwd,
} from '@/lib/format';
import { cn } from '@/lib/utils';

type RouteStubProps = {
  path: string;
  label: string;
  blurb?: string;
  hub?: Hub;
};

/** Bookmarks pointing at retired tabs land on the sibling that covers
 *  the same concern. Keyed `${hub}:${tab}` so a single flat lookup
 *  resolves both the source hub and the source tab.
 *
 *  Pattern-surface consolidation (2026-05-08): Context > Learned and
 *  Library > Learnings were deleted as cost-misaligned. Both redirect
 *  to /library?tab=patterns (PatternsBriefing — the surviving pattern
 *  home with cost-aligned `cache_bust` + `stuck_loop` kinds).
 */
const STALE_TAB_REDIRECTS: Record<string, { to: string; search?: Record<string, string> }> = {
  'context:patterns':       { to: '/library',  search: { tab: 'patterns' } },
  'library:learnings':      { to: '/library',  search: { tab: 'patterns' } },
  // Permissions tab retired 2026-05-08 — backend fabricated grant rows
  // (`grant_seeds`); only deny telemetry was real, and that surfaces on
  // Tools as permission-shaped errors. No safe replacement on Harness.
  'harness:permissions':    { to: '/harness', search: { tab: 'tools' } },
  // Context tab retired 2026-05-09 — duplicated /context heavily (the
  // tab itself even cross-linked there). Primitives slice is already
  // covered by Charter's DoctrinePrimitives.
  'harness:context':        { to: '/context', search: { tab: 'health' } },
  // Sub-agents is capability-gated to `subagents_anthropic_style` —
  // when the active runtime doesn't emit lineage UUIDs, the sub-agent
  // doctrine on Charter is the conceptually closest substitute.
  'harness:subagents':      { to: '/harness', search: { tab: 'charter' } },
  // Extensibility tab retired 2026-05-09 — its only real telemetry was
  // the unused-MCP card. MCP tab restored with that insight folded into
  // its header; Skills tab restored alongside with the same paradigm.
  'harness:extensibility':  { to: '/harness', search: { tab: 'mcp' } },
  // Graph tab retired 2026-05-09 — radial was well-crafted craft but
  // duplicated the project/tool/MCP rankings already on Today, Tools,
  // and MCP, while promising drift-forensics that never shipped. Tools
  // is the closest entity-relationship surface for stale links.
  'harness:graph':          { to: '/harness', search: { tab: 'tools' } },
};

/**
 * Phase-1 placeholder. Renders a hub-aware widget skeleton — no paragraphs.
 * Hub routes (/live, /context, /harness, /library) demo the Tabs scaffold so
 * IA collapse is visible end-to-end before any real data lands.
 */
export function RouteStub({ path, label, blurb, hub }: RouteStubProps) {
  if (hub === 'today') return <TodayShape label={label} blurb={blurb} />;
  if (hub === 'live') return <TabbedHubShape hubKey="live" label={label} blurb={blurb} />;
  if (hub === 'context') return <TabbedHubShape hubKey="context" label={label} blurb={blurb} />;
  if (hub === 'harness') return <TabbedHubShape hubKey="harness" label={label} blurb={blurb} />;
  if (hub === 'library') return <TabbedHubShape hubKey="library" label={label} blurb={blurb} />;
  if (hub === 'system') return <SystemShape label={label} blurb={blurb} />;

  // Drill-in default
  return <DrillInShape path={path} label={label} blurb={blurb} />;
}

// ────────────────────────────────────────────────────────────────────────────
// Today — 4 KPI tiles + prescription + dual gauges + heatmap
// ────────────────────────────────────────────────────────────────────────────

function TodayShape({ label, blurb }: { label: string; blurb?: string }) {
  const navigate = useNavigate();
  const drillNav = useDrillNav();
  const today = useSummary('today');
  const usage = useUsage('30d');
  const baseline = useBaseline();
  const recent = useSessions('7d', 5);
  const { manifest } = useManifest();
  const ratesAttribution = manifest?.vocab.rates_attribution ?? 'published rates';
  const agentPronoun = manifest?.vocab.agent_pronoun ?? 'agent';
  // No-active-runtime gate. When zero opted-in runtimes are tracking,
  // every KPI tile / chart / list below would show 0s — the user has no
  // signal to act on. Render a focused empty state that routes to
  // Discovery, where they can Add or Resume a runtime.
  const { data: runtimesData } = useRuntimes();
  const runtimeItems = runtimesData?.items ?? [];
  // Legacy server with no lifecycle_status fields — treat any returned
  // runtime as effectively active so the empty state doesn't fire on a
  // pre-deploy backend. The user-facing message below is only shown when
  // the lifecycle layer is actually in play.
  const hasLifecycleData = runtimeItems.some((r) => r.lifecycle_status != null);
  const noActive = hasLifecycleData
    && runtimeItems.length > 0
    && runtimeItems.every((r) => r.lifecycle_status !== 'active');
  if (noActive) {
    const hasInactive = runtimeItems.some((r) => r.lifecycle_status === 'inactive');
    return (
      <div className="space-y-8">
        <SurfaceHeader label={label} blurb={blurb} kicker="Hub" />
        <Card className="border-amber-500/30 bg-amber-500/[0.04]">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <AlertTriangle className="h-4 w-4 text-amber-500" />
              No active runtimes
            </CardTitle>
            <CardDescription className="text-xs">
              {hasInactive
                ? 'Every runtime is paused, so Mission Control isn\'t ingesting any new data right now. Resume a runtime from Discovery to start collecting again.'
                : 'You haven\'t added a runtime yet. Mission Control discovers AI coding runtimes installed on this machine — open Discovery to add one.'}
            </CardDescription>
          </CardHeader>
          <CardFooter>
            <Button onClick={() => navigate({ to: '/onboarding' })} className="gap-1.5">
              Open Discovery
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </CardFooter>
        </Card>
      </div>
    );
  }

  const last14: number[] = (usage.data?.days ?? []).slice(-14).map((d) =>
    d.input_tokens + d.output_tokens + d.cache_read_tokens + d.cache_create_tokens,
  );
  const last14Cost: number[] = (usage.data?.days ?? []).slice(-14).map((d) => d.cost_usd);
  const last14Cache: number[] = (usage.data?.days ?? []).slice(-14).map((d) => {
    const denom = d.input_tokens + d.cache_read_tokens + d.cache_create_tokens;
    return denom === 0 ? 0 : d.cache_read_tokens / denom;
  });
  const last14Sessions: number[] = (usage.data?.days ?? []).slice(-14).map((d) => d.sessions);

  const todayTokens = today.data?.total_tokens ?? 0;
  const yesterdayTokens =
    last14.length >= 2 ? last14[last14.length - 2] : 0;
  const tokenDelta = pctDelta(todayTokens, yesterdayTokens);

  const todayCost = today.data?.cost_usd ?? 0;
  const yesterdayCost = last14Cost.length >= 2 ? last14Cost[last14Cost.length - 2] : 0;
  const costDelta = pctDelta(todayCost, yesterdayCost);

  const baselinePct = baseline.data?.pct_of_weekday_avg;

  return (
    <div className="space-y-8">
      <SurfaceHeader label={label} blurb={blurb} kicker="Hub" showLive />

      <DailyBriefingCard />

      <AttentionBanner />

      <TodaysIntent />

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <KpiTile
          icon={<Zap className="h-3.5 w-3.5" />}
          label="Tokens today"
          value={today.isLoading ? '—' : formatTokens(todayTokens)}
          delta={tokenDelta}
          spark={last14}
          drillTo="/cost-detail"
          drillLabel="Cost & token detail"
          anchorId="kpi-tokens-today"
          tooltip={
            <>
              <div className="font-medium">Total tokens billed today</div>
              <div className="text-muted-foreground">
                Sum of input + output + cache-read + cache-create tokens across every session you've
                run today (local-time bucketed). The delta compares against yesterday; the sparkline
                is the 14-day trend. Click to drill into the cost-detail breakdown.
              </div>
            </>
          }
        />
        <KpiTile
          icon={<Coins className="h-3.5 w-3.5" />}
          label="Cost today"
          value={today.isLoading ? '—' : formatCost(todayCost)}
          delta={costDelta}
          spark={last14Cost}
          deltaInvert
          subtitle={
            baselinePct != null
              ? `${formatPercentRaw(baselinePct)} of weekday avg ${formatCost(baseline.data?.weekday_avg_cost ?? 0)}`
              : undefined
          }
          drillTo="/cost-detail"
          drillLabel="Cost detail"
          anchorId="kpi-cost-today"
          tooltip={
            <>
              <div className="font-medium">Today's spend</div>
              <div className="text-muted-foreground">
                Cost in USD computed from token mix at {ratesAttribution} per model. The
                delta is signed against yesterday and inverted (down = good); the subtitle shows
                today's spend as a percentage of your same-weekday rolling average — so Wednesday
                compares against your typical Wednesday, not against Monday.
              </div>
            </>
          }
        />
        <KpiTile
          icon={<TrendingUp className="h-3.5 w-3.5" />}
          label="Cache hit"
          value={today.isLoading ? '—' : formatPercent(today.data?.cache_hit_rate ?? 0)}
          subtitle={
            today.data
              ? `${formatTokens(today.data.cache_read_tokens)} of ${formatTokens(
                  today.data.input_tokens + today.data.cache_read_tokens + today.data.cache_create_tokens,
                )}`
              : undefined
          }
          spark={last14Cache.map((v) => v * 100)}
          sparkLegend="14-day hit %"
          tooltip={
            <>
              <div className="font-medium">Prompt-cache hit rate</div>
              <div className="text-muted-foreground">
                Cache-read tokens divided by total input-side tokens (input + cache-read +
                cache-create). Higher = more of today's prompt was reused from cache rather than
                re-read fresh, which is the cheapest input class. Below ~70% suggests the cache is
                being invalidated more than necessary; above ~90% means the harness is reusing
                context efficiently.
              </div>
            </>
          }
        />
        <KpiTile
          icon={<AlertTriangle className="h-3.5 w-3.5" />}
          label="Sessions today"
          value={today.isLoading ? '—' : formatCountUnit(today.data?.sessions ?? 0, 'session')}
          subtitle={
            today.data ? `${formatCount(today.data.tool_calls)} tool calls · ${formatCount(today.data.errors)} errors` : undefined
          }
          spark={last14Sessions}
          drillTo="/library?tab=history"
          drillLabel="Library · History"
          anchorId="kpi-sessions-today"
          tooltip={
            <>
              <div className="font-medium">Distinct {agentPronoun} sessions today</div>
              <div className="text-muted-foreground">
                Each row is one session_id from your JSONL projects directory. The subtitle counts
                total tool calls and errors across those sessions. Click to drill into Library ·
                History for the per-session timeline.
              </div>
            </>
          }
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <HourOfDayCard />
        <CumulativeMonthCard />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <LiveSessionCard className="lg:col-span-2" />
        <CacheNudgeCard />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <WhereTokensWent />
        <PatternsCard />
      </div>

      <TimelineStrip />

      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-baseline justify-between gap-2">
            <div>
              <CardTitle className="text-sm">Recent sessions</CardTitle>
              <CardDescription className="text-xs">
                Last 7 days · click any row to open the session
              </CardDescription>
            </div>
            <span className="flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
              <span className="num text-2xl font-semibold tracking-tight">
                {formatCount(recent.data?.items.length ?? 0)}
              </span>
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                shown
              </span>
            </span>
          </div>
        </CardHeader>
        <CardContent className="px-0">
          {recent.isLoading ? (
            <div className="space-y-2 px-6">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-8 w-full" />
              ))}
            </div>
          ) : recent.data && recent.data.items.length > 0 ? (
            <RecentSessionsGrouped
              items={recent.data.items}
              onOpen={(id) => {
                const s = recent.data!.items.find((x) => x.session_id === id);
                drillNav(
                  `/session/${id}`,
                  `Session · ${s?.project ?? id.slice(0, 6)}`,
                );
              }}
            />
          ) : (
            <div className="px-6 py-8 text-center text-sm text-muted-foreground">
              No sessions in the last 7 days.
            </div>
          )}
          {recent.data && recent.data.total > recent.data.items.length && (
            <div className="flex items-center justify-between border-t px-6 py-2.5 text-xs text-muted-foreground">
              <span className="num">
                Showing {recent.data.items.length} of {formatCount(recent.data.total)} session{recent.data.total === 1 ? '' : 's'} in the last 7 days
              </span>
              <button
                type="button"
                onClick={() => navigate({ to: '/library', search: { tab: 'history' } as never })}
                className="inline-flex items-center gap-1 font-medium text-foreground hover:text-chart-1"
              >
                View all in Library
                <ArrowUpRight className="h-3 w-3" />
              </button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function pctDelta(today: number, yesterday: number): number | null {
  if (yesterday <= 0) return null;
  return ((today - yesterday) / yesterday) * 100;
}

// ────────────────────────────────────────────────────────────────────────────
// Recent sessions — grouped by project, flat list of expandable groups
// ────────────────────────────────────────────────────────────────────────────

import type { SessionRow } from '@/lib/api';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';

function NavigateOnClick({
  to,
  label,
  anchorId,
  children,
}: {
  to: string;
  /** Return-banner label. When omitted, click is a plain navigation (no
   *  return-context push) — used for navigations that aren't drills. */
  label?: string;
  /** Stable id for back-anchor return. Set on the rendered span as
   *  `data-anchor-id` so SmartBack can pulse it on return. Optional —
   *  scroll-only restoration applies when omitted. */
  anchorId?: string;
  children: React.ReactNode;
}) {
  const navigate = useNavigate();
  const drillNav = useDrillNav();
  const go = () => {
    if (label) drillNav(to, label);
    else navigate({ to: to as never });
  };
  return (
    <span
      role="link"
      tabIndex={0}
      data-anchor-id={anchorId}
      onClick={(e) => {
        e.stopPropagation();
        go();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          go();
        }
      }}
      className="cursor-pointer focus-visible:outline-none"
    >
      {children}
    </span>
  );
}

function RecentSessionsGrouped({
  items, onOpen,
}: {
  items: SessionRow[];
  onOpen: (id: string) => void;
}) {
  // Group by project (sessions with no project bucket under '(no project)').
  const grouped = items.reduce<Record<string, SessionRow[]>>((acc, s) => {
    const key = s.project ?? '(no project)';
    if (!acc[key]) acc[key] = [];
    acc[key].push(s);
    return acc;
  }, {});

  // Sort projects by most-recent activity in the group.
  const projects = Object.entries(grouped)
    .map(([project, list]) => {
      const latest = list.reduce(
        (m, s) => Math.max(m, s.started_at ? new Date(s.started_at).getTime() : 0),
        0,
      );
      const totalTokens = list.reduce((s, x) => s + x.total_tokens, 0);
      const totalCost = list.reduce((s, x) => s + x.cost_usd, 0);
      return { project, list, latest, totalTokens, totalCost };
    })
    .sort((a, b) => b.latest - a.latest);

  // Default-expand the most recent group; collapse the rest.
  const [openKey, setOpenKey] = useState<string | null>(projects[0]?.project ?? null);

  return (
    <div className="divide-y">
      {projects.map((g) => {
        const isOpen = openKey === g.project;
        return (
          <div key={g.project}>
            <div className="flex w-full items-center px-6 py-2.5">
              <button
                type="button"
                onClick={() => setOpenKey(isOpen ? null : g.project)}
                className="flex flex-1 items-center gap-3 text-left transition-colors hover:text-foreground focus-visible:outline-none"
                aria-expanded={isOpen}
              >
                <ChevronRight className={cn('h-3.5 w-3.5 text-muted-foreground transition-transform', isOpen && 'rotate-90')} />
                <NavigateOnClick to={`/project/${g.project}`} label={`Project · ${g.project}`}>
                  <span className="truncate font-mono text-sm font-medium hover:text-chart-1">{g.project}</span>
                </NavigateOnClick>
                <span className="num text-[11px] text-muted-foreground">
                  {g.list.length} session{g.list.length === 1 ? '' : 's'}
                </span>
                <span className="num ml-auto text-xs text-muted-foreground">
                  {formatTokens(g.totalTokens)} · {formatCost(g.totalCost)}
                </span>
              </button>
            </div>
            {isOpen && (
              <div className="divide-y bg-muted/10">
                {g.list.map((s) => (
                  <button
                    key={s.session_id}
                    type="button"
                    data-anchor-id={`recent-session-${s.session_id}`}
                    onClick={() => onOpen(s.session_id)}
                    className="flex w-full items-center gap-3 px-6 py-2 pl-11 text-left transition-colors hover:bg-accent/40 focus-visible:bg-accent/40 focus-visible:outline-none"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium">
                          {shortCwd(s.cwd) || s.session_id.slice(0, 8)}
                        </span>
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {s.model?.replace('claude-', '') ?? 'unknown'}
                        </Badge>
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        {formatRelativeTime(s.started_at)} · {formatCountUnit(s.assistant_turns, 'turn')} · {formatCountUnit(s.tool_count, 'tool call')}
                      </div>
                    </div>
                    <div className="num text-right text-sm tabular-nums">
                      <div>{formatTokens(s.total_tokens)}</div>
                      <div className="text-xs text-muted-foreground">{formatCost(s.cost_usd)}</div>
                    </div>
                    <ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground" />
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Tabbed hubs — Live / Context / Harness / Library
// ────────────────────────────────────────────────────────────────────────────

function TabbedHubShape({
  hubKey,
  label,
  blurb,
}: {
  hubKey: keyof typeof tabsByHub;
  label: string;
  blurb?: string;
}) {
  const allTabs = tabsByHub[hubKey];
  const { metadata } = useActiveRuntime();
  // Filter tabs by capability requirements declared in routes.ts. A tab whose
  // `requires` set isn't satisfied by the active runtime's capability list is
  // never rendered — no empty states, no greyed-out triggers, just absent.
  // The Subagents tab gating on `subagents_anthropic_style` is the canonical
  // example: hidden on Codex (which uses goals, a different concept).
  const tabs = useMemo(() => {
    const caps = new Set<string>(metadata?.capabilities ?? []);
    // While the registry hasn't loaded yet, don't filter — show every tab so
    // the user doesn't see content disappear after first paint. The
    // capabilities are stable across reloads, so this only matters for the
    // very first render.
    if (!metadata) return allTabs;
    return allTabs.filter((t) => !t.requires || t.requires.every((c) => caps.has(c)));
  }, [allTabs, metadata]);
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { tab?: string; return?: string };
  const active = (search?.tab as string) || tabs[0]?.value || allTabs[0].value;
  // When the user arrived via `useDrillNav` from another surface, the
  // URL carries `?return=<key>`. Hub tabs aren't normally drill
  // destinations (the user reaches them via the sidebar/hub nav), but
  // some drills target them — e.g. CostEconomy on Harness Overview drills
  // to /context?tab=cache. Without SmartBack, the destination has no
  // back affordance even though the return-context is in the URL.
  // Render it conditionally so the page chrome only changes when there's
  // genuinely something to return to.
  const isDrillDestination = !!search?.return;

  // Stale-tab redirects — bookmarks for tabs we've removed land on the
  // surviving sibling that covers the same concern. Each entry pairs
  // (hub, tab) → (path, search). Pattern-surface consolidation
  // (2026-05-08): Context > Learned and Library > Learnings both
  // redirect to /library?tab=patterns (PatternsBriefing, the cost-
  // aligned pattern home). Add new redirects here when surfaces are
  // retired so users never hit a TabFallback skeleton from an old URL.
  useEffect(() => {
    const requested = search?.tab;
    if (!requested) return;
    // `visible` (not `known`) — a tab the active runtime's capabilities
    // filtered out (`tabs.requires` not satisfied) should also bounce, not
    // render a hidden body. Without this, deep-links to gated tabs paint
    // an empty Tabs body when the trigger is hidden.
    const visible = tabs.some((t) => t.value === requested);
    if (visible) return;
    const target = STALE_TAB_REDIRECTS[`${hubKey}:${requested}`];
    if (target) {
      navigate({ to: target.to as never, search: target.search as never, replace: true });
    } else {
      // Generic fallback: switch to the first available tab without changing hub.
      navigate({ search: { tab: tabs[0]?.value ?? allTabs[0].value } as never, replace: true });
    }
  }, [search?.tab, hubKey, allTabs, tabs, navigate]);

  // Flatten when only one tab remains (e.g. /live after Signals + Decisions
  // were folded into AttentionPanel). Drawing a single-trigger TabsList
  // wastes vertical space and signals there are alternatives that don't
  // exist. Render the tab body directly so the hub reads as a focused page.
  // If a future change re-introduces a sibling tab, this branch falls
  // through to the multi-tab UI automatically.
  if (tabs.length <= 1) {
    const only = tabs[0] ?? allTabs[0];
    return (
      <div className="space-y-6">
        {isDrillDestination ? <SmartBack /> : null}
        <SurfaceHeader label={label} blurb={blurb} kicker="Hub" />
        {renderTabBody(hubKey, only.value, only.label, only.blurb)}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {isDrillDestination ? <SmartBack /> : null}
      <SurfaceHeader label={label} blurb={blurb} kicker="Hub" />

      <Tabs
        value={active}
        onValueChange={(value) =>
          navigate({ to: `/${hubKey}`, search: { tab: value } as never })
        }
      >
        <TabsList className="flex flex-wrap gap-1">
          {tabs.map((t) => (
            <TabsTrigger key={t.value} value={t.value}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>

        {tabs.map((t) => (
          <TabsContent key={t.value} value={t.value} className="mt-4">
            {renderTabBody(hubKey, t.value, t.label, t.blurb)}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}

/** Per-tab content router. Heavy tabs are lazy-loaded; each gets a hub-shaped
 *  Suspense fallback so the layout doesn't reflow when the chunk arrives. */
function renderTabBody(
  hubKey: keyof typeof tabsByHub,
  tabValue: string,
  _tabLabel: string,
  _tabBlurb: string,
) {
  // History ships in the main bundle (small, eagerly imported).
  if (hubKey === 'library' && tabValue === 'history')      return <HistoryTab />;

  const lazyNode =
    hubKey === 'library' && tabValue === 'patterns'     ? <LibraryPatternsBriefing /> :
    hubKey === 'library' && tabValue === 'aggregates'   ? <LibraryAggregatesTab /> :
    hubKey === 'library' && tabValue === 'catalogue'    ? <LibraryCatalogueTab /> :
    hubKey === 'library' && tabValue === 'notes'        ? <LibraryNotesTab /> :
    hubKey === 'library' && tabValue === 'cohorts'      ? <HarnessCohortsTab /> :
    hubKey === 'context' && tabValue === 'health'       ? <ContextHealthTab /> :
    hubKey === 'context' && tabValue === 'degradation'  ? <ContextDegradationTab /> :
    hubKey === 'context' && tabValue === 'cache'        ? <ContextCacheTab /> :
    hubKey === 'live'    && tabValue === 'now'          ? <LiveNowTab /> :
    hubKey === 'harness' && tabValue === 'overview'      ? <HarnessOverviewTab /> :
    hubKey === 'harness' && tabValue === 'charter'       ? <HarnessCharterTab /> :
    hubKey === 'harness' && tabValue === 'loop'          ? <HarnessLoopTab /> :
    hubKey === 'harness' && tabValue === 'tools'         ? <HarnessToolsTab /> :
    hubKey === 'harness' && tabValue === 'mcp'           ? <HarnessMcpTab /> :
    hubKey === 'harness' && tabValue === 'skills'        ? <HarnessSkillsTab /> :
    hubKey === 'harness' && tabValue === 'subagents'     ? <HarnessSubagentsTab /> :
    null;

  if (lazyNode) {
    return <Suspense fallback={<TabFallback />}>{lazyNode}</Suspense>;
  }
  return <TabFallback />;
}

/** Suspense fallback shaped like a typical hub tab — header strip + hero +
 *  two-column detail grid. Sized to match the rough first paint of every
 *  tab in the catalogue so chunk arrival doesn't jolt layout. */
function TabFallback() {
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="space-y-2">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-3 w-64" />
        </div>
        <Skeleton className="h-8 w-32" />
      </div>
      <Skeleton className="h-32 w-full rounded-lg" />
      <div className="grid gap-6 lg:grid-cols-2">
        <Skeleton className="h-48 w-full rounded-lg" />
        <Skeleton className="h-48 w-full rounded-lg" />
      </div>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// System (settings, account) — single-page list
// ────────────────────────────────────────────────────────────────────────────

function SystemShape({ label, blurb }: { label: string; blurb?: string }) {
  return (
    <div className="space-y-6">
      <SurfaceHeader label={label} blurb={blurb} kicker="System" />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <Card key={i}>
            <CardHeader>
              <CardTitle className="text-sm">
                <Skeleton className="h-4 w-32" />
              </CardTitle>
              <CardDescription>
                <Skeleton className="mt-1 h-3 w-48" />
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Skeleton className="h-9 w-full" />
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Drill-in — single hero placeholder with back button
// ────────────────────────────────────────────────────────────────────────────

function DrillInShape({
  path,
  label,
  blurb,
}: {
  path: string;
  label: string;
  blurb?: string;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const goBack = () => {
    if (window.history.length > 1) router.history.back();
    else navigate({ to: '/today' });
  };
  return (
    <div className="space-y-6">
      <Button
        variant="ghost"
        size="sm"
        className="-ml-2 gap-1 text-muted-foreground"
        onClick={goBack}
      >
        <ArrowRight className="h-3 w-3 rotate-180" />
        Back
      </Button>

      <Card>
        <CardHeader>
          <CardDescription className="text-xs uppercase tracking-wider">
            Drill-in
          </CardDescription>
          <CardTitle className="text-2xl">{label}</CardTitle>
          {blurb && <CardDescription>{blurb}</CardDescription>}
        </CardHeader>
        <CardContent className="space-y-4">
          <Skeleton className="h-32 w-full" />
          <div className="grid grid-cols-2 gap-3">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        </CardContent>
        <CardFooter className="flex justify-between">
          <span className="font-mono text-[11px] text-muted-foreground">{path}</span>
          <Button size="sm" disabled>Action</Button>
        </CardFooter>
      </Card>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────

function SurfaceHeader({
  label,
  blurb,
  kicker,
  showLive,
}: {
  label: string;
  blurb?: string;
  kicker: string;
  showLive?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <div>
        <p className="text-xs uppercase tracking-wider text-muted-foreground">{kicker}</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">{label}</h1>
        {blurb && <p className="mt-1 text-sm text-muted-foreground">{blurb}</p>}
      </div>
      {showLive && <LiveStamp />}
    </div>
  );
}

function LiveStamp() {
  // Sources its freshness from the same hooks as the page; the dot pulses
  // whenever any of the live queries on this surface is currently fetching.
  // Cheap to keep on every hub.
  const { data, isFetching } = useSummary('today');
  const ageLabel = data?.end_date ? 'live' : 'connecting…';
  return (
    <div className="hidden items-center gap-2 text-xs text-muted-foreground sm:flex">
      <span className="relative inline-flex h-2 w-2">
        <span
          className={cn(
            'absolute inset-0 rounded-full',
            isFetching ? 'animate-ping bg-emerald-500/50' : 'bg-emerald-500/30',
          )}
          aria-hidden
        />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" aria-hidden />
      </span>
      <span>{ageLabel}</span>
    </div>
  );
}
