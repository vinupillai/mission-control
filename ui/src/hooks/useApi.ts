import { useQuery } from '@tanstack/react-query';
import { api, type ActivityGranularity, type Range, type SessionsQuery } from '@/lib/api';

/**
 * Polling cadence is per-surface. Defaults set in main.tsx are the floor;
 * hooks here pin tighter intervals so the dashboard breathes:
 *
 *   /api/health         5s   — drives the Connected pulse
 *   /api/summary       10s   — KPI tiles
 *   /api/sessions      15s   — recent-sessions list
 *   /api/usage/tokens  30s   — sparklines
 *   /api/usage/heatmap 60s   — calendar grid (slow-changing)
 *
 * `refetchIntervalInBackground` is left at the default (false), so polling
 * pauses automatically when the tab loses focus. Each hook accepts an
 * `enabled` flag so widgets can pause their own queries when off-screen.
 */

export function useHealth(enabled = true) {
  return useQuery({
    queryKey: ['health'],
    queryFn: api.health,
    refetchInterval: 5_000,
    staleTime: 0,
    retry: 1,
    enabled,
  });
}

export function useSummary(range: Range, enabled = true) {
  return useQuery({
    queryKey: ['summary', range],
    queryFn: () => api.summary(range),
    refetchInterval: 10_000,
    staleTime: 5_000,
    enabled,
  });
}

export function useUsage(range: Range, enabled = true) {
  return useQuery({
    queryKey: ['usage', range],
    queryFn: () => api.usage(range),
    refetchInterval: 30_000,
    staleTime: 15_000,
    enabled,
  });
}

export function useHeatmap(days: number = 30, enabled = true) {
  return useQuery({
    queryKey: ['heatmap', days],
    queryFn: () => api.heatmap(days),
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });
}

export function useSession(id: string | null) {
  return useQuery({
    queryKey: ['session', id],
    queryFn: () => api.session(id!),
    enabled: !!id,
    refetchInterval: 30_000,
    staleTime: 15_000,
  });
}

export function useSessions(range: Range, limit: number = 20, enabled = true) {
  return useQuery({
    queryKey: ['sessions', { range, limit, sort: 'recent' as const }],
    queryFn: () => api.sessions({ range, limit, sort: 'recent' }),
    refetchInterval: 15_000,
    staleTime: 7_500,
    enabled,
  });
}

export function useSessionsQuery(q: SessionsQuery, enabled = true) {
  return useQuery({
    queryKey: ['sessions-q', q],
    queryFn: () => api.sessions(q),
    staleTime: 5_000,
    enabled,
  });
}

export function useSessionFacets(range: Range = '30d') {
  return useQuery({
    queryKey: ['session-facets', range],
    queryFn: () => api.sessionFacets(range),
    staleTime: 30_000,
  });
}

/**
 * Activity timeline polling. Refresh cadence is bucket-size-driven —
 * a 60-second cell ticks every 5s, a 12-hour cell every 60s, etc.
 * `enabled` pauses polling when the widget scrolls off-screen.
 */
export function useActivity(args: {
  granularity: ActivityGranularity;
  buckets: number;
  bucketSeconds?: number;
  startIso?: string;
  sessionId?: string;
  enabled?: boolean;
}) {
  const w = args.bucketSeconds ?? 60;
  const refetchInterval = w >= 86400 ? 60_000
    : w >= 3600 ? 30_000
    : w >= 60   ?  5_000
    :              1_000;
  return useQuery({
    queryKey: ['activity', args.granularity, args.buckets, args.bucketSeconds, args.startIso, args.sessionId],
    queryFn: () => api.activity(args),
    refetchInterval,
    staleTime: 0,
    enabled: args.enabled ?? true,
  });
}

export const useLiveSessions = () =>
  useQuery({ queryKey: ['live-sessions'], queryFn: api.liveSessions, refetchInterval: 10_000, staleTime: 5_000 });

export const useAttention = () =>
  useQuery({ queryKey: ['attention'], queryFn: api.attention, refetchInterval: 15_000, staleTime: 5_000 });

