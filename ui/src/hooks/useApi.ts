import { useQuery } from '@tanstack/react-query';
import { useRuntimeQuery, useRuntimeQueries } from '@/hooks/useRuntimeQuery';
import { api, type ActivityGranularity, type Range, type RuntimeId, type SessionsQuery } from '@/lib/api';
import { usePreference } from '@/lib/preferences';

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
 *
 * Runtime-aware caching: every queryKey below ends with the active
 * runtime id (server-side filter via `?runtime=...` injected by
 * `withRuntime()` in api.ts). Workspace-switcher pivots clear the entire
 * React Query cache (`removeQueries()`) and then invalidate active
 * queries — every screen refetches under the new runtime so no stale
 * cross-runtime data ever bleeds through. The "no caching, always
 * latest" directive is enforced at switch time, not via per-key
 * suffixing.
 */

/* useHealth, useRuntimes, useRuntimeManifest are the only data hooks in
 * this file that legitimately use `useQuery` directly. They're explicitly
 * runtime-agnostic — `/api/health` is server liveness, `/api/runtimes`
 * lists every runtime, `/api/runtime/manifest` keys explicitly on the id
 * the caller passes. Every other hook MUST go through useRuntimeQuery. */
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

/* Today's unified cost timeline — runtime-scoped. Now driven by SSE
 * (see `useEventStream`); the 60 s poll here is a safety net for when
 * the stream is disconnected. Once SSE is healthy the cache is
 * populated by `setQueryData` from the gateway and this fetcher only
 * fires on first mount + the rare fallback tick. */
export function useTodayCostTimeline() {
  return useRuntimeQuery({
    queryKey: ['today', 'cost-timeline'],
    queryFn: api.todayCostTimeline,
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: 1,
  });
}

/* Per-session model-fit recommendations + retro-savings rollup. The
 * classifier is heuristic and observable-signal-based; the response
 * carries enough provenance (`reasons`, `disclaimer`) for the UI to
 * frame it honestly. Polled at 60s — the recommendation only changes
 * when sessions complete, so a tighter cadence wastes work.
 *
 * `calibration` flips between per-user percentile thresholds (default,
 * adapts to the user's own session distribution) and static thresholds
 * (fixed cutoffs anchored to typical Claude Code profiles). Surfaced
 * to the UI as a toggle so the user can compare modes. */
export function useModelFit(range: Range = '7d', calibration: 'percentile' | 'static' = 'percentile') {
  return useRuntimeQuery({
    queryKey: ['model-fit', range, calibration],
    queryFn: () => api.modelFit(range, calibration),
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: 1,
  });
}

/* `useSystem` is also runtime-agnostic — username + hostname don't pivot on
 * the active runtime. Refresh once per session is enough; the data only
 * changes if the user logs in as someone else, in which case the page is
 * reloading anyway. */
export function useSystem() {
  return useQuery({
    queryKey: ['system'],
    queryFn: api.system,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: 1,
  });
}

/* Rate-card surfaces — runtime-agnostic. Rates aren't pivoted by the
 * active workspace; the same LiteLLM upstream covers every provider, and
 * the per-row provider field is enough to filter client-side when the
 * user wants only Anthropic or only OpenAI rows. */
export function useRates() {
  return useQuery({
    queryKey: ['rates'],
    queryFn: api.rates,
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: 1,
  });
}

export function useRatesModels(opts: { scope?: 'used' | 'provider' | 'all'; provider?: string; runtime?: string } = {}) {
  return useQuery({
    queryKey: ['rates', 'models', opts.scope ?? null, opts.provider ?? null, opts.runtime ?? null],
    queryFn: () => api.ratesModels(opts),
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: 1,
  });
}

export function useRatesHistory(limit: number = 200, provider?: string, model?: string) {
  return useQuery({
    queryKey: ['rates', 'history', limit, provider ?? null, model ?? null],
    queryFn: () => api.ratesHistory(limit, provider, model),
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: 1,
  });
}

