/**
 * Runtime-aware React Query wrapper.
 *
 * The architectural invariant of this codebase: every backend data fetch
 * must be cache-keyed by the active runtime so a workspace switch from
 * Claude Code → Codex (or vice versa) never leaks the previous runtime's
 * response into the new view.
 *
 * Two independent layers enforce this:
 *
 *   1. `withRuntime()` in `lib/api.ts` injects `?runtime=<active>` into
 *      every API URL — the network-side filter.
 *   2. `useRuntimeQuery()` here appends the active runtime id to every
 *      `queryKey` — the cache-side filter, so React Query maintains a
 *      separate cache lane per runtime and doesn't replay the previous
 *      runtime's response.
 *
 * BOTH layers must always agree. Direct use of `useQuery` from
 * `@tanstack/react-query` is forbidden in this codebase outside a tiny
 * allow-list of runtime-agnostic hooks (see `RUNTIME_AGNOSTIC_HOOKS`
 * comment in `useApi.ts`). New data hooks MUST use `useRuntimeQuery`.
 *
 * The workspace switcher (`RuntimeSwitcher.tsx`) calls
 * `queryClient.removeQueries()` on switch as belt-and-suspenders, but the
 * primary cache-isolation guarantee is here, in the queryKey. A hook that
 * forgets to use this wrapper is the one bug class this file exists to
 * make impossible — there is no third option.
 */
import { useEffect, useRef } from 'react';
import {
  useQuery,
  useQueries,
  type QueryKey,
  type UseQueryOptions,
  type UseQueryResult,
} from '@tanstack/react-query';
import { usePreference } from '@/lib/preferences';

/**
 * Layout-shift diagnostic — when enabled, every refetch logs a one-line
 * console entry: queryKey + dataUpdatedAt + a cheap content fingerprint.
 *
 * Toggle via `localStorage.setItem('mc:debug:refetch', '1')` in DevTools.
 * Disable with `localStorage.removeItem('mc:debug:refetch')`. Off by
 * default so production users don't get noisy consoles.
 *
 * To diagnose scroll-jump-on-refetch, enable, scroll to a stable
 * position, wait for the jump, then check console — the queryKey logged
 * around that timestamp is the candidate component to stabilise.
 *
 * The fingerprint is `JSON.stringify(data).length` — same length on two
 * refetches means data shape didn't change (≈ no layout impact); growing
 * length means new items / longer strings → likely DOM growth.
 */
function isRefetchDebugEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem('mc:debug:refetch') === '1';
  } catch {
    return false;
  }
}

/** Read the active runtime id from the same localStorage key the
 *  workspace switcher writes. Returns 'claude_code' as the default when
 *  the preference blob hasn't been initialised — same fallback the server
 *  applies, so a fresh-install user gets coherent behaviour. */
export function useRuntimeKey(): string {
  const [{ id }] = usePreference('runtime.active');
  return id;
}

/** Drop-in replacement for `useQuery` that appends the active runtime id
 *  to the queryKey. Every data hook in this codebase MUST go through this
 *  wrapper.
 *
 *  Type-safe: the returned data type matches the upstream queryFn's
 *  return type. The queryKey type is widened to `QueryKey` since we
 *  append a string suffix. */
export function useRuntimeQuery<
  TQueryFnData = unknown,
  TError = Error,
  TData = TQueryFnData,
>(
  options: Omit<UseQueryOptions<TQueryFnData, TError, TData>, 'queryKey'> & {
    queryKey: readonly unknown[];
  },
): UseQueryResult<TData, TError> {
  const runtimeKey = useRuntimeKey();
  const composedKey = [...options.queryKey, runtimeKey] as QueryKey;
  const result = useQuery({ ...options, queryKey: composedKey });

  // Refetch instrumentation — fires when `dataUpdatedAt` advances (i.e.
  // a fetch returned data, not just a re-render). Off by default; enable
  // via `localStorage.setItem('mc:debug:refetch', '1')`.
  const lastUpdated = useRef<number | null>(null);
  useEffect(() => {
    if (!isRefetchDebugEnabled()) return;
    const t = result.dataUpdatedAt ?? 0;
    if (t === 0 || t === lastUpdated.current) return;
    const isFirst = lastUpdated.current === null;
    lastUpdated.current = t;
    let fingerprint = 0;
    try {
      fingerprint = JSON.stringify(result.data ?? null).length;
    } catch {
      fingerprint = -1;  // circular / non-serialisable
    }
    const tag = isFirst ? '[refetch:initial]' : '[refetch:update]';
    // console.log (not .debug) so it shows at default DevTools log level —
    // .debug is hidden unless the user enables 'Verbose' in the filter.
    // eslint-disable-next-line no-console
    console.log(
      `${tag} key=${composedKey.join('::')} fp=${fingerprint} at=${new Date(t).toISOString()}`,
    );
  }, [result.dataUpdatedAt, result.data, composedKey]);

  return result;
}

/** Parallel-queries variant. Each entry's queryKey gets the runtime
 *  appended automatically. Use for batched per-session / per-id queries
 *  where the items are dynamic. */
export function useRuntimeQueries<T = unknown>(
  args: {
    queries: Array<
      Omit<UseQueryOptions<T>, 'queryKey'> & { queryKey: readonly unknown[] }
    >;
  },
) {
  const runtimeKey = useRuntimeKey();
  return useQueries({
    queries: args.queries.map((q) => ({
      ...q,
      queryKey: [...q.queryKey, runtimeKey] as QueryKey,
    })),
  });
}
