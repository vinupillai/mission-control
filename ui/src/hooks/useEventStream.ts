import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRuntimeKey } from '@/hooks/useRuntimeQuery';

/**
 * Connect once to the server's SSE event stream and patch React Query's
 * cache directly when payloads arrive. Replaces the per-surface polling
 * for live-driven cards: each `setQueryData` call rerenders only the
 * components subscribed to that exact queryKey, so updates are
 * granular and never refetch the whole page.
 *
 * Mounted at the app root via `<EventStreamGateway />`. One connection
 * per runtime; reconnects automatically when the active runtime flips
 * via the workspace switcher (the EventSource is closed and a new one
 * opens against the new runtime stream).
 *
 * Resilience:
 *   • Browser's EventSource auto-reconnects with exponential backoff on
 *     network errors. We don't add custom backoff on top.
 *   • Polling on the affected hooks stays as a slow fallback (60 s) so
 *     a broken stream still surfaces fresh data eventually.
 *
 * Event handler shape: `{type, data, ...rest}`. The switch below maps
 * each `type` to the corresponding queryKey. New surfaces just add a
 * case here — no new hook needed; the existing `useFoo()` hooks
 * automatically pick up the cache write.
 */
export function useEventStream() {
  const runtime = useRuntimeKey();
  const queryClient = useQueryClient();
  const sourceRef = useRef<EventSource | null>(null);

  useEffect(() => {
    // Tear down any prior connection (workspace switch).
    if (sourceRef.current) {
      sourceRef.current.close();
      sourceRef.current = null;
    }

    const url = `/api/events/stream?runtime=${encodeURIComponent(runtime)}`;
    const es = new EventSource(url);
    sourceRef.current = es;

    es.addEventListener('connected', () => {
      // Server confirmed the stream is open. Useful for debugging /
      // future "live" indicator. No-op for now.
    });

    es.onmessage = (msg) => {
      let event: { type?: string; data?: unknown; range?: string };
      try {
        event = JSON.parse(msg.data);
      } catch {
        return;
      }
      if (!event || typeof event.type !== 'string') return;

      // Map server event types → React Query keys. The runtime suffix
      // mirrors what `useRuntimeQuery` appends to its queryKey, so
      // setQueryData here rebinds the exact same cache slot the
      // existing hooks read from. New surfaces just add a `case`.
      const ev = event as {
        type: string;
        data?: unknown;
        range?: string;
        session_id?: string;
        limit?: number;
      };
      switch (ev.type) {
        // ── Live-card / hero surfaces ─────────────────────────────────
        case 'live-sessions':
          queryClient.setQueryData(['live-sessions', runtime], ev.data);
          break;
        case 'today-cost-timeline':
          queryClient.setQueryData(['today', 'cost-timeline', runtime], ev.data);
          break;
        case 'now-pulse':
          // Server publisher emits the pooled (no session_id, no model)
          // shape. Per-session/per-model now-pulse calls keep their own
          // 5 s polling cadence — SSE only covers the pooled view.
          queryClient.setQueryData(['now-pulse', null, null, runtime], ev.data);
          break;
        case 'attention':
          queryClient.setQueryData(['attention', runtime], ev.data);
          break;
        case 'decisions-pending':
          queryClient.setQueryData(['pending-decisions', runtime], ev.data);
          break;

        // ── Range-parameterised aggregates ────────────────────────────
        case 'summary':
          if (ev.range) queryClient.setQueryData(['summary', ev.range, runtime], ev.data);
          break;
        case 'cache-insights':
          if (ev.range) queryClient.setQueryData(['cache-insights', ev.range, runtime], ev.data);
          break;
        case 'context-health':
          if (ev.range) queryClient.setQueryData(['context-health', ev.range, runtime], ev.data);
          break;
        case 'context-degradation':
          if (ev.range) {
            queryClient.setQueryData(['context-degradation', ev.range, null, runtime], ev.data);
          }
          break;
        case 'usage-tokens':
          if (ev.range) queryClient.setQueryData(['usage', ev.range, runtime], ev.data);
          break;

        // ── Single-config aggregates ──────────────────────────────────
        case 'context-decay':
          queryClient.setQueryData(['context-decay', '30d', 50, runtime], ev.data);
          break;
        case 'usage-heatmap':
          queryClient.setQueryData(['heatmap', 30, runtime], ev.data);
          break;
        case 'model-fit':
          queryClient.setQueryData(['model-fit', '7d', 'percentile', runtime], ev.data);
          break;
        case 'patterns-intelligence':
          // Server publisher uses the default range (30d). Other ranges fall
          // back to the hook's safety-net poll.
          queryClient.setQueryData(['patterns-intelligence', '30d', runtime], ev.data);
          break;
        case 'harness-charter':
          queryClient.setQueryData(['harness-charter', runtime], ev.data);
          break;

        // ── Sessions list ─────────────────────────────────────────────
        case 'sessions':
          // Two consumers with incompatible key shapes:
          //   ['sessions', SessionsQuery, runtime]   — useSessions (Today)
          //   ['sessions-q', SessionsQuery, runtime] — useSessionsQuery
          //                                            (Library → History,
          //                                            with filters + paging)
          // We can't setQueryData against an arbitrary filter combo, so
          // invalidate the whole `sessions-q` lane — React Query refetches
          // with whatever filters the user has set. Cheap (one round-trip
          // per active filter combo, typically 1).
          if (ev.range === '30d' && ev.limit === 20) {
            queryClient.setQueryData(
              ['sessions', { range: '30d', limit: 20, offset: 0, sort: 'recent' }, runtime],
              ev.data,
            );
          } else if (ev.range === 'today' && ev.limit === 20) {
            queryClient.setQueryData(
              ['sessions', { range: 'today', limit: 20, offset: 0, sort: 'recent' }, runtime],
              ev.data,
            );
          }
          queryClient.invalidateQueries({ queryKey: ['sessions-q'] });
          queryClient.invalidateQueries({ queryKey: ['session-facets'] });
          break;

        // ── Per-session surfaces ──────────────────────────────────────
        case 'session':
          if (ev.session_id) queryClient.setQueryData(['session', ev.session_id, runtime], ev.data);
          break;
        case 'session-series':
          if (ev.session_id) queryClient.setQueryData(['session-series', ev.session_id, runtime], ev.data);
          break;
        case 'session-errors':
          if (ev.session_id) queryClient.setQueryData(['session-errors', ev.session_id, runtime], ev.data);
          break;
        case 'session-composition':
          if (ev.session_id) queryClient.setQueryData(['session-composition', ev.session_id, runtime], ev.data);
          break;
        case 'session-replay':
          if (ev.session_id) {
            // Hook key includes maxEvents; we push the default (3000).
            queryClient.setQueryData(['session-replay', ev.session_id, 3000, runtime], ev.data);
          }
          break;
      }
    };

    es.onerror = () => {
      // EventSource auto-reconnects on its own (and prints a single
      // warning per disconnect). The polling fallback on each hook
      // covers this gap. No log spam.
    };

    return () => {
      es.close();
      sourceRef.current = null;
    };
  }, [runtime, queryClient]);
}

/**
 * Mount this once near the app root. Renders nothing — its sole job is
 * to keep an SSE connection open and patch the cache as events arrive.
 */
export function EventStreamGateway() {
  useEventStream();
  return null;
}