export function useSummary(range: Range, enabled = true) {
  return useRuntimeQuery({
    queryKey: ['summary', range],
    queryFn: () => api.summary(range),
    // Today's summary is pushed via SSE; older ranges stay on a 30 s
    // poll because the server doesn't emit them yet. 60 s here is the
    // cross-range fallback when the SSE stream is disconnected.
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });
}

export function useUsage(range: Range, enabled = true) {
  return useRuntimeQuery({
    queryKey: ['usage', range],
    queryFn: () => api.usage(range),
    refetchInterval: 30_000,
    staleTime: 15_000,
    enabled,
  });
}

export function useHeatmap(days: number = 30, enabled = true) {
  return useRuntimeQuery({
    queryKey: ['heatmap', days],
    queryFn: () => api.heatmap(days),
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });
}

/**
 * `useIsLive(id)` — returns true while `id` appears in `/api/sessions/live`.
 *
 * Per-session detail surfaces (`/session/$id`, `/replay/$id`) want two
 * different polling cadences:
 *   • LIVE session → ~5 s, so the user can watch context fill / events
 *     accumulate in real time, mirroring the Live card.
 *   • CLOSED session → no polling. The dataset is frozen; hammering the
 *     server for the same payload wastes work.
 *
 * Implementation note: `useLiveSessions()` is already polled at 5 s
 * (line 260), so this hook is free — it piggy-backs on the existing cache
 * lane keyed by runtime. The moment the live list stops naming this id
 * (the session's JSONL hasn't grown for 30 min), we flip back to no-poll.
 *
 * Exported so per-session pages can render a "Currently Live" chip and
 * stay synchronised with the polling-cadence flip used by useSession /
 * useSessionReplay / useSessionErrors / useSessionComposition.
 */
export function useIsLive(id: string | null): boolean {
  const { data } = useLiveSessions();
  if (!id || !data?.items) return false;
  return data.items.some((s) => s.session_id === id);
}

/**
 * `useHasLiveSessions()` — true when ANY session in the active runtime
 * is currently live. Drives the Context hub tabs (Health / Degradation /
 * Cache) so their cadence flips to live (~10 s) while activity is
 * happening and falls back to slow polling once everything's idle.
 *
 * Same source as `useIsLive` (the existing `/api/sessions/live` 5 s
 * poll), so subscribing here is free.
 */
export function useHasLiveSessions(): boolean {
  const { data } = useLiveSessions();
  return !!data?.items && data.items.length > 0;
}

export function useSession(id: string | null) {
  const live = useIsLive(id);
  return useRuntimeQuery({
    queryKey: ['session', id],
    queryFn: () => api.session(id!),
    enabled: !!id,
    // Live: 5 s cadence so the detail page tracks the live stream.
    // Closed: 30 s fallback for the rare case where ingest catches up
    // post-render (e.g. session ended seconds before page load).
    refetchInterval: live ? 5_000 : 30_000,
    staleTime: live ? 2_000 : 15_000,
  });
}

/* Per-turn cumulative series for KPI tile sparklines on `/session/$id`.
 * Drives within-session evolution (tokens / cost / tool calls / errors /
 * cache hit) instead of the daily-aggregate input that collapses to a
 * single dot for same-day sessions. Live cadence matches `useSession`. */
export function useSessionSeries(id: string | null) {
  const live = useIsLive(id);
  return useRuntimeQuery({
    queryKey: ['session-series', id],
    queryFn: () => api.sessionSeries(id!),
    enabled: !!id,
    refetchInterval: live ? 5_000 : false,
    staleTime: live ? 2_000 : 30_000,
    placeholderData: (prev) => prev,
  });
}

export function useSessionErrors(id: string | null) {
  const live = useIsLive(id);
  return useRuntimeQuery({
    queryKey: ['session-errors', id],
    queryFn: () => api.sessionErrors(id!),
    enabled: !!id,
    // Errors stream in alongside tool calls — re-fetch on the same live
    // cadence as the parent session so a freshly-thrown error appears
    // within ~5 s. Closed session: no polling, long staleTime.
    refetchInterval: live ? 5_000 : false,
    staleTime: live ? 2_000 : 30_000,
  });
}

