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
import {
  useQuery,
  useQueries,
  type QueryKey,
  type UseQueryOptions,
  type UseQueryResult,
} from '@tanstack/react-query';
import { usePreference } from '@/lib/preferences';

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
  return useQuery({ ...options, queryKey: composedKey });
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