export const usePendingDecisions = () =>
  useQuery({ queryKey: ['pending-decisions'], queryFn: api.pendingDecisions, refetchInterval: 15_000, staleTime: 5_000 });

export const useByProject = (range: Range = 'today', limit = 8) =>
  useQuery({ queryKey: ['by-project', range, limit], queryFn: () => api.byProject(range, limit), refetchInterval: 30_000, staleTime: 15_000 });

export const useByTool = (range: Range = 'today', limit = 8) =>
  useQuery({ queryKey: ['by-tool', range, limit], queryFn: () => api.byTool(range, limit), refetchInterval: 30_000, staleTime: 15_000 });

export const useBaseline = () =>
  useQuery({ queryKey: ['baseline'], queryFn: api.baseline, refetchInterval: 60_000, staleTime: 30_000 });

export const useHourOfDay = (days = 14) =>
  useQuery({ queryKey: ['hour-of-day', days], queryFn: () => api.hourOfDay(days), refetchInterval: 5 * 60_000, staleTime: 60_000 });

export const useHourMatrix = (days = 14) =>
  useQuery({ queryKey: ['hour-matrix', days], queryFn: () => api.hourMatrix(days), refetchInterval: 5 * 60_000, staleTime: 60_000 });

export const useCacheInsights = (range: Range = '30d') =>
  useQuery({ queryKey: ['cache-insights', range], queryFn: () => api.cacheInsights(range), refetchInterval: 60_000, staleTime: 30_000 });

export const useContextHealth = (range: Range = '7d') =>
  useQuery({ queryKey: ['context-health', range], queryFn: () => api.contextHealth(range), refetchInterval: 60_000, staleTime: 30_000 });

export const useContextDegradation = (range: Range = '30d', project?: string) =>
  useQuery({
    queryKey: ['context-degradation', range, project ?? null],
    queryFn: () => api.contextDegradation(range, project),
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
  });

export const useContextPatterns = (range: Range = '30d') =>
  useQuery({
    queryKey: ['context-patterns', range],
    queryFn: () => api.contextPatterns(range),
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
  });

export function useSessionReplay(id: string | null) {
  return useQuery({
    queryKey: ['session-replay', id],
    queryFn: () => api.sessionReplay(id!),
    enabled: !!id,
    staleTime: 30_000,
  });
}

export function useProject(slug: string | null, range: Range = '30d') {
  return useQuery({
    queryKey: ['project', slug, range],
    queryFn: () => api.project(slug!, range),
    enabled: !!slug,
    refetchInterval: 30_000,
    staleTime: 15_000,
  });
}

export const useCumulative = () =>
  useQuery({ queryKey: ['cumulative'], queryFn: api.cumulative, refetchInterval: 60_000, staleTime: 30_000 });

export function useActivityBucket(
  ts: string | null,
  granularity: ActivityGranularity,
  bucketSeconds?: number,
  sessionId?: string,
) {
  return useQuery({
    queryKey: ['activity-bucket', ts, granularity, bucketSeconds, sessionId],
    queryFn: () => api.activityBucket({ ts: ts!, granularity, bucketSeconds, sessionId }),
    enabled: ts != null,
    staleTime: 5_000,
  });
}

export function useHourDetail(hour: number | null, days = 14) {
  return useQuery({
    queryKey: ['hour-detail', hour, days],
    queryFn: () => api.hourDetail(hour!, days),
    enabled: hour != null,
    staleTime: 30_000,
  });
}

// ─── Harness hub ────────────────────────────────────────────────────────────

export const useHarnessGraph = (range: Range = '30d', enabled = true) =>
  useQuery({
    queryKey: ['harness-graph', range],
    queryFn: () => api.harnessGraph(range),
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });

export const useHarnessSkills = (range: Range = '30d', enabled = true) =>
  useQuery({
    queryKey: ['harness-skills', range],
    queryFn: () => api.harnessSkills(range),
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });

export const useHarnessMcp = (range: Range = '30d', enabled = true) =>
  useQuery({
    queryKey: ['harness-mcp', range],
    queryFn: () => api.harnessMcp(range),
    refetchInterval: 30_000,
    staleTime: 15_000,
    enabled,
  });

export const useHarnessSubagents = (range: Range = '30d', limit = 40, enabled = true) =>
  useQuery({
    queryKey: ['harness-subagents', range, limit],
    queryFn: () => api.harnessSubagents(range, limit),
    refetchInterval: 30_000,
    staleTime: 15_000,
    enabled,
  });

export const useHarnessDetectors = (enabled = true) =>
  useQuery({
    queryKey: ['harness-detectors'],
    queryFn: api.harnessDetectors,
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });

export const useHarnessCohort = (filter: string, enabled = true) =>
  useQuery({
    queryKey: ['harness-cohort', filter],
    queryFn: () => api.harnessCohort(filter),
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });

export const useHarnessExperiments = (enabled = true) =>
  useQuery({
    queryKey: ['harness-experiments'],
    queryFn: api.harnessExperiments,
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });

export const useHarnessPermissions = (enabled = true) =>
  useQuery({
    queryKey: ['harness-permissions'],
    queryFn: api.harnessPermissions,
    refetchInterval: 30_000,
    staleTime: 15_000,
    enabled,
  });

export const useHarnessCharter = (enabled = true) =>
  useQuery({
    queryKey: ['harness-charter'],
    queryFn: api.harnessCharter,
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });

export const useCharterCell = (
  component: string | null,
  lens: string | null,
  axisVal: string | null,
) =>
  useQuery({
    queryKey: ['charter-cell', component, lens, axisVal],
    queryFn: () => api.charterCell(component!, lens!, axisVal!),
    enabled: !!(component && lens && axisVal),
    staleTime: 15_000,
  });

export const useCharterDeepCell = (component: string | null, lens: string | null) =>
  useQuery({
    queryKey: ['charter-cell-deep', component, lens],
    queryFn: () => api.charterCellDeep(component!, lens!),
    enabled: !!(component && lens),
    staleTime: 30_000,
  });

export const useHarnessPractice = (enabled = true) =>
  useQuery({
    queryKey: ['harness-practice'],
    queryFn: api.harnessPractice,
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
    enabled,
  });

// ─── Library — slow-changing knowledge surfaces ─────────────────────────────

export const useLibraryCatalogue = (enabled = true) =>
  useQuery({
    queryKey: ['library-catalogue'],
    queryFn: api.libraryCatalogue,
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });

export const useLibraryLearnings = (enabled = true) =>
  useQuery({
    queryKey: ['library-learnings'],
    queryFn: api.libraryLearnings,
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });

export const useLibraryNotes = (enabled = true) =>
  useQuery({
    queryKey: ['library-notes'],
    queryFn: api.libraryNotes,
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
    enabled,
  });

// ─── Actions audit log — Wave-1 closing-loop substrate ──────────────────────

export const useActionsLog = (limit = 100, enabled = true) =>
  useQuery({
    queryKey: ['actions-log', limit],
    queryFn: () => api.actionsLog(limit),
    refetchInterval: 30_000,
    staleTime: 15_000,
    enabled,
  });

// ─── Wave-2 patterns intelligence ──────────────────────────────────────────
// Heavy server-side compute (full JSONL re-parse). Server caches 5 min;
// the hook polls every 2 min so a stale window is bridged without thrashing.
//
// `placeholderData: (prev) => prev` keeps the previous range's data visible
// while a new range is fetching. Without it, switching 7d→30d would blank
// the briefing because the queryKey changes and the new key has no cache.
// `isFetching` still flips, so consumers can render a subtle refreshing
// indicator without losing the rendered content.

export const usePatternsIntelligence = (
  range: import('@/lib/api').PatternRange = '30d',
  enabled = true,
) =>
  useQuery({
    queryKey: ['patterns-intelligence', range],
    queryFn: () => api.patternsIntelligence(range),
    refetchInterval: 2 * 60_000,
    staleTime: 60_000,
    placeholderData: (prev) => prev,
    enabled,
  });