export function useToolDetail(name: string | null) {
  return useRuntimeQuery({
    queryKey: ['tool-detail', name],
    queryFn: () => api.toolDetail(name!),
    enabled: !!name,
    staleTime: 30_000,
  });
}

export function useContextDecay(range: Range = '30d', bucketSize: number = 50) {
  const live = useHasLiveSessions();
  return useRuntimeQuery({
    queryKey: ['context-decay', range, bucketSize],
    queryFn: () => api.contextDecay(range, bucketSize),
    // Live: 30 s — same throttle as Context Degradation since the
    // bucket math is heavier than the simpler health / cache reads.
    // Closed: 5-minute cadence (the original default).
    refetchInterval: live ? 30_000 : 5 * 60_000,
    staleTime: live ? 15_000 : 2 * 60_000,
    placeholderData: (prev) => prev,
  });
}

export function useDecisionDetail(id: number | null) {
  return useRuntimeQuery({
    queryKey: ['decision-detail', id],
    queryFn: () => api.decisionDetail(id!),
    enabled: id != null,
    staleTime: 15_000,
  });
}

export function useTasks() {
  return useRuntimeQuery({
    queryKey: ['tasks'],
    queryFn: () => api.listTasks(50),
    refetchInterval: 15_000,
    staleTime: 7_500,
  });
}

export function useSessions(range: Range, limit: number = 20, enabled = true) {
  return useRuntimeQuery({
    queryKey: ['sessions', { range, limit, sort: 'recent' as const }],
    queryFn: () => api.sessions({ range, limit, sort: 'recent' }),
    refetchInterval: 15_000,
    staleTime: 7_500,
    enabled,
  });
}

export function useSessionsQuery(q: SessionsQuery, enabled = true) {
  return useRuntimeQuery({
    queryKey: ['sessions-q', q],
    queryFn: () => api.sessions(q),
    staleTime: 5_000,
    enabled,
  });
}

export function useSessionFacets(range: Range = '30d') {
  return useRuntimeQuery({
    queryKey: ['session-facets', range],
    queryFn: () => api.sessionFacets(range),
    staleTime: 30_000,
  });
}

/**
 * Activity timeline polling. Refresh cadence is bucket-size-driven —
 * a 60-second cell ticks every 5s, a 12-hour cell every 60s, etc.
 * `enabled` pauses polling when the widget scrolls off-screen.
 *
 * When the consumer is a session-scoped timeline AND the session is
 * currently live, we floor the refetch at 5 s regardless of bucket
 * width so the trailing cells grow under the user's cursor as new
 * tool calls land. Closed-session timelines fall back to the
 * bucket-driven cadence above (and effectively never refetch once the
 * dataset is frozen).
 */
export function useActivity(args: {
  granularity: ActivityGranularity;
  buckets: number;
  bucketSeconds?: number;
  startIso?: string;
  sessionId?: string;
  enabled?: boolean;
  live?: boolean;
}) {
  const w = args.bucketSeconds ?? 60;
  const baseInterval = w >= 86400 ? 60_000
    : w >= 3600 ? 30_000
    : w >= 60   ?  5_000
    :              1_000;
  // Live session → floor at 5 s; closed → keep bucket-driven cadence
  // (large buckets stop polling effectively because their staleTime
  // greatly exceeds the bucket width).
  const refetchInterval = args.live ? Math.min(baseInterval, 5_000) : baseInterval;
  return useRuntimeQuery({
    queryKey: ['activity', args.granularity, args.buckets, args.bucketSeconds, args.startIso, args.sessionId],
    queryFn: () => api.activity(args),
    refetchInterval,
    staleTime: 0,
    enabled: args.enabled ?? true,
  });
}

export const useLiveSessions = () => {
  // Driven by SSE (`useEventStream` patches `['live-sessions', runtime]`
  // on each `live-sessions` event). Polling is now a slow fallback for
  // when the stream is disconnected. Mid-lag while reconnecting: up to
  // 60 s before a fresh live session is detected; SSE typically beats
  // that to single-digit seconds in steady state.
  return useRuntimeQuery({
    queryKey: ['live-sessions'],
    queryFn: api.liveSessions,
    refetchInterval: 60_000,
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });
};

