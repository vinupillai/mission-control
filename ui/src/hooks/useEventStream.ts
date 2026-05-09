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
      // existing hooks read from.
      switch (event.type) {
        case 'live-sessions':
          queryClient.setQueryData(['live-sessions', runtime], event.data);
          break;
        case 'summary':
          // Only `today` is pushed today; older ranges keep polling.
          if (event.range === 'today') {
            queryClient.setQueryData(['summary', 'today', runtime], event.data);
          }
          break;
        case 'today-cost-timeline':
          queryClient.setQueryData(['today', 'cost-timeline', runtime], event.data);
          break;
        // Future cases: 'session', 'session-series', 'cache-insights',
        // 'context-health', 'context-degradation', 'model-fit'…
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