// Runtime registry — 5s cadence. Detection is a few stat calls per
// adapter so the cadence is cheap; the tighter interval lets the UI
// react quickly to runtime state changes that matter:
//   - newly-installed runtimes appearing in Discovery
//   - upgrades changing the version label
//   - in-progress ingest flipping the `ingesting` flag (drives the
//     pulsating status shown on every runtime-aware surface)
// Background ingest typically completes in 3-8 s for typical workspaces;
// at 5 s polling the user reliably sees at least one "ingesting" frame
// before the runtime returns to its steady state.
export const useRuntimes = () =>
  useQuery({
    queryKey: ['runtimes'],
    queryFn: api.runtimes,
    refetchInterval: 5_000,
    staleTime: 2_500,
  });

// Runtime manifest — the bible. Fetched once per active runtime; the
// workspace switcher's `removeQueries() + invalidateQueries()` triggers a
// fresh fetch on every switch so labels / paths / gating pivot together
// with the data. The queryKey carries the runtime id so React Query
// maintains a per-runtime cache lane (cheaper than refetching when the
// user toggles back-and-forth, while staying consistent with the
// "no caching, always latest" rule via the switch-time invalidation).
//
// Cadence is loose (5 min) — the manifest is mostly static during a
// session; rate-card refreshes on the 24h fetcher cycle do change the
// `models` list, but a stale model price for a few minutes is harmless.
export const useRuntimeManifest = (id?: RuntimeId) => {
  const [{ id: activeId }] = usePreference('runtime.active');
  const target = (id ?? activeId) as RuntimeId;
  return useQuery({
    queryKey: ['runtime-manifest', target],
    queryFn: () => api.runtimeManifest(target),
    refetchInterval: 300_000,
    staleTime: 60_000,
  });
};

// Runtime substrate peek — drives the Discovery card's "X session files
// found · ~Y MB" hint shown before the user clicks Add. Cheap (a glob +
// stat per file). Pinned to the runtime id, refetched every 30s while the
// card is mounted so the count updates as the user uses their CLI.
// Runtime-agnostic (the path carries the id explicitly), so useQuery is
// the correct primitive — useRuntimeQuery would scope it to the active
// runtime which is wrong for cards that preview a non-active runtime.
export const useRuntimePreview = (id: string | null, enabled = true) =>
  useQuery({
    queryKey: ['runtime-preview', id],
    queryFn: () => api.runtimePreview(id!),
    enabled: enabled && !!id,
    refetchInterval: 30_000,
    staleTime: 15_000,
  });

// 5s polling — Now Pulse is the cardiac-monitor card; freshness matters.
// Window itself is 60s of data so the polling cadence < window/12 keeps the
// values feel "live" without thrashing.
//
// `params.sessionId` / `params.model` scope the query — without them now-pulse
// pools all live activity, which is wrong for multi-session use.
export const useNowPulse = (
  params: { sessionId?: string | null; model?: string | null; enabled?: boolean } = {},
) => {
  return useRuntimeQuery({
    queryKey: ['now-pulse', params.sessionId ?? null, params.model ?? null],
    queryFn: () => api.nowPulse({ sessionId: params.sessionId, model: params.model }),
    refetchInterval: 5_000,
    staleTime: 2_000,
    enabled: params.enabled ?? true,
  });
};

// Parallel per-session now-pulse for the cockpit. Each session_id gets its
// own cached entry; a loop in session A no longer fires alerts on session B.
export const useNowPulses = (
  sessions: { sessionId: string; model: string | null }[],
) => {
  return useRuntimeQueries({
    queries: sessions.map((s) => ({
      queryKey: ['now-pulse', s.sessionId, s.model] as const,
      queryFn: () => api.nowPulse({ sessionId: s.sessionId, model: s.model }),
      refetchInterval: 5_000,
      staleTime: 2_000,
    })),
  });
};

// Personal-envelope rebuilds only when a session completes — 60s polling is
// over-eager but harmless; we keep it tight so the band reacts within a
// minute of you finishing a run.
export const usePersonalEnvelope = (range: Range = '30d', model?: string | null, enabled = true) => {
  return useRuntimeQuery({
    queryKey: ['personal-envelope', range, model ?? null],
    queryFn: () => api.personalEnvelope(range, model),
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });
};

// Parallel per-model envelopes — used when multiple live sessions are on
// different models. Cockpit fetches one envelope per unique model.
export const usePersonalEnvelopes = (
  models: (string | null)[],
  range: Range = '30d',
) => {
  const unique = Array.from(new Set(models.map((m) => m ?? '__pooled__')));
  return useRuntimeQueries({
    queries: unique.map((m) => ({
      queryKey: ['personal-envelope', range, m === '__pooled__' ? null : m] as const,
      queryFn: () => api.personalEnvelope(range, m === '__pooled__' ? null : m),
      refetchInterval: 60_000,
      staleTime: 30_000,
    })),
  });
};

// Personal degradation baseline (per-model when filtered). Powers the
// recommend() function's quantile lookups — replaces hardcoded sigmoids.
export const useCockpitBaseline = (
  range: Range = '30d',
  model?: string | null,
  enabled = true,
) => {
  return useRuntimeQuery({
    queryKey: ['cockpit-baseline', range, model ?? null],
    queryFn: () => api.cockpitBaseline(range, model),
    refetchInterval: 5 * 60_000,  // 5min — slow-moving stat
    staleTime: 60_000,
    enabled,
  });
};

export const useCockpitBaselines = (
  models: (string | null)[],
  range: Range = '30d',
) => {
  const unique = Array.from(new Set(models.map((m) => m ?? '__pooled__')));
  return useRuntimeQueries({
    queries: unique.map((m) => ({
      queryKey: ['cockpit-baseline', range, m === '__pooled__' ? null : m] as const,
      queryFn: () => api.cockpitBaseline(range, m === '__pooled__' ? null : m),
      refetchInterval: 5 * 60_000,
      staleTime: 60_000,
    })),
  });
};

// Live rolling is the moving dot — every 8s reads naturally as "live."
export const useLiveSessionRolling = (sessionId: string | null | undefined, enabled = true) => {
  return useRuntimeQuery({
    queryKey: ['live-session-rolling', sessionId],
    queryFn: () => api.liveSessionRolling(sessionId!),
    refetchInterval: 8_000,
    staleTime: 4_000,
    enabled: enabled && !!sessionId,
  });
};

// Parallel rolling fetcher for N concurrent live sessions. The variable-count
// case rules out useQuery (which can't be called in a loop) — useQueries is
// the right primitive: each id gets its own cached entry, polls independently
// at the same 8s cadence.
export const useLiveSessionsRolling = (sessionIds: string[]) => {
  return useRuntimeQueries({
    queries: sessionIds.map((sid) => ({
      queryKey: ['live-session-rolling', sid] as const,
      queryFn: () => api.liveSessionRolling(sid),
      refetchInterval: 8_000,
      staleTime: 4_000,
    })),
  });
};

export const useAttention = () => {
  return useRuntimeQuery({ queryKey: ['attention'], queryFn: api.attention, refetchInterval: 15_000, staleTime: 5_000 });
};

export const usePendingDecisions = () => {
  return useRuntimeQuery({ queryKey: ['pending-decisions'], queryFn: api.pendingDecisions, refetchInterval: 15_000, staleTime: 5_000 });
};

export const useByProject = (range: Range = 'today', limit = 8) => {
  return useRuntimeQuery({ queryKey: ['by-project', range, limit], queryFn: () => api.byProject(range, limit), refetchInterval: 30_000, staleTime: 15_000 });
};

export const useByTool = (range: Range = 'today', limit = 8) => {
  return useRuntimeQuery({ queryKey: ['by-tool', range, limit], queryFn: () => api.byTool(range, limit), refetchInterval: 30_000, staleTime: 15_000 });
};

export const useBaseline = () => {
  return useRuntimeQuery({ queryKey: ['baseline'], queryFn: api.baseline, refetchInterval: 60_000, staleTime: 30_000 });
};

export const useHourOfDay = (days = 14) => {
  return useRuntimeQuery({ queryKey: ['hour-of-day', days], queryFn: () => api.hourOfDay(days), refetchInterval: 5 * 60_000, staleTime: 60_000 });
};

export const useHourMatrix = (days = 14) => {
  return useRuntimeQuery({ queryKey: ['hour-matrix', days], queryFn: () => api.hourMatrix(days), refetchInterval: 5 * 60_000, staleTime: 60_000 });
};

/* Context-hub tabs (Health / Degradation / Cache) flip cadence based on
 * whether any session is currently live. While someone's actively
 * burning tokens, these aggregates evolve every few seconds and the
 * user wants the dashboard to reflect that without a refresh. When
 * everything's idle, the underlying numbers don't change quickly —
 * back off to the slower defaults to save work. Same `useLiveSessions`
 * 5 s poll as the per-session detail; subscribing here is free. */
export const useCacheInsights = (range: Range = '30d') => {
  const live = useHasLiveSessions();
  return useRuntimeQuery({
    queryKey: ['cache-insights', range],
    queryFn: () => api.cacheInsights(range),
    refetchInterval: live ? 10_000 : 60_000,
    staleTime: live ? 5_000 : 30_000,
    placeholderData: (prev) => prev,
  });
};

export const useContextHealth = (range: Range = '7d') => {
  const live = useHasLiveSessions();
  return useRuntimeQuery({
    queryKey: ['context-health', range],
    queryFn: () => api.contextHealth(range),
    refetchInterval: live ? 10_000 : 60_000,
    staleTime: live ? 5_000 : 30_000,
    placeholderData: (prev) => prev,
  });
};

export const useContextDegradation = (range: Range = '30d', project?: string) => {
  const live = useHasLiveSessions();
  return useRuntimeQuery({
    queryKey: ['context-degradation', range, project ?? null],
    queryFn: () => api.contextDegradation(range, project),
    // Degradation is heavier (full-window stats); stay at 30 s when
    // live rather than 10 s so we don't pile up server work. Closed:
    // 5-minute cadence — these stats don't change once sessions end.
    refetchInterval: live ? 30_000 : 5 * 60_000,
    staleTime: live ? 15_000 : 60_000,
    placeholderData: (prev) => prev,
  });
};

export function useSessionReplay(id: string | null, maxEvents: number = 3000) {
  const live = useIsLive(id);
  return useRuntimeQuery({
    queryKey: ['session-replay', id, maxEvents],
    queryFn: () => api.sessionReplay(id!, maxEvents),
    enabled: !!id,
    // Live: 5 s cadence so the event timeline grows under the user's
    // cursor. Closed: 30 s staleTime, no polling — the JSONL is frozen.
    refetchInterval: live ? 5_000 : false,
    staleTime: live ? 2_000 : 30_000,
    // Keep the previous response visible while a new max_events fetch is
    // in flight. Without this, flipping the picker from 3k → 10k unmounts
    // the whole replay surface and the page flashes its skeleton — feels
    // like a full-screen reload. With placeholderData, the old timeline
    // stays put, isFetching flips true (drives the inline 'loading…'
    // marker on the picker), and the swap is silent. Same property
    // doubles as a "no flash on live re-fetch" guarantee.
    placeholderData: (prev) => prev,
  });
}

export function useSessionComposition(id: string | null) {
  const live = useIsLive(id);
  return useRuntimeQuery({
    queryKey: ['session-composition', id],
    queryFn: () => api.sessionComposition(id!),
    enabled: !!id,
    // Live: composition (system / tool defs / files / messages roll-up)
    // shifts as the session ingests new turns — poll at 5 s. Closed:
    // immutable for a finished session, cache aggressively (5 min stale)
    // since revisits should not refetch.
    refetchInterval: live ? 5_000 : false,
    staleTime: live ? 2_000 : 5 * 60_000,
  });
}

export function useProject(slug: string | null, range: Range = '30d') {
  return useRuntimeQuery({
    queryKey: ['project', slug, range],
    queryFn: () => api.project(slug!, range),
    enabled: !!slug,
    refetchInterval: 30_000,
    staleTime: 15_000,
  });
}

export const useCumulative = () => {
  return useRuntimeQuery({ queryKey: ['cumulative'], queryFn: api.cumulative, refetchInterval: 60_000, staleTime: 30_000 });
};

export function useActivityBucket(
  ts: string | null,
  granularity: ActivityGranularity,
  bucketSeconds?: number,
  sessionId?: string,
) {
  return useRuntimeQuery({
    queryKey: ['activity-bucket', ts, granularity, bucketSeconds, sessionId],
    queryFn: () => api.activityBucket({ ts: ts!, granularity, bucketSeconds, sessionId }),
    enabled: ts != null,
    staleTime: 5_000,
  });
}

export function useHourDetail(hour: number | null, days = 14) {
  return useRuntimeQuery({
    queryKey: ['hour-detail', hour, days],
    queryFn: () => api.hourDetail(hour!, days),
    enabled: hour != null,
    staleTime: 30_000,
  });
}

// ─── Harness hub ────────────────────────────────────────────────────────────

export const useHarnessSkillRecommendations = (range: Range = '30d', enabled = true) => {
  return useRuntimeQuery({
    queryKey: ['harness-skill-recommendations', range],
    queryFn: () => api.harnessSkillRecommendations(range),
    refetchInterval: 120_000,
    staleTime: 60_000,
    enabled,
  });
};

export const useHarnessSkills = (range: Range = '30d', enabled = true) => {
  return useRuntimeQuery({
    queryKey: ['harness-skills', range],
    queryFn: () => api.harnessSkills(range),
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });
};

export const useHarnessMcp = (range: Range = '30d', enabled = true) => {
  return useRuntimeQuery({
    queryKey: ['harness-mcp', range],
    queryFn: () => api.harnessMcp(range),
    refetchInterval: 30_000,
    staleTime: 15_000,
    enabled,
  });
};

export const useHarnessSubagents = (range: Range = '30d', limit = 40, enabled = true) => {
  return useRuntimeQuery({
    queryKey: ['harness-subagents', range, limit],
    queryFn: () => api.harnessSubagents(range, limit),
    refetchInterval: 30_000,
    staleTime: 15_000,
    enabled,
  });
};

export const useHarnessDetectors = (enabled = true) => {
  return useRuntimeQuery({
    queryKey: ['harness-detectors'],
    queryFn: api.harnessDetectors,
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });
};

export const useHarnessCharter = (enabled = true) => {
  return useRuntimeQuery({
    queryKey: ['harness-charter'],
    queryFn: api.harnessCharter,
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });
};

export const useCharterCell = (
  component: string | null,
  lens: string | null,
  axisVal: string | null,
) => {
  return useRuntimeQuery({
    queryKey: ['charter-cell', component, lens, axisVal],
    queryFn: () => api.charterCell(component!, lens!, axisVal!),
    enabled: !!(component && lens && axisVal),
    staleTime: 15_000,
  });
};

export const useCharterDeepCell = (component: string | null, lens: string | null) => {
  return useRuntimeQuery({
    queryKey: ['charter-cell-deep', component, lens],
    queryFn: () => api.charterCellDeep(component!, lens!),
    enabled: !!(component && lens),
    staleTime: 30_000,
  });
};

export const useHarnessPractice = (enabled = true) => {
  return useRuntimeQuery({
    queryKey: ['harness-practice'],
    queryFn: api.harnessPractice,
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
    enabled,
  });
};

// ─── Engineer 360 — monthly ceremonial reports ──────────────────────────────
// Status is polled at 10s while any report is generating; otherwise 60s.
// Reports themselves are fetched once (cached locally) since the data is
// frozen once status='ready'.

export const useEngineer360Dependencies = (enabled = true) => {
  return useRuntimeQuery({
    queryKey: ['engineer-360-deps'],
    queryFn: api.engineer360Dependencies,
    staleTime: 30_000,
    enabled,
  });
};

// Cache Insights — latest report for one (runtime, project). Polls
// every 5 s while a generation is in flight (status === 'generating'),
// otherwise uses a 30 s staleTime since the data is immutable once
// ready.
export const useCacheInsightsLatest = (project: string | null) => {
  return useRuntimeQuery({
    queryKey: ['cache-insights-latest', project],
    queryFn: () => api.cacheInsightsLatest(project!),
    enabled: !!project,
    staleTime: 30_000,
    refetchInterval: (query) => {
      const data = query.state.data;
      return data?.report?.status === 'generating' ? 5_000 : false;
    },
  });
};

// Per-project, per-preset cost estimate. Cheap to call (pure
// arithmetic against the rate cache) so we cache aggressively at the
// project key.
export const useCacheInsightsEstimate = (
  project: string | null,
  aggregates: Partial<import('@/lib/api').CacheInsightsAggregates> | null,
) => {
  return useRuntimeQuery({
    queryKey: ['cache-insights-estimate', project, aggregates?.sessions ?? null],
    queryFn:  () => api.cacheInsightsEstimate({ project: project!, aggregates: aggregates ?? {} }),
    enabled:  !!project,
    staleTime: 5 * 60_000,
  });
};

// In-flight cache-insights generations across the active runtime.
// Drives the sidebar badge — pulses while > 0. Polls at 10 s.
export const useCacheInsightsInFlight = () => {
  return useRuntimeQuery({
    queryKey: ['cache-insights-in-flight'],
    queryFn:  api.cacheInsightsInFlight,
    refetchInterval: 10_000,
    staleTime: 5_000,
  });
};

export const useEngineer360Status = (enabled = true) => {
  return useRuntimeQuery({
    queryKey: ['engineer-360-status'],
    queryFn: api.engineer360Status,
    refetchInterval: (query) => {
      const data = query.state.data;
      return data && data.pending > 0 ? 10_000 : 60_000;
    },
    staleTime: 5_000,
    enabled,
  });
};

export const useEngineer360Report = (id: number | null, enabled = true) => {
  return useRuntimeQuery({
    queryKey: ['engineer-360-report', id],
    queryFn: () => api.engineer360Report(id!),
    enabled: enabled && !!id,
    // Once a report is ready, the data is immutable. Aggressive cache.
    staleTime: 5 * 60_000,
  });
};

// Pre-fetch the cost / token estimate for a (period_start, period_end)
// window. Used by retry buttons so the user sees what a re-generation
// will cost before clicking. Cached aggressively because the corpus
// shape rarely changes within a single session.
export const useEngineer360Estimate = (
  periodStart: string | null,
  periodEnd: string | null,
  enabled = true,
) => {
  return useRuntimeQuery({
    queryKey: ['engineer-360-estimate', periodStart, periodEnd],
    queryFn: () => api.engineer360Estimate({
      period_start: periodStart!,
      period_end:   periodEnd!,
    }),
    enabled: enabled && !!periodStart && !!periodEnd,
    staleTime: 5 * 60_000,
  });
};

// ─── Library — slow-changing knowledge surfaces ─────────────────────────────

export const useLibraryOutcomes = (range: Range = '30d', enabled = true) => {
  return useRuntimeQuery({
    queryKey: ['library-outcomes', range],
    queryFn: () => api.libraryOutcomes(range),
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });
};

// ─── Actions audit log — Wave-1 closing-loop substrate ──────────────────────

export const useActionsLog = (limit = 100, enabled = true) => {
  return useRuntimeQuery({
    queryKey: ['actions-log', limit],
    queryFn: () => api.actionsLog(limit),
    refetchInterval: 30_000,
    staleTime: 15_000,
    enabled,
  });
};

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
) => {
  return useRuntimeQuery({
    queryKey: ['patterns-intelligence', range],
    queryFn: () => api.patternsIntelligence(range),
    refetchInterval: 2 * 60_000,
    staleTime: 60_000,
    placeholderData: (prev) => prev,
    enabled,
  });
};
